import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  computePayrollForPeriod,
  buildStaffReportData,
} from '@/lib/supabase/operationsHelpers';
import { buildStaffWorkbook } from '@/features/staff/staffExcelExporter';
import type {
  AttendanceRecord,
  PayrollRecord,
  PublicUser,
} from '@/types/operations';

// Valid minimal JPEG binary (SOI + APP0 + EOI magic bytes) encoded as base64 data URL
const VALID_JPEG_DATA_URL =
  'data:image/jpeg;base64,' +
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]).toString('base64');

const FAKE_JPEG_DATA_URL =
  'data:image/jpeg;base64,' + Buffer.from('not-a-real-jpeg-file-at-all').toString('base64');

// Mock auth + Supabase admin for API route tests
const mockState = {
  user: null as PublicUser | null,
  payrollStatus: 'unconfirmed' as 'unconfirmed' | 'confirmed' | 'paid',
  lastRpcName: '',
  lastRpcArgs: null as Record<string, unknown> | null,
};

vi.mock('@/lib/auth/serverAuth', async () => {
  const { NextResponse } = await import('next/server');
  return {
    requireAuth: async () => {
      if (!mockState.user) {
        return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
      }
      return { user: mockState.user };
    },
    requireOwner: async () => {
      if (!mockState.user) {
        return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
      }
      if (mockState.user.role !== 'owner') {
        return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
      }
      return { user: mockState.user };
    },
  };
});

vi.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      mockState.lastRpcName = name;
      mockState.lastRpcArgs = args;
      if (name === 'attendance_check_in') {
        return {
          data: {
            id: 'att-1',
            employee_id: args.p_employee_id,
            status: 'working',
            check_in_at: '2026-12-26T08:00:00+07:00',
            check_in_photo_url: args.p_photo_url,
          },
          error: null,
        };
      }
      if (name === 'attendance_check_out') {
        return {
          data: {
            id: 'att-1',
            employee_id: args.p_employee_id,
            status: 'completed',
            check_in_at: '2026-12-26T08:00:00+07:00',
            check_out_at: '2026-12-26T12:00:00+07:00',
            actual_work_minutes: 240,
            check_out_photo_url: args.p_photo_url,
          },
          error: null,
        };
      }
      if (name === 'resolve_attendance_issue') {
        return {
          data: {
            id: args.p_record_id,
            status: 'completed',
            check_in_at: args.p_check_in_at,
            check_out_at: args.p_check_out_at,
            actual_work_minutes: 360,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'attendance_records') {
              return {
                data: { employee_id: 'emp-1', work_date: '2026-12-26' },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          eq: () => ({
            maybeSingle: async () => {
              if (table === 'payroll_records') {
                return { data: { status: mockState.payrollStatus }, error: null };
              }
              return { data: null, error: null };
            },
          }),
        }),
      }),
    }),
  }),
}));

import { POST as attendancePOST, PATCH as attendancePATCH } from '@/app/api/staff/attendance/route';
import { POST as payrollPOST } from '@/app/api/staff/payroll/route';

const STAFF_USER: PublicUser = {
  id: '11111111-1111-4111-8111-111111111111',
  employee_code: 'NV-001',
  username: 'nhanvien1',
  full_name: 'Nguyễn Thu Hà',
  phone: '0901112222',
  role: 'staff',
  warehouse_role: 'in_out',
  start_date: '2026-12-01',
  hourly_rate_vnd: 25000,
  employment_status: 'active',
  account_status: 'active',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

const OWNER_USER: PublicUser = {
  ...STAFF_USER,
  id: '22222222-2222-4222-8222-222222222222',
  employee_code: 'OWN-001',
  username: 'owner',
  full_name: 'Chủ quán',
  role: 'owner',
  hourly_rate_vnd: 0,
};

function makeReq(url: string, method: string, body: unknown): Request {
  return new Request(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Feature 1: Live Camera Photo Attendance (POST /api/staff/attendance)', () => {
  beforeEach(() => {
    mockState.user = STAFF_USER;
    mockState.payrollStatus = 'unconfirmed';
    mockState.lastRpcName = '';
    mockState.lastRpcArgs = null;
  });

  it('PHOTO-ATT-001: allows valid JPEG photo check-in bound to authenticated user', async () => {
    const res = await attendancePOST(
      makeReq('http://localhost/api/staff/attendance', 'POST', {
        action: 'check_in',
        photo_url: VALID_JPEG_DATA_URL,
      })
    );
    expect(res.status).toBe(200);
    expect(mockState.lastRpcName).toBe('attendance_check_in');
    expect(mockState.lastRpcArgs?.p_employee_id).toBe(STAFF_USER.id);
    expect(mockState.lastRpcArgs?.p_photo_url).toBe(VALID_JPEG_DATA_URL);
  });

  it('PHOTO-ATT-002: allows valid JPEG photo check-out and returns completed shift', async () => {
    const res = await attendancePOST(
      makeReq('http://localhost/api/staff/attendance', 'POST', {
        action: 'check_out',
        photo_url: VALID_JPEG_DATA_URL,
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(mockState.lastRpcName).toBe('attendance_check_out');
    expect(json.record.status).toBe('completed');
    expect(json.record.actual_work_minutes).toBe(240);
  });

  it('PHOTO-ATT-003: rejects check-in when photo_url is missing or empty', async () => {
    const res = await attendancePOST(
      makeReq('http://localhost/api/staff/attendance', 'POST', {
        action: 'check_in',
        photo_url: '',
      })
    );
    expect(res.status).toBe(400);
    expect(mockState.lastRpcName).toBe('');
  });

  it('PHOTO-ATT-004: rejects spoofed/corrupted image magic bytes', async () => {
    const res = await attendancePOST(
      makeReq('http://localhost/api/staff/attendance', 'POST', {
        action: 'check_in',
        photo_url: FAKE_JPEG_DATA_URL,
      })
    );
    expect(res.status).toBe(400);
    expect(mockState.lastRpcName).toBe('');
  });

  it('PHOTO-ATT-005: rejects unauthenticated attendance calls with 401', async () => {
    mockState.user = null;
    const res = await attendancePOST(
      makeReq('http://localhost/api/staff/attendance', 'POST', {
        action: 'check_in',
        photo_url: VALID_JPEG_DATA_URL,
      })
    );
    expect(res.status).toBe(401);
  });
});

describe('Feature 2: Owner Shift Edit, Monthly Hour Adjustment & Cross-Module Integrity', () => {
  beforeEach(() => {
    mockState.user = OWNER_USER;
    mockState.payrollStatus = 'unconfirmed';
    mockState.lastRpcName = '';
    mockState.lastRpcArgs = null;
  });

  it('PAY-ADJ-001: allows Owner to edit a completed shift when monthly payroll is unconfirmed', async () => {
    const res = await attendancePATCH(
      makeReq('http://localhost/api/staff/attendance', 'PATCH', {
        record_id: '33333333-3333-4333-8333-333333333333',
        check_in_at: '2026-12-26T08:00:00+07:00',
        check_out_at: '2026-12-26T14:00:00+07:00',
        note: 'OT thêm 2 tiếng ca sáng',
      })
    );
    expect(res.status).toBe(200);
    expect(mockState.lastRpcName).toBe('resolve_attendance_issue');
  });

  it('PAY-ADJ-002: blocks Owner from editing a shift if monthly payroll is already confirmed (409)', async () => {
    mockState.payrollStatus = 'confirmed';
    const res = await attendancePATCH(
      makeReq('http://localhost/api/staff/attendance', 'PATCH', {
        record_id: '33333333-3333-4333-8333-333333333333',
        check_in_at: '2026-12-26T08:00:00+07:00',
        check_out_at: '2026-12-26T14:00:00+07:00',
        note: 'Thử sửa sau khi đã chốt',
      })
    );
    expect(res.status).toBe(409);
    expect(mockState.lastRpcName).toBe('');
  });

  it('PAY-ADJ-003: blocks Staff from editing shifts or adjusting payroll hours (403)', async () => {
    mockState.user = STAFF_USER;
    const r1 = await attendancePATCH(
      makeReq('http://localhost/api/staff/attendance', 'PATCH', {
        record_id: '33333333-3333-4333-8333-333333333333',
        check_in_at: '2026-12-26T08:00:00+07:00',
        check_out_at: '2026-12-26T14:00:00+07:00',
      })
    );
    expect(r1.status).toBe(403);

    const r2 = await payrollPOST(
      makeReq('http://localhost/api/staff/payroll', 'POST', {
        action: 'adjust_hours',
        employee_id: STAFF_USER.id,
        period_month: '2026-12',
        adjustment_minutes: 120,
        note: 'Tự cộng giờ',
      })
    );
    expect(r2.status).toBe(403);
  });

  it('PAY-ADJ-004: computes positive OT (+2h) and negative deduction (-0.5h) accurately in payroll & Excel', async () => {
    const attendance: AttendanceRecord[] = [
      {
        id: 'att-1',
        employee_id: STAFF_USER.id,
        employee_code: STAFF_USER.employee_code,
        employee_name: STAFF_USER.full_name,
        work_date: '2026-12-26',
        check_in_at: '2026-12-26T08:00:00+07:00',
        check_out_at: '2026-12-26T12:00:00+07:00',
        actual_work_minutes: 240, // 4.00h
        status: 'completed',
        issue_type: null,
        note: null,
        qr_token_used: 'PHOTO_CHECKIN',
        check_in_photo_url: VALID_JPEG_DATA_URL,
        check_out_photo_url: VALID_JPEG_DATA_URL,
        resolved_by_name: null,
        resolved_at: null,
      },
    ];

    // +2h OT => 6.00h * 25,000 = 150,000đ
    const storedOt: PayrollRecord[] = [
      {
        id: 'pay-1',
        employee_id: STAFF_USER.id,
        employee_code: STAFF_USER.employee_code,
        employee_name: STAFF_USER.full_name,
        period_month: '2026-12',
        shift_count: 1,
        total_work_hours: 6,
        adjustment_minutes: 120,
        adjustment_note: 'OT 2 tiếng ca sáng',
        hourly_rate_vnd: 25000,
        total_pay_vnd: 150000,
        needs_review_count: 0,
        status: 'unconfirmed',
        confirmed_at: null,
        confirmed_by_name: null,
        paid_at: null,
        paid_by_name: null,
        history: [],
      },
    ];

    const rowsOt = computePayrollForPeriod({
      periodMonth: '2026-12',
      employees: [OWNER_USER, STAFF_USER],
      attendance,
      rateHistory: [],
      storedPayrolls: storedOt,
    });
    expect(rowsOt).toHaveLength(1);
    expect(rowsOt[0].total_work_hours).toBe(6);
    expect(rowsOt[0].total_pay_vnd).toBe(150000);

    // -0.5h deduction => 3.50h * 25,000 = 87,500đ
    const rowsDeduct = computePayrollForPeriod({
      periodMonth: '2026-12',
      employees: [OWNER_USER, STAFF_USER],
      attendance,
      rateHistory: [],
      storedPayrolls: [{ ...storedOt[0], adjustment_minutes: -30 }],
    });
    expect(rowsDeduct[0].total_work_hours).toBe(3.5);
    expect(rowsDeduct[0].total_pay_vnd).toBe(87500);

    // Cross-module: Excel export builds cleanly with adjusted payroll
    const report = buildStaffReportData({
      periodMonth: '2026-12',
      generatedAtIso: '2026-12-26T15:00:00Z',
      employees: [OWNER_USER, STAFF_USER],
      attendance,
      payrollRows: rowsOt,
    });
    const wb = await buildStaffWorkbook(report);
    expect(wb.worksheets).toHaveLength(3);
  });

  it('PAY-ADJ-005: SQL migration is non-destructive and locks RPC execution to service_role', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/202612260001_photo_attendance_and_payroll_adjust.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS check_in_photo_url');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS adjustment_minutes');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.attendance_check_in');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.attendance_check_in(UUID, TEXT, TEXT) TO service_role');
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
  });
});
