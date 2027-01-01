import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Owner-only Profit & Cost Summary API for an arbitrary date range [from, to] (Asia/Ho_Chi_Minh).
 * Formula: Estimated Profit = Net Revenue - (Ingredient Cost + Payroll Cost + Other Expenses)
 */
export async function GET(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const url = new URL(request.url);
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';

    if (!dateRegex.test(from) || !dateRegex.test(to) || from > to) {
      return NextResponse.json(
        { error: 'Khoảng thời gian báo cáo không hợp lệ (Từ ngày phải nhỏ hơn hoặc bằng Đến ngày).' },
        { status: 400 }
      );
    }

    const startIso = `${from}T00:00:00+07:00`;
    const endIso = `${to}T23:59:59.999+07:00`;

    const supabase = getSupabaseAdmin();

    const [txRes, refundRes, stockInRes, attendanceRes, accountsRes, expensesRes, payrollAdjRes] =
      await Promise.all([
        supabase
          .from('transactions')
          .select('amount_vnd, status')
          .eq('status', 'completed')
          .gte('paid_at', startIso)
          .lte('paid_at', endIso),
        supabase
          .from('refunds')
          .select('amount_vnd')
          .gte('refunded_at', startIso)
          .lte('refunded_at', endIso),
        supabase
          .from('stock_in_vouchers')
          .select('total_cost_vnd')
          .eq('status', 'confirmed')
          .gte('occurred_at', startIso)
          .lte('occurred_at', endIso),
        supabase
          .from('attendance_records')
          .select('employee_id, actual_work_minutes, status')
          .in('status', ['completed', 'resolved'])
          .gte('work_date', from)
          .lte('work_date', to),
        supabase
          .from('employee_accounts')
          .select('id, hourly_rate_vnd'),
        supabase
          .from('expenses')
          .select('id, category_id, category_name, amount_vnd, expense_date, note')
          .gte('expense_date', from)
          .lte('expense_date', to)
          .order('expense_date', { ascending: false }),
        supabase
          .from('payroll_records')
          .select('employee_id, hourly_rate_vnd, adjustment_minutes, period_month')
          .gte('period_month', from.slice(0, 7))
          .lte('period_month', to.slice(0, 7)),
      ]);

    if (txRes.error) return jsonError(txRes.error, 'Không thể tổng hợp doanh thu.', 500);
    if (refundRes.error) return jsonError(refundRes.error, 'Không thể tổng hợp hoàn tiền.', 500);
    if (stockInRes.error) return jsonError(stockInRes.error, 'Không thể tổng hợp chi phí nguyên liệu.', 500);
    if (attendanceRes.error) return jsonError(attendanceRes.error, 'Không thể tổng hợp chi phí lương.', 500);
    if (accountsRes.error) return jsonError(accountsRes.error, 'Không thể tải mức lương nhân viên.', 500);
    if (expensesRes.error) {
      return jsonError(
        expensesRes.error,
        'Không thể tải chi phí vận hành. Vui lòng kiểm tra đã chạy file SQL nâng cấp trên Supabase chưa.',
        500
      );
    }

    const grossRevenue = (txRes.data ?? []).reduce(
      (sum, row) => sum + (Number(row.amount_vnd) || 0),
      0
    );
    const totalRefunds = (refundRes.data ?? []).reduce(
      (sum, row) => sum + (Number(row.amount_vnd) || 0),
      0
    );
    const netRevenue = grossRevenue - totalRefunds;

    const ingredientCost = (stockInRes.data ?? []).reduce(
      (sum, row) => sum + (Number(row.total_cost_vnd) || 0),
      0
    );

    const rateByEmp = new Map<string, number>();
    for (const acc of accountsRes.data ?? []) {
      rateByEmp.set(String(acc.id), Number(acc.hourly_rate_vnd) || 0);
    }

    let payrollCost = 0;
    for (const shift of attendanceRes.data ?? []) {
      const minutes = Number(shift.actual_work_minutes) || 0;
      const rate = rateByEmp.get(String(shift.employee_id)) ?? 0;
      payrollCost += Math.round((minutes / 60) * rate);
    }
    if (!payrollAdjRes.error && payrollAdjRes.data) {
      for (const adj of payrollAdjRes.data) {
        const adjMins = Number(adj.adjustment_minutes) || 0;
        if (adjMins !== 0) {
          const rate =
            Number(adj.hourly_rate_vnd) || rateByEmp.get(String(adj.employee_id)) || 0;
          payrollCost += Math.round((adjMins / 60) * rate);
        }
      }
    }
    payrollCost = Math.max(0, payrollCost);

    const byCategoryMap = new Map<string, { category_name: string; total_vnd: number; count: number }>();
    let otherExpenses = 0;
    for (const exp of expensesRes.data ?? []) {
      const amt = Number(exp.amount_vnd) || 0;
      otherExpenses += amt;
      const key = String(exp.category_name || 'Chi phí khác');
      const prev = byCategoryMap.get(key) ?? { category_name: key, total_vnd: 0, count: 0 };
      prev.total_vnd += amt;
      prev.count += 1;
      byCategoryMap.set(key, prev);
    }

    const totalCost = ingredientCost + payrollCost + otherExpenses;
    const estimatedProfit = netRevenue - totalCost;

    const expenseBreakdown = Array.from(byCategoryMap.values()).sort(
      (a, b) => b.total_vnd - a.total_vnd
    );

    return NextResponse.json(
      {
        from,
        to,
        gross_revenue_vnd: grossRevenue,
        refunds_vnd: totalRefunds,
        net_revenue_vnd: netRevenue,
        ingredient_cost_vnd: ingredientCost,
        payroll_cost_vnd: payrollCost,
        other_expenses_vnd: otherExpenses,
        total_cost_vnd: totalCost,
        estimated_profit_vnd: estimatedProfit,
        expense_breakdown: expenseBreakdown,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tổng hợp báo cáo lợi nhuận.', 500);
  }
}
