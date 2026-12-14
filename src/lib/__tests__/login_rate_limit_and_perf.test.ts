import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  extractClientIp,
  formatLoginLockoutMessage,
  getLockoutSecondsForLevel,
  LOCKOUT_DURATIONS_SECONDS,
  MAX_CONSECUTIVE_LOGIN_FAILURES,
} from '@/lib/auth/loginRateLimit';

/**
 * Exact in-process behavioral mirror of `public.login_with_rate_limit`
 * (Postgres atomic FOR UPDATE row locking on `acct:<username>` + `ip:<ip>`).
 * Verifies every branch of the SQL state machine & exercises the real
 * Next.js `POST /api/auth/login` route handler end-to-end.
 */
interface Bucket {
  consecutive_failures: number;
  lockout_level: number;
  locked_until_ms: number | null;
}

class SimulatedPostgresLoginRpc {
  public buckets = new Map<string, Bucket>();
  public accounts = new Map<
    string,
    { id: string; username: string; password: string; role: 'owner' | 'staff'; account_status: 'active' | 'locked'; session_version: number }
  >();
  private lockTail: Promise<void> = Promise.resolve();

  constructor() {
    this.accounts.set('owner', {
      id: '00000000-0000-4000-8000-000000000001',
      username: 'owner',
      password: 'owner123',
      role: 'owner',
      account_status: 'active',
      session_version: 1,
    });
    this.accounts.set('staff1', {
      id: '00000000-0000-4000-8000-000000000002',
      username: 'staff1',
      password: 'staff123',
      role: 'staff',
      account_status: 'active',
      session_version: 1,
    });
  }

  private getBucket(key: string): Bucket {
    let b = this.buckets.get(key);
    if (!b) {
      b = { consecutive_failures: 0, lockout_level: 0, locked_until_ms: null };
      this.buckets.set(key, b);
    }
    return b;
  }

  async invoke(params: {
    p_username: string;
    p_password: string;
    p_client_ip: string;
    nowMs: number;
  }) {
    // Emulate Postgres SELECT ... FOR UPDATE strict serialization under concurrent calls
    let release!: () => void;
    const prev = this.lockTail;
    this.lockTail = new Promise<void>((r) => {
      release = r;
    });
    await prev;

    try {
      const now = params.nowMs;
      const username = params.p_username.trim().toLowerCase();
      const ip = (params.p_client_ip || 'unknown').trim().toLowerCase().slice(0, 64);
      const acct = this.getBucket(`acct:${username}`);
      const ipB = this.getBucket(`ip:${ip}`);

      // Check existing lockout
      let maxLocked: number | null = null;
      if (acct.locked_until_ms !== null && acct.locked_until_ms > now) {
        maxLocked = acct.locked_until_ms;
      }
      if (ipB.locked_until_ms !== null && ipB.locked_until_ms > now) {
        if (maxLocked === null || ipB.locked_until_ms > maxLocked) {
          maxLocked = ipB.locked_until_ms;
        }
      }
      if (maxLocked !== null) {
        const retryAfter = Math.max(1, Math.ceil((maxLocked - now) / 1000));
        return {
          ok: false,
          status: 429,
          retry_after_seconds: retryAfter,
          locked_until: new Date(maxLocked).toISOString(),
          error: 'Đăng nhập tạm thời bị khóa do nhập sai nhiều lần. Vui lòng thử lại sau.',
        };
      }

      // Reset stale > 24h lockouts
      for (const b of [acct, ipB]) {
        if (b.locked_until_ms !== null && b.locked_until_ms <= now - 24 * 3600 * 1000) {
          b.lockout_level = 0;
          b.consecutive_failures = 0;
          b.locked_until_ms = null;
        }
      }

      const acc = this.accounts.get(username);
      const pwOk = Boolean(acc && acc.password === params.p_password);

      if (pwOk && acc) {
        if (acc.account_status !== 'active') {
          return {
            ok: false,
            status: 401,
            error: 'Tài khoản này đã bị khóa. Vui lòng liên hệ Chủ quán.',
          };
        }
        acct.consecutive_failures = 0;
        acct.lockout_level = 0;
        acct.locked_until_ms = null;
        ipB.consecutive_failures = 0;
        ipB.lockout_level = 0;
        ipB.locked_until_ms = null;

        return {
          ok: true,
          status: 200,
          session_version: acc.session_version,
          user: {
            id: acc.id,
            employee_code: acc.role === 'owner' ? 'OWN-001' : 'NV-001',
            username: acc.username,
            full_name: acc.role === 'owner' ? 'Chủ quán' : 'Nhân viên 1',
            phone: '',
            role: acc.role,
            start_date: '2026-01-01',
            hourly_rate_vnd: 25000,
            employment_status: 'active',
            account_status: acc.account_status,
            created_at: new Date(now).toISOString(),
            updated_at: new Date(now).toISOString(),
          },
        };
      }

      // Failure path (identical for wrong password AND nonexistent username)
      let triggeredUntil: number | null = null;
      for (const b of [acct, ipB]) {
        b.consecutive_failures += 1;
        if (b.consecutive_failures >= MAX_CONSECUTIVE_LOGIN_FAILURES) {
          b.lockout_level = Math.min(b.lockout_level + 1, 3);
          const secs = getLockoutSecondsForLevel(b.lockout_level);
          b.consecutive_failures = 0;
          b.locked_until_ms = now + secs * 1000;
          if (triggeredUntil === null || b.locked_until_ms > triggeredUntil) {
            triggeredUntil = b.locked_until_ms;
          }
        }
      }

      if (triggeredUntil !== null) {
        const retryAfter = Math.max(1, Math.ceil((triggeredUntil - now) / 1000));
        return {
          ok: false,
          status: 429,
          retry_after_seconds: retryAfter,
          locked_until: new Date(triggeredUntil).toISOString(),
          error: 'Đăng nhập tạm thời bị khóa do nhập sai nhiều lần. Vui lòng thử lại sau.',
        };
      }

      return {
        ok: false,
        status: 401,
        error: 'Tên đăng nhập hoặc mật khẩu không đúng.',
      };
    } finally {
      release();
    }
  }
}

let simDb = new SimulatedPostgresLoginRpc();
let mockNowMs = Date.parse('2026-12-14T10:00:00.000+07:00');

vi.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    rpc: async (fnName: string, args: Record<string, string>) => {
      if (fnName !== 'login_with_rate_limit') {
        return { data: null, error: { message: 'Unexpected RPC: ' + fnName } };
      }
      const data = await simDb.invoke({
        p_username: args.p_username,
        p_password: args.p_password,
        p_client_ip: args.p_client_ip,
        nowMs: mockNowMs,
      });
      return { data, error: null };
    },
  }),
}));

import { POST as loginPost } from '@/app/api/auth/login/route';

function makeLoginReq(username: string, password: string, ip = '203.0.113.10') {
  return new Request('http://localhost:3000/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-vercel-forwarded-for': ip,
    },
    body: JSON.stringify({ username, password }),
  });
}

describe('DEF-001: Distributed Login Rate Limiting Policy & Route Handler', () => {
  beforeEach(() => {
    simDb = new SimulatedPostgresLoginRpc();
    mockNowMs = Date.parse('2026-12-14T10:00:00.000+07:00');
    process.env.AUTH_SESSION_SECRET = 'vitest-login-rate-limit-secret-min-32-chars';
  });

  it('extracts client IP safely prioritizing Vercel proxy headers', () => {
    const r1 = new Request('http://localhost/api/auth/login', {
      headers: {
        'x-vercel-forwarded-for': '198.51.100.7, 10.0.0.1',
        'x-forwarded-for': '1.2.3.4',
      },
    });
    expect(extractClientIp(r1)).toBe('198.51.100.7');
    expect(extractClientIp(new Request('http://localhost/api/auth/login'))).toBe('unknown');
    expect(LOCKOUT_DURATIONS_SECONDS).toEqual([300, 900, 1800]);
    expect(formatLoginLockoutMessage(300)).toContain('5 phút');
    expect(formatLoginLockoutMessage(45)).toContain('45 giây');
  });

  it('allows 1-4 wrong passwords, locks 5m on 5th, escalates to 15m then 30m after expiry', async () => {
    // Failures 1..4 -> 401
    for (let i = 1; i <= 4; i++) {
      const res = await loginPost(makeLoginReq('staff1', `wrong-${i}`, '10.0.0.1'));
      expect(res.status).toBe(401);
    }

    // Failure 5 -> 429 + Retry-After: 300 (5 minutes)
    const fifth = await loginPost(makeLoginReq('staff1', 'wrong-5', '10.0.0.1'));
    expect(fifth.status).toBe(429);
    expect(fifth.headers.get('Retry-After')).toBe('300');

    // During 5m lock, even valid password is rejected with 429 and decreasing Retry-After
    mockNowMs += 60 * 1000; // +1 min -> 240s left
    const duringLock = await loginPost(makeLoginReq('staff1', 'staff123', '10.0.0.1'));
    expect(duringLock.status).toBe(429);
    expect(duringLock.headers.get('Retry-After')).toBe('240');

    // Account in DB must NEVER be permanently locked
    expect(simDb.accounts.get('staff1')?.account_status).toBe('active');

    // After 5m expires, next 4 failures -> 401, 5th -> 15m lock (900s)
    mockNowMs += 241 * 1000;
    for (let i = 1; i <= 4; i++) {
      const res = await loginPost(makeLoginReq('staff1', `wrong2-${i}`, '10.0.0.1'));
      expect(res.status).toBe(401);
    }
    const lock15 = await loginPost(makeLoginReq('staff1', 'wrong2-5', '10.0.0.1'));
    expect(lock15.status).toBe(429);
    expect(lock15.headers.get('Retry-After')).toBe('900');

    // After 15m expires, next 5 failures -> 30m lock (1800s)
    mockNowMs += 901 * 1000;
    for (let i = 1; i <= 4; i++) {
      expect((await loginPost(makeLoginReq('staff1', `wrong3-${i}`, '10.0.0.1'))).status).toBe(401);
    }
    const lock30 = await loginPost(makeLoginReq('staff1', 'wrong3-5', '10.0.0.1'));
    expect(lock30.status).toBe(429);
    expect(lock30.headers.get('Retry-After')).toBe('1800');

    // Subsequent violation stays capped at 30m (1800s)
    mockNowMs += 1801 * 1000;
    for (let i = 1; i <= 4; i++) {
      expect((await loginPost(makeLoginReq('staff1', `wrong4-${i}`, '10.0.0.1'))).status).toBe(401);
    }
    const lock30Again = await loginPost(makeLoginReq('staff1', 'wrong4-5', '10.0.0.1'));
    expect(lock30Again.status).toBe(429);
    expect(lock30Again.headers.get('Retry-After')).toBe('1800');
  });

  it('resets failure & escalation counters completely upon valid login', async () => {
    for (let i = 1; i <= 4; i++) {
      expect((await loginPost(makeLoginReq('owner', 'wrong', '10.0.0.2'))).status).toBe(401);
    }
    const lock5 = await loginPost(makeLoginReq('owner', 'wrong', '10.0.0.2'));
    expect(lock5.status).toBe(429);

    // Wait for 5m lock to expire, then login validly -> resets lockout_level to 0
    mockNowMs += 301 * 1000;
    const okLogin = await loginPost(makeLoginReq('owner', 'owner123', '10.0.0.2'));
    expect(okLogin.status).toBe(200);

    // Next 5 wrong attempts must only trigger 5m (300s), NOT 15m!
    for (let i = 1; i <= 4; i++) {
      expect((await loginPost(makeLoginReq('owner', 'wrong', '10.0.0.2'))).status).toBe(401);
    }
    const freshLock5 = await loginPost(makeLoginReq('owner', 'wrong', '10.0.0.2'));
    expect(freshLock5.status).toBe(429);
    expect(freshLock5.headers.get('Retry-After')).toBe('300');
  });

  it('prevents concurrent burst from bypassing the 5-attempt limit', async () => {
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        loginPost(makeLoginReq('staff1', `burst-${i}`, '10.0.0.3'))
      )
    );
    const statuses = burst.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(4);
    expect(statuses.filter((s) => s === 429)).toHaveLength(6);
  });

  it('blocks multi-IP distributed brute force on same account AND single-IP username rotation', async () => {
    // 1. Multi-IP attack against 'owner' (5 different IPs)
    for (let i = 1; i <= 4; i++) {
      const res = await loginPost(makeLoginReq('owner', 'guess', `198.51.100.${i}`));
      expect(res.status).toBe(401);
    }
    const fifthDiffIp = await loginPost(makeLoginReq('owner', 'guess', '198.51.100.5'));
    expect(fifthDiffIp.status).toBe(429);
    expect(fifthDiffIp.headers.get('Retry-After')).toBe('300');

    // Legitimate Staff on a clean IP is COMPLETELY unaffected!
    const cleanStaff = await loginPost(makeLoginReq('staff1', 'staff123', '192.0.2.99'));
    expect(cleanStaff.status).toBe(200);

    // 2. Single-IP username rotation (1 IP tries 5 different usernames)
    for (let i = 1; i <= 4; i++) {
      const res = await loginPost(makeLoginReq(`random_u_${i}`, 'guess', '198.51.100.77'));
      expect(res.status).toBe(401);
    }
    const fifthDiffUser = await loginPost(makeLoginReq('random_u_5', 'guess', '198.51.100.77'));
    expect(fifthDiffUser.status).toBe(429);
    expect(fifthDiffUser.headers.get('Retry-After')).toBe('300');
  });

  it('does not leak username existence in 401 or 429 responses', async () => {
    const realWrong = await loginPost(makeLoginReq('owner', 'wrong', '10.1.1.1'));
    const ghostWrong = await loginPost(makeLoginReq('ghost_user_xyz', 'wrong', '10.1.1.2'));

    expect(realWrong.status).toBe(401);
    expect(ghostWrong.status).toBe(401);
    expect((await realWrong.json()).error).toBe((await ghostWrong.json()).error);
  });
});

describe('DEF-002: Vercel Region & Optimized API Architecture Verification', () => {
  it('configures Vercel Function Region to Singapore (sin1) matching Supabase ap-southeast-1', () => {
    const vercelCfg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    );
    expect(vercelCfg.regions).toEqual(['sin1']);
  });

  it('removes redundant run_auto_maintenance_tick() from GET /api/micas while keeping pg_cron & /api/maintenance intact', () => {
    const micasRoute = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/api/micas/route.ts'),
      'utf8'
    );
    const maintRoute = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/api/maintenance/route.ts'),
      'utf8'
    );
    expect(micasRoute).not.toContain('run_auto_maintenance_tick');
    expect(micasRoute).toContain('Promise.all');
    expect(maintRoute).toContain('run_auto_maintenance_tick');
  });

  it('includes migration 0005 atomic rate-limit table and RPC inside full_setup.sql', () => {
    const fullSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/full_setup.sql'),
      'utf8'
    );
    expect(fullSql).toContain('CREATE TABLE IF NOT EXISTS public.login_rate_limits');
    expect(fullSql).toContain('CREATE OR REPLACE FUNCTION public.login_with_rate_limit');
    expect(fullSql).toContain('FOR UPDATE');
  });
});
