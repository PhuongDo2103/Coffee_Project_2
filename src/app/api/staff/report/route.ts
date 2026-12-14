import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import {
  buildStaffReportData,
  computePayrollForPeriod,
  mapAttendanceRow,
  mapPublicUserRow,
} from '@/lib/supabase/operationsHelpers';
import { HourlyRateHistory, PayrollAuditEntry, PayrollRecord } from '@/types/operations';
import { getHCMDateKey } from '@/lib/time';

export async function GET(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const periodMonth =
      searchParams.get('periodMonth') || getHCMDateKey(new Date()).slice(0, 7);
    const employeeIdParam = searchParams.get('employeeId');
    const employeeIdFilter =
      employeeIdParam && employeeIdParam !== 'all' ? employeeIdParam : undefined;

    const supabase = getSupabaseAdmin();
    const [empRes, rateRes, attRes, payRes, timeRes] = await Promise.all([
      supabase
        .from('employee_accounts')
        .select(
          'id, employee_code, username, full_name, phone, role, start_date, hourly_rate_vnd, employment_status, account_status, created_at, updated_at'
        ),
      supabase.from('hourly_rate_history').select('*'),
      supabase.from('attendance_records').select('*').order('work_date', { ascending: false }),
      supabase.from('payroll_records').select('*').eq('period_month', periodMonth),
      supabase.rpc('get_server_time'),
    ]);

    const firstErr = empRes.error || rateRes.error || attRes.error || payRes.error;
    if (firstErr) return jsonError(firstErr, 'Không thể tải báo cáo nhân sự.', 500);

    const payIds = (payRes.data ?? []).map((p) => p.id);
    const { data: logs } =
      payIds.length > 0
        ? await supabase
            .from('payroll_audit_logs')
            .select('*')
            .in('payroll_id', payIds)
            .order('at', { ascending: false })
        : { data: [] };

    const logsByPay = new Map<string, PayrollAuditEntry[]>();
    for (const l of logs ?? []) {
      const arr = logsByPay.get(l.payroll_id) ?? [];
      arr.push({
        action: l.action,
        actor_name: l.actor_name,
        at: l.at,
        note: l.note ?? null,
      });
      logsByPay.set(l.payroll_id, arr);
    }

    const employees = (empRes.data ?? []).map((r) =>
      mapPublicUserRow(r as Record<string, unknown>)
    );
    const rateHistory = (rateRes.data ?? []).map((h) => ({
      id: h.id,
      employee_id: h.employee_id,
      hourly_rate_vnd: Number(h.hourly_rate_vnd),
      effective_from: h.effective_from,
      changed_by_name: h.changed_by_name,
    })) as HourlyRateHistory[];
    const attendance = (attRes.data ?? []).map((r) =>
      mapAttendanceRow(r as Record<string, unknown>)
    );
    const storedPayrolls: PayrollRecord[] = (payRes.data ?? []).map((p) => ({
      id: p.id,
      employee_id: p.employee_id,
      employee_code: p.employee_code,
      employee_name: p.employee_name,
      period_month: p.period_month,
      shift_count: Number(p.shift_count),
      total_work_hours: Number(p.total_work_hours),
      hourly_rate_vnd: Number(p.hourly_rate_vnd),
      total_pay_vnd: Number(p.total_pay_vnd),
      needs_review_count: Number(p.needs_review_count),
      status: p.status,
      confirmed_at: p.confirmed_at ?? null,
      confirmed_by_name: p.confirmed_by_name ?? null,
      paid_at: p.paid_at ?? null,
      paid_by_name: p.paid_by_name ?? null,
      history: logsByPay.get(p.id) ?? [],
    }));

    const payrollRows = computePayrollForPeriod({
      periodMonth,
      employees,
      attendance,
      rateHistory,
      storedPayrolls,
      employeeIdFilter,
    });

    const generatedAtIso =
      typeof timeRes.data === 'string' ? timeRes.data : new Date().toISOString();

    const report = buildStaffReportData({
      periodMonth,
      employeeIdFilter,
      generatedAtIso,
      employees,
      attendance,
      payrollRows,
    });

    return NextResponse.json(
      { report },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải báo cáo nhân sự.', 500);
  }
}
