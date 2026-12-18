'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'motion/react';
import Link from 'next/link';
import { Calendar, FileSpreadsheet, Lock, QrCode } from 'lucide-react';
import { useAuth } from '@/features/auth/StaffAuthGate';
import { Receipt } from '@/types/database';
import {
  formatDateTimeHCM,
  getHCMDateKey,
  serverClock,
} from '@/lib/time';
import { formatVND } from '@/lib/money';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import {
  ReportPeriodSpec,
  TimeBucketRow,
} from './reportCalculations';
import { fetchReportDataset } from './reportDataService';
import { ExportExcelModal } from './ExportExcelModal';
import { ExpensesProfitView } from './ExpensesProfitView';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Button } from '@/components/ui/Button';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { Pagination } from '@/components/ui/Pagination';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { ReceiptQRModal } from '@/features/payments/ReceiptQRModal';
import { cn } from '@/lib/utils';

type ReportMode = ReportPeriodSpec['type'];
type DetailTab = 'transactions' | 'refunds';

const YEAR_OPTIONS = [2025, 2026, 2027];
const MONTH_OPTIONS = Array.from({ length: 12 }, (_, i) => i + 1);

export function ReportsView() {
  const { isOwner } = useAuth();
  const [sectionTab, setSectionTab] = useState<'revenue' | 'profit'>('revenue');
  const todayKey = useMemo(() => getHCMDateKey(serverClock.nowDate()), []);
  const defaultYear = Number(todayKey.slice(0, 4)) || 2026;
  const defaultMonth = Number(todayKey.slice(5, 7)) || 12;

  const [draftMode, setDraftMode] = useState<ReportMode>('monthly');
  const [draftDate, setDraftDate] = useState(todayKey);
  const [draftMonth, setDraftMonth] = useState(defaultMonth);
  const [draftYear, setDraftYear] = useState(defaultYear);
  const [draftFrom, setDraftFrom] = useState(
    `${defaultYear}-${String(defaultMonth).padStart(2, '0')}-01`
  );
  const [draftTo, setDraftTo] = useState(todayKey);

  const [activePeriod, setActivePeriod] = useState<ReportPeriodSpec>({
    type: 'monthly',
    year: defaultYear,
    month: defaultMonth,
  });

  const [detailTab, setDetailTab] = useState<DetailTab>('transactions');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<Receipt | null>(null);
  const [inspectedBarKey, setInspectedBarKey] = useState<string | null>(null);

  useEffect(() => {
    setPage(1);
    setInspectedBarKey(null);
  }, [activePeriod, detailTab, pageSize]);

  const buildSpecFromDraft = (modeOverride?: ReportMode): ReportPeriodSpec => {
    const m = modeOverride ?? draftMode;
    if (m === 'daily') return { type: 'daily', date: draftDate || todayKey };
    if (m === 'monthly') return { type: 'monthly', year: draftYear, month: draftMonth };
    if (m === 'yearly') return { type: 'yearly', year: draftYear };
    return {
      type: 'custom',
      fromDate: draftFrom || todayKey,
      toDate: draftTo || todayKey,
    };
  };

  const handleSwitchMode = (mode: ReportMode) => {
    setDraftMode(mode);
    setActivePeriod(buildSpecFromDraft(mode));
  };

  const handleApplyReport = (e?: React.FormEvent) => {
    e?.preventDefault();
    setActivePeriod(buildSpecFromDraft());
  };

  const {
    data: dataset,
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['report_dataset', activePeriod],
    queryFn: () => fetchReportDataset(activePeriod),
    enabled: isOwner,
  });

  const chartMeta = useMemo<{
    title: string;
    subtitle: string;
    rows: TimeBucketRow[];
  }>(() => {
    if (!dataset) return { title: '', subtitle: '', rows: [] };
    if (dataset.period.type === 'daily') {
      return {
        title: 'Doanh thu theo giờ trong ngày',
        subtitle: `Khung giờ 00:00 – 23:00, ngày ${dataset.periodLabel}`,
        rows: dataset.hourly_series,
      };
    }
    if (dataset.period.type === 'monthly') {
      return {
        title: 'Doanh thu theo từng ngày trong tháng',
        subtitle: `${dataset.periodLabel} (${dataset.summary.active_days_count} ngày có phát sinh giao dịch)`,
        rows: dataset.daily_series,
      };
    }
    if (dataset.period.type === 'yearly') {
      return {
        title: 'Doanh thu 12 tháng trong năm',
        subtitle: `${dataset.periodLabel}, so sánh doanh thu thực tế giữa các tháng`,
        rows: dataset.monthly_series,
      };
    }
    return {
      title: 'Doanh thu theo ngày',
      subtitle: `Khoảng thời gian ${dataset.periodLabel}`,
      rows: dataset.daily_series,
    };
  }, [dataset]);

  const maxBarValue = useMemo(() => {
    if (chartMeta.rows.length === 0) return 1;
    return Math.max(
      1,
      ...chartMeta.rows.map((r) => Math.max(r.collected_vnd, r.net_vnd))
    );
  }, [chartMeta.rows]);

  const pagedTransactions = useMemo(() => {
    const list = dataset?.transactions ?? [];
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [dataset?.transactions, page, pageSize]);

  const pagedRefunds = useMemo(() => {
    const list = dataset?.refunds ?? [];
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [dataset?.refunds, page, pageSize]);

  const s = dataset?.summary;
  const paymentTotal = (s?.cash_vnd ?? 0) + (s?.transfer_vnd ?? 0);
  const cashPct =
    paymentTotal > 0 ? Math.round(((s?.cash_vnd ?? 0) / paymentTotal) * 100) : 0;
  const transferPct = paymentTotal > 0 ? 100 - cashPct : 0;

  if (!isOwner) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-[#DCE0DB] bg-white p-6 text-center space-y-3 mt-8">
        <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#FDF0F0] text-[#B02A2A]">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="text-lg font-semibold text-[#1E2521]">
          Chức năng dành riêng cho Chủ quán
        </h1>
        <p className="text-sm text-[#5A645E]">
          Tài khoản nhân viên không có quyền truy cập Báo cáo doanh thu và xuất dữ liệu tài chính.
        </p>
        <div className="pt-2">
          <Link
            href="/dashboard"
            className="inline-flex items-center justify-center rounded-xl bg-[#244736] px-4 py-2 text-sm font-medium text-white hover:bg-[#1D3A2C]"
          >
            Quay lại Quản lý thẻ
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[22px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
            Doanh thu & Lợi nhuận
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-[#5A645E]">
            {sectionTab === 'revenue'
              ? 'Theo dõi doanh thu, giao dịch, hoàn tiền và xuất báo cáo Excel.'
              : 'Quản lý chi phí vận hành và ước tính lợi nhuận theo khoảng thời gian.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <SegmentedTabs
            layoutId="reports-section-tab"
            ariaLabel="Chọn mục báo cáo"
            value={sectionTab}
            onChange={setSectionTab}
            options={[
              { id: 'revenue', label: 'Doanh thu' },
              { id: 'profit', label: 'Chi phí & Lợi nhuận' },
            ]}
          />
          {sectionTab === 'revenue' && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setExportModalOpen(true)}
              className="shrink-0 sm:h-10 sm:px-4 sm:text-sm"
            >
              Xuất Excel
            </Button>
          )}
        </div>
      </div>

      {sectionTab === 'profit' ? (
        <ExpensesProfitView />
      ) : (
        <>

      {/* Clean Filter & Period Toolbar — structured mobile controls, zero messy wraps */}
      <form
        onSubmit={handleApplyReport}
        className="rounded-xl bg-white border border-[#E4E6E1] p-3.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
      >
        <SegmentedTabs
          layoutId="reports-mode-tab"
          ariaLabel="Loại báo cáo"
          surface="muted"
          value={draftMode}
          onChange={handleSwitchMode}
          options={[
            { id: 'daily', label: 'Ngày' },
            { id: 'monthly', label: 'Tháng' },
            { id: 'yearly', label: 'Năm' },
            { id: 'custom', label: 'Tùy chọn' },
          ]}
        />

        {/* Period Filter Group — structured row on mobile, inline on desktop */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-3 xl:pt-0 border-t xl:border-t-0 xl:border-l border-[#ECECE6] xl:pl-3.5">
          <div className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-[#5A645E] shrink-0">
            <Calendar className="h-4 w-4 text-[#315C48] shrink-0" aria-hidden="true" />
            <span>Kỳ lọc:</span>
          </div>

          {draftMode === 'daily' && (
            <input
              type="date"
              value={draftDate}
              onChange={(e) => {
                const next = e.target.value;
                setDraftDate(next);
                if (next) setActivePeriod({ type: 'daily', date: next });
              }}
              aria-label="Chọn ngày báo cáo"
              className="w-full sm:w-auto h-9 rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none tabular-nums"
            />
          )}

          {draftMode === 'monthly' && (
            <div className="grid grid-cols-2 sm:flex items-center gap-2 sm:gap-1.5">
              <select
                value={draftMonth}
                onChange={(e) => {
                  const nextMonth = Number(e.target.value);
                  setDraftMonth(nextMonth);
                  setActivePeriod({ type: 'monthly', year: draftYear, month: nextMonth });
                }}
                aria-label="Chọn tháng"
                className="w-full sm:w-auto h-9 rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
              >
                {MONTH_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    Tháng {m}
                  </option>
                ))}
              </select>
              <select
                value={draftYear}
                onChange={(e) => {
                  const nextYear = Number(e.target.value);
                  setDraftYear(nextYear);
                  setActivePeriod({ type: 'monthly', year: nextYear, month: draftMonth });
                }}
                aria-label="Chọn năm"
                className="w-full sm:w-auto h-9 rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
              >
                {YEAR_OPTIONS.map((y) => (
                  <option key={y} value={y}>
                    Năm {y}
                  </option>
                ))}
              </select>
            </div>
          )}

          {draftMode === 'yearly' && (
            <select
              value={draftYear}
              onChange={(e) => {
                const nextYear = Number(e.target.value);
                setDraftYear(nextYear);
                setActivePeriod({ type: 'yearly', year: nextYear });
              }}
              aria-label="Chọn năm báo cáo"
              className="w-full sm:w-auto h-9 rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
            >
              {YEAR_OPTIONS.map((y) => (
                <option key={y} value={y}>
                  Năm {y}
                </option>
              ))}
            </select>
          )}

          {draftMode === 'custom' && (
            <div className="grid grid-cols-1 sm:flex items-center gap-2 sm:gap-1.5">
              <input
                type="date"
                value={draftFrom}
                onChange={(e) => {
                  const nextFrom = e.target.value;
                  setDraftFrom(nextFrom);
                  if (nextFrom && draftTo) {
                    setActivePeriod({ type: 'custom', fromDate: nextFrom, toDate: draftTo });
                  }
                }}
                aria-label="Từ ngày"
                className="w-full sm:w-auto h-9 rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none tabular-nums"
              />
              <span className="hidden sm:inline text-xs text-[#4A544E]">đến</span>
              <input
                type="date"
                value={draftTo}
                onChange={(e) => {
                  const nextTo = e.target.value;
                  setDraftTo(nextTo);
                  if (draftFrom && nextTo) {
                    setActivePeriod({ type: 'custom', fromDate: draftFrom, toDate: nextTo });
                  }
                }}
                aria-label="Đến ngày"
                className="w-full sm:w-auto h-9 rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none tabular-nums"
              />
            </div>
          )}
        </div>
      </form>

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="min-h-[100px] rounded-xl bg-white border border-[#E4E6E1] animate-pulse"
            />
          ))}
        </div>
      ) : isError ? (
        <ErrorStateCard
          title="Không thể tải báo cáo doanh thu"
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : !dataset || !s ? (
        <ErrorStateCard
          title="Không có dữ liệu báo cáo"
          message="Không nhận được dữ liệu từ máy chủ. Vui lòng bấm Thử lại."
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <>
          {/* Incomplete period indicator (never present an open period as closed) */}
          {dataset.incompleteNote && (
            <div className="rounded-xl bg-[#FFF9EC] border border-[#EED097] px-4 py-2.5 text-xs sm:text-sm text-[#8F4B06] flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-2">
              <span className="font-semibold">
                {dataset.periodLabel} ({dataset.incompleteNote})
              </span>
              <span className="text-xs text-[#A66520] shrink-0">
                Kỳ báo cáo chưa kết thúc
              </span>
            </div>
          )}

          {/* 6 KPI Cards — clean solid primary + crisp bordered surfaces, zero decorative stripes */}
          <section
            aria-label="Chỉ số doanh thu"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5"
          >
            <div className="rounded-xl bg-[#315C48] text-white px-5 py-4 flex flex-col justify-between min-h-[100px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-white/85">
                  Doanh thu thực tế
                </span>
                <span className="text-xs font-medium text-[#EBD6A7]">
                  {dataset.periodLabel}
                </span>
              </div>
              <span className="mt-2.5 text-2xl font-bold tracking-[-0.02em] tabular-nums">
                {formatVND(s.net_revenue_vnd)}
              </span>
            </div>

            <div className="rounded-xl bg-white border border-[#E4E6E1] px-5 py-4 flex flex-col justify-between min-h-[100px]">
              <span className="text-xs font-medium text-[#5A645E]">Tổng tiền đã thu</span>
              <span className="mt-2.5 text-2xl font-bold tracking-[-0.02em] text-[#1E2521] tabular-nums">
                {formatVND(s.total_collected_vnd)}
              </span>
            </div>

            <div className="rounded-xl bg-white border border-[#E4E6E1] px-5 py-4 flex flex-col justify-between min-h-[100px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#5A645E]">Tổng tiền hoàn</span>
                <span className="text-xs font-medium text-[#6C7670] tabular-nums">
                  {s.refund_count} lượt
                </span>
              </div>
              <span className="mt-2.5 text-2xl font-bold tracking-[-0.02em] text-[#B42E2E] tabular-nums">
                {formatVND(s.total_refunded_vnd)}
              </span>
            </div>

            <div className="rounded-xl bg-white border border-[#E4E6E1] px-5 py-4 flex flex-col justify-between min-h-[92px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#5A645E]">Tiền mặt</span>
                <span className="text-xs font-semibold text-[#315C48] tabular-nums">
                  {cashPct}%
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold tracking-[-0.02em] text-[#1E2521] tabular-nums">
                  {formatVND(s.cash_vnd)}
                </span>
                <span className="text-xs text-[#6C7670] tabular-nums">
                  {s.cash_count} giao dịch
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-white border border-[#E4E6E1] px-5 py-4 flex flex-col justify-between min-h-[92px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#5A645E]">Chuyển khoản</span>
                <span className="text-xs font-semibold text-[#9A5008] tabular-nums">
                  {transferPct}%
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold tracking-[-0.02em] text-[#1E2521] tabular-nums">
                  {formatVND(s.transfer_vnd)}
                </span>
                <span className="text-xs text-[#6C7670] tabular-nums">
                  {s.transfer_count} giao dịch
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-white border border-[#E4E6E1] px-5 py-4 flex flex-col justify-between min-h-[92px]">
              <span className="text-xs font-medium text-[#5A645E]">Tổng số giao dịch</span>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold tracking-[-0.02em] text-[#1E2521] tabular-nums">
                  {s.total_transactions}
                </span>
                <span className="text-xs text-[#6C7670] tabular-nums">
                  {s.initial_count} mua mới, {s.extension_count} gia hạn
                </span>
              </div>
            </div>
          </section>

          {/* Service Package Performance — flat divided panel (zero nested cards) */}
          <section className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#EFEFE9] flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
              <h2 className="text-[15px] font-semibold text-[#1E2521]">
                Hiệu quả theo gói dịch vụ
              </h2>
              <div className="text-[13px] text-[#4A544E] tabular-nums">
                Tỷ lệ gia hạn:{' '}
                <strong className="font-semibold text-[#244736]">
                  {s.extension_rate !== null
                    ? `${(s.extension_rate * 100).toFixed(1).replace('.', ',')}%`
                    : '-'}
                </strong>{' '}
                <span className="text-[#4A544E]">
                  (tính trên số lượt mua mới)
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#EFEFE9]">
              {[
                {
                  name: 'Gói 1 tiếng (39k)',
                  initial: s.package_stats.initial_1h,
                  extension: s.package_stats.extension_1h,
                  revenue: s.package_stats.revenue_1h_vnd,
                },
                {
                  name: 'Gói 2 tiếng (59k)',
                  initial: s.package_stats.initial_2h,
                  extension: s.package_stats.extension_2h,
                  revenue: s.package_stats.revenue_2h_vnd,
                },
                {
                  name: 'Gói 3 tiếng (79k)',
                  initial: s.package_stats.initial_3h,
                  extension: s.package_stats.extension_3h,
                  revenue: s.package_stats.revenue_3h_vnd,
                },
              ].map((pkg) => (
                <div
                  key={pkg.name}
                  className="px-5 py-4 flex flex-col justify-between gap-3"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-[#1E2521]">
                      {pkg.name}
                    </span>
                    <span className="text-lg font-bold text-[#315C48] tabular-nums">
                      {formatVND(pkg.revenue)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-[#F2F2EC] text-xs tabular-nums">
                    <div>
                      <span className="text-[#6C7670] block">Mua ban đầu</span>
                      <strong className="mt-0.5 block text-sm font-semibold text-[#1E2521]">
                        {pkg.initial}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#6C7670] block">Gia hạn</span>
                      <strong className="mt-0.5 block text-sm font-semibold text-[#9A5008]">
                        {pkg.extension}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#6C7670] block">Tổng lượt</span>
                      <strong className="mt-0.5 block text-sm font-semibold text-[#1E2521]">
                        {pkg.initial + pkg.extension}
                      </strong>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Period Chart + Payment Structure */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
            <div className="lg:col-span-2 rounded-xl bg-white border border-[#E4E6E1] p-5 flex flex-col justify-between">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 mb-3">
                <div>
                  <h2 className="text-[15px] font-semibold text-[#1E2521]">
                    {chartMeta.title}
                  </h2>
                  <p className="text-xs text-[#5A645E] mt-0.5">{chartMeta.subtitle}</p>
                </div>

                {/* Interactive hover/tap inspector — quiet when idle, appears on hover/tap */}
                {(() => {
                  const activeRow =
                    chartMeta.rows.find((r) => r.key === inspectedBarKey) ?? null;
                  if (!activeRow) return null;
                  const periodPrefix =
                    dataset.period.type === 'daily'
                      ? `Khung ${activeRow.label}`
                      : dataset.period.type === 'yearly'
                        ? activeRow.label.replace(/^T(\d+)$/, 'Tháng $1')
                        : `Ngày ${activeRow.label}`;
                  return (
                    <div className="rounded-md bg-[#F7F7F4] border border-[#E4E6E1] px-3 py-1.5 text-xs flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                      <span className="font-semibold text-[#1E2521]">
                        {periodPrefix}
                      </span>
                      {activeRow.refunded_vnd > 0 && (
                        <>
                          <span className="text-[#5A645E]">
                            Thu <strong className="text-[#1E2521]">{formatVND(activeRow.collected_vnd)}</strong>
                          </span>
                          <span className="text-[#B42E2E]">
                            Hoàn -{formatVND(activeRow.refunded_vnd)}
                          </span>
                        </>
                      )}
                      <span className="text-[#315C48] font-semibold">
                        Thực thu {formatVND(activeRow.net_vnd)}
                      </span>
                      <span className="text-[#5A645E]">
                        ({activeRow.tx_count} giao dịch)
                      </span>
                    </div>
                  );
                })()}
              </div>

              <div className="h-52 flex items-end gap-1 sm:gap-2 pt-6 overflow-x-auto pb-1">
                {chartMeta.rows.map((row, idx) => {
                  const val =
                    dataset.period.type === 'daily'
                      ? row.collected_vnd
                      : Math.max(0, row.net_vnd);
                  const heightPx =
                    val > 0 ? Math.max(6, Math.round((val / maxBarValue) * 145)) : 2;
                  const showXLabel =
                    chartMeta.rows.length <= 14 ||
                    idx % 2 === 0 ||
                    idx === chartMeta.rows.length - 1;
                  const isSelected = inspectedBarKey === row.key;
                  return (
                    <button
                      key={row.key}
                      type="button"
                      onMouseEnter={() => setInspectedBarKey(row.key)}
                      onFocus={() => setInspectedBarKey(row.key)}
                      onClick={() =>
                        setInspectedBarKey((prev) => (prev === row.key ? null : row.key))
                      }
                      aria-label={`${row.label}: Doanh thu thực ${formatVND(row.net_vnd)}, ${row.tx_count} giao dịch`}
                      className="flex-1 min-w-[20px] flex flex-col items-center group cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-[#315C48]"
                    >
                      {chartMeta.rows.length <= 12 && val > 0 && (
                        <span className="text-[10px] font-semibold text-[#1E2521] tabular-nums mb-1">
                          {val >= 1_000_000
                            ? `${(val / 1_000_000).toFixed(1).replace('.', ',')}tr`
                            : `${Math.round(val / 1000)}N`}
                        </span>
                      )}
                      <motion.div
                        key={`${dataset.periodLabel}-${row.key}`}
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{
                          duration: 0.28,
                          delay: Math.min(idx * 0.012, 0.16),
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        style={{
                          height: `${heightPx}px`,
                          transformOrigin: 'bottom',
                        }}
                        className={cn(
                          'w-full max-w-[34px] rounded-t-md transition-colors duration-150',
                          val > 0
                            ? isSelected
                              ? 'bg-[#1E3F30]'
                              : 'bg-[#315C48] group-hover:bg-[#274A39]'
                            : isSelected
                              ? 'bg-[#C8CEC8]'
                              : 'bg-[#ECEEE9]'
                        )}
                      />
                      <span
                        className={cn(
                          'mt-2 text-[10px] font-medium tabular-nums h-4',
                          isSelected ? 'text-[#1E2521] font-semibold' : 'text-[#5A645E]'
                        )}
                      >
                        {showXLabel
                          ? dataset.period.type === 'yearly'
                            ? `T${idx + 1}`
                            : dataset.period.type === 'daily'
                              ? row.key
                              : row.label
                          : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Cash vs Transfer */}
            <div className="rounded-xl bg-white border border-[#E4E6E1] p-5 flex flex-col justify-between">
              <div>
                <h2 className="text-base font-semibold text-[#1F2622]">
                  Cơ cấu thanh toán
                </h2>
                <p className="text-xs text-[#5E6762] mt-0.5">
                  Tỷ trọng Tiền mặt và Chuyển khoản
                </p>
              </div>

              <div className="my-6 space-y-4">
                <div className="h-3.5 w-full rounded-full bg-[#EFEFEA] overflow-hidden flex">
                  {paymentTotal > 0 && (
                    <>
                      <div
                        style={{ width: `${cashPct}%` }}
                        className="h-full bg-[#315C48] transition-[width] duration-300 ease-out"
                      />
                      <div
                        style={{ width: `${transferPct}%` }}
                        className="h-full bg-[#D99A42] transition-[width] duration-300 ease-out"
                      />
                    </>
                  )}
                </div>

                <div className="space-y-2.5 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 text-[#454E49]">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#315C48]" />
                      Tiền mặt
                    </span>
                    <span className="font-semibold text-[#1F2622] tabular-nums">
                      {formatVND(s.cash_vnd)}{' '}
                      <span className="text-xs font-normal text-[#5E6762]">
                        ({cashPct}%)
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 text-[#454E49]">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#D99A42]" />
                      Chuyển khoản
                    </span>
                    <span className="font-semibold text-[#1F2622] tabular-nums">
                      {formatVND(s.transfer_vnd)}{' '}
                      <span className="text-xs font-normal text-[#5E6762]">
                        ({transferPct}%)
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-[#EFEFEA] flex items-center justify-between text-xs text-[#5E6762]">
                <span>Tỷ lệ hoàn tiền</span>
                <span className="font-semibold text-[#1F2622] tabular-nums">
                  {s.refund_rate !== null
                    ? `${(s.refund_rate * 100).toFixed(1).replace('.', ',')}%`
                    : '-'}
                </span>
              </div>
            </div>
          </div>

          {/* Paginated Reconciliation Tables (Transactions & Refunds) */}
          <section className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#ECECE6] flex items-center justify-between gap-3">
              <SegmentedTabs
                layoutId="reports-detail-tab"
                ariaLabel="Chi tiết giao dịch và hoàn tiền"
                surface="muted"
                value={detailTab}
                onChange={setDetailTab}
                options={[
                  { id: 'transactions', label: `Giao dịch (${dataset.transactions.length})` },
                  { id: 'refunds', label: `Hoàn tiền (${dataset.refunds.length})` },
                ]}
              />
            </div>

            {detailTab === 'transactions' ? (
              dataset.transactions.length === 0 ? (
                <div className="py-12 px-4 text-center text-sm text-[#5E6762]">
                  Không có giao dịch nào trong kỳ báo cáo này.
                </div>
              ) : (
                <>
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#ECECE6] bg-[#FAF9F6] text-xs font-semibold text-[#55605A]">
                          <th className="py-3 px-4">Mã giao dịch</th>
                          <th className="py-3 px-4">Thời điểm</th>
                          <th className="py-3 px-4">Loại</th>
                          <th className="py-3 px-4">Gói</th>
                          <th className="py-3 px-4">Phương thức</th>
                          <th className="py-3 px-4 text-right">Số tiền</th>
                          <th className="py-3 px-4 text-right">Hoàn</th>
                          <th className="py-3 px-4 text-right">Phiếu</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0EFEA] text-sm">
                        {pagedTransactions.map((tx) => (
                          <tr key={tx.id} className="hover:bg-[#FAF9F6]">
                            <td className="py-3 px-4 font-mono text-xs font-semibold text-[#1F2622]">
                              {tx.tx_code}
                              <span className="block font-sans font-normal text-[11px] text-[#626B66]">
                                Thẻ {tx.mica_code}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs text-[#3C4540] tabular-nums">
                              {formatDateTimeHCM(tx.paid_at)}
                            </td>
                            <td className="py-3 px-4">
                              <StatusBadge kind={tx.type} />
                            </td>
                            <td className="py-3 px-4 text-xs font-medium text-[#1F2622]">
                              {tx.package_name}
                            </td>
                            <td className="py-3 px-4 text-xs font-medium text-[#3C4540]">
                              {PAYMENT_METHOD_LABELS[tx.payment_method]}
                            </td>
                            <td className="py-3 px-4 text-right font-semibold text-[#315C48] tabular-nums">
                              {formatVND(tx.amount_vnd)}
                            </td>
                            <td className="py-3 px-4 text-right tabular-nums">
                              {tx.refunded_vnd > 0 ? (
                                <span className="font-semibold text-[#B83232]">
                                  -{formatVND(tx.refunded_vnd)}
                                </span>
                              ) : (
                                <span className="text-xs text-[#8E9691]">-</span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {tx.receipt && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  leftIcon={<QrCode className="h-3.5 w-3.5" />}
                                  onClick={() => setSelectedReceipt(tx.receipt!)}
                                >
                                  QR
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="md:hidden divide-y divide-[#EFEFEA]">
                    {pagedTransactions.map((tx) => (
                      <div key={tx.id} className="p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-[15px] text-[#1F2622] tabular-nums">
                                Thẻ {tx.mica_code}
                              </span>
                              <StatusBadge kind={tx.type} />
                            </div>
                            <span className="block font-mono text-[11px] text-[#626B66] mt-0.5 truncate">
                              {tx.tx_code}
                            </span>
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

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#3C4540]">
                          <span className="font-medium text-[#1F2622]">{tx.package_name}</span>
                          <span className="text-[#D4D6CE]" aria-hidden="true">
                            |
                          </span>
                          <span className="font-medium">
                            {PAYMENT_METHOD_LABELS[tx.payment_method]}
                          </span>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-[#F2F2EC] text-xs">
                          <span className="text-[#626B66] tabular-nums">
                            {formatDateTimeHCM(tx.paid_at)}
                          </span>
                          {tx.receipt && (
                            <Button
                              variant="subtle"
                              size="sm"
                              leftIcon={<QrCode className="h-3.5 w-3.5" />}
                              onClick={() => setSelectedReceipt(tx.receipt!)}
                            >
                              Xem QR
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <Pagination
                    page={page}
                    pageSize={pageSize}
                    totalItems={dataset.transactions.length}
                    onPageChange={setPage}
                    onPageSizeChange={setPageSize}
                  />
                </>
              )
            ) : dataset.refunds.length === 0 ? (
              <div className="py-12 px-4 text-center text-sm text-[#5E6762]">
                Không có khoản hoàn tiền nào trong kỳ báo cáo này.
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#ECEEE9] bg-[#F7F7F4] text-xs font-semibold text-[#5A645E]">
                        <th className="py-3 px-4">Mã hoàn tiền</th>
                        <th className="py-3 px-4">Mã GD gốc</th>
                        <th className="py-3 px-4">Thẻ</th>
                        <th className="py-3 px-4">Thời điểm hoàn</th>
                        <th className="py-3 px-4">Lý do / Ghi chú</th>
                        <th className="py-3 px-4 text-right">Số tiền hoàn</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EFEA] text-sm">
                      {pagedRefunds.map((ref) => (
                        <tr key={ref.id} className="hover:bg-[#F7F7F4]">
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-[#1E2521]">
                            {ref.refund_code}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#4F5853]">
                            {ref.tx_code}
                          </td>
                          <td className="py-3 px-4 text-xs font-medium text-[#1E2521] tabular-nums">
                            Thẻ {ref.mica_code}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#3C4540] tabular-nums">
                            {formatDateTimeHCM(ref.refunded_at)}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#4F5853]">
                            {[ref.cancel_reason, ref.note].filter(Boolean).join(': ') || '-'}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-[#B42E2E] tabular-nums">
                            -{formatVND(ref.amount_vnd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Card View for Refunds */}
                <div className="md:hidden divide-y divide-[#EFEFE9]">
                  {pagedRefunds.map((ref) => (
                    <div key={ref.id} className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="block font-bold text-[15px] text-[#1E2521] tabular-nums leading-tight">
                            Thẻ {ref.mica_code}
                          </span>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#5A645E]">
                            <span>{ref.refund_code}</span>
                            <span className="text-[#D4D6CE]" aria-hidden="true">
                              |
                            </span>
                            <span>{ref.tx_code}</span>
                          </div>
                        </div>
                        <span className="text-base font-bold text-[#B42E2E] tabular-nums shrink-0">
                          -{formatVND(ref.amount_vnd)}
                        </span>
                      </div>
                      {(ref.cancel_reason || ref.note) && (
                        <p className="text-xs text-[#4F5853] leading-relaxed">
                          {[ref.cancel_reason, ref.note].filter(Boolean).join(': ')}
                        </p>
                      )}
                      <div className="pt-2 border-t border-[#F2F2EC] text-xs text-[#626B66] tabular-nums">
                        {formatDateTimeHCM(ref.refunded_at)}
                      </div>
                    </div>
                  ))}
                </div>

                <Pagination
                  page={page}
                  pageSize={pageSize}
                  totalItems={dataset.refunds.length}
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                />
              </>
            )}
          </section>
        </>
      )}

      <ExportExcelModal
        open={exportModalOpen}
        initialPeriod={activePeriod}
        onClose={() => setExportModalOpen(false)}
      />

      <ReceiptQRModal
        receipt={selectedReceipt}
        isJustPaid={false}
        onClose={() => setSelectedReceipt(null)}
      />
        </>
      )}
    </div>
  );
}
