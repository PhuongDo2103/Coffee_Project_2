import {
  CancelSessionResult,
  DashboardMica,
  ExtendSessionResult,
  Receipt,
  Refund,
  Session,
  SessionDetailData,
  StartSessionResult,
  TransactionWithReceipt,
} from '@/types/database';
import {
  CancelSessionInput,
  CheckoutSessionInput,
  ExtendSessionInput,
  StartSessionInput,
} from '@/lib/schemas';
import { notifyAuthExpired } from '@/lib/data/operationsRepository';
import { serverClock } from '@/lib/time';

export type EnrichedSessionRow = Session & {
  total_paid_vnd: number;
  total_refunded_vnd: number;
  tx_count: number;
};

export type ReportRefundRecord = Refund & {
  tx_code: string;
  session_code: string;
  mica_code: string;
  cancel_reason: string | null;
};

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 401) {
    notifyAuthExpired();
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      errBody.error ?? 'Thời gian đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    );
  }

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data?.error ?? 'Không thể kết nối máy chủ. Vui lòng thử lại.');
  }

  return data;
}

/**
 * Supabase-backed Data Repository (via Next.js Server API Routes & Postgres RPCs).
 */
export const dataRepository = {
  async syncServerClock(): Promise<void> {
    try {
      const res = await fetch('/api/time', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { server_time?: string };
      if (body.server_time) {
        serverClock.syncWithServerTime(body.server_time);
      }
    } catch {
      // Keep local clock offset if offline
    }
  },

  async runAutoMaintenanceTick(): Promise<{
    autoCheckedOutMicas: string[];
    newlyWarnedMicas: string[];
  }> {
    const res = await apiFetch<{
      serverTime?: string;
      autoCheckedOutMicas: string[];
      newlyWarnedMicas: string[];
    }>('/api/maintenance', { method: 'POST' });

    if (res.serverTime) {
      serverClock.syncWithServerTime(res.serverTime);
    }
    return {
      autoCheckedOutMicas: res.autoCheckedOutMicas ?? [],
      newlyWarnedMicas: res.newlyWarnedMicas ?? [],
    };
  },

  async getDashboardMicas(): Promise<DashboardMica[]> {
    const res = await apiFetch<{ micas: DashboardMica[] }>('/api/micas', {
      cache: 'no-store',
    });
    return res.micas ?? [];
  },

  async getSessionDetail(sessionId: string): Promise<SessionDetailData | null> {
    const res = await apiFetch<{ detail: SessionDetailData | null }>(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { cache: 'no-store' }
    );
    return res.detail ?? null;
  },

  async startSession(input: StartSessionInput): Promise<StartSessionResult> {
    return apiFetch<StartSessionResult>('/api/sessions/start', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async extendSession(input: ExtendSessionInput): Promise<ExtendSessionResult> {
    return apiFetch<ExtendSessionResult>('/api/sessions/extend', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async checkoutSession(input: CheckoutSessionInput): Promise<Session> {
    return apiFetch<Session>('/api/sessions/checkout', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async cancelSession(input: CancelSessionInput): Promise<CancelSessionResult> {
    return apiFetch<CancelSessionResult>('/api/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listSessions(filters?: {
    status?: 'all' | 'active' | 'checked_out' | 'cancelled';
    fromIso?: string;
    toIso?: string;
    search?: string;
  }): Promise<EnrichedSessionRow[]> {
    const qs = new URLSearchParams();
    if (filters?.status) qs.set('status', filters.status);
    if (filters?.fromIso) qs.set('fromIso', filters.fromIso);
    if (filters?.toIso) qs.set('toIso', filters.toIso);
    if (filters?.search) qs.set('search', filters.search);
    const res = await apiFetch<{ sessions: EnrichedSessionRow[] }>(
      `/api/sessions?${qs.toString()}`,
      { cache: 'no-store' }
    );
    return res.sessions ?? [];
  },

  async listTransactions(filters?: {
    paymentMethod?: 'all' | 'cash' | 'transfer';
    fromIso?: string;
    toIso?: string;
    search?: string;
  }): Promise<TransactionWithReceipt[]> {
    const qs = new URLSearchParams();
    if (filters?.paymentMethod) qs.set('paymentMethod', filters.paymentMethod);
    if (filters?.fromIso) qs.set('fromIso', filters.fromIso);
    if (filters?.toIso) qs.set('toIso', filters.toIso);
    if (filters?.search) qs.set('search', filters.search);
    const res = await apiFetch<{ transactions: TransactionWithReceipt[] }>(
      `/api/transactions?${qs.toString()}`,
      { cache: 'no-store' }
    );
    return res.transactions ?? [];
  },

  async queryReportRecords(
    fromIso: string,
    toExclusiveIso: string
  ): Promise<{
    transactions: TransactionWithReceipt[];
    refunds: ReportRefundRecord[];
    serverTime?: string;
  }> {
    const qs = new URLSearchParams({ fromIso, toExclusiveIso });
    const res = await apiFetch<{
      transactions: TransactionWithReceipt[];
      refunds: ReportRefundRecord[];
      serverTime?: string;
    }>(`/api/reports/records?${qs.toString()}`, { cache: 'no-store' });

    if (res.serverTime) {
      serverClock.syncWithServerTime(res.serverTime);
    }
    return res;
  },

  async getReceiptByToken(token: string): Promise<Receipt | null> {
    const res = await fetch(`/api/receipts/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    if (res.status === 404 || !res.ok) return null;
    const body = (await res.json()) as { receipt?: Receipt | null };
    return body.receipt ?? null;
  },
};
