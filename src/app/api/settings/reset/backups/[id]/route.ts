import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Mã bản sao lưu không hợp lệ.' }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('system_reset_backups')
      .select('id, backup_code, verified, status, checksum_sha256, payload, created_at')
      .eq('id', id)
      .maybeSingle();

    if (error) {
      return jsonError(error, 'Không thể tải bản sao lưu.', 500);
    }

    if (!data || !data.verified || data.status !== 'verified') {
      return NextResponse.json(
        { error: 'Không tìm thấy bản sao lưu hợp lệ.' },
        { status: 404 }
      );
    }

    const safeFileName = `CoffeeTime_Backup_${String(data.backup_code).replace(/[^A-Za-z0-9_-]/g, '')}.json`;
    const body = JSON.stringify(data.payload, null, 2);

    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeFileName}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return jsonError(err, 'Không thể tải bản sao lưu.', 500);
  }
}
