import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { startSessionSchema } from '@/lib/schemas';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const raw = await request.json();
    const input = startSessionSchema.parse(raw);

    const supabase = getSupabaseAdmin();
    const trimmedCustomerName = input.customer_name?.trim() || null;
    const rpcArgs: Record<string, unknown> = {
      p_mica_id: input.mica_id,
      p_package_code: input.package_code,
      p_payment_method: input.payment_method,
      p_idempotency_key: input.idempotency_key,
      p_actor_label: auth.user.full_name,
    };
    if (trimmedCustomerName) {
      rpcArgs.p_customer_name = trimmedCustomerName;
    }
    if (input.quantity > 1) {
      rpcArgs.p_quantity = input.quantity;
    }
    const { data, error } = await supabase.rpc('start_session', rpcArgs);

    if (error) return jsonError(error, 'Không thể mở thẻ.', 400);

    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err, 'Không thể mở thẻ.', 400);
  }
}
