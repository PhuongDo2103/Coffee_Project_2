import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  requireAuth,
  requireOwner,
  requireWarehouseInOutError,
} from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { StockInItem, StockInVoucher } from '@/types/operations';

const createStockInSchema = z.object({
  items: z
    .array(
      z.object({
        ingredient_id: z.string().uuid('Nguyên liệu không hợp lệ.'),
        quantity: z.number().positive('Số lượng nhập phải lớn hơn 0.'),
        unit_price_vnd: z.number().int().min(0, 'Đơn giá nhập không được âm.'),
      })
    )
    .min(1, 'Phiếu nhập kho phải có ít nhất 1 nguyên liệu.'),
  note: z.string().max(500).optional(),
  idempotency_key: z.string().uuid().optional(),
});

const cancelStockInSchema = z.object({
  action: z.literal('cancel'),
  voucher_id: z.string().uuid('Mã phiếu nhập không hợp lệ.'),
  reason: z.string().trim().min(3, 'Vui lòng nhập lý do hủy phiếu (ít nhất 3 ký tự).').max(300),
});

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseInOutError(auth.user);
  if (roleErr) return roleErr;

  try {
    const supabase = getSupabaseAdmin();
    const { data: vouchers, error: vErr } = await supabase
      .from('stock_in_vouchers')
      .select('*')
      .order('occurred_at', { ascending: false })
      .limit(300);

    if (vErr) return jsonError(vErr, 'Không thể tải danh sách phiếu nhập kho.', 500);

    const ids = (vouchers ?? []).map((v) => v.id);
    const { data: items, error: iErr } =
      ids.length > 0
        ? await supabase
            .from('stock_in_items')
            .select('*')
            .in('voucher_id', ids)
            .order('sort_order', { ascending: true })
        : { data: [], error: null };

    if (iErr) return jsonError(iErr, 'Không thể tải chi tiết phiếu nhập kho.', 500);

    const byVoucher = new Map<string, StockInItem[]>();
    for (const row of items ?? []) {
      const list = byVoucher.get(row.voucher_id) ?? [];
      list.push({
        ingredient_id: row.ingredient_id,
        ingredient_name: row.ingredient_name,
        category: row.category,
        unit: row.unit,
        quantity: Number(row.quantity),
        unit_price_vnd: Number(row.unit_price_vnd),
        line_total_vnd: Number(row.line_total_vnd),
      });
      byVoucher.set(row.voucher_id, list);
    }

    const result: StockInVoucher[] = (vouchers ?? []).map((v) => ({
      id: v.id,
      voucher_code: v.voucher_code,
      idempotency_key: v.idempotency_key ?? undefined,
      occurred_at: v.occurred_at,
      items: byVoucher.get(v.id) ?? [],
      total_cost_vnd: Number(v.total_cost_vnd),
      created_by_id: v.created_by_id,
      created_by_name: v.created_by_name,
      note: v.note ?? null,
      status: v.status === 'cancelled' ? 'cancelled' : 'confirmed',
      cancelled_at: v.cancelled_at ?? null,
      cancelled_by_id: v.cancelled_by_id ?? null,
      cancelled_by_name: v.cancelled_by_name ?? null,
      cancel_reason: v.cancel_reason ?? null,
    }));

    return NextResponse.json(
      { vouchers: result },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách phiếu nhập kho.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseInOutError(auth.user);
  if (roleErr) return roleErr;

  try {
    const body = createStockInSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('create_stock_in_voucher', {
      p_actor_id: auth.user.id,
      p_items: body.items,
      p_note: body.note ?? null,
      p_idempotency_key: body.idempotency_key ?? null,
    });

    if (error) return jsonError(error, 'Không thể tạo phiếu nhập kho.', 400);
    return NextResponse.json({ voucher: data });
  } catch (err) {
    return jsonError(err, 'Không thể tạo phiếu nhập kho.', 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = cancelStockInSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('cancel_stock_in_voucher', {
      p_actor_id: auth.user.id,
      p_voucher_id: body.voucher_id,
      p_reason: body.reason,
    });

    if (error) return jsonError(error, 'Không thể hủy phiếu nhập kho.', 400);
    return NextResponse.json({ voucher: data });
  } catch (err) {
    return jsonError(err, 'Không thể hủy phiếu nhập kho.', 400);
  }
}
