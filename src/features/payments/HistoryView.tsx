'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, QrCode, Search } from 'lucide-react';
import { Receipt } from '@/types/database';
import { dataRepository } from '@/lib/data/repository';
import { QUERY_KEYS } from '@/features/micas/hooks';
import { formatVND } from '@/lib/money';
import {
  formatDateTimeHCM,
  formatTimeHCM,
  getHCMDateKey,
  getHCMDayRangeIso,
  serverClock,
} from '@/lib/time';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Button } from '@/components/ui/Button';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { Pagination } from '@/components/ui/Pagination';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { SessionDetailDrawer } from '@/features/sessions/SessionDetailDrawer';
import { ReceiptQRModal } from '@/features/payments/ReceiptQRModal';
import { cn } from '@/lib/utils';

type HistoryTab = 'sessions' | 'transactions';
type RangePreset = 'today' | '7d' | '30d' | 'all';

function getPresetBounds(preset: RangePreset): { fromIso?: string; toIso?: string } {
  if (preset === 'all') return {};
  const nowMs = serverClock.nowMs();
  const todayKey = getHCMDateKey(new Date(nowMs));
  const todayBounds = getHCMDayRangeIso(todayKey);

  if (preset === 'today') {
    return { fromIso: todayBounds.from, toIso: todayBounds.to };
  }
  const days = preset === '7d' ? 6 : 29;
  const startKey = getHCMDateKey(new Date(nowMs - days * 24 * 60 * 60 * 1000));
  const startBounds = getHCMDayRangeIso(startKey);
  return { fromIso: startBounds.from, toIso: todayBounds.to };
}

export function HistoryView({ embedded = false }: { embedded?: boolean }) {
  const [tab, setTab] = useState<HistoryTab>('sessions');
  const [rangePreset, setRangePreset] = useState<RangePreset>('7d');
  const [sessionStatus, setSessionStatus] = useState<
    'all' | 'active' | 'checked_out' | 'cancelled'
  >('all');
  const [paymentMethod, setPaymentMethod] = useState<'all' | 'cash' | 'transfer'>('all');
  const [search, setSearch] = useState('');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<Receipt | null>(null);

  // Reset to page 1 whenever filters or tab change
  useEffect(() => {
    setPage(1);
  }, [tab, rangePreset, sessionStatus, paymentMethod, search, pageSize]);

  const bounds = useMemo(() => getPresetBounds(rangePreset), [rangePreset]);

  const sessionsQuery = useQuery({
    queryKey: QUERY_KEYS.sessions({
      status: sessionStatus,
      rangePreset,
      search,
    }),
    queryFn: () =>
      dataRepository.listSessions({
        status: sessionStatus,
        fromIso: bounds.fromIso,
        toIso: bounds.toIso,
        search,
      }),
  });

  const transactionsQuery = useQuery({
    queryKey: QUERY_KEYS.transactions({
      paymentMethod,
      rangePreset,
      search,
    }),
    queryFn: () =>
      dataRepository.listTransactions({
        paymentMethod,
        fromIso: bounds.fromIso,
        toIso: bounds.toIso,
        search,
      }),
  });

  const sessions = sessionsQuery.data ?? [];
  const transactions = transactionsQuery.data ?? [];

  const pagedSessions = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sessions.slice(start, start + pageSize);
  }, [sessions, page, pageSize]);

  const pagedTransactions = useMemo(() => {
    const start = (page - 1) * pageSize;
    return transactions.slice(start, start + pageSize);
  }, [transactions, page, pageSize]);

  return (
    <div className="space-y-6">
      {/* Header (omitted when embedded inside Quản lý thẻ) */}
      {!embedded && (
        <div>
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
            Lịch sử thẻ
          </h1>
          <p className="mt-1 text-sm text-[#5A645E]">
            Tra cứu lượt sử dụng, giao dịch thanh toán, hoàn tiền và mở lại phiếu QR.
          </p>
        </div>
      )}

      {/* Top Tabs + Filters */}
      <div className="rounded-xl bg-white border border-[#E4E6E1] p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <SegmentedTabs
            layoutId="history-mode-tab"
            ariaLabel="Chế độ xem lịch sử"
            surface="muted"
            value={tab}
            onChange={setTab}
            options={[
              { id: 'sessions', label: `Lượt sử dụng (${sessions.length})` },
              { id: 'transactions', label: `Lịch sử giao dịch (${transactions.length})` },
            ]}
          />

          <div className="relative w-full sm:w-64">
            <Search
              className="h-4 w-4 text-[#747E78] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              name="history-search"
              autoComplete="off"
              spellCheck={false}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm số thẻ, tên khách, mã phiếu…"
              aria-label="Tìm số thẻ, tên khách hoặc mã phiếu"
              className="w-full h-9 rounded-lg bg-[#F7F7F4] border border-[#E4E6E1] pl-9 pr-3 text-sm text-[#1E2521] placeholder:text-[#848E88] focus-visible:bg-white focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
            />
          </div>
        </div>

        {/* Sub-filters — single-row scrollable chip strips on mobile (zero ragged wraps) */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-3 border-t border-[#EFEFEA]">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-nowrap -mx-1 px-1 pb-0.5 lg:pb-0">
            <span className="text-xs font-medium text-[#5E6762] mr-1 shrink-0">
              Thời gian:
            </span>
            {(
              [
                { id: 'today', label: 'Hôm nay' },
                { id: '7d', label: '7 ngày qua' },
                { id: '30d', label: '30 ngày qua' },
                { id: 'all', label: 'Tất cả' },
              ] as const
            ).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRangePreset(r.id)}
                className={cn(
                  'shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium border transition-colors cursor-pointer',
                  rangePreset === r.id
                    ? 'bg-[#E9F0EA] border-[#B8D1BE] text-[#254737] font-semibold'
                    : 'bg-white border-[#E2E4DE] text-[#555E59] hover:bg-[#FAF9F6]'
                )}
              >
                {r.label}
              </button>
            ))}
          </div>

          {tab === 'sessions' ? (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-nowrap -mx-1 px-1 pb-0.5 lg:pb-0">
              <span className="text-xs font-medium text-[#5E6762] mr-1 shrink-0">
                Trạng thái:
              </span>
              {(
                [
                  { id: 'all', label: 'Tất cả' },
                  { id: 'active', label: 'Đang sử dụng' },
                  { id: 'checked_out', label: 'Đã kết thúc' },
                  { id: 'cancelled', label: 'Đã hủy' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSessionStatus(s.id)}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium border transition-colors cursor-pointer',
                    sessionStatus === s.id
                      ? 'bg-[#E9F0EA] border-[#B8D1BE] text-[#254737] font-semibold'
                      : 'bg-white border-[#E2E4DE] text-[#555E59] hover:bg-[#FAF9F6]'
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-nowrap -mx-1 px-1 pb-0.5 lg:pb-0">
              <span className="text-xs font-medium text-[#5E6762] mr-1 shrink-0">
                Phương thức:
              </span>
              {(
                [
                  { id: 'all', label: 'Tất cả' },
                  { id: 'cash', label: 'Tiền mặt' },
                  { id: 'transfer', label: 'Chuyển khoản' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id)}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium border transition-colors cursor-pointer',
                    paymentMethod === m.id
                      ? 'bg-[#E9F0EA] border-[#B8D1BE] text-[#254737] font-semibold'
                      : 'bg-white border-[#E2E4DE] text-[#555E59] hover:bg-[#FAF9F6]'
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* TAB 1: SESSIONS LIST (PAGINATED) */}
      {tab === 'sessions' && (
        sessionsQuery.isError ? (
          <ErrorStateCard
            title="Không thể tải danh sách lượt sử dụng"
            error={sessionsQuery.error}
            retrying={sessionsQuery.isFetching}
            onRetry={() => void sessionsQuery.refetch()}
          />
        ) : (
        <div className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
          {sessionsQuery.isLoading ? (
            <div className="py-14 px-4 text-center text-sm text-[#5E6762]">
              Đang tải danh sách lượt sử dụng…
            </div>
          ) : sessions.length === 0 ? (
            <div className="py-14 px-4 text-center text-sm text-[#5E6762]">
              Không có lượt sử dụng nào trong khoảng thời gian đã chọn.
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#ECEEE9] bg-[#F7F7F4] text-xs font-semibold text-[#5A645E]">
                      <th className="py-3.5 px-4">Mã lượt</th>
                      <th className="py-3.5 px-4">Thẻ</th>
                      <th className="py-3.5 px-4">Giờ bắt đầu</th>
                      <th className="py-3.5 px-4">Kết thúc / Hủy</th>
                      <th className="py-3.5 px-4">Giờ kết thúc</th>
                      <th className="py-3.5 px-4 text-right">Đã thu / Hoàn</th>
                      <th className="py-3.5 px-4">Trạng thái</th>
                      <th className="py-3.5 px-4 text-right">Chi tiết</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EFEA] text-sm">
                    {pagedSessions.map((s) => (
                      <tr
                        key={s.id}
                        tabIndex={0}
                        onClick={() => setSelectedSessionId(s.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedSessionId(s.id);
                          }
                        }}
                        className="hover:bg-[#F7F7F4] focus-visible:bg-[#F7F7F4] focus-visible:outline-2 focus-visible:outline-[#315C48] focus-visible:-outline-offset-2 transition-colors cursor-pointer"
                      >
                        <td className="py-3.5 px-4 font-mono text-xs font-semibold text-[#1E2521]">
                          {s.session_code}
                          <span className="block font-sans font-normal text-[11px] text-[#5A645E] mt-0.5">
                            {s.tx_count} giao dịch
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-bold text-[#1E2521] tabular-nums">
                          Thẻ {s.mica_code}
                          {s.customer_name && (
                            <span className="block font-sans font-medium text-xs text-[#274A39] mt-0.5">
                              {s.customer_name}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-[#3C4540] tabular-nums">
                          {formatDateTimeHCM(s.started_at)}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-[#3C4540] tabular-nums">
                          {s.checked_out_at
                            ? formatDateTimeHCM(s.checked_out_at)
                            : s.cancelled_at
                              ? formatDateTimeHCM(s.cancelled_at)
                              : '-'}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium text-[#1E2521] tabular-nums">
                          {formatDateTimeHCM(s.expires_at)}
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums">
                          <span className="font-semibold text-[#315C48]">
                            {formatVND(s.total_paid_vnd)}
                          </span>
                          {s.total_refunded_vnd > 0 && (
                            <span className="block text-xs font-medium text-[#B83232]">
                              -{formatVND(s.total_refunded_vnd)}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <StatusBadge kind={s.status} />
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedSessionId(s.id);
                            }}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#315C48] hover:bg-[#E9F0EA] transition-colors cursor-pointer"
                          >
                            Xem
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="md:hidden divide-y divide-[#EFEFEA]">
                {pagedSessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedSessionId(s.id)}
                    className="w-full p-4 text-left hover:bg-[#FAF9F6] transition-colors space-y-2.5 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="block text-[15px] font-bold text-[#1F2622] tabular-nums leading-tight">
                          Thẻ {s.mica_code}
                        </span>
                        {s.customer_name && (
                          <span className="block text-xs font-medium text-[#274A39] mt-0.5 truncate">
                            {s.customer_name}
                          </span>
                        )}
                        <span className="block font-mono text-[11px] text-[#626B66] mt-0.5 truncate">
                          {s.session_code}
                        </span>
                      </div>
                      <StatusBadge kind={s.status} className="shrink-0" />
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs text-[#626B66]">
                      <div>
                        <span className="block text-[11px] text-[#7A837E]">Giờ bắt đầu</span>
                        <span className="block font-medium text-[#1F2622] tabular-nums mt-0.5">
                          {formatDateTimeHCM(s.started_at)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[11px] text-[#7A837E]">Giờ kết thúc</span>
                        <span className="block font-medium text-[#1F2622] tabular-nums mt-0.5">
                          {formatTimeHCM(s.expires_at)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2.5 border-t border-[#F2F2EC] text-xs">
                      <span className="text-[#626B66]">{s.tx_count} giao dịch</span>
                      <div className="flex items-center gap-2 tabular-nums">
                        <span className="font-bold text-[#315C48]">
                          {formatVND(s.total_paid_vnd)}
                        </span>
                        {s.total_refunded_vnd > 0 && (
                          <span className="text-[#B83232] font-semibold">
                            (Hoàn {formatVND(s.total_refunded_vnd)})
                          </span>
                        )}
                        <ChevronRight className="h-4 w-4 text-[#737B76]" />
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              <Pagination
                page={page}
                pageSize={pageSize}
                totalItems={sessions.length}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            </>
          )}
        </div>
        )
      )}

      {/* TAB 2: TRANSACTIONS LIST (PAGINATED) */}
      {tab === 'transactions' && (
        transactionsQuery.isError ? (
          <ErrorStateCard
            title="Không thể tải lịch sử giao dịch"
            error={transactionsQuery.error}
            retrying={transactionsQuery.isFetching}
            onRetry={() => void transactionsQuery.refetch()}
          />
        ) : (
        <div className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
          {transactionsQuery.isLoading ? (
            <div className="py-14 px-4 text-center text-sm text-[#5E6762]">
              Đang tải lịch sử giao dịch…
            </div>
          ) : transactions.length === 0 ? (
            <div className="py-14 px-4 text-center text-sm text-[#5E6762]">
              Không có giao dịch thanh toán nào phù hợp với bộ lọc.
            </div>
          ) : (
            <>
              <div className="hidden lg:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#ECEEE9] bg-[#F7F7F4] text-xs font-semibold text-[#5A645E]">
                      <th className="py-3.5 px-4">Mã GD / Lượt</th>
                      <th className="py-3.5 px-4">Thẻ</th>
                      <th className="py-3.5 px-4">Loại & Gói</th>
                      <th className="py-3.5 px-4">Phương thức</th>
                      <th className="py-3.5 px-4">Thanh toán lúc</th>
                      <th className="py-3.5 px-4">Khoảng áp dụng</th>
                      <th className="py-3.5 px-4 text-right">Số tiền</th>
                      <th className="py-3.5 px-4 text-right">Phiếu QR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EFEA] text-sm">
                    {pagedTransactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-[#FAF9F6] transition-colors">
                        <td className="py-3.5 px-4">
                          <span className="font-mono text-xs font-semibold text-[#1F2622]">
                            {tx.tx_code}
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedSessionId(tx.session_id)}
                            className="block font-mono text-[11px] text-[#315C48] hover:underline mt-0.5 cursor-pointer"
                          >
                            {tx.session_code}
                          </button>
                        </td>
                        <td className="py-3.5 px-4 font-bold text-[#1F2622] tabular-nums">
                          Thẻ {tx.mica_code}
                        </td>
                        <td className="py-3.5 px-4">
                          <StatusBadge kind={tx.type} />
                          <span className="block text-xs text-[#4D5651] mt-1 font-medium">
                            {tx.package_name}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium text-[#3C4540]">
                          {PAYMENT_METHOD_LABELS[tx.payment_method]}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-[#3C4540] tabular-nums">
                          {formatDateTimeHCM(tx.paid_at)}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium text-[#1F2622] tabular-nums">
                          {formatTimeHCM(tx.period_start)} – {formatTimeHCM(tx.period_end)}
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums">
                          <span className="font-bold text-[#315C48]">
                            {formatVND(tx.amount_vnd)}
                          </span>
                          {tx.refunded_vnd > 0 && (
                            <span className="block text-xs font-semibold text-[#B83232]">
                              Hoàn -{formatVND(tx.refunded_vnd)}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          {tx.receipt && (
                            <Button
                              variant="subtle"
                              size="sm"
                              leftIcon={<QrCode className="h-3.5 w-3.5" />}
                              onClick={() => setSelectedReceipt(tx.receipt!)}
                            >
                              Hiển thị QR
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="lg:hidden divide-y divide-[#EFEFEA]">
                {pagedTransactions.map((tx) => (
                  <div key={tx.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-[#1F2622] tabular-nums">
                            Thẻ {tx.mica_code}
                          </span>
                          <StatusBadge kind={tx.type} />
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#626B66]">
                          <span className="truncate">{tx.tx_code}</span>
                          <span className="text-[#D4D6CE]" aria-hidden="true">
                            |
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedSessionId(tx.session_id)}
                            className="text-[#315C48] underline underline-offset-2 cursor-pointer"
                          >
                            {tx.session_code}
                          </button>
                        </div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <span className="text-base font-bold text-[#315C48]">
                          {formatVND(tx.amount_vnd)}
                        </span>
                        {tx.refunded_vnd > 0 && (
                          <span className="block text-xs font-semibold text-[#B83232]">
                            Hoàn -{formatVND(tx.refunded_vnd)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#626B66]">
                      <span className="font-medium text-[#1F2622]">{tx.package_name}</span>
                      <span className="text-[#D4D6CE]" aria-hidden="true">
                        |
                      </span>
                      <span className="font-medium text-[#3C4540]">
                        {PAYMENT_METHOD_LABELS[tx.payment_method]}
                      </span>
                      <span className="text-[#D4D6CE]" aria-hidden="true">
                        |
                      </span>
                      <span className="tabular-nums">
                        {formatTimeHCM(tx.period_start)} – {formatTimeHCM(tx.period_end)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#F0EFEA]">
                      <span className="text-xs text-[#626B66] tabular-nums">
                        {formatDateTimeHCM(tx.paid_at)}
                      </span>
                      {tx.receipt && (
                        <Button
                          variant="subtle"
                          size="sm"
                          leftIcon={<QrCode className="h-3.5 w-3.5" />}
                          onClick={() => setSelectedReceipt(tx.receipt!)}
                        >
                          Xem phiếu QR
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <Pagination
                page={page}
                pageSize={pageSize}
                totalItems={transactions.length}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            </>
          )}
        </div>
        )
      )}

      {/* Session Detail Drawer & Reopen QR Modal */}
      <SessionDetailDrawer
        sessionId={selectedSessionId}
        onClose={() => setSelectedSessionId(null)}
        onOpenReceiptQR={(receipt) => setSelectedReceipt(receipt)}
      />

      <ReceiptQRModal
        receipt={selectedReceipt}
        isJustPaid={false}
        onClose={() => setSelectedReceipt(null)}
      />
    </div>
  );
}
