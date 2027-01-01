import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { computePayrollCostForRange } from '@/lib/supabase/operationsHelpers';
import { buildProfitWorkbook } from '@/features/reports/profitExcelExporter';

describe('Exact Payroll Cost in Profit Report (zero rounding/rate/adjustment drift)', () => {
  const emp = { id: 'emp-hist', hourly_rate_vnd: 30000 };
  const rateHistory = [
    {
      id: 'rh-1',
      employee_id: emp.id,
      hourly_rate_vnd: 25000,
      effective_from: '2026-12-01T00:00:00+07:00',
      changed_by_name: 'Chủ quán',
    },
    {
      id: 'rh-2',
      employee_id: emp.id,
      hourly_rate_vnd: 30000,
      effective_from: '2027-01-01T00:00:00+07:00',
      changed_by_name: 'Chủ quán',
    },
  ];

  const attendance = [
    // Dec 2026: 3 shifts of 10 mins each = 30 mins total at 25,000đ => MUST be 12,500đ (NOT 12,501đ!)
    { employee_id: emp.id, work_date: '2026-12-05', actual_work_minutes: 10, status: 'completed' },
    { employee_id: emp.id, work_date: '2026-12-06', actual_work_minutes: 10, status: 'completed' },
    { employee_id: emp.id, work_date: '2026-12-07', actual_work_minutes: 10, status: 'completed' },
    // Jan 2027: 4 hours (240 mins) at 30,000đ => 120,000đ
    { employee_id: emp.id, work_date: '2027-01-10', actual_work_minutes: 240, status: 'completed' },
    // Active working shift must be ignored
    { employee_id: emp.id, work_date: '2027-01-15', actual_work_minutes: 60, status: 'working' },
  ];

  const payrollRecords = [
    {
      employee_id: emp.id,
      period_month: '2027-01',
      hourly_rate_vnd: 30000,
      adjustment_minutes: -30, // -15,000đ at 30,000đ/h
      total_pay_vnd: 105000,
      status: 'unconfirmed',
    },
  ];

  it('uses historical hourly rate (25k for Dec even after Jan raise to 30k) and rounds once (12,500đ)', () => {
    expect(
      computePayrollCostForRange({
        from: '2026-12-01',
        to: '2026-12-31',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance,
        rateHistory,
        payrollRecords,
      })
    ).toBe(12500);
  });

  it('does NOT leak monthly adjustment_minutes into a single-day view', () => {
    expect(
      computePayrollCostForRange({
        from: '2027-01-10',
        to: '2027-01-10',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance,
        rateHistory,
        payrollRecords,
      })
    ).toBe(120000);
  });

  it('DOES include monthly adjustment_minutes on month-to-date and full-month views', () => {
    expect(
      computePayrollCostForRange({
        from: '2027-01-01',
        to: '2027-01-15',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance,
        rateHistory,
        payrollRecords,
      })
    ).toBe(105000);

    expect(
      computePayrollCostForRange({
        from: '2027-01-01',
        to: '2027-01-31',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance,
        rateHistory,
        payrollRecords,
      })
    ).toBe(105000);
  });

  it('sums multi-month ranges accurately using each month own rate & adjustment', () => {
    expect(
      computePayrollCostForRange({
        from: '2026-12-01',
        to: '2027-01-31',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance,
        rateHistory,
        payrollRecords,
      })
    ).toBe(117500);
  });

  it('always respects frozen confirmed/paid payroll snapshot on full month', () => {
    expect(
      computePayrollCostForRange({
        from: '2026-12-01',
        to: '2026-12-31',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance,
        rateHistory: [],
        payrollRecords: [
          {
            employee_id: emp.id,
            period_month: '2026-12',
            hourly_rate_vnd: 25000,
            adjustment_minutes: 0,
            total_pay_vnd: 12500,
            status: 'paid',
          },
        ],
      })
    ).toBe(12500);
  });

  it('clamps payroll cost safely to 0 if adjustment exceeds shift minutes', () => {
    expect(
      computePayrollCostForRange({
        from: '2027-01-01',
        to: '2027-01-31',
        todayKey: '2027-01-15',
        employees: [emp],
        attendance: [{ employee_id: emp.id, work_date: '2027-01-10', actual_work_minutes: 30, status: 'completed' }],
        rateHistory,
        payrollRecords: [
          {
            employee_id: emp.id,
            period_month: '2027-01',
            hourly_rate_vnd: 30000,
            adjustment_minutes: -999,
            total_pay_vnd: null,
            status: 'unconfirmed',
          },
        ],
      })
    ).toBe(0);
  });

  it('profit Excel workbook uses THE CÚC CU branding and short hyphens', async () => {
    const wb = await buildProfitWorkbook({
      from: '2027-01-01',
      to: '2027-01-31',
      gross_revenue_vnd: 500000,
      refunds_vnd: 0,
      net_revenue_vnd: 500000,
      ingredient_cost_vnd: 100000,
      payroll_cost_vnd: 105000,
      other_expenses_vnd: 0,
      total_cost_vnd: 205000,
      estimated_profit_vnd: 295000,
      expense_breakdown: [],
      expenses: [],
      generatedAtIso: '2027-01-15T10:00:00Z',
    });
    expect(String(wb.worksheets[0].getCell('A1').value)).toContain('THE CÚC CU');
    expect(String(wb.worksheets[0].getCell('A1').value)).not.toContain('—');
    expect(wb.creator).toBe('The Cúc Cu');
  });

  it('wires /api/reports/profit to computePayrollCostForRange and hourly_rate_history', () => {
    const profitSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'api', 'reports', 'profit', 'route.ts'),
      'utf8'
    );
    expect(profitSrc).toContain('computePayrollCostForRange(');
    expect(profitSrc).toContain(".from('hourly_rate_history')");
  });
});
