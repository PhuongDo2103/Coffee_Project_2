import { NextResponse } from 'next/server';
import { requireStaffAuthResponse } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

export async function POST() {
  const authError = await requireStaffAuthResponse();
  if (authError) return authError;

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('run_auto_maintenance_tick');
    if (error) return jsonError(error, 'Không thể cập nhật trạng thái thẻ.', 500);

    const payload = (data ?? {}) as {
      server_time?: string;
      auto_checked_out_micas?: string[];
      newly_warned_micas?: string[];
    };

    return NextResponse.json({
      serverTime: payload.server_time ?? new Date().toISOString(),
      autoCheckedOutMicas: payload.auto_checked_out_micas ?? [],
      newlyWarnedMicas: payload.newly_warned_micas ?? [],
    });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật trạng thái thẻ.', 500);
  }
}
