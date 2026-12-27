import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import {
  computePayrollForPeriod,
  mapAttendanceRow,
  mapPublicUserRow,
} from '@/lib/supabase/operationsHelpers';
import { HourlyRateHistory, PayrollAuditEntry, PayrollRecord } from '@/types/operations';
import { getHCMDateKey } from '@/lib/time';

const payrollActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('confirm'),
    employee_id: z.string().uuid(),
    period_month: z.string().regex(/^\d{4}-\d{2}$/),
    note: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal('reopen'),
    employee_id: z.string().uuid(),
    period_month: z.string().regex(/^\d{4}-\d{2}$/),
    note: z.string().trim().min(2, 'Vui lòng nhập lý do mở lại bảng lương.'),
  }),
  z.object({
    action: z.literal('mark_paid'),
    employee_id: z.string().uuid(),
    period_month: z.string().regex(/^\d{4}-\d{2}$/),
    paid_at_iso: z.string().optional(),
    note: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal('adjust_hours'),
    employee_id: z.string().uuid(),
    period_month: z.string().regex(/^\d{4}-\d{2}$/),
    adjustment_minutes: z.number().int().min(-10000).max(10000),
    note: z.string().trim().min(2, 'Vui lòng nhập lý do điều chỉnh giờ làm.').max(400),
  }),
]);

async function loadPayrollInputs(periodMonth: string) {
  const supabase = getSupabaseAdmin();
  const [empRes, rateRes, attRes, payRes] = await Promise.all([
    supabase
      .from('employee_accounts')
      .select(
        'id, employee_code, username, full_name, phone, role, start_date, hourly_rate_vnd, employment_status, account_status, created_at, updated_at'
      ),
    supabase.from('hourly_rate_history').select('*'),
    supabase.from('attendance_records').select('*'),
    supabase.from('payroll_records').select('*').eq('period_month', periodMonth),
  ]);

  const firstErr = empRes.error || rateRes.error || attRes.error || payRes.error;
  if (firstErr) throw firstErr;

  const payIds = (payRes.data ?? []).map((p) => p.id);
  const { data: logs, error: logErr } =
    payIds.length > 0
      ? await supabase
          .from('payroll_audit_logs')
          .select('*')
          .in('payroll_id', payIds)
          .order('at', { ascending: false })
      : { data: [], error: null };
  if (logErr) throw logErr;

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

  const storedPayrolls: PayrollRecord[] = (payRes.data ?? []).map((p) => ({
    id: p.id,
    employee_id: p.employee_id,
    employee_code: p.employee_code,
    employee_name: p.employee_name,
    period_month: p.period_month,
    shift_count: Number(p.shift_count),
    total_work_hours: Number(p.total_work_hours),
    adjustment_minutes: Number(p.adjustment_minutes ?? 0),
    adjustment_note: p.adjustment_note ? String(p.adjustment_note) : null,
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

  return {
    employees: (empRes.data ?? []).map((r) =>
      mapPublicUserRow(r as Record<string, unknown>)
    ),
    rateHistory: (rateRes.data ?? []).map((h) => ({
      id: h.id,
      employee_id: h.employee_id,
      hourly_rate_vnd: Number(h.hourly_rate_vnd),
      effective_from: h.effective_from,
      changed_by_name: h.changed_by_name,
    })) as HourlyRateHistory[],
    attendance: (attRes.data ?? []).map((r) =>
      mapAttendanceRow(r as Record<string, unknown>)
    ),
    storedPayrolls,
  };
}

export async function GET(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const periodMonth =
      searchParams.get('periodMonth') || getHCMDateKey(new Date()).slice(0, 7);
    const employeeId = searchParams.get('employeeId') || undefined;

    const inputs = await loadPayrollInputs(periodMonth);
    const rows = computePayrollForPeriod({
      periodMonth,
      employees: inputs.employees,
      attendance: inputs.attendance,
      rateHistory: inputs.rateHistory,
      storedPayrolls: inputs.storedPayrolls,
      employeeIdFilter: employeeId === 'all' ? undefined : employeeId,
    });

    return NextResponse.json(
      { payroll: rows },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải bảng lương.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = payrollActionSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();
    const nowIso = new Date().toISOString();

    const inputs = await loadPayrollInputs(body.period_month);
    const computed = computePayrollForPeriod({
      periodMonth: body.period_month,
      employees: inputs.employees,
      attendance: inputs.attendance,
      rateHistory: inputs.rateHistory,
      storedPayrolls: inputs.storedPayrolls,
      employeeIdFilter: body.employee_id,
    });
    const current = computed[0];
    if (!current) {
      return NextResponse.json(
        { error: 'Không tìm thấy dữ liệu lương của nhân viên trong kỳ này.' },
        { status: 404 }
      );
    }

    if (body.action === 'adjust_hours') {
      if (current.status !== 'unconfirmed') {
        return NextResponse.json(
          { error: 'Bảng lương đã chốt. Vui lòng mở lại bảng lương trước khi điều chỉnh tổng giờ.' },
          { status: 409 }
        );
      }

      const prevAdj = Number(current.adjustment_minutes ?? 0);
      const baseMinutes = Math.max(0, Math.round(current.total_work_hours * 60) - prevAdj);
      const nextMinutes = Math.max(0, baseMinutes + body.adjustment_minutes);
      const nextHours = Math.round((nextMinutes / 60) * 100) / 100;
      const nextPay = Math.round((nextMinutes / 60) * current.hourly_rate_vnd);

      const { data: upserted, error: upErr } = await supabase
        .from('payroll_records')
        .upsert(
          {
            employee_id: current.employee_id,
            employee_code: current.employee_code,
            employee_name: current.employee_name,
            period_month: current.period_month,
            shift_count: current.shift_count,
            total_work_hours: nextHours,
            adjustment_minutes: body.adjustment_minutes,
            adjustment_note: body.note,
            hourly_rate_vnd: current.hourly_rate_vnd,
            total_pay_vnd: nextPay,
            needs_review_count: current.needs_review_count,
            status: 'unconfirmed',
          },
          { onConflict: 'employee_id,period_month' }
        )
        .select('*')
        .single();

      if (upErr) return jsonError(upErr, 'Không thể lưu điều chỉnh tổng giờ.', 400);
      return NextResponse.json({ payroll: upserted });
    }

    if (body.action === 'confirm') {
      if (current.status !== 'unconfirmed') {
        return NextResponse.json(
          { error: 'Bảng lương này đã được chốt trước đó.' },
          { status: 400 }
        );
      }
      if (current.needs_review_count > 0) {
        return NextResponse.json(
          {
            error: `Nhân viên còn ${current.needs_review_count} ca thiếu giờ làm. Vui lòng kiểm tra và xác nhận xong trước khi chốt lương.`,
          },
          { status: 400 }
        );
      }

      const { data: upserted, error: upErr } = await supabase
        .from('payroll_records')
        .upsert(
          {
            employee_id: current.employee_id,
            employee_code: current.employee_code,
            employee_name: current.employee_name,
            period_month: current.period_month,
            shift_count: current.shift_count,
            total_work_hours: current.total_work_hours,
            hourly_rate_vnd: current.hourly_rate_vnd,
            total_pay_vnd: current.total_pay_vnd,
            needs_review_count: 0,
            status: 'confirmed',
            confirmed_at: nowIso,
            confirmed_by_name: auth.user.full_name,
            paid_at: null,
            paid_by_name: null,
          },
          { onConflict: 'employee_id,period_month' }
        )
        .select('*')
        .single();

      if (upErr) return jsonError(upErr, 'Không thể chốt bảng lương.', 400);

      await supabase.from('payroll_audit_logs').insert({
        payroll_id: upserted.id,
        action: 'confirmed',
        actor_name: auth.user.full_name,
        at: nowIso,
        note: body.note?.trim() || null,
      });

      return NextResponse.json({ payroll: upserted });
    }

    if (body.action === 'reopen') {
      if (current.status === 'unconfirmed') {
        return NextResponse.json(
          { error: 'Bảng lương này chưa chốt nên không cần mở lại.' },
          { status: 400 }
        );
      }

      const { data: updated, error: updErr } = await supabase
        .from('payroll_records')
        .update({
          status: 'unconfirmed',
          confirmed_at: null,
          confirmed_by_name: null,
          paid_at: null,
          paid_by_name: null,
        })
        .eq('employee_id', body.employee_id)
        .eq('period_month', body.period_month)
        .select('*')
        .single();

      if (updErr) return jsonError(updErr, 'Không thể mở lại bảng lương.', 400);

      await supabase.from('payroll_audit_logs').insert({
        payroll_id: updated.id,
        action: 'reopened',
        actor_name: auth.user.full_name,
        at: nowIso,
        note: body.note,
      });

      return NextResponse.json({ payroll: updated });
    }

    // mark_paid
    if (current.status !== 'confirmed') {
      return NextResponse.json(
        { error: 'Chỉ có thể xác nhận thanh toán cho bảng lương Đã chốt.' },
        { status: 400 }
      );
    }

    const paidAt = body.paid_at_iso?.trim() || nowIso;
    const { data: paidRow, error: paidErr } = await supabase
      .from('payroll_records')
      .update({
        status: 'paid',
        paid_at: paidAt,
        paid_by_name: auth.user.full_name,
      })
      .eq('employee_id', body.employee_id)
      .eq('period_month', body.period_month)
      .select('*')
      .single();

    if (paidErr) return jsonError(paidErr, 'Không thể cập nhật trạng thái thanh toán.', 400);

    await supabase.from('payroll_audit_logs').insert({
      payroll_id: paidRow.id,
      action: 'paid',
      actor_name: auth.user.full_name,
      at: nowIso,
      note: body.note?.trim() || null,
    });

    return NextResponse.json({ payroll: paidRow });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật bảng lương.', 400);
  }
}
