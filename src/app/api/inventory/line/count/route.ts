import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const countSchema = z.object({
  count_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày chốt không hợp lệ.')
    .optional(),
  items: z
    .array(
      z.object({
        ingredient_id: z.string().uuid('Nguyên liệu không hợp lệ.'),
        closing_stock: z.number().min(0, 'Số lượng còn lại không được âm.'),
      })
    )
    .min(1, 'Vui lòng nhập ít nhất 1 món để chốt cuối ngày.'),
  note: z.string().max(500).optional(),
});

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body = countSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('submit_line_daily_count', {
      p_actor_id: auth.user.id,
      p_count_date: body.count_date ?? null,
      p_items: body.items,
      p_note: body.note ?? null,
    });

    if (error) return jsonError(error, 'Không thể lưu chốt cuối ngày quầy line.', 400);
    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err, 'Không thể lưu chốt cuối ngày quầy line.', 400);
  }
}
