import crypto from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import {
  createResetChallengeToken,
  RESET_CONFIRMATION_PHRASE,
  verifyResetChallengeToken,
} from '@/lib/auth/resetSecurity';

// ---------------------------------------------------------------------------
// Isolated in-memory simulation of the Supabase Reset RPCs & tables
// (Zero connection to Staging or Production Supabase!)
// ---------------------------------------------------------------------------

type ActorRole = 'owner' | 'staff';

interface SimActor {
  id: string;
  username: string;
  full_name: string;
  role: ActorRole;
  account_status: 'active' | 'locked';
  session_version: number;
  loginPasswordHash: string;
}

interface SimState {
  currentAuth: { user: SimActor; sv: number } | null;
  nowMs: number;
  forceBackupFail: boolean;
  forceCorruptChecksum: boolean;
  executeRpcCallCount: number;
  resetConfig: {
    reset_key_hash: string | null;
    configured_at: string | null;
    configured_by_name: string | null;
    last_reset_at: string | null;
    last_backup_id: string | null;
  };
  rateBuckets: Map<string, { fails: number; level: number; lockedUntilMs: number | null }>;
  backups: Array<{
    id: string;
    backup_code: string;
    status: 'creating' | 'verified' | 'failed';
    verified: boolean;
    checksum_sha256: string;
    total_rows: number;
    byte_size: number;
    table_counts: Record<string, number>;
    payload: Record<string, unknown>;
    created_by_name: string;
    error_detail: string | null;
    created_at: string;
    verified_at: string | null;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    status: string;
    actor_id: string;
    actor_name: string;
    backup_id: string | null;
    backup_code: string | null;
    idempotency_key: string | null;
    detail: string;
    created_at: string;
  }>;
  // Operational data (should be wiped on Reset)
  operational: {
    sessions: number;
    transactions: number;
    receipts: number;
    ingredients: number;
    stock_in_vouchers: number;
    attendance_records: number;
    payroll_records: number;
    staff_accounts: number;
  };
  // System data (MUST be preserved after Reset)
  preserved: {
    ownerAccounts: SimActor[];
    micasCount: number;
    packagesCount: number;
    shopName: string;
    shopQrActive: boolean;
  };
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function makeFreshState(): SimState {
  const owner: SimActor = {
    id: '00000000-0000-4000-8000-000000000001',
    username: 'owner',
    full_name: 'Chủ quán',
    role: 'owner',
    account_status: 'active',
    session_version: 3,
    loginPasswordHash: sha256('OwnerLogin#2026'),
  };
  return {
    currentAuth: { user: owner, sv: owner.session_version },
    nowMs: Date.parse('2026-12-14T12:00:00.000Z'),
    forceBackupFail: false,
    forceCorruptChecksum: false,
    executeRpcCallCount: 0,
    resetConfig: {
      reset_key_hash: sha256('CafeResetKey#9988'),
      configured_at: '2026-12-14T11:00:00.000Z',
      configured_by_name: 'Chủ quán',
      last_reset_at: null,
      last_backup_id: null,
    },
    rateBuckets: new Map(),
    backups: [],
    auditLogs: [],
    operational: {
      sessions: 12,
      transactions: 18,
      receipts: 18,
      ingredients: 10,
      stock_in_vouchers: 5,
      attendance_records: 24,
      payroll_records: 3,
      staff_accounts: 4,
    },
    preserved: {
      ownerAccounts: [owner],
      micasCount: 20,
      packagesCount: 3,
      shopName: 'Cà Phê Học Bài',
      shopQrActive: true,
    },
  };
}

let sim: SimState = makeFreshState();

vi.mock('@/lib/auth/serverAuth', () => ({
  requireOwner: vi.fn(async () => {
    if (!sim.currentAuth) {
      return {
        error: NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401 }),
      };
    }
    if (sim.currentAuth.user.role !== 'owner') {
      return {
        error: NextResponse.json(
          { error: 'Chỉ Chủ quán mới có quyền thực hiện thao tác này.' },
          { status: 403 }
        ),
      };
    }
    return { user: sim.currentAuth.user };
  }),
  readVerifiedCookiePayload: vi.fn(async () => {
    if (!sim.currentAuth) return null;
    return {
      uid: sim.currentAuth.user.id,
      role: sim.currentAuth.user.role,
      sv: sim.currentAuth.sv,
      exp: sim.nowMs + 3600_000,
    };
  }),
}));

vi.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const filters: Array<{ col: string; val: unknown }> = [];
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters.push({ col, val });
          return chain;
        },
        order: () => chain,
        limit: () => {
          if (table === 'system_reset_backups') {
            return Promise.resolve({ data: sim.backups, error: null });
          }
          if (table === 'system_reset_audit_logs') {
            return Promise.resolve({ data: sim.auditLogs, error: null });
          }
          return Promise.resolve({ data: [], error: null });
        },
        maybeSingle: async () => {
          if (table === 'system_reset_config') {
            return { data: sim.resetConfig, error: null };
          }
          if (table === 'system_reset_audit_logs') {
            const match = sim.auditLogs.find((row) =>
              filters.every((f) => (row as Record<string, unknown>)[f.col] === f.val)
            );
            return { data: match ?? null, error: null };
          }
          if (table === 'system_reset_backups') {
            const match = sim.backups.find((row) =>
              filters.every((f) => (row as Record<string, unknown>)[f.col] === f.val)
            );
            return { data: match ?? null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      const nowIso = new Date(sim.nowMs).toISOString();
      const owner = sim.preserved.ownerAccounts[0];

      if (name === 'set_system_reset_key') {
        if (sha256(String(args.p_current_login_password ?? '')) !== owner.loginPasswordHash) {
          return {
            data: { ok: false, status: 401, error: 'Mật khẩu đăng nhập hiện tại không đúng.' },
            error: null,
          };
        }
        const newKey = String(args.p_new_reset_key ?? '');
        if (sha256(newKey) === owner.loginPasswordHash) {
          return {
            data: {
              ok: false,
              status: 400,
              error: 'Reset Key không được trùng với mật khẩu đăng nhập hiện tại.',
            },
            error: null,
          };
        }
        if (
          sim.resetConfig.reset_key_hash &&
          sha256(String(args.p_current_reset_key ?? '')) !== sim.resetConfig.reset_key_hash
        ) {
          return {
            data: { ok: false, status: 401, error: 'Reset Key hiện tại không đúng.' },
            error: null,
          };
        }
        sim.resetConfig.reset_key_hash = sha256(newKey);
        sim.resetConfig.configured_at = nowIso;
        sim.resetConfig.configured_by_name = owner.full_name;
        sim.auditLogs.unshift({
          id: crypto.randomUUID(),
          action: 'rotate_reset_key',
          status: 'success',
          actor_id: owner.id,
          actor_name: owner.full_name,
          backup_id: null,
          backup_code: null,
          idempotency_key: null,
          detail: 'Chủ quán đã đổi Reset Key bảo mật.',
          created_at: nowIso,
        });
        return {
          data: { ok: true, status: 200, configured_at: nowIso, configured_by_name: owner.full_name },
          error: null,
        };
      }

      if (name === 'verify_system_reset_key') {
        const acctKey = `reset_acct:${String(args.p_actor_id)}`;
        const ipKey = `reset_ip:${String(args.p_client_ip ?? 'unknown')}`;
        const getBucket = (k: string) => {
          const b = sim.rateBuckets.get(k) ?? { fails: 0, level: 0, lockedUntilMs: null };
          sim.rateBuckets.set(k, b);
          return b;
        };
        const acctB = getBucket(acctKey);
        const ipB = getBucket(ipKey);
        const activeLock = Math.max(acctB.lockedUntilMs ?? 0, ipB.lockedUntilMs ?? 0);
        if (activeLock > sim.nowMs) {
          const retry = Math.ceil((activeLock - sim.nowMs) / 1000);
          return {
            data: { ok: false, status: 429, retry_after_seconds: retry },
            error: null,
          };
        }
        const providedHash = sha256(String(args.p_reset_key ?? ''));
        if (sim.resetConfig.reset_key_hash && providedHash === sim.resetConfig.reset_key_hash) {
          acctB.fails = 0;
          acctB.level = 0;
          acctB.lockedUntilMs = null;
          ipB.fails = 0;
          ipB.level = 0;
          ipB.lockedUntilMs = null;
          return { data: { ok: true, status: 200 }, error: null };
        }
        const lockSecsFor = (lvl: number) => (lvl <= 1 ? 900 : lvl === 2 ? 1800 : 3600);
        let maxLock: number | null = null;
        for (const b of [acctB, ipB]) {
          b.fails += 1;
          if (b.fails >= 3) {
            b.fails = 0;
            b.level = Math.min(3, b.level + 1);
            b.lockedUntilMs = sim.nowMs + lockSecsFor(b.level) * 1000;
            maxLock = Math.max(maxLock ?? 0, b.lockedUntilMs);
          }
        }
        if (maxLock) {
          sim.auditLogs.unshift({
            id: crypto.randomUUID(),
            action: 'verify_key_locked',
            status: 'denied',
            actor_id: owner.id,
            actor_name: owner.full_name,
            backup_id: null,
            backup_code: null,
            idempotency_key: null,
            detail: 'Nhập sai Reset Key 3 lần liên tiếp — kích hoạt khóa tạm thời.',
            created_at: nowIso,
          });
          return {
            data: {
              ok: false,
              status: 429,
              retry_after_seconds: Math.ceil((maxLock - sim.nowMs) / 1000),
            },
            error: null,
          };
        }
        sim.auditLogs.unshift({
          id: crypto.randomUUID(),
          action: 'verify_key_failed',
          status: 'denied',
          actor_id: owner.id,
          actor_name: owner.full_name,
          backup_id: null,
          backup_code: null,
          idempotency_key: null,
          detail: 'Nhập sai Reset Key.',
          created_at: nowIso,
        });
        return {
          data: {
            ok: false,
            status: 401,
            remaining_attempts: Math.max(0, 3 - acctB.fails),
            error: 'Reset Key không đúng. Vui lòng kiểm tra lại.',
          },
          error: null,
        };
      }

      if (name === 'create_verified_system_backup') {
        if (sim.forceBackupFail) {
          return {
            data: {
              ok: false,
              status: 500,
              error: 'Tạo bản sao lưu thất bại. Hệ thống đã hủy thao tác Reset, dữ liệu của bạn vẫn an toàn.',
            },
            error: null,
          };
        }
        const backupId = crypto.randomUUID();
        const backupCode = `BKP-20261214-190000-${backupId.slice(0, 4).toUpperCase()}`;
        const payload = {
          backup_code: backupCode,
          tables: { ...sim.operational },
        };
        const rawText = JSON.stringify(payload);
        const checksum = sim.forceCorruptChecksum ? 'invalid-checksum' : sha256(rawText);
        const totalRows = Object.values(sim.operational).reduce((a, b) => a + b, 0);
        sim.backups.unshift({
          id: backupId,
          backup_code: backupCode,
          status: 'verified',
          verified: true,
          checksum_sha256: checksum,
          total_rows: totalRows,
          byte_size: Buffer.byteLength(rawText, 'utf8'),
          table_counts: { ...sim.operational },
          payload,
          created_by_name: owner.full_name,
          error_detail: null,
          created_at: nowIso,
          verified_at: nowIso,
        });
        return {
          data: {
            ok: true,
            status: 200,
            backup_id: backupId,
            backup_code: backupCode,
            checksum_sha256: checksum,
            total_rows: totalRows,
            byte_size: Buffer.byteLength(rawText, 'utf8'),
            table_counts: { ...sim.operational },
          },
          error: null,
        };
      }

      if (name === 'execute_verified_system_reset') {
        sim.executeRpcCallCount += 1;
        const backup = sim.backups.find((b) => b.id === args.p_backup_id && b.verified);
        if (!backup) {
          return {
            data: { ok: false, status: 400, error: 'Chưa có bản sao lưu hợp lệ.' },
            error: null,
          };
        }
        const deletedCounts = { ...sim.operational };
        // Wipe ONLY operational tables — keep preserved system & Owner data untouched
        sim.operational = {
          sessions: 0,
          transactions: 0,
          receipts: 0,
          ingredients: 0,
          stock_in_vouchers: 0,
          attendance_records: 0,
          payroll_records: 0,
          staff_accounts: 0,
        };
        sim.resetConfig.last_reset_at = nowIso;
        sim.resetConfig.last_backup_id = backup.id;
        sim.auditLogs.unshift({
          id: crypto.randomUUID(),
          action: 'reset_executed',
          status: 'success',
          actor_id: owner.id,
          actor_name: owner.full_name,
          backup_id: backup.id,
          backup_code: backup.backup_code,
          idempotency_key: String(args.p_idempotency_key),
          detail: `Reset dữ liệu hệ thống thành công sau khi sao lưu ${backup.backup_code}.`,
          created_at: nowIso,
        });
        return {
          data: {
            ok: true,
            status: 200,
            backup_id: backup.id,
            backup_code: backup.backup_code,
            executed_at: nowIso,
            deleted_counts: deletedCounts,
          },
          error: null,
        };
      }

      return { data: null, error: new Error(`Unknown RPC: ${name}`) };
    },
  }),
}));

import { GET as statusGET } from '@/app/api/settings/reset/status/route';
import { POST as setKeyPOST } from '@/app/api/settings/reset/key/route';
import { POST as verifyKeyPOST } from '@/app/api/settings/reset/verify-key/route';
import { POST as executePOST } from '@/app/api/settings/reset/execute/route';
import { GET as downloadBackupGET } from '@/app/api/settings/reset/backups/[id]/route';

function makeJsonReq(url: string, body: unknown, ip = '203.0.113.10'): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-vercel-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
}

describe('Safe Owner-Only System Reset (Security, RBAC, Backup, Rate Limit & Workflow)', () => {
  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET = 'unit-test-reset-secret-key-32-chars-minimum!';
    sim = makeFreshState();
  });

  it('1. Blocks Staff (403) and Unauthenticated (401) across ALL Reset endpoints', async () => {
    const staffActor: SimActor = {
      id: '00000000-0000-4000-8000-000000000002',
      username: 'nhanvien1',
      full_name: 'Nhân viên 1',
      role: 'staff',
      account_status: 'active',
      session_version: 1,
      loginPasswordHash: sha256('StaffPass#1'),
    };

    // Staff receives 403 on every single endpoint
    sim.currentAuth = { user: staffActor, sv: 1 };
    expect((await statusGET()).status).toBe(403);
    expect(
      (
        await setKeyPOST(
          makeJsonReq('http://localhost/api/settings/reset/key', {
            current_login_password: 'x',
            new_reset_key: 'NewKey123456',
            confirm_reset_key: 'NewKey123456',
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await verifyKeyPOST(
          makeJsonReq('http://localhost/api/settings/reset/verify-key', {
            reset_key: 'CafeResetKey#9988',
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await executePOST(
          makeJsonReq('http://localhost/api/settings/reset/execute', {
            acknowledged_warning: true,
            challenge_token: 'dummy.token.value.placeholder',
            reset_key: 'CafeResetKey#9988',
            confirmation_phrase: RESET_CONFIRMATION_PHRASE,
            idempotency_key: crypto.randomUUID(),
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await downloadBackupGET(new Request('http://localhost/api/settings/reset/backups/x'), {
          params: Promise.resolve({ id: crypto.randomUUID() }),
        })
      ).status
    ).toBe(403);

    // Unauthenticated receives 401
    sim.currentAuth = null;
    expect((await statusGET()).status).toBe(401);
    expect(sim.executeRpcCallCount).toBe(0);
  });

  it('2. Rejects Reset Key matching login password and never exposes hash in /status', async () => {
    const sameRes = await setKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/key', {
        current_login_password: 'OwnerLogin#2026',
        current_reset_key: 'CafeResetKey#9988',
        new_reset_key: 'OwnerLogin#2026',
        confirm_reset_key: 'OwnerLogin#2026',
      })
    );
    expect(sameRes.status).toBe(400);

    const statusRes = await statusGET();
    expect(statusRes.status).toBe(200);
    const body = await statusRes.json();
    expect(body.configured).toBe(true);
    expect(body.reset_key_hash).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(sim.resetConfig.reset_key_hash!);
  });

  it('3. Enforces anti-bruteforce rate limit on wrong Reset Key (3 fails -> 15m -> 30m -> 60m) and never logs key', async () => {
    const wrongAttempt = 'WrongSecretGuess999';
    const r1 = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', { reset_key: wrongAttempt })
    );
    expect(r1.status).toBe(401);
    expect((await r1.json()).remainingAttempts).toBe(2);

    const r2 = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', { reset_key: wrongAttempt })
    );
    expect(r2.status).toBe(401);
    expect((await r2.json()).remainingAttempts).toBe(1);

    // 3rd wrong attempt triggers 15-minute (900s) lockout
    const r3 = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', { reset_key: wrongAttempt })
    );
    expect(r3.status).toBe(429);
    expect(r3.headers.get('Retry-After')).toBe('900');

    // Audit log must NEVER contain the attempted Reset Key
    expect(JSON.stringify(sim.auditLogs)).not.toContain(wrongAttempt);

    // Advance 16 minutes -> 3 more fails -> escalates to 30 minutes (1800s)
    sim.nowMs += 16 * 60 * 1000;
    await verifyKeyPOST(makeJsonReq('http://localhost/api/settings/reset/verify-key', { reset_key: 'bad1' }));
    await verifyKeyPOST(makeJsonReq('http://localhost/api/settings/reset/verify-key', { reset_key: 'bad2' }));
    const r6 = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', { reset_key: 'bad3' })
    );
    expect(r6.status).toBe(429);
    expect(r6.headers.get('Retry-After')).toBe('1800');
  });

  it('4. Prevents bypassing confirmation steps or using wrong confirmation phrase', async () => {
    // Obtain valid Step 2 challenge token
    const verifyRes = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', {
        reset_key: 'CafeResetKey#9988',
      })
    );
    expect(verifyRes.status).toBe(200);
    const { challenge_token } = (await verifyRes.json()) as { challenge_token: string };

    // A) Bypassing Step 1 (acknowledged_warning = false)
    const noAck = await executePOST(
      makeJsonReq('http://localhost/api/settings/reset/execute', {
        acknowledged_warning: false,
        challenge_token,
        reset_key: 'CafeResetKey#9988',
        confirmation_phrase: RESET_CONFIRMATION_PHRASE,
        idempotency_key: crypto.randomUUID(),
      })
    );
    expect(noAck.status).toBe(400);

    // B) Forged Step 2 challenge token
    const forged = await executePOST(
      makeJsonReq('http://localhost/api/settings/reset/execute', {
        acknowledged_warning: true,
        challenge_token: `${challenge_token.split('.')[0]}.forged_signature_value`,
        reset_key: 'CafeResetKey#9988',
        confirmation_phrase: RESET_CONFIRMATION_PHRASE,
        idempotency_key: crypto.randomUUID(),
      })
    );
    expect(forged.status).toBe(403);

    // C) Wrong confirmation phrase (lowercase / partial / whitespace)
    for (const badPhrase of ['reset coffeetime', 'RESET', 'RESET COFFEETIME ']) {
      const bad = await executePOST(
        makeJsonReq('http://localhost/api/settings/reset/execute', {
          acknowledged_warning: true,
          challenge_token,
          reset_key: 'CafeResetKey#9988',
          confirmation_phrase: badPhrase,
          idempotency_key: crypto.randomUUID(),
        })
      );
      expect(bad.status).toBe(400);
    }

    // D) Expired challenge token rejected by verifier
    const expired = createResetChallengeToken({
      userId: sim.currentAuth!.user.id,
      sessionVersion: sim.currentAuth!.sv,
      nowMs: sim.nowMs - 10 * 60 * 1000,
    });
    expect(
      verifyResetChallengeToken(expired.token, {
        userId: sim.currentAuth!.user.id,
        sessionVersion: sim.currentAuth!.sv,
        nowMs: sim.nowMs,
      }).valid
    ).toBe(false);

    // Zero data deleted
    expect(sim.executeRpcCallCount).toBe(0);
    expect(sim.operational.sessions).toBe(12);
  });

  it('5. Aborts Reset completely when Backup fails or fails SHA-256 verification', async () => {
    const verifyRes = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', {
        reset_key: 'CafeResetKey#9988',
      })
    );
    const { challenge_token } = (await verifyRes.json()) as { challenge_token: string };

    // Case A: Backup RPC reports failure
    sim.forceBackupFail = true;
    const failRes = await executePOST(
      makeJsonReq('http://localhost/api/settings/reset/execute', {
        acknowledged_warning: true,
        challenge_token,
        reset_key: 'CafeResetKey#9988',
        confirmation_phrase: RESET_CONFIRMATION_PHRASE,
        idempotency_key: crypto.randomUUID(),
      })
    );
    expect(failRes.status).toBe(500);
    expect(sim.executeRpcCallCount).toBe(0);
    expect(sim.operational.sessions).toBe(12);
    expect(sim.operational.ingredients).toBe(10);

    // Case B: Backup returns invalid/unverified SHA-256 checksum
    sim.forceBackupFail = false;
    sim.forceCorruptChecksum = true;
    const badChkRes = await executePOST(
      makeJsonReq('http://localhost/api/settings/reset/execute', {
        acknowledged_warning: true,
        challenge_token,
        reset_key: 'CafeResetKey#9988',
        confirmation_phrase: RESET_CONFIRMATION_PHRASE,
        idempotency_key: crypto.randomUUID(),
      })
    );
    expect(badChkRes.status).toBe(500);
    expect(sim.executeRpcCallCount).toBe(0);
    expect(sim.operational.transactions).toBe(18);
  });

  it('6. Executes safe Reset with verified Backup, preserves system/Owner data, and blocks duplicate requests (409)', async () => {
    const verifyRes = await verifyKeyPOST(
      makeJsonReq('http://localhost/api/settings/reset/verify-key', {
        reset_key: 'CafeResetKey#9988',
      })
    );
    expect(verifyRes.status).toBe(200);
    const { challenge_token } = (await verifyRes.json()) as { challenge_token: string };

    const idemKey = crypto.randomUUID();
    const execRes = await executePOST(
      makeJsonReq('http://localhost/api/settings/reset/execute', {
        acknowledged_warning: true,
        challenge_token,
        reset_key: 'CafeResetKey#9988',
        confirmation_phrase: RESET_CONFIRMATION_PHRASE,
        idempotency_key: idemKey,
      })
    );
    expect(execRes.status).toBe(200);
    const execBody = await execRes.json();
    expect(execBody.ok).toBe(true);
    expect(execBody.backup_code).toMatch(/^BKP-/);
    expect(execBody.backup_checksum_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(execBody.backup_total_rows).toBe(12 + 18 + 18 + 10 + 5 + 24 + 3 + 4);

    // Operational data wiped cleanly
    expect(sim.operational).toEqual({
      sessions: 0,
      transactions: 0,
      receipts: 0,
      ingredients: 0,
      stock_in_vouchers: 0,
      attendance_records: 0,
      payroll_records: 0,
      staff_accounts: 0,
    });

    // Preserved system data & Owner account remain 100% intact
    expect(sim.preserved.ownerAccounts).toHaveLength(1);
    expect(sim.preserved.ownerAccounts[0].role).toBe('owner');
    expect(sim.preserved.micasCount).toBe(20);
    expect(sim.preserved.packagesCount).toBe(3);
    expect(sim.preserved.shopName).toBe('Cà Phê Học Bài');
    expect(sim.preserved.shopQrActive).toBe(true);

    // Backup is downloadable by Owner
    const dlRes = await downloadBackupGET(
      new Request(`http://localhost/api/settings/reset/backups/${execBody.backup_id}`),
      { params: Promise.resolve({ id: execBody.backup_id }) }
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('Content-Disposition')).toContain(execBody.backup_code);

    // Audit log recorded actor + backup_id + zero secrets
    const execLog = sim.auditLogs.find((l) => l.action === 'reset_executed');
    expect(execLog).toBeDefined();
    expect(execLog?.backup_id).toBe(execBody.backup_id);
    expect(execLog?.actor_name).toBe('Chủ quán');
    expect(JSON.stringify(sim.auditLogs)).not.toContain('CafeResetKey#9988');
    expect(JSON.stringify(sim.auditLogs)).not.toContain('OwnerLogin#2026');

    // Duplicate Reset request with the same idempotency_key is blocked (409)
    const dupRes = await executePOST(
      makeJsonReq('http://localhost/api/settings/reset/execute', {
        acknowledged_warning: true,
        challenge_token,
        reset_key: 'CafeResetKey#9988',
        confirmation_phrase: RESET_CONFIRMATION_PHRASE,
        idempotency_key: idemKey,
      })
    );
    expect(dupRes.status).toBe(409);
    expect(sim.executeRpcCallCount).toBe(1);
    expect(sim.backups).toHaveLength(1);
  });

  it('SQL migration matches real login_rate_limits.consecutive_failures column and scopes append-only trigger bypass to verified reset transaction', () => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    for (const rel of [
      'supabase/migrations/202612140004_safe_system_reset.sql',
      'supabase/full_setup.sql',
    ]) {
      const sql = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(sql).not.toContain('failed_attempts');
      expect(sql).toContain('consecutive_failures');
      expect(sql).toContain("set_config('cphb.allow_verified_reset', 'on', true)");
      expect(sql).toContain("current_setting('cphb.allow_verified_reset', true) = 'on'");
      // Supabase pg-safeupdate requires every DELETE to include a WHERE clause
      expect(sql).not.toMatch(/DELETE FROM public\.[a-z_]+;/i);
    }
  });
});
