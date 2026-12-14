import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readVerifiedCookiePayload, requireOwner } from '@/lib/auth/serverAuth';
import { extractClientIp } from '@/lib/auth/loginRateLimit';
import {
  createResetChallengeToken,
  formatResetLockoutMessage,
} from '@/lib/auth/resetSecurity';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const verifyKeySchema = z.object({
  reset_key: z.string().min(1, 'Vui lòng nhập Reset Key.'),
});

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  const cookiePayload = await readVerifiedCookiePayload();
  if (!cookiePayload) {
    return NextResponse.json(
      { error: 'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.' },
      { status: 401 }
    );
  }

  try {
    const raw = await request.json();
    const parsed = verifyKeySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Vui lòng nhập Reset Key.' },
        { status: 400 }
      );
    }

    const clientIp = extractClientIp(request);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('verify_system_reset_key', {
      p_actor_id: auth.user.id,
      p_reset_key: parsed.data.reset_key,
      p_client_ip: clientIp,
    });

    if (error) {
      return jsonError(error, 'Không thể xác thực Reset Key.', 500);
    }

    const res = data as {
      ok?: boolean;
      status?: number;
      error?: string;
      retry_after_seconds?: number;
      locked_until?: string;
      remaining_attempts?: number;
    } | null;

    if (res?.status === 429) {
      const retryAfter = Math.max(1, Math.ceil(Number(res.retry_after_seconds ?? 900)));
      return NextResponse.json(
        {
          error: formatResetLockoutMessage(retryAfter),
          retryAfterSeconds: retryAfter,
          lockedUntil: res.locked_until ?? null,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(retryAfter),
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    if (!res?.ok) {
      return NextResponse.json(
        {
          error: res?.error ?? 'Reset Key không đúng.',
          remainingAttempts: res?.remaining_attempts,
        },
        { status: res?.status ?? 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const challenge = createResetChallengeToken({
      userId: auth.user.id,
      sessionVersion: cookiePayload.sv,
    });

    return NextResponse.json(
      {
        ok: true,
        challenge_token: challenge.token,
        expires_at_ms: challenge.expiresAtMs,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể xác thực Reset Key.', 500);
  }
}
