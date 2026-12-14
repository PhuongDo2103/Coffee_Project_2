import { Refund, TransactionWithReceipt } from '@/types/database';
import {
  formatDateHCM,
  formatExcelDateTimeHCM,
  formatShortDateFromKey,
  getDaysInMonth,
  getHCMCustomRangeExclusive,
  getHCMDateKey,
  getHCMDayRangeExclusive,
  getHCMHour,
  getHCMMonthRangeExclusive,
  getHCMWeekdayIndex,
  getHCMYearRangeExclusive,
  listDateKeysInRange,
} from '@/lib/time';

export type ReportPeriodSpec =
  | { type: 'daily'; date: string } // YYYY-MM-DD
  | { type: 'monthly'; year: number; month: number } // month: 1..12
  | { type: 'yearly'; year: number }
  | { type: 'custom'; fromDate: string; toDate: string }; // YYYY-MM-DD

export interface ReportRefundRow extends Refund {
  tx_code: string;
  session_code: string;
  mica_code: string;
  cancel_reason: string | null;
}

export interface TimeBucketRow {
  key: string;
  label: string;
  collected_vnd: number;
  refunded_vnd: number;
  net_vnd: number;
  tx_count: number;
  refund_count: number;
}

export interface PackageStats {
  initial_1h: number;
  extension_1h: number;
  revenue_1h_vnd: number;
  initial_2h: number;
  extension_2h: number;
  revenue_2h_vnd: number;
  initial_3h: number;
  extension_3h: number;
  revenue_3h_vnd: number;
}

export interface ReportSummary {
  total_collected_vnd: number;
  total_refunded_vnd: number;
  net_revenue_vnd: number;
  cash_vnd: number;
  cash_count: number;
  transfer_vnd: number;
  transfer_count: number;
  total_transactions: number;
  initial_count: number;
  extension_count: number;
  /** extension_count / initial_count (transaction ratio, NOT returning-customer rate). Null when initial_count === 0. */
  extension_rate: number | null;
  refund_count: number;
  /** total_refunded_vnd / total_collected_vnd. Null when total_collected_vnd === 0. */
  refund_rate: number | null;
  active_days_count: number;
  package_stats: PackageStats;
}

export interface ReportDataset {
  period: ReportPeriodSpec;
  periodLabel: string;
  /** Explicit status when period has not ended yet (e.g., "Dữ liệu lũy kế đến 10/12/2026") */
  isIncompletePeriod: boolean;
  periodDisplayWithStatus: string;
  incompleteNote: string | null;
  fileName: string;
  fromIso: string;
  toExclusiveIso: string;
  generatedAtIso: string;
  summary: ReportSummary;
  hourly_series: TimeBucketRow[]; // 24 hours (00..23)
  daily_series: TimeBucketRow[]; // all days in month or custom range
  monthly_series: TimeBucketRow[]; // 12 months (01..12)
  weekday_series: TimeBucketRow[]; // 7 weekdays (Thứ 2 .. Chủ nhật)
  showWeekdayAnalysis: boolean;
  transactions: TransactionWithReceipt[];
  refunds: ReportRefundRow[];
}

const WEEKDAY_LABELS = [
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7',
  'Chủ nhật',
];

export function getReportFileName(period: ReportPeriodSpec): string {
  switch (period.type) {
    case 'daily':
      return `CaPheHocBai_BaoCaoNgay_${period.date}.xlsx`;
    case 'monthly': {
      const mm = String(period.month).padStart(2, '0');
      return `CaPheHocBai_BaoCaoThang_${period.year}-${mm}.xlsx`;
    }
    case 'yearly':
      return `CaPheHocBai_BaoCaoNam_${period.year}.xlsx`;
    case 'custom': {
      const safeFrom = period.fromDate <= period.toDate ? period.fromDate : period.toDate;
      const safeTo = period.toDate >= period.fromDate ? period.toDate : period.fromDate;
      return `CaPheHocBai_BaoCaoTuyChon_${safeFrom}_den_${safeTo}.xlsx`;
    }
  }
}

export function getReportPeriodLabel(period: ReportPeriodSpec): string {
  switch (period.type) {
    case 'daily': {
      const [y, m, d] = period.date.split('-');
      return `${d}/${m}/${y}`;
    }
    case 'monthly':
      return `Tháng ${String(period.month).padStart(2, '0')}/${period.year}`;
    case 'yearly':
      return `Năm ${period.year}`;
    case 'custom': {
      const safeFrom = period.fromDate <= period.toDate ? period.fromDate : period.toDate;
      const safeTo = period.toDate >= period.fromDate ? period.toDate : period.fromDate;
      const [y1, m1, d1] = safeFrom.split('-');
      const [y2, m2, d2] = safeTo.split('-');
      return `${d1}/${m1}/${y1} – ${d2}/${m2}/${y2}`;
    }
  }
}

export function resolveReportRange(period: ReportPeriodSpec): {
  fromIso: string;
  toExclusiveIso: string;
} {
  switch (period.type) {
    case 'daily': {
      const r = getHCMDayRangeExclusive(period.date);
      return { fromIso: r.from, toExclusiveIso: r.to };
    }
    case 'monthly': {
      const monthKey = `${period.year}-${String(period.month).padStart(2, '0')}`;
      const r = getHCMMonthRangeExclusive(monthKey);
      return { fromIso: r.from, toExclusiveIso: r.to };
    }
    case 'yearly': {
      const r = getHCMYearRangeExclusive(period.year);
      return { fromIso: r.from, toExclusiveIso: r.to };
    }
    case 'custom': {
      const r = getHCMCustomRangeExclusive(period.fromDate, period.toDate);
      return { fromIso: r.from, toExclusiveIso: r.to };
    }
  }
}

/**
 * Pure calculation engine for Daily, Monthly, Yearly, and Custom reports.
 * Strictly follows CoffeeTime revenue rules:
 * - Transactions counted by paid_at in [from, to)
 * - Refunds counted by refunded_at in [from, to)
 * - Net revenue = total_collected_vnd - total_refunded_vnd
 * - Package revenue summed directly from tx.amount_vnd (exact parity with Transactions)
 * - Incomplete period detected when generatedAt < toExclusive (and generatedAt >= from)
 */
export function buildReportDataset(params: {
  period: ReportPeriodSpec;
  fromIso: string;
  toExclusiveIso: string;
  generatedAtIso: string;
  transactions: TransactionWithReceipt[];
  refunds: ReportRefundRow[];
}): ReportDataset {
  const { period, fromIso, toExclusiveIso, generatedAtIso, transactions, refunds } = params;

  let total_collected_vnd = 0;
  let cash_vnd = 0;
  let cash_count = 0;
  let transfer_vnd = 0;
  let transfer_count = 0;

  const package_stats: PackageStats = {
    initial_1h: 0,
    extension_1h: 0,
    revenue_1h_vnd: 0,
    initial_2h: 0,
    extension_2h: 0,
    revenue_2h_vnd: 0,
    initial_3h: 0,
    extension_3h: 0,
    revenue_3h_vnd: 0,
  };

  const activeDayKeys = new Set<string>();

  for (const tx of transactions) {
    total_collected_vnd += tx.amount_vnd;
    activeDayKeys.add(getHCMDateKey(tx.paid_at));

    if (tx.payment_method === 'cash') {
      cash_vnd += tx.amount_vnd;
      cash_count += 1;
    } else {
      transfer_vnd += tx.amount_vnd;
      transfer_count += 1;
    }

    if (tx.package_code === '1h') {
      package_stats.revenue_1h_vnd += tx.amount_vnd;
      if (tx.type === 'initial') package_stats.initial_1h += 1;
      else package_stats.extension_1h += 1;
    } else if (tx.package_code === '2h') {
      package_stats.revenue_2h_vnd += tx.amount_vnd;
      if (tx.type === 'initial') package_stats.initial_2h += 1;
      else package_stats.extension_2h += 1;
    } else if (tx.package_code === '3h') {
      package_stats.revenue_3h_vnd += tx.amount_vnd;
      if (tx.type === 'initial') package_stats.initial_3h += 1;
      else package_stats.extension_3h += 1;
    }
  }

  let total_refunded_vnd = 0;
  for (const ref of refunds) {
    total_refunded_vnd += ref.amount_vnd;
  }

  const net_revenue_vnd = total_collected_vnd - total_refunded_vnd;
  const initial_count =
    package_stats.initial_1h + package_stats.initial_2h + package_stats.initial_3h;
  const extension_count =
    package_stats.extension_1h + package_stats.extension_2h + package_stats.extension_3h;
  const extension_rate = initial_count > 0 ? extension_count / initial_count : null;
  const refund_rate =
    total_collected_vnd > 0 ? total_refunded_vnd / total_collected_vnd : null;

  const summary: ReportSummary = {
    total_collected_vnd,
    total_refunded_vnd,
    net_revenue_vnd,
    cash_vnd,
    cash_count,
    transfer_vnd,
    transfer_count,
    total_transactions: transactions.length,
    initial_count,
    extension_count,
    extension_rate,
    refund_count: refunds.length,
    refund_rate,
    active_days_count: activeDayKeys.size,
    package_stats,
  };

  // Detect incomplete (ongoing) period so it is NEVER presented as a closed period
  const genMs = Date.parse(generatedAtIso);
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toExclusiveIso);
  const isIncompletePeriod = genMs >= fromMs && genMs < toMs;
  const periodLabel = getReportPeriodLabel(period);
  const incompleteNote = isIncompletePeriod
    ? period.type === 'daily'
      ? `Dữ liệu lũy kế đến ${formatExcelDateTimeHCM(generatedAtIso)}`
      : `Dữ liệu lũy kế đến ${formatDateHCM(generatedAtIso)}`
    : null;
  const periodDisplayWithStatus = incompleteNote
    ? `${periodLabel} (${incompleteNote})`
    : periodLabel;

  // 1. Hourly Series (00..23) — 24 buckets for Daily report
  const hourly_series: TimeBucketRow[] = Array.from({ length: 24 }, (_, h) => ({
    key: String(h).padStart(2, '0'),
    label: `${String(h).padStart(2, '0')}:00`,
    collected_vnd: 0,
    refunded_vnd: 0,
    net_vnd: 0,
    tx_count: 0,
    refund_count: 0,
  }));

  if (period.type === 'daily') {
    for (const tx of transactions) {
      const h = getHCMHour(tx.paid_at);
      hourly_series[h].collected_vnd += tx.amount_vnd;
      hourly_series[h].tx_count += 1;
    }
    for (const ref of refunds) {
      const h = getHCMHour(ref.refunded_at);
      hourly_series[h].refunded_vnd += ref.amount_vnd;
      hourly_series[h].refund_count += 1;
    }
    for (const row of hourly_series) {
      row.net_vnd = row.collected_vnd - row.refunded_vnd;
    }
  }

  // 2. Daily Series — full days for Monthly (1..lastDay) or Custom (fromDate..toDate)
  let dailyKeys: string[] = [];
  if (period.type === 'monthly') {
    const days = getDaysInMonth(period.year, period.month);
    const mm = String(period.month).padStart(2, '0');
    dailyKeys = Array.from(
      { length: days },
      (_, i) => `${period.year}-${mm}-${String(i + 1).padStart(2, '0')}`
    );
  } else if (period.type === 'custom') {
    dailyKeys = listDateKeysInRange(period.fromDate, period.toDate);
  } else if (period.type === 'daily') {
    dailyKeys = [period.date];
  }

  const dailyMap = new Map<string, TimeBucketRow>();
  for (const dk of dailyKeys) {
    dailyMap.set(dk, {
      key: dk,
      label: period.type === 'monthly' ? dk.slice(8, 10) : formatShortDateFromKey(dk),
      collected_vnd: 0,
      refunded_vnd: 0,
      net_vnd: 0,
      tx_count: 0,
      refund_count: 0,
    });
  }

  if (dailyKeys.length > 0) {
    for (const tx of transactions) {
      const dk = getHCMDateKey(tx.paid_at);
      const bucket = dailyMap.get(dk);
      if (bucket) {
        bucket.collected_vnd += tx.amount_vnd;
        bucket.tx_count += 1;
      }
    }
    for (const ref of refunds) {
      const dk = getHCMDateKey(ref.refunded_at);
      const bucket = dailyMap.get(dk);
      if (bucket) {
        bucket.refunded_vnd += ref.amount_vnd;
        bucket.refund_count += 1;
      }
    }
    for (const bucket of dailyMap.values()) {
      bucket.net_vnd = bucket.collected_vnd - bucket.refunded_vnd;
    }
  }
  const daily_series = Array.from(dailyMap.values());

  // 3. Monthly Series — always 12 months (Tháng 1..Tháng 12) for Yearly report
  const yearVal = period.type === 'yearly' ? period.year : 2026;
  const monthly_series: TimeBucketRow[] = Array.from({ length: 12 }, (_, idx) => {
    const mm = String(idx + 1).padStart(2, '0');
    return {
      key: `${yearVal}-${mm}`,
      label: `Tháng ${idx + 1}`,
      collected_vnd: 0,
      refunded_vnd: 0,
      net_vnd: 0,
      tx_count: 0,
      refund_count: 0,
    };
  });

  if (period.type === 'yearly') {
    for (const tx of transactions) {
      const mIdx = Number(getHCMDateKey(tx.paid_at).slice(5, 7)) - 1;
      if (mIdx >= 0 && mIdx < 12) {
        monthly_series[mIdx].collected_vnd += tx.amount_vnd;
        monthly_series[mIdx].tx_count += 1;
      }
    }
    for (const ref of refunds) {
      const mIdx = Number(getHCMDateKey(ref.refunded_at).slice(5, 7)) - 1;
      if (mIdx >= 0 && mIdx < 12) {
        monthly_series[mIdx].refunded_vnd += ref.amount_vnd;
        monthly_series[mIdx].refund_count += 1;
      }
    }
    for (const row of monthly_series) {
      row.net_vnd = row.collected_vnd - row.refunded_vnd;
    }
  }

  // 4. Weekday Series (Thứ 2 .. Chủ nhật) — meaningful for Monthly & Yearly when >= 5 active days
  const weekday_series: TimeBucketRow[] = WEEKDAY_LABELS.map((label, idx) => ({
    key: String(idx + 1),
    label,
    collected_vnd: 0,
    refunded_vnd: 0,
    net_vnd: 0,
    tx_count: 0,
    refund_count: 0,
  }));

  for (const tx of transactions) {
    const wd = getHCMWeekdayIndex(tx.paid_at);
    weekday_series[wd].collected_vnd += tx.amount_vnd;
    weekday_series[wd].tx_count += 1;
  }
  for (const ref of refunds) {
    const wd = getHCMWeekdayIndex(ref.refunded_at);
    weekday_series[wd].refunded_vnd += ref.amount_vnd;
    weekday_series[wd].refund_count += 1;
  }
  for (const row of weekday_series) {
    row.net_vnd = row.collected_vnd - row.refunded_vnd;
  }

  const showWeekdayAnalysis =
    (period.type === 'monthly' || period.type === 'yearly') &&
    activeDayKeys.size >= 5;

  return {
    period,
    periodLabel,
    isIncompletePeriod,
    periodDisplayWithStatus,
    incompleteNote,
    fileName: getReportFileName(period),
    fromIso,
    toExclusiveIso,
    generatedAtIso,
    summary,
    hourly_series,
    daily_series,
    monthly_series,
    weekday_series,
    showWeekdayAnalysis,
    transactions,
    refunds,
  };
}
