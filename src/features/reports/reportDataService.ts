import { dataRepository } from '@/lib/data/repository';
import { serverClock } from '@/lib/time';
import {
  buildReportDataset,
  ReportDataset,
  ReportPeriodSpec,
  resolveReportRange,
} from './reportCalculations';

/**
 * Fetches & aggregates report data for Daily, Monthly, Yearly, or Custom periods
 * directly from Supabase via `/api/reports/records`.
 */
export async function fetchReportDataset(
  period: ReportPeriodSpec
): Promise<ReportDataset> {
  const { fromIso, toExclusiveIso } = resolveReportRange(period);

  const { transactions, refunds, serverTime } = await dataRepository.queryReportRecords(
    fromIso,
    toExclusiveIso
  );

  return buildReportDataset({
    period,
    fromIso,
    toExclusiveIso,
    generatedAtIso: serverTime ?? serverClock.nowIso(),
    transactions,
    refunds,
  });
}
