/**
 * Shared Login Rate Limiting policy constants, client IP extraction,
 * and Retry-After formatting for DEF-001.
 *
 * State persistence lives strictly in Supabase PostgreSQL (`public.login_rate_limits`
 * via atomic RPC `public.login_with_rate_limit`) — never in process RAM.
 */

export const MAX_CONSECUTIVE_LOGIN_FAILURES = 5;

/** Progressive lockout durations in seconds: 5m -> 15m -> 30m */
export const LOCKOUT_DURATIONS_SECONDS = [300, 900, 1800] as const;

export function getLockoutSecondsForLevel(level: number): number {
  if (level <= 1) return LOCKOUT_DURATIONS_SECONDS[0];
  if (level === 2) return LOCKOUT_DURATIONS_SECONDS[1];
  return LOCKOUT_DURATIONS_SECONDS[2];
}

/**
 * Extracts client IP reliably behind Vercel Edge / reverse proxies.
 * Prioritizes Vercel's trusted forwarding header before generic headers.
 */
export function extractClientIp(request: Request): string {
  const candidates = [
    request.headers.get('x-vercel-forwarded-for'),
    request.headers.get('x-real-ip'),
    request.headers.get('x-forwarded-for'),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const first = raw.split(',')[0]?.trim();
    if (first && first.length <= 64) {
      return first.toLowerCase();
    }
  }

  return 'unknown';
}

/**
 * Formats a clear Vietnamese wait message without revealing whether an account exists.
 */
export function formatLoginLockoutMessage(retryAfterSeconds: number): string {
  const secs = Math.max(1, Math.ceil(retryAfterSeconds));
  if (secs < 60) {
    return `Bạn đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${secs} giây.`;
  }
  const mins = Math.ceil(secs / 60);
  return `Bạn đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${mins} phút.`;
}
