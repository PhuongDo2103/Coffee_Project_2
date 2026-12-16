import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  requireAuth,
  requireOwner,
  requireWarehouseStocktakeError,
} from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { validateStocktakePhotoDataUrl } from '@/lib/validation/imageUpload';
import { StocktakeItem, StocktakeVoucher } from '@/types/operations';

const createStocktakeSchema = z.object({
  items: z
    .array(
      z.object({
        ingredient_id: z.string().uuid('Nguyên liệu không hợp lệ.'),
        actual_stock: z.number().min(0, 'Số lượng thực tế không được âm.'),
        reason: z.string().max(400).optional(),
      })
    )
    .min(1, 'Phiếu kiểm kê phải có ít nhất 1 nguyên liệu.'),
  staff_name: z.string().trim().min(2, 'Vui lòng nhập tên nhân viên kiểm kê.').max(120),
  shift_label: z.string().trim().min(2, 'Vui lòng nhập ca làm kiểm kê.').max(80),
  note: z.string().trim().min(2, 'Vui lòng nhập ghi chú phiếu kiểm kê.').max(500),
  evidence_photo_url: z.string().nullable().optional(),
  submit_immediately: z.boolean().default(true),
  idempotency_key: z.string().uuid().optional(),
});

const patchStocktakeSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('submit'),
    voucher_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal('approve'),
    voucher_id: z.string().uuid(),
    review_note: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal('reconcile'),
    voucher_id: z.string().uuid(),
    updates: z
      .array(
        z.object({
          ingredient_id: z.string().uuid(),
          actual_stock: z.number().min(0).optional(),
          reason: z.string().max(400).optional(),
        })
      )
      .optional(),
  }),
  z.object({
    action: z.literal('reject'),
    voucher_id: z.string().uuid(),
    review_note: z.string().trim().min(2, 'Vui lòng nhập lý do từ chối phiếu kiểm kê.'),
  }),
]);

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseStocktakeError(auth.user);
  if (roleErr) return roleErr;

  try {
    const supabase = getSupabaseAdmin();
    const { data: vouchers, error: vErr } = await supabase
      .from('stocktake_vouchers')
      .select('*')
      .order('occurred_at', { ascending: false })
      .limit(300);

    if (vErr) return jsonError(vErr, 'Không thể tải danh sách phiếu kiểm kê.', 500);

    const ids = (vouchers ?? []).map((v) => v.id);
    const { data: items, error: iErr } =
      ids.length > 0
        ? await supabase
            .from('stocktake_items')
            .select('*')
            .in('voucher_id', ids)
            .order('sort_order', { ascending: true })
        : { data: [], error: null };

    if (iErr) return jsonError(iErr, 'Không thể tải chi tiết phiếu kiểm kê.', 500);

    const byVoucher = new Map<string, StocktakeItem[]>();
    for (const row of items ?? []) {
      const list = byVoucher.get(row.voucher_id) ?? [];
      list.push({
        ingredient_id: row.ingredient_id,
        ingredient_name: row.ingredient_name,
        category: row.category,
        unit: row.unit,
        system_stock_at_count: Number(row.system_stock_at_count),
        actual_stock: Number(row.actual_stock),
        difference: Number(row.difference),
        reason: row.reason ?? '',
        applied_delta:
          row.applied_delta === null || row.applied_delta === undefined
            ? null
            : Number(row.applied_delta),
      });
      byVoucher.set(row.voucher_id, list);
    }

    const result: StocktakeVoucher[] = (vouchers ?? []).map((v) => ({
      id: v.id,
      stocktake_code: v.stocktake_code,
      idempotency_key: v.idempotency_key ?? undefined,
      occurred_at: v.occurred_at,
      items: byVoucher.get(v.id) ?? [],
      note: v.note ?? null,
      evidence_photo_url: v.evidence_photo_url ?? null,
      created_by_id: v.created_by_id,
      created_by_name: v.created_by_name,
      staff_name: v.staff_name || v.created_by_name,
      shift_label: v.shift_label || '',
      submitted_at: v.submitted_at ?? null,
      reviewed_by_id: v.reviewed_by_id ?? null,
      reviewed_by_name: v.reviewed_by_name ?? null,
      reviewed_at: v.reviewed_at ?? null,
      review_note: v.review_note ?? null,
      status: v.status,
    }));

    return NextResponse.json(
      { stocktakes: result },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách phiếu kiểm kê.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseStocktakeError(auth.user);
  if (roleErr) return roleErr;

  try {
    const body = createStocktakeSchema.parse(await request.json());

    // Server-side evidence image validation (BUG-004: MIME + 2MB + magic bytes)
    if (body.evidence_photo_url) {
      const imgCheck = validateStocktakePhotoDataUrl(body.evidence_photo_url);
      if (!imgCheck.ok) {
        return NextResponse.json({ error: imgCheck.error }, { status: 400 });
      }
    }

    // Prevent duplicate ingredients in the same stocktake voucher
    const seen = new Set<string>();
    for (const it of body.items) {
      if (seen.has(it.ingredient_id)) {
        return NextResponse.json(
          { error: 'Mỗi nguyên liệu chỉ được xuất hiện 1 lần trong cùng phiếu kiểm kê.' },
          { status: 400 }
        );
      }
      seen.add(it.ingredient_id);
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('create_stocktake_voucher', {
      p_actor_id: auth.user.id,
      p_items: body.items,
      p_note: body.note ?? null,
      p_evidence_photo_url: body.evidence_photo_url ?? null,
      p_submit_immediately: body.submit_immediately,
      p_idempotency_key: body.idempotency_key ?? null,
    });

    if (error) return jsonError(error, 'Không thể tạo phiếu kiểm kê.', 400);
    const created = data as Record<string, unknown> | null;
    if (created?.id) {
      await supabase
        .from('stocktake_vouchers')
        .update({
          staff_name: body.staff_name,
          shift_label: body.shift_label,
        })
        .eq('id', String(created.id));
    }
    return NextResponse.json({
      voucher: created
        ? { ...created, staff_name: body.staff_name, shift_label: body.shift_label }
        : data,
    });
  } catch (err) {
    return jsonError(err, 'Không thể tạo phiếu kiểm kê.', 400);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = patchStocktakeSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    if (body.action === 'submit') {
      const auth = await requireAuth();
      if (auth.error) return auth.error;
      const roleErr = requireWarehouseStocktakeError(auth.user);
      if (roleErr) return roleErr;

      const { data, error } = await supabase
        .from('stocktake_vouchers')
        .update({
          status: 'pending',
          submitted_at: new Date().toISOString(),
        })
        .eq('id', body.voucher_id)
        .eq('status', 'draft')
        .select('*')
        .single();

      if (error || !data) {
        return NextResponse.json(
          { error: 'Chỉ có thể gửi duyệt phiếu đang ở trạng thái Nháp.' },
          { status: 400 }
        );
      }
      return NextResponse.json({ voucher: data });
    }

    // Approve / Reconcile / Reject are strictly Owner-only (AUTH-027 / INV-046)
    const ownerAuth = await requireOwner();
    if (ownerAuth.error) return ownerAuth.error;

    if (body.action === 'approve') {
      const { data, error } = await supabase.rpc('approve_stocktake_voucher', {
        p_actor_id: ownerAuth.user.id,
        p_voucher_id: body.voucher_id,
        p_review_note: body.review_note ?? null,
      });

      if (error) return jsonError(error, 'Không thể duyệt phiếu kiểm kê.', 400);

      const res = data as {
        ok?: boolean;
        code?: string;
        conflicts?: unknown[];
        voucher?: StocktakeVoucher;
      };
      if (res?.ok === false && res.code === 'STOCKTAKE_DRIFT_CONFLICT') {
        return NextResponse.json(
          {
            error:
              'Tồn kho đã thay đổi trong lúc chờ duyệt. Vui lòng bấm cập nhật lại số hệ thống rồi kiểm tra trước khi duyệt.',
            code: 'STOCKTAKE_DRIFT_CONFLICT',
            conflicts: res.conflicts ?? [],
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ voucher: res?.voucher });
    }

    if (body.action === 'reconcile') {
      const { data, error } = await supabase.rpc('reconcile_stocktake_conflicts', {
        p_actor_id: ownerAuth.user.id,
        p_voucher_id: body.voucher_id,
        p_updates: body.updates ?? [],
      });
      if (error) return jsonError(error, 'Không thể cập nhật lại số hệ thống của phiếu kiểm kê.', 400);
      return NextResponse.json({ voucher: data });
    }

    // Reject
    const { data, error } = await supabase
      .from('stocktake_vouchers')
      .update({
        status: 'rejected',
        reviewed_by_id: ownerAuth.user.id,
        reviewed_by_name: ownerAuth.user.full_name,
        reviewed_at: new Date().toISOString(),
        review_note: body.review_note,
      })
      .eq('id', body.voucher_id)
      .eq('status', 'pending')
      .select('*')
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: 'Chỉ có thể từ chối phiếu đang ở trạng thái Chờ duyệt.' },
        { status: 400 }
      );
    }
    return NextResponse.json({ voucher: data });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật phiếu kiểm kê.', 400);
  }
}
