'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { DashboardMica, Receipt } from '@/types/database';
import { WARNING_THRESHOLD_MS } from '@/lib/time';
import { dataRepository } from '@/lib/data/repository';
import { QUERY_KEYS, useDashboardMicas, useLiveNow } from './hooks';
import { MicaStats } from './MicaStats';
import { MicaCard } from './MicaCard';
import { StartSessionDialog } from '@/features/sessions/StartSessionDialog';
import { ExtendDialog } from '@/features/sessions/ExtendDialog';
import { CheckoutDialog } from '@/features/sessions/CheckoutDialog';
import { CancelDialog } from '@/features/sessions/CancelDialog';
import { SessionDetailDrawer } from '@/features/sessions/SessionDetailDrawer';
import { ReceiptQRModal } from '@/features/payments/ReceiptQRModal';
import { HistoryView } from '@/features/payments/HistoryView';
import { useToast } from '@/components/ui/ToastProvider';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';

type DashboardViewMode = 'cards' | 'history';
type FilterTab = 'all' | 'active' | 'overdue' | 'warning' | 'available';

export function DashboardGrid() {
  const {
    data: micas = [],
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useDashboardMicas();
  const nowMs = useLiveNow(1000);
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [viewMode, setViewMode] = useState<DashboardViewMode>('cards');
  const [filter, setFilter] = useState<FilterTab>('all');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'history') {
      setViewMode('history');
    }
  }, []);

  const [startTarget, setStartTarget] = useState<DashboardMica | null>(null);
  const [extendTarget, setExtendTarget] = useState<DashboardMica | null>(null);
  const [checkoutTarget, setCheckoutTarget] = useState<DashboardMica | null>(null);
  const [cancelTarget, setCancelTarget] = useState<DashboardMica | null>(null);
  const [detailSessionId, setDetailSessionId] = useState<string | null>(null);
  const [qrState, setQrState] = useState<{
    receipt: Receipt;
    isJustPaid: boolean;
  } | null>(null);

  // Background check simulating / triggering server pg_cron auto-checkout & 15-min warning
  useEffect(() => {
    let active = true;
    const tick = async () => {
      try {
        const { autoCheckedOutMicas, newlyWarnedMicas } =
          await dataRepository.runAutoMaintenanceTick();
        if (!active) return;

        if (autoCheckedOutMicas.length > 0) {
          queryClient.invalidateQueries({ queryKey: QUERY_KEYS.dashboardMicas });
          queryClient.invalidateQueries({ queryKey: ['sessions'] });
          showToast({
            kind: 'info',
            title: `Tự động kết thúc: Thẻ ${autoCheckedOutMicas.join(', ')}`,
            description: 'Đã hết giờ và thẻ đã trở về trạng thái trống.',
          });
        }

        if (newlyWarnedMicas.length > 0) {
          queryClient.invalidateQueries({ queryKey: QUERY_KEYS.dashboardMicas });
          showToast({
            kind: 'warning',
            title: `Sắp hết giờ: Thẻ ${newlyWarnedMicas.join(', ')}`,
            description: 'Còn dưới 15 phút, vui lòng thông báo cho khách.',
          });
        }
      } catch {
        // Ignore transient network errors during background tick
      }
    };

    const intervalMs = 15_000;
    void tick();
    const id = window.setInterval(() => {
      void tick();
    }, intervalMs);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [queryClient, showToast]);

  const counts = useMemo(() => {
    let active = 0;
    let overdue = 0;
    let warning = 0;
    let available = 0;
    for (const m of micas) {
      if (!m.active_session) {
        available++;
      } else {
        active++;
        const rem = Date.parse(m.active_session.expires_at) - nowMs;
        if (rem <= 0) overdue++;
        else if (rem <= WARNING_THRESHOLD_MS) warning++;
      }
    }
    return { total: micas.length || 20, active, overdue, warning, available };
  }, [micas, nowMs]);

  const filteredMicas = useMemo(() => {
    const q = search.trim().toLowerCase();
    return micas.filter((m) => {
      if (q) {
        const label =
          `thẻ the mica ${m.mica_code} ${m.mica_code} ${m.active_session?.customer_name ?? ''}`.toLowerCase();
        if (!label.includes(q)) return false;
      }
      if (filter === 'available') return !m.active_session;
      if (filter === 'active') return Boolean(m.active_session);
      if (filter === 'overdue') {
        if (!m.active_session) return false;
        return Date.parse(m.active_session.expires_at) - nowMs <= 0;
      }
      if (filter === 'warning') {
        if (!m.active_session) return false;
        const rem = Date.parse(m.active_session.expires_at) - nowMs;
        return rem > 0 && rem <= WARNING_THRESHOLD_MS;
      }
      return true;
    });
  }, [micas, filter, search, nowMs]);

  const findMicaById = (micaId: number) =>
    micas.find((m) => m.mica_id === micaId) ?? null;

  return (
    <div className="space-y-6">
      {/* Page Header + Clean Right-Aligned Mode Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
            Quản lý thẻ
          </h1>
          <p className="mt-1 text-sm text-[#5A645E]">
            {viewMode === 'cards'
              ? `Theo dõi trạng thái, thời gian sử dụng và thao tác cho ${micas.length || 20} thẻ.`
              : 'Tra cứu lượt sử dụng, giao dịch thanh toán, hoàn tiền và mở lại phiếu QR.'}
          </p>
        </div>

        <SegmentedTabs
          layoutId="dashboard-view-mode"
          ariaLabel="Chế độ xem quản lý thẻ"
          value={viewMode}
          onChange={setViewMode}
          options={[
            { id: 'cards', label: `${micas.length || 20} thẻ hiện tại` },
            { id: 'history', label: 'Lịch sử thẻ' },
          ]}
        />
      </div>

      {viewMode === 'history' ? (
        <HistoryView embedded />
      ) : isLoading ? (
        <div className="space-y-6" aria-busy="true" aria-label="Đang tải danh sách 20 thẻ">
          {/* KPI Strip Skeleton — matches MicaStats 3-card layout without showing fake 0/100% figures */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3.5">
            <div className="rounded-xl bg-white border border-[#DCDCD3] min-h-[84px] sm:min-h-[96px] animate-pulse" />
            <div className="col-span-2 sm:col-span-1 order-first sm:order-none rounded-xl bg-white border border-[#DCDCD3] min-h-[88px] sm:min-h-[96px] animate-pulse" />
            <div className="rounded-xl bg-white border border-[#DCDCD3] min-h-[84px] sm:min-h-[96px] animate-pulse" />
          </div>

          {/* Filter & Search Toolbar Skeleton */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="h-10 w-full sm:w-96 rounded-xl bg-white border border-[#E4E6E1] animate-pulse" />
            <div className="h-9 w-full sm:w-56 rounded-lg bg-white border border-[#E4E6E1] animate-pulse" />
          </div>

          {/* 20-Mica Grid Skeleton */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-[1680px]:grid-cols-5 gap-4">
            {Array.from({ length: 10 }).map((_, idx) => (
              <div
                key={idx}
                className="min-h-[196px] rounded-xl bg-white border border-[#E4E6E1] animate-pulse"
              />
            ))}
          </div>
        </div>
      ) : isError ? (
        <ErrorStateCard
          title="Không thể tải danh sách 20 thẻ"
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <>
          {/* Unified Stat Strip */}
          <MicaStats
            total={counts.total}
            active={counts.active}
            available={counts.available}
            warningCount={counts.warning}
            overdueCount={counts.overdue}
          />

          {/* Clean Filter & Search Row */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <SegmentedTabs
              layoutId="dashboard-filter-tab"
              ariaLabel="Lọc trạng thái thẻ"
              value={filter}
              onChange={setFilter}
              options={[
                { id: 'all', label: `Tất cả (${counts.total})` },
                { id: 'active', label: `Đang sử dụng (${counts.active})` },
                { id: 'overdue', label: `Quá giờ (${counts.overdue})` },
                { id: 'warning', label: `Sắp hết giờ (${counts.warning})` },
                { id: 'available', label: `Còn trống (${counts.available})` },
              ]}
            />

            <div className="relative w-full sm:w-56">
              <Search
                className="h-4 w-4 text-[#747E78] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                name="mica-search"
                autoComplete="off"
                spellCheck={false}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm số thẻ hoặc tên khách…"
                aria-label="Tìm số thẻ hoặc tên khách"
                className="w-full h-9 rounded-lg bg-white border border-[#E4E6E1] pl-9 pr-3 text-sm text-[#1E2521] placeholder:text-[#848E88] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
              />
            </div>
          </div>

          {/* 20-Mica Grid */}
          {filteredMicas.length === 0 ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 px-4 text-center">
              <p className="text-sm text-[#5A645E]">
                Không có thẻ nào phù hợp với bộ lọc.
              </p>
              <button
                type="button"
                onClick={() => {
                  setFilter('all');
                  setSearch('');
                }}
                className="mt-2.5 inline-flex items-center rounded-lg bg-[#E9F0EA] hover:bg-[#DCE8DE] px-3 py-1.5 text-xs font-semibold text-[#274A39] transition-colors cursor-pointer"
              >
                Hiển thị tất cả {micas.length} thẻ
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-[1680px]:grid-cols-5 gap-4">
              {filteredMicas.map((mica) => (
                <MicaCard
                  key={mica.mica_id}
                  mica={mica}
                  nowMs={nowMs}
                  onStart={(m) => setStartTarget(m)}
                  onExtend={(m) => setExtendTarget(m)}
                  onCheckout={(m) => setCheckoutTarget(m)}
                  onCancel={(m) => setCancelTarget(m)}
                  onOpenDetail={(sid) => setDetailSessionId(sid)}
                />
              ))}
            </div>
          )}
        </>
      )}

      {/* Modals & Drawer */}
      <StartSessionDialog
        mica={startTarget}
        onClose={() => setStartTarget(null)}
        onSuccess={(receipt) => setQrState({ receipt, isJustPaid: true })}
      />

      <ExtendDialog
        mica={extendTarget}
        onClose={() => setExtendTarget(null)}
        onSuccess={(receipt) => setQrState({ receipt, isJustPaid: true })}
      />

      <CheckoutDialog
        mica={checkoutTarget}
        onClose={() => setCheckoutTarget(null)}
      />

      <CancelDialog mica={cancelTarget} onClose={() => setCancelTarget(null)} />

      <SessionDetailDrawer
        sessionId={detailSessionId}
        onClose={() => setDetailSessionId(null)}
        onOpenReceiptQR={(receipt) => setQrState({ receipt, isJustPaid: false })}
        onQuickExtend={(micaId) => setExtendTarget(findMicaById(micaId))}
        onQuickCheckout={(micaId) => setCheckoutTarget(findMicaById(micaId))}
        onQuickCancel={(micaId) => setCancelTarget(findMicaById(micaId))}
      />

      <ReceiptQRModal
        receipt={qrState?.receipt ?? null}
        isJustPaid={qrState?.isJustPaid ?? false}
        onClose={() => setQrState(null)}
      />
    </div>
  );
}
