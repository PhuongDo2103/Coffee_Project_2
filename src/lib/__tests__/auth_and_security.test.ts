import { describe, expect, it } from 'vitest';
import { getNextHCMMidnightMs } from '@/lib/auth/sessionTime';
import {
  createAccountSessionToken,
  parseAndVerifySessionToken,
} from '@/lib/auth/serverAuth';
import nextConfig from '../../../next.config';

describe('Session Auth Token, 00:00 VN Expiry & Security Headers', () => {
  it('expires every session strictly at 00:00:00 Asia/Ho_Chi_Minh (+07:00)', () => {
    const loginMs = Date.parse('2026-12-14T10:30:00.000+07:00');
    const expMs = getNextHCMMidnightMs(loginMs);
    expect(expMs).toBe(Date.parse('2026-12-15T00:00:00.000+07:00'));

    const lateNightMs = Date.parse('2026-12-14T23:59:59.000+07:00');
    expect(getNextHCMMidnightMs(lateNightMs)).toBe(
      Date.parse('2026-12-15T00:00:00.000+07:00')
    );
  });

  it('signs and verifies HMAC session tokens and rejects tampered or expired tokens', () => {
    const prevSecret = process.env.AUTH_SESSION_SECRET;
    process.env.AUTH_SESSION_SECRET = 'test-secret-for-vitest-32-chars-minimum-xyz';

    try {
      const nowMs = Date.parse('2026-12-14T09:00:00.000+07:00');
      const { token, expiresAtMs } = createAccountSessionToken({
        userId: 'user-owner-1',
        role: 'owner',
        sessionVersion: 3,
        nowMs,
      });

      const valid = parseAndVerifySessionToken(token, nowMs + 60_000);
      expect(valid).toEqual({
        uid: 'user-owner-1',
        role: 'owner',
        sv: 3,
        exp: expiresAtMs,
      });

      // Expired right at 00:00 VN
      expect(parseAndVerifySessionToken(token, expiresAtMs)).toBeNull();

      // Tampered payload rejected
      const [, sig] = token.split('.');
      const spoofedPayload = Buffer.from(
        JSON.stringify({ uid: 'user-owner-1', role: 'owner', sv: 4, exp: expiresAtMs })
      ).toString('base64url');
      expect(parseAndVerifySessionToken(`${spoofedPayload}.${sig}`, nowMs + 1000)).toBeNull();
    } finally {
      if (prevSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = prevSecret;
    }
  });

  it('includes HTTP Security Headers while permitting camera=(self) for QR scanner (BUG-008)', async () => {
    const headerRules = await nextConfig.headers?.();
    expect(headerRules && headerRules.length).toBeGreaterThan(0);
    const allHeaders = headerRules![0].headers;
    const byKey = new Map(allHeaders.map((h) => [h.key, h.value]));

    expect(byKey.get('X-Frame-Options')).toBe('DENY');
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(byKey.get('Permissions-Policy')).toContain('camera=(self)');
  });
});
