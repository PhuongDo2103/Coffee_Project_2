import { NextResponse } from 'next/server';
import { requireStaffAuthResponse } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authError = await requireStaffAuthResponse();
  if (authError) return authError;

  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ detail: null }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('get_session_detail', {
      p_session_id: id,
    });

    if (error) return jsonError(error, 'Không thể tải chi tiết lượt.', 500);

    return NextResponse.json(
      { detail: data ?? null },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải chi tiết lượt.', 500);
  }
}
