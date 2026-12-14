import { NextResponse } from 'next/server';
import {
  fetchVerifiedSessionUser,
  readVerifiedCookiePayload,
  unauthorizedResponse,
} from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

/**
 * Optimized Dashboard Micas fetch (DEF-002):
 * - Validates HMAC session cookie synchronously first (0ms).
 * - Runs live session_version verification + read-only `dashboard_micas` fetch in parallel (1 DB round-trip).
 * - Auto-checkout & 15-min warnings are handled by `pg_cron` (1 min), Dashboard background `POST /api/maintenance` (15s),
 *   and inside all session mutation RPCs, so `GET /api/micas` stays fast and side-effect-free.
 */
export async function GET() {
  const parsed = await readVerifiedCookiePayload();
  if (!parsed) return unauthorizedResponse();

  try {
    const supabase = getSupabaseAdmin();
    const [user, micasRes] = await Promise.all([
      fetchVerifiedSessionUser(parsed),
      supabase
        .from('dashboard_micas')
        .select('mica_id, mica_code, active_session, total_paid_vnd, latest_receipt')
        .order('mica_id', { ascending: true }),
    ]);

    if (!user) return unauthorizedResponse();
    if (micasRes.error) {
      return jsonError(micasRes.error, 'Không thể tải danh sách thẻ mica.', 500);
    }

    return NextResponse.json(
      { micas: micasRes.data ?? [] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách thẻ mica.', 500);
  }
}
