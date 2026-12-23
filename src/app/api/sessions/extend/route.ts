import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { extendSessionSchema } from '@/lib/schemas';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const raw = await request.json();
    const input = extendSessionSchema.parse(raw);

    const supabase = getSupabaseAdmin();
    const rpcArgs: Record<string, unknown> = {
      p_session_id: input.session_id,
      p_package_code: input.package_code,
      p_payment_method: input.payment_method,
      p_idempotency_key: input.idempotency_key,
      p_actor_label: auth.user.full_name,
    };
    if (input.quantity > 1) {
      rpcArgs.p_quantity = input.quantity;
    }
    const { data, error } = await supabase.rpc('extend_session', rpcArgs);

    if (error) return jsonError(error, 'Không thể gia hạn thẻ.', 400);

    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err, 'Không thể gia hạn thẻ.', 400);
  }
}
