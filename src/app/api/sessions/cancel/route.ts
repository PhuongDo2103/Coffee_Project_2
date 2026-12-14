import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { cancelSessionSchema } from '@/lib/schemas';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const raw = await request.json();
    const input = cancelSessionSchema.parse(raw);

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('cancel_session', {
      p_session_id: input.session_id,
      p_reason_code: input.reason_code,
      p_custom_reason: input.custom_reason ?? null,
      p_has_refund: input.has_refund,
      p_refund_amount_vnd: input.has_refund ? (input.refund_amount_vnd ?? 0) : 0,
      p_refund_note: input.refund_note ?? null,
      p_actor_label: auth.user.full_name,
    });

    if (error) return jsonError(error, 'Không thể hủy lượt này.', 400);

    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err, 'Không thể hủy lượt này.', 400);
  }
}
