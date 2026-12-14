import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { PACKAGE_CODES, SERVICE_PACKAGES } from '@/lib/constants';
import {
  cancelSessionSchema,
  extendSessionSchema,
  packageCodeSchema,
  startSessionSchema,
} from '@/lib/schemas';
import {
  buildReportDataset,
  resolveReportRange,
} from '@/features/reports/reportCalculations';
import { buildReportWorkbook } from '@/features/reports/excel/excelExportService';
import { TransactionWithReceipt } from '@/types/database';
import { ReportRefundRecord } from '@/lib/data/repository';

describe('3-Package Pricing & Schemas (1h=39k, 2h=59k, 3h=79k)', () => {
  it('exposes exactly 3 packages with exact duration and VND prices', () => {
    expect(PACKAGE_CODES).toEqual(['1h', '2h', '3h']);
    expect(SERVICE_PACKAGES['1h']).toMatchObject({
      code: '1h',
      duration_minutes: 60,
      price_vnd: 39000,
    });
    expect(SERVICE_PACKAGES['2h']).toMatchObject({
      code: '2h',
      duration_minutes: 120,
      price_vnd: 59000,
    });
    expect(SERVICE_PACKAGES['3h']).toMatchObject({
      code: '3h',
      duration_minutes: 180,
      price_vnd: 79000,
    });
  });

  it('validates package codes strictly and rejects legacy 4h', () => {
    expect(packageCodeSchema.safeParse('1h').success).toBe(true);
    expect(packageCodeSchema.safeParse('2h').success).toBe(true);
    expect(packageCodeSchema.safeParse('3h').success).toBe(true);
    expect(packageCodeSchema.safeParse('4h').success).toBe(false);
  });

  it('validates start, extend, and cancel session schemas', () => {
    expect(
      startSessionSchema.safeParse({
        mica_id: 5,
        package_code: '2h',
        payment_method: 'transfer',
        idempotency_key: '11111111-1111-4111-8111-111111111111',
      }).success
    ).toBe(true);

    expect(
      extendSessionSchema.safeParse({
        session_id: 'sess-1',
        package_code: '3h',
        payment_method: 'cash',
        idempotency_key: '22222222-2222-4222-8222-222222222222',
      }).success
    ).toBe(true);

    expect(
      cancelSessionSchema.safeParse({
        session_id: 'sess-1',
        reason_code: 'other',
        custom_reason: 'ab',
        has_refund: false,
      }).success
    ).toBe(false);

    expect(
      cancelSessionSchema.safeParse({
        session_id: 'sess-1',
        reason_code: 'staff_mistake',
        has_refund: true,
        refund_amount_vnd: 59000,
      }).success
    ).toBe(true);
  });
});

function makeTx(overrides: Partial<TransactionWithReceipt> & { id: string }): TransactionWithReceipt {
  const pkg = SERVICE_PACKAGES[overrides.package_code ?? '1h'];
  return {
    tx_code: `GD-${overrides.id}`,
    session_id: `sess-${overrides.id}`,
    session_code: `PH-${overrides.id}`,
    mica_code: '01',
    type: 'initial',
    package_code: pkg.code,
    package_name: pkg.name,
    amount_vnd: pkg.price_vnd,
    payment_method: 'cash',
    paid_at: '2026-12-10T03:00:00.000Z', // 10:00 VN
    period_start: '2026-12-10T03:00:00.000Z',
    period_end: '2026-12-10T04:00:00.000Z',
    status: 'completed',
    idempotency_key: `idem-${overrides.id}`,
    created_by: 'owner',
    receipt: null,
    refunded_vnd: 0,
    ...overrides,
  };
}

describe('Revenue Report Calculations & 4 Excel Templates (3 Packages)', () => {
  const sampleTxs: TransactionWithReceipt[] = [
    makeTx({ id: '1', package_code: '1h', payment_method: 'cash', type: 'initial', paid_at: '2026-12-10T02:30:00.000Z' }),
    makeTx({ id: '2', package_code: '2h', payment_method: 'transfer', type: 'initial', paid_at: '2026-12-10T04:00:00.000Z' }),
    makeTx({ id: '3', package_code: '3h', payment_method: 'transfer', type: 'extension', paid_at: '2026-12-10T06:00:00.000Z' }),
  ];
  const sampleRefunds: ReportRefundRecord[] = [
    {
      id: 'rf-1',
      refund_code: 'HT-20261210-001',
      transaction_id: '2',
      session_id: 'sess-2',
      amount_vnd: 20000,
      refunded_at: '2026-12-10T05:00:00.000Z',
      note: 'Hoàn một phần',
      created_by: 'owner',
      tx_code: 'GD-2',
      session_code: 'PH-2',
      mica_code: '01',
      cancel_reason: 'Khách đổi lịch',
    },
  ];

  it('reconciles 3-package breakdown, cash/transfer, and net revenue', () => {
    const period = { type: 'daily' as const, date: '2026-12-10' };
    const { fromIso, toExclusiveIso } = resolveReportRange(period);
    const ds = buildReportDataset({
      period,
      fromIso,
      toExclusiveIso,
      generatedAtIso: '2026-12-11T00:00:00.000Z',
      transactions: sampleTxs,
      refunds: sampleRefunds,
    });

    const p = ds.summary.package_stats;
    expect(ds.summary.total_collected_vnd).toBe(39000 + 59000 + 79000);
    expect(ds.summary.total_refunded_vnd).toBe(20000);
    expect(ds.summary.net_revenue_vnd).toBe(157000);
    expect(p.revenue_1h_vnd + p.revenue_2h_vnd + p.revenue_3h_vnd).toBe(
      ds.summary.total_collected_vnd
    );
    expect(p.initial_1h).toBe(1);
    expect(p.initial_2h).toBe(1);
    expect(p.extension_3h).toBe(1);
  });

  it('generates valid Excel workbooks for all 4 report modes (daily, monthly, yearly, custom)', async () => {
    const periods = [
      { type: 'daily' as const, date: '2026-12-10' },
      { type: 'monthly' as const, year: 2026, month: 12 },
      { type: 'yearly' as const, year: 2026 },
      { type: 'custom' as const, fromDate: '2026-12-01', toDate: '2026-12-15' },
    ];

    for (const period of periods) {
      const { fromIso, toExclusiveIso } = resolveReportRange(period);
      const ds = buildReportDataset({
        period,
        fromIso,
        toExclusiveIso,
        generatedAtIso: '2026-12-20T00:00:00.000Z',
        transactions: sampleTxs,
        refunds: sampleRefunds,
      });
      const wb = await buildReportWorkbook(ds);
      const buf = await wb.xlsx.writeBuffer();
      const loaded = new ExcelJS.Workbook();
      await loaded.xlsx.load(buf);
      expect(loaded.worksheets.length).toBeGreaterThanOrEqual(3);
    }
  });
});
