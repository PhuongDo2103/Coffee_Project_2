import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function GET() {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('shop_qr_tokens')
      .select('token, generated_at, expires_at')
      .eq('is_active', true)
      .order('generated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) return jsonError(error, 'Không thể tải mã QR chấm công.', 500);

    // Auto-bootstrap an active token if none exists
    if (!data) {
      const { data: rotated, error: rotErr } = await supabase.rpc('rotate_shop_qr_token', {
        p_actor_id: auth.user.id,
      });
      if (rotErr) return jsonError(rotErr, 'Không thể khởi tạo mã QR chấm công.', 500);
      return NextResponse.json(
        { qr: rotated },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      { qr: data },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải mã QR chấm công.', 500);
  }
}

export async function POST() {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('rotate_shop_qr_token', {
      p_actor_id: auth.user.id,
    });
    if (error) return jsonError(error, 'Không thể tạo mã QR mới.', 400);
    return NextResponse.json({ qr: data });
  } catch (err) {
    return jsonError(err, 'Không thể tạo mã QR mới.', 400);
  }
}
