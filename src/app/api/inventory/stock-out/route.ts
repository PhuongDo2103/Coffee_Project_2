import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireWarehouseInOutError } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { StockOutItem, StockOutVoucher } from '@/types/operations';

const createStockOutSchema = z.object({
  items: z
    .array(
      z.object({
        ingredient_id: z.string().uuid('Nguyên liệu không hợp lệ.'),
        quantity: z.number().positive('Số lượng xuất phải lớn hơn 0.'),
      })
    )
    .min(1, 'Phiếu xuất kho phải có ít nhất 1 nguyên liệu.'),
  reason: z.string().trim().min(2, 'Vui lòng nhập hoặc chọn lý do xuất kho.'),
  note: z.string().max(500).optional(),
  idempotency_key: z.string().uuid().optional(),
});

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseInOutError(auth.user);
  if (roleErr) return roleErr;

  try {
    const supabase = getSupabaseAdmin();
    const { data: vouchers, error: vErr } = await supabase
      .from('stock_out_vouchers')
      .select('*')
      .order('occurred_at', { ascending: false })
      .limit(300);

    if (vErr) return jsonError(vErr, 'Không thể tải danh sách phiếu xuất kho.', 500);

    const ids = (vouchers ?? []).map((v) => v.id);
    const { data: items, error: iErr } =
      ids.length > 0
        ? await supabase
            .from('stock_out_items')
            .select('*')
            .in('voucher_id', ids)
            .order('sort_order', { ascending: true })
        : { data: [], error: null };

    if (iErr) return jsonError(iErr, 'Không thể tải chi tiết phiếu xuất kho.', 500);

    const byVoucher = new Map<string, StockOutItem[]>();
    for (const row of items ?? []) {
      const list = byVoucher.get(row.voucher_id) ?? [];
      list.push({
        ingredient_id: row.ingredient_id,
        ingredient_name: row.ingredient_name,
        category: row.category,
        unit: row.unit,
        quantity: Number(row.quantity),
      });
      byVoucher.set(row.voucher_id, list);
    }

    const result: StockOutVoucher[] = (vouchers ?? []).map((v) => ({
      id: v.id,
      voucher_code: v.voucher_code,
      idempotency_key: v.idempotency_key ?? undefined,
      occurred_at: v.occurred_at,
      items: byVoucher.get(v.id) ?? [],
      reason: v.reason,
      created_by_id: v.created_by_id,
      created_by_name: v.created_by_name,
      note: v.note ?? null,
      status: 'confirmed',
    }));

    return NextResponse.json(
      { vouchers: result },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách phiếu xuất kho.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseInOutError(auth.user);
  if (roleErr) return roleErr;

  try {
    const body = createStockOutSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('create_stock_out_voucher', {
      p_actor_id: auth.user.id,
      p_items: body.items,
      p_reason: body.reason,
      p_note: body.note ?? null,
      p_idempotency_key: body.idempotency_key ?? null,
    });

    if (error) return jsonError(error, 'Không thể tạo phiếu xuất kho.', 400);
    return NextResponse.json({ voucher: data });
  } catch (err) {
    return jsonError(err, 'Không thể tạo phiếu xuất kho.', 400);
  }
}
