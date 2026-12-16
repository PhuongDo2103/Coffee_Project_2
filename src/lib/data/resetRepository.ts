import { notifyAuthExpired } from '@/lib/data/operationsRepository';
import {
  AppHttpError,
  fetchWithTimeout,
  getHttpErrorMessage,
  parseRetryAfterHeader,
} from '@/lib/net/fetchClient';

export interface SystemResetBackupMeta {
  id: string;
  backup_code: string;
  status: 'creating' | 'verified' | 'failed';
  verified: boolean;
  checksum_sha256: string;
  total_rows: number;
  byte_size: number;
  table_counts: Record<string, number>;
  created_by_name: string;
  error_detail: string | null;
  created_at: string;
  verified_at: string | null;
}

export interface SystemResetAuditLog {
  id: string;
  action:
    | 'configure_reset_key'
    | 'rotate_reset_key'
    | 'verify_key_failed'
    | 'verify_key_locked'
    | 'verify_key_success'
    | 'backup_created'
    | 'backup_failed'
    | 'reset_duplicate_blocked'
    | 'reset_executed'
    | 'reset_failed';
  status: 'success' | 'denied' | 'failed';
  actor_name: string;
  backup_id: string | null;
  backup_code: string | null;
  detail: string;
  created_at: string;
}

export interface SystemResetStatus {
  configured: boolean;
  configured_at: string | null;
  configured_by_name: string | null;
  last_reset_at: string | null;
  last_backup_id: string | null;
  backups: SystemResetBackupMeta[];
  audit_logs: SystemResetAuditLog[];
}

export interface VerifyResetKeyResult {
  ok: true;
  challenge_token: string;
  expires_at_ms: number;
}

export interface ExecuteResetResult {
  ok: true;
  backup_id: string;
  backup_code: string;
  backup_checksum_sha256: string;
  backup_total_rows: number;
  executed_at: string;
  deleted_counts: Record<string, number>;
}

async function resetFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithTimeout(
    url,
    {
      ...init,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    },
    30_000 // Backup + reset can take slightly longer on large datasets
  );

  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    remainingAttempts?: number;
    retryAfterSeconds?: number;
  };

  if (
    res.status === 401 &&
    (url.endsWith('/status') ||
      (body.error && body.error.includes('Phiên đăng nhập')) ||
      (body.error && body.error.includes('Thời gian đăng nhập')))
  ) {
    notifyAuthExpired();
  }

  if (!res.ok) {
    const retryAfter = body.retryAfterSeconds ?? parseRetryAfterHeader(res);
    const baseMsg = getHttpErrorMessage(res.status, body.error, retryAfter);
    const suffix =
      res.status === 401 && typeof body.remainingAttempts === 'number'
        ? ` (Còn ${body.remainingAttempts} lần thử)`
        : '';
    throw new AppHttpError(`${baseMsg}${suffix}`, {
      status: res.status,
      retryAfterSeconds: retryAfter,
    });
  }

  return body;
}

export const resetRepository = {
  async getStatus(): Promise<SystemResetStatus> {
    return resetFetch<SystemResetStatus>('/api/settings/reset/status');
  },

  async setResetKey(input: {
    current_login_password: string;
    new_reset_key: string;
    confirm_reset_key: string;
    current_reset_key?: string;
  }): Promise<{ ok: true; configured_at: string | null; configured_by_name: string }> {
    return resetFetch('/api/settings/reset/key', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async verifyResetKey(resetKey: string): Promise<VerifyResetKeyResult> {
    return resetFetch<VerifyResetKeyResult>('/api/settings/reset/verify-key', {
      method: 'POST',
      body: JSON.stringify({ reset_key: resetKey }),
    });
  },

  async executeReset(input: {
    acknowledged_warning: true;
    challenge_token: string;
    reset_key: string;
    confirmation_phrase: string;
    idempotency_key: string;
  }): Promise<ExecuteResetResult> {
    return resetFetch<ExecuteResetResult>('/api/settings/reset/execute', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getBackupDownloadUrl(backupId: string): string {
    return `/api/settings/reset/backups/${encodeURIComponent(backupId)}`;
  },

  async getMicaCount(): Promise<{
    active_count: number;
    min_count: number;
    max_count: number;
    in_use_max_id: number;
  }> {
    return resetFetch('/api/settings/micas');
  },

  async updateMicaCount(count: number): Promise<{
    active_count: number;
    min_count: number;
    max_count: number;
  }> {
    return resetFetch('/api/settings/micas', {
      method: 'POST',
      body: JSON.stringify({ count }),
    });
  },
};
