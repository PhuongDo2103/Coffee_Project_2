import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function GET() {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const supabase = getSupabaseAdmin();
    const [cfgRes, backupsRes, logsRes] = await Promise.all([
      supabase
        .from('system_reset_config')
        .select('reset_key_hash, configured_at, configured_by_name, last_reset_at, last_backup_id')
        .eq('id', 1)
        .maybeSingle(),
      supabase
        .from('system_reset_backups')
        .select(
          'id, backup_code, status, verified, checksum_sha256, total_rows, byte_size, table_counts, created_by_name, error_detail, created_at, verified_at'
        )
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('system_reset_audit_logs')
        .select('id, action, status, actor_name, backup_id, backup_code, detail, created_at')
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    if (cfgRes.error) {
      return jsonError(
        cfgRes.error,
        'Chưa chạy migration bảng cài đặt Reset trên Supabase.',
        500
      );
    }

    const cfg = cfgRes.data;
    return NextResponse.json(
      {
        configured: Boolean(cfg?.reset_key_hash),
        configured_at: cfg?.configured_at ?? null,
        configured_by_name: cfg?.configured_by_name ?? null,
        last_reset_at: cfg?.last_reset_at ?? null,
        last_backup_id: cfg?.last_backup_id ?? null,
        backups: backupsRes.data ?? [],
        audit_logs: logsRes.data ?? [],
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải trạng thái cài đặt Reset.', 500);
  }
}
