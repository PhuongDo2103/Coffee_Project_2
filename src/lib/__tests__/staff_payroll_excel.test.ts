import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  buildStaffReportData,
  computePayrollForPeriod,
} from '@/lib/supabase/operationsHelpers';
import { buildStaffWorkbook } from '@/features/staff/staffExcelExporter';
import {
  AttendanceRecord,
  HourlyRateHistory,
  PayrollRecord,
  PublicUser,
} from '@/types/operations';

describe('Staff Attendance, Non-Retroactive Payroll & 3-Sheet Excel Export', () => {
  const employees: PublicUser[] = [
    {
      id: 'emp-1',
      employee_code: 'NV-001',
      username: 'nv1',
      full_name: 'Trần Thảo Vy',
      phone: '0912345001',
      role: 'staff',
      start_date: '2026-01-01',
      hourly_rate_vnd: 30000, // Raised in Dec
      employment_status: 'active',
      account_status: 'active',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    },
  ];

  const rateHistory: HourlyRateHistory[] = [
    {
      id: 'rh-1',
      employee_id: 'emp-1',
      hourly_rate_vnd: 25000,
      effective_from: '2026-01-01T00:00:00.000Z',
      changed_by_name: 'Chủ quán',
    },
    {
      id: 'rh-2',
      employee_id: 'emp-1',
      hourly_rate_vnd: 30000,
      effective_from: '2026-12-01T00:00:00.000Z',
      changed_by_name: 'Chủ quán',
    },
  ];

  const attendance: AttendanceRecord[] = [
    // Two separate shifts on the same day in Dec (no breaks: 4h + 3.5h = 7.5h)
    {
      id: 'att-1',
      employee_id: 'emp-1',
      employee_code: 'NV-001',
      employee_name: 'Trần Thảo Vy',
      work_date: '2026-12-05',
      check_in_at: '2026-12-05T01:00:00.000Z',
      check_out_at: '2026-12-05T05:00:00.000Z',
      actual_work_minutes: 240,
      status: 'completed',
      issue_type: null,
      note: null,
      qr_token_used: 'CPHB-QR-TEST',
      resolved_by_name: null,
      resolved_at: null,
    },
    {
      id: 'att-2',
      employee_id: 'emp-1',
      employee_code: 'NV-001',
      employee_name: 'Trần Thảo Vy',
      work_date: '2026-12-05',
      check_in_at: '2026-12-05T06:30:00.000Z',
      check_out_at: '2026-12-05T10:00:00.000Z',
      actual_work_minutes: 210,
      status: 'completed',
      issue_type: null,
      note: null,
      qr_token_used: 'CPHB-QR-TEST',
      resolved_by_name: null,
      resolved_at: null,
    },
    // Incomplete shift should NOT be counted into payroll hours
    {
      id: 'att-3',
      employee_id: 'emp-1',
      employee_code: 'NV-001',
      employee_name: 'Trần Thảo Vy',
      work_date: '2026-12-06',
      check_in_at: '2026-12-06T01:00:00.000Z',
      check_out_at: null,
      actual_work_minutes: null,
      status: 'needs_review',
      issue_type: 'missing_check_out',
      note: 'Quên quét ra ca',
      qr_token_used: 'CPHB-QR-TEST',
      resolved_by_name: null,
      resolved_at: null,
    },
    // November shift (must use old 25,000đ rate, not Dec 30,000đ rate)
    {
      id: 'att-nov',
      employee_id: 'emp-1',
      employee_code: 'NV-001',
      employee_name: 'Trần Thảo Vy',
      work_date: '2026-11-15',
      check_in_at: '2026-11-15T01:00:00.000Z',
      check_out_at: '2026-11-15T05:00:00.000Z',
      actual_work_minutes: 240,
      status: 'completed',
      issue_type: null,
      note: null,
      qr_token_used: 'CPHB-QR-OLD',
      resolved_by_name: null,
      resolved_at: null,
    },
  ];

  it('sums multiple daily shifts accurately, excludes needs_review, and preserves historical hourly rate', () => {
    const decPayroll = computePayrollForPeriod({
      periodMonth: '2026-12',
      employees,
      attendance,
      rateHistory,
      storedPayrolls: [],
    });
    expect(decPayroll).toHaveLength(1);
    expect(decPayroll[0].shift_count).toBe(2);
    expect(decPayroll[0].total_work_hours).toBe(7.5);
    expect(decPayroll[0].hourly_rate_vnd).toBe(30000);
    expect(decPayroll[0].total_pay_vnd).toBe(225000);
    expect(decPayroll[0].needs_review_count).toBe(1);

    const novPayroll = computePayrollForPeriod({
      periodMonth: '2026-11',
      employees,
      attendance,
      rateHistory,
      storedPayrolls: [],
    });
    expect(novPayroll[0].hourly_rate_vnd).toBe(25000);
    expect(novPayroll[0].total_pay_vnd).toBe(100000);
  });

  it('freezes confirmed/paid payroll snapshots and exports 3-sheet Excel cleanly', async () => {
    const frozenPaid: PayrollRecord = {
      id: 'pay-frozen',
      employee_id: 'emp-1',
      employee_code: 'NV-001',
      employee_name: 'Trần Thảo Vy',
      period_month: '2026-11',
      shift_count: 1,
      total_work_hours: 4,
      hourly_rate_vnd: 25000,
      total_pay_vnd: 100000,
      needs_review_count: 0,
      status: 'paid',
      confirmed_at: '2026-12-01T00:00:00.000Z',
      confirmed_by_name: 'Chủ quán',
      paid_at: '2026-12-02T00:00:00.000Z',
      paid_by_name: 'Chủ quán',
      history: [],
    };

    const rows = computePayrollForPeriod({
      periodMonth: '2026-11',
      employees,
      attendance,
      rateHistory,
      storedPayrolls: [frozenPaid],
    });
    expect(rows[0].status).toBe('paid');
    expect(rows[0].total_pay_vnd).toBe(100000);

    const report = buildStaffReportData({
      periodMonth: '2026-12',
      generatedAtIso: '2026-12-15T00:00:00.000Z',
      employees,
      attendance,
      payrollRows: computePayrollForPeriod({
        periodMonth: '2026-12',
        employees,
        attendance,
        rateHistory,
        storedPayrolls: [],
      }),
    });

    const wb = await buildStaffWorkbook(report);
    const buf = await wb.xlsx.writeBuffer();
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buf);

    expect(loaded.worksheets.map((w) => w.name)).toEqual([
      'TongHopLuong',
      'ChiTietChamCong',
      'ChiTietTinhLuong',
    ]);
  });
});
