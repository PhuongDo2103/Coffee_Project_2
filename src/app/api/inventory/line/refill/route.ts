import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireWarehouseInOutError } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const refillSchema = z.object({
  items: z
    .array(
      z.object({
        ingredient_id: z.string().uuid('Nguyên liệu không hợp lệ.'),
        quantity: z.number().positive('Số lượng xuất ra quầy phải lớn hơn 0.'),
      })
    )
    .min(1, 'Vui lòng chọn ít nhất 1 món để xuất ra quầy line.'),
  note: z.string().max(500).optional(),
  idempotency_key: z.string().uuid().optional(),
});

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const roleErr = requireWarehouseInOutError(auth.user);
  if (roleErr) return roleErr;

  try {
    const body = refillSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('refill_line_from_warehouse', {
      p_actor_id: auth.user.id,
      p_items: body.items,
      p_note: body.note ?? null,
      p_idempotency_key: body.idempotency_key ?? null,
    });

    if (error) return jsonError(error, 'Không thể xuất hàng ra quầy line.', 400);
    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err, 'Không thể xuất hàng ra quầy line.', 400);
  }
}
