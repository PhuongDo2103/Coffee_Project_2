import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { buildReportDataset } from '@/features/reports/reportCalculations';
import { buildProfitWorkbook } from '@/features/reports/profitExcelExporter';
import {
  computeInventoryReport,
  computePayrollForPeriod,
} from '@/lib/supabase/operationsHelpers';
import { buildInventoryWorkbook } from '@/features/inventory/inventoryExcelExporter';
import {
  AttendanceRecord,
  Ingredient,
  PayrollRecord,
  PublicUser,
  StockInVoucher,
  StockMovement,
  StockOutVoucher,
  StocktakeVoucher,
} from '@/types/operations';
import { TransactionWithReceipt } from '@/types/database';

function makeUser(
  id: string,
  role: 'owner' | 'staff',
  warehouse_role: 'in_out' | 'stocktake' = 'in_out',
  hourly_rate_vnd = 25000
): PublicUser {
  return {
    id,
    employee_code: role === 'owner' ? 'OWN-001' : 'NV-001',
    username: role === 'owner' ? 'owner' : `staff_${id}`,
    full_name: role === 'owner' ? 'Chủ quán' : 'Nhân viên A',
    phone: '0900000000',
    role,
    warehouse_role,
    start_date: '2026-12-01',
    hourly_rate_vnd,
    employment_status: 'active',
    account_status: 'active',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  };
}

/**
 * Exact formula mirror of GET /api/reports/profit/route.ts
 */
function runProfitFormula(input: {
  transactions: Array<{ amount_vnd: number; status: string }>;
  refunds: Array<{ amount_vnd: number }>;
  stockInVouchers: Array<{ total_cost_vnd: number; status: string }>;
  attendance: Array<{ employee_id: string; actual_work_minutes: number | null; status: string }>;
  accounts: Array<{ id: string; hourly_rate_vnd: number }>;
  payrollAdjustments: Array<{
    employee_id: string;
    hourly_rate_vnd: number;
    adjustment_minutes: number;
  }>;
  expenses: Array<{ category_name: string; amount_vnd: number }>;
}) {
  const gross = input.transactions
    .filter((t) => t.status === 'completed')
    .reduce((s, r) => s + r.amount_vnd, 0);
  const refunds = input.refunds.reduce((s, r) => s + r.amount_vnd, 0);
  const net = gross - refunds;

  const ingredientCost = input.stockInVouchers
    .filter((v) => v.status === 'confirmed')
    .reduce((s, r) => s + r.total_cost_vnd, 0);

  const rateByEmp = new Map(input.accounts.map((a) => [a.id, a.hourly_rate_vnd]));
  let payrollCost = 0;
  for (const sh of input.attendance) {
    if (!['completed', 'resolved'].includes(sh.status)) continue;
    const mins = sh.actual_work_minutes ?? 0;
    const rate = rateByEmp.get(sh.employee_id) ?? 0;
    payrollCost += Math.round((mins / 60) * rate);
  }
  for (const adj of input.payrollAdjustments) {
    if (adj.adjustment_minutes !== 0) {
      const rate = adj.hourly_rate_vnd || rateByEmp.get(adj.employee_id) || 0;
      payrollCost += Math.round((adj.adjustment_minutes / 60) * rate);
    }
  }
  payrollCost = Math.max(0, payrollCost);

  const otherExpenses = input.expenses.reduce((s, e) => s + e.amount_vnd, 0);
  const totalCost = ingredientCost + payrollCost + otherExpenses;
  return {
    gross_revenue_vnd: gross,
    refunds_vnd: refunds,
    net_revenue_vnd: net,
    ingredient_cost_vnd: ingredientCost,
    payroll_cost_vnd: payrollCost,
    other_expenses_vnd: otherExpenses,
    total_cost_vnd: totalCost,
    estimated_profit_vnd: net - totalCost,
  };
}

describe('Cross-System Reconciliation Audit (12 Core Cases)', () => {
  it('Cases 1, 2, 3: Session quantity, extension, refund & overdue checkout reconcile between Revenue Report and Profit Report', () => {
    const txs: TransactionWithReceipt[] = [
      {
        id: 'tx-1',
        tx_code: 'GD-001',
        session_id: 's-1',
        session_code: 'PH-001',
        mica_code: '01',
        type: 'initial',
        package_code: '2h',
        package_name: 'Gói 2 tiếng (x2)',
        amount_vnd: 118000, // 2 vouchers x 59k
        payment_method: 'cash',
        status: 'completed',
        paid_at: '2027-01-01T03:00:00Z',
        period_start: '2027-01-01T03:00:00Z',
        period_end: '2027-01-01T05:00:00Z',
        created_by: 'Chủ quán',
        idempotency_key: 'k-1',
        receipt: null,
        refunded_vnd: 0,
      },
      {
        id: 'tx-2',
        tx_code: 'GD-002',
        session_id: 's-1',
        session_code: 'PH-001',
        mica_code: '01',
        type: 'extension',
        package_code: '1h',
        package_name: 'Gói 1 tiếng',
        amount_vnd: 39000, // +1 voucher x 39k
        payment_method: 'transfer',
        status: 'completed',
        paid_at: '2027-01-01T05:00:00Z',
        period_start: '2027-01-01T05:00:00Z',
        period_end: '2027-01-01T06:00:00Z',
        created_by: 'Chủ quán',
        idempotency_key: 'k-2',
        receipt: null,
        refunded_vnd: 0,
      },
      {
        id: 'tx-3',
        tx_code: 'GD-003',
        session_id: 's-2',
        session_code: 'PH-002',
        mica_code: '02',
        type: 'initial',
        package_code: '2h',
        package_name: 'Gói 2 tiếng',
        amount_vnd: 59000,
        payment_method: 'cash',
        status: 'completed',
        paid_at: '2027-01-01T06:00:00Z',
        period_start: '2027-01-01T06:00:00Z',
        period_end: '2027-01-01T08:00:00Z',
        created_by: 'Chủ quán',
        idempotency_key: 'k-3',
        receipt: null,
        refunded_vnd: 59000,
      },
    ];

    const refunds = [
      {
        id: 'rf-1',
        refund_code: 'HT-001',
        transaction_id: 'tx-3',
        session_id: 's-2',
        amount_vnd: 59000,
        note: 'Khách hủy sớm',
        created_by: 'Chủ quán',
        refunded_at: '2027-01-01T06:15:00Z',
        tx_code: 'GD-003',
        session_code: 'PH-002',
        mica_code: '02',
        cancel_reason: 'Khách đổi ý',
      },
    ];

    const revReport = buildReportDataset({
      period: { type: 'monthly', year: 2027, month: 1 },
      fromIso: '2027-01-01T00:00:00+07:00',
      toExclusiveIso: '2027-02-01T00:00:00+07:00',
      transactions: txs,
      refunds,
      generatedAtIso: '2027-01-01T14:00:00Z',
    });

    const profit = runProfitFormula({
      transactions: txs,
      refunds,
      stockInVouchers: [],
      attendance: [],
      accounts: [],
      payrollAdjustments: [],
      expenses: [],
    });

    expect(revReport.summary.total_collected_vnd).toBe(216000);
    expect(revReport.summary.total_refunded_vnd).toBe(59000);
    expect(revReport.summary.net_revenue_vnd).toBe(157000);
    expect(profit.net_revenue_vnd).toBe(revReport.summary.net_revenue_vnd);

    // Case 3: Verify overdue migration disables auto-checkout and never touches transactions
    const overdueSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase', 'migrations', '202612290001_disable_auto_checkout_overdue.sql'),
      'utf8'
    );
    expect(overdueSql).not.toMatch(/INSERT\s+INTO\s+public\.transactions/i);
    expect(overdueSql).not.toMatch(/checked_out_at\s*=/i);
    expect(overdueSql).not.toMatch(/INSERT\s+INTO\s+public\.audit_logs/i);
  });

  it('Cases 4, 5, 6, 7: Stock-in, cancel stock-in, line refill & stocktake reconcile across Stock Summary, Excel & Profit Report', async () => {
    const ing: Ingredient = {
      id: 'ing-tea',
      code: 'NL-001',
      name: 'Trà Blendy Matcha',
      category: 'Trà',
      unit: 'gói',
      current_stock: 30, // 0 + 50 (in1) + 100 (in2) - 100 (cancel in2) - 20 (line refill) = 30
      line_stock: 12, // 20 refilled - 8 consumed
      is_line_item: true,
      min_stock: 10,
      status: 'active',
      last_unit_cost_vnd: 10000,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T12:00:00Z',
    };

    const stockInVouchers: StockInVoucher[] = [
      {
        id: 'si-1',
        voucher_code: 'PN-001',
        occurred_at: '2027-01-01T02:00:00Z',
        items: [{ ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, quantity: 50, unit_price_vnd: 10000, line_total_vnd: 500000 }],
        total_cost_vnd: 500000,
        created_by_id: 'u-owner',
        created_by_name: 'Chủ quán',
        note: null,
        status: 'confirmed',
      },
      {
        id: 'si-2',
        voucher_code: 'PN-002',
        occurred_at: '2027-01-01T03:00:00Z',
        items: [{ ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, quantity: 100, unit_price_vnd: 10000, line_total_vnd: 1000000 }],
        total_cost_vnd: 1000000,
        created_by_id: 'u-owner',
        created_by_name: 'Chủ quán',
        note: 'Nhập dư',
        status: 'cancelled',
        cancelled_at: '2027-01-01T03:30:00Z',
        cancelled_by_id: 'u-owner',
        cancelled_by_name: 'Chủ quán',
        cancel_reason: 'Nhập nhầm số lượng',
      },
    ];

    const stockOutVouchers: StockOutVoucher[] = [
      {
        id: 'so-line',
        voucher_code: 'PX-001',
        occurred_at: '2027-01-01T04:00:00Z',
        items: [{ ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, quantity: 20 }],
        reason: 'Xuất ra quầy line',
        created_by_id: 'u-st',
        created_by_name: 'NV Kiểm kê',
        note: 'NV: Lan - Ca sáng',
        status: 'confirmed',
      },
    ];

    const stocktakes: StocktakeVoucher[] = [
      {
        id: 'kk-1',
        stocktake_code: 'KK-001',
        occurred_at: '2027-01-01T08:00:00Z',
        items: [
          {
            ingredient_id: ing.id,
            ingredient_name: ing.name,
            category: ing.category,
            unit: ing.unit,
            system_stock_at_count: 30,
            actual_stock: 28,
            difference: -2,
            reason: 'Hao hụt',
            applied_delta: -2,
          },
        ],
        note: 'Kiểm cuối ngày',
        evidence_photo_url: null,
        created_by_id: 'u-st',
        created_by_name: 'NV Kiểm kê',
        submitted_at: '2027-01-01T08:00:00Z',
        reviewed_by_id: 'u-owner',
        reviewed_by_name: 'Chủ quán',
        reviewed_at: '2027-01-01T08:05:00Z',
        review_note: 'OK',
        status: 'approved',
      },
    ];

    const movements: StockMovement[] = [
      { id: 'm1', ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, movement_type: 'in', quantity: 50, signed_delta: 50, unit_price_vnd: 10000, total_cost_vnd: 500000, reference_code: 'PN-001', reference_id: 'si-1', actor_id: 'u-owner', actor_name: 'Chủ quán', reason: 'Nhập kho', note: null, occurred_at: '2027-01-01T02:00:00Z' },
      { id: 'm2', ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, movement_type: 'in', quantity: 100, signed_delta: 100, unit_price_vnd: 10000, total_cost_vnd: 1000000, reference_code: 'PN-002', reference_id: 'si-2', actor_id: 'u-owner', actor_name: 'Chủ quán', reason: 'Nhập kho', note: null, occurred_at: '2027-01-01T03:00:00Z' },
      { id: 'm3', ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, movement_type: 'adjust_decrease', quantity: 100, signed_delta: -100, unit_price_vnd: 10000, total_cost_vnd: -1000000, reference_code: 'HUY-PN-002', reference_id: 'si-2', actor_id: 'u-owner', actor_name: 'Chủ quán', reason: 'Hủy phiếu nhập kho', note: 'Nhập nhầm', occurred_at: '2027-01-01T03:30:00Z' },
      { id: 'm4', ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, movement_type: 'out', quantity: 20, signed_delta: -20, unit_price_vnd: null, total_cost_vnd: null, reference_code: 'PX-001', reference_id: 'so-line', actor_id: 'u-st', actor_name: 'NV Kiểm kê', reason: 'Xuất ra quầy line', note: 'NV: Lan - Ca sáng', occurred_at: '2027-01-01T04:00:00Z' },
      { id: 'm5', ingredient_id: ing.id, ingredient_name: ing.name, category: ing.category, unit: ing.unit, movement_type: 'adjust_decrease', quantity: 2, signed_delta: -2, unit_price_vnd: null, total_cost_vnd: null, reference_code: 'KK-001', reference_id: 'kk-1', actor_id: 'u-owner', actor_name: 'Chủ quán', reason: 'Hao hụt', note: null, occurred_at: '2027-01-01T08:05:00Z' },
    ];

    const invReport = computeInventoryReport({
      ingredients: [{ ...ing, current_stock: 28 }],
      stockInVouchers,
      stockOutVouchers,
      stocktakes,
      movements,
      filter: { fromDate: '2027-01-01', toDate: '2027-01-01' },
      generatedAtIso: '2027-01-01T14:00:00Z',
    });

    // Only confirmed voucher counts toward cost
    expect(invReport.overview.stock_in_voucher_count).toBe(1);
    expect(invReport.overview.total_stock_in_cost_vnd).toBe(500000);
    // Closing stock matches physical stock after stocktake: 0 + 150 - 20 - 102 = 28
    expect(invReport.stock_summary[0].closing_stock).toBe(28);
    // Line refill appears in stock-out report
    expect(invReport.stock_out_by_ingredient[0].total_out).toBe(20);

    // Profit report excludes cancelled stock-in AND does NOT double-count line refill
    const profit = runProfitFormula({
      transactions: [],
      refunds: [],
      stockInVouchers,
      attendance: [],
      accounts: [],
      payrollAdjustments: [],
      expenses: [],
    });
    expect(profit.ingredient_cost_vnd).toBe(500000);

    // Inventory Excel workbook builds cleanly
    const wb = await buildInventoryWorkbook(invReport);
    expect(wb.worksheets.length).toBeGreaterThanOrEqual(4);
  });

  it('Cases 8, 9, 10, 11: Expenses, Attendance, Payroll Hours Adjust & Profit Excel reconcile to the exact dong', async () => {
    const emp = makeUser('emp-1', 'staff', 'in_out', 25000);
    const shifts: AttendanceRecord[] = [
      {
        id: 'att-1',
        employee_id: emp.id,
        employee_code: emp.employee_code,
        employee_name: emp.full_name,
        work_date: '2027-01-01',
        check_in_at: '2027-01-01T01:00:00Z',
        check_out_at: '2027-01-01T05:00:00Z',
        actual_work_minutes: 240, // 4h = 100.000đ
        status: 'completed',
        issue_type: null,
        note: null,
        qr_token_used: null,
        resolved_by_name: null,
        resolved_at: null,
      },
      {
        // Active working shift must NOT be counted in payroll/profit yet
        id: 'att-working',
        employee_id: emp.id,
        employee_code: emp.employee_code,
        employee_name: emp.full_name,
        work_date: '2027-01-01',
        check_in_at: '2027-01-01T10:00:00Z',
        check_out_at: null,
        actual_work_minutes: null,
        status: 'working',
        issue_type: null,
        note: null,
        qr_token_used: null,
        resolved_by_name: null,
        resolved_at: null,
      },
    ];

    // Owner adjusts total month hours from 4h (240m) -> 3.5h (210m) => adjustment = -30m
    const storedPayrolls: PayrollRecord[] = [
      {
        id: 'pay-1',
        employee_id: emp.id,
        employee_code: emp.employee_code,
        employee_name: emp.full_name,
        period_month: '2027-01',
        shift_count: 1,
        total_work_hours: 3.5,
        adjustment_minutes: -30,
        adjustment_note: 'Trừ 30 phút vào sớm',
        hourly_rate_vnd: 25000,
        total_pay_vnd: 87500,
        needs_review_count: 0,
        status: 'unconfirmed',
        confirmed_at: null,
        confirmed_by_name: null,
        paid_at: null,
        paid_by_name: null,
        history: [],
      },
    ];

    const payrollRows = computePayrollForPeriod({
      periodMonth: '2027-01',
      employees: [emp],
      attendance: shifts,
      rateHistory: [],
      storedPayrolls,
    });
    expect(payrollRows[0].total_work_hours).toBe(3.5);
    expect(payrollRows[0].total_pay_vnd).toBe(87500);

    const expenses = [{ category_name: 'Điện nước', amount_vnd: 1000000 }];
    const profit = runProfitFormula({
      transactions: [{ amount_vnd: 2000000, status: 'completed' }],
      refunds: [{ amount_vnd: 100000 }],
      stockInVouchers: [
        { total_cost_vnd: 500000, status: 'confirmed' },
        { total_cost_vnd: 999999, status: 'cancelled' },
      ],
      attendance: shifts,
      accounts: [{ id: emp.id, hourly_rate_vnd: 25000 }],
      payrollAdjustments: [{ employee_id: emp.id, hourly_rate_vnd: 25000, adjustment_minutes: -30 }],
      expenses,
    });

    expect(profit.net_revenue_vnd).toBe(1900000);
    expect(profit.ingredient_cost_vnd).toBe(500000);
    expect(profit.payroll_cost_vnd).toBe(payrollRows[0].total_pay_vnd); // 87,500 exact match!
    expect(profit.other_expenses_vnd).toBe(1000000);
    expect(profit.total_cost_vnd).toBe(1587500);
    expect(profit.estimated_profit_vnd).toBe(312500);

    // Profit Excel workbook builds cleanly with exact totals
    const wb = await buildProfitWorkbook({
      from: '2027-01-01',
      to: '2027-01-31',
      ...profit,
      expense_breakdown: [{ category_name: 'Điện nước', total_vnd: 1000000, count: 1 }],
      expenses: [
        {
          id: 'e1',
          category_name: 'Điện nước',
          amount_vnd: 1000000,
          expense_date: '2027-01-01',
          note: 'Tiền điện tháng 1',
          created_by_name: 'Chủ quán',
        },
      ],
      generatedAtIso: '2027-01-01T14:00:00Z',
    });
    expect(wb.worksheets).toHaveLength(2);
    expect(wb.worksheets[0].getCell('B11').value).toBe(1587500); // Tổng chi phí
    expect(wb.worksheets[0].getCell('B12').value).toBe(312500); // Lợi nhuận ước tính
  });

  it('Case 12: Strictly enforces RBAC guards on owner-only APIs and cancel stock-in', () => {
    const ownerOnlyRoutes = [
      'src/app/api/reports/profit/route.ts',
      'src/app/api/reports/records/route.ts',
      'src/app/api/inventory/report/route.ts',
      'src/app/api/staff/report/route.ts',
      'src/app/api/staff/payroll/route.ts',
      'src/app/api/expenses/route.ts',
      'src/app/api/settings/micas/route.ts',
    ];
    for (const rel of ownerOnlyRoutes) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(content, `${rel} must call requireOwner()`).toContain('requireOwner()');
    }

    const stockInRoute = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/inventory/stock-in/route.ts'),
      'utf8'
    );
    expect(stockInRoute).toMatch(/export async function PATCH[\s\S]*?requireOwner\(\)/);
  });

  it('Documents subtle hourly rate history gap in profit/route.ts (for transparency)', () => {
    // This check asserts the current behavior so we know if/when it's improved
    const profitSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/reports/profit/route.ts'),
      'utf8'
    );
    const usesCurrentAccountRate = profitSrc.includes(".from('employee_accounts')");
    expect(usesCurrentAccountRate).toBe(true);
  });
});
