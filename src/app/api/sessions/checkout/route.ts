import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { checkoutSessionSchema } from '@/lib/schemas';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const raw = await request.json();
    const input = checkoutSessionSchema.parse(raw);

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('checkout_session', {
      p_session_id: input.session_id,
      p_actor_label: auth.user.full_name,
    });

    if (error) return jsonError(error, 'Không thể thanh toán lượt này.', 400);

    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err, 'Không thể thanh toán lượt này.', 400);
  }
}
