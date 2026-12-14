'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataRepository } from '@/lib/data/repository';
import {
  CancelSessionInput,
  CheckoutSessionInput,
  ExtendSessionInput,
  StartSessionInput,
} from '@/lib/schemas';
import { serverClock } from '@/lib/time';

export const QUERY_KEYS = {
  dashboardMicas: ['dashboard_micas'] as const,
  sessionDetail: (id: string) => ['session_detail', id] as const,
  sessions: (filters: Record<string, unknown>) => ['sessions', filters] as const,
  transactions: (filters: Record<string, unknown>) => ['transactions', filters] as const,
  revenueReport: (from: string, to: string) => ['revenue_report', from, to] as const,
};

/**
 * Live 1-second timestamp driven by serverClock (synced to DB now() in Supabase mode).
 */
export function useLiveNow(intervalMs = 1000): number {
  const [nowMs, setNowMs] = useState<number>(() => serverClock.nowMs());

  useEffect(() => {
    void dataRepository.syncServerClock().then(() => {
      setNowMs(serverClock.nowMs());
    });

    const update = () => setNowMs(serverClock.nowMs());
    const id = window.setInterval(update, intervalMs);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void dataRepository.syncServerClock().then(update);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs]);

  return nowMs;
}

export function useDashboardMicas() {
  return useQuery({
    queryKey: QUERY_KEYS.dashboardMicas,
    queryFn: () => dataRepository.getDashboardMicas(),
    refetchInterval: 8_000,
  });
}

export function useSessionDetail(sessionId: string | null) {
  return useQuery({
    queryKey: QUERY_KEYS.sessionDetail(sessionId ?? ''),
    queryFn: () => (sessionId ? dataRepository.getSessionDetail(sessionId) : null),
    enabled: Boolean(sessionId),
  });
}

export function useStartSessionMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: StartSessionInput) => dataRepository.startSession(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QUERY_KEYS.dashboardMicas });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      qc.invalidateQueries({ queryKey: ['transactions'] });
      qc.invalidateQueries({ queryKey: ['revenue_report'] });
      qc.invalidateQueries({ queryKey: ['report_dataset'] });
    },
  });
}

export function useExtendSessionMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ExtendSessionInput) => dataRepository.extendSession(input),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: QUERY_KEYS.dashboardMicas });
      qc.invalidateQueries({ queryKey: QUERY_KEYS.sessionDetail(res.session.id) });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      qc.invalidateQueries({ queryKey: ['transactions'] });
      qc.invalidateQueries({ queryKey: ['revenue_report'] });
      qc.invalidateQueries({ queryKey: ['report_dataset'] });
    },
  });
}

export function useCheckoutSessionMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CheckoutSessionInput) => dataRepository.checkoutSession(input),
    onSuccess: (session) => {
      qc.invalidateQueries({ queryKey: QUERY_KEYS.dashboardMicas });
      qc.invalidateQueries({ queryKey: QUERY_KEYS.sessionDetail(session.id) });
      qc.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}

export function useCancelSessionMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CancelSessionInput) => dataRepository.cancelSession(input),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: QUERY_KEYS.dashboardMicas });
      qc.invalidateQueries({ queryKey: QUERY_KEYS.sessionDetail(res.session.id) });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      qc.invalidateQueries({ queryKey: ['transactions'] });
      qc.invalidateQueries({ queryKey: ['revenue_report'] });
      qc.invalidateQueries({ queryKey: ['report_dataset'] });
    },
  });
}
