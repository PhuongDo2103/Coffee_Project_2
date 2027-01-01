import {
  AttendanceRecord,
  HourlyRateHistory,
  Ingredient,
  InventoryReportData,
  InventoryReportFilter,
  PayrollAuditEntry,
  PayrollRecord,
  PublicUser,
  StaffReportData,
  StockAlertState,
  StockInVoucher,
  StockMovement,
  StockOutVoucher,
  StockSummaryRow,
  StocktakeVoucher,
} from '@/types/operations';
import { getStockAlertState, roundQty } from '@/lib/constants';
import {
  getDaysInMonth,
  getHCMDateKey,
  getHCMDayRangeExclusive,
  getHCMMonthRangeExclusive,
} from '@/lib/time';

export function mapIngredientRow(r: Record<string, unknown>): Ingredient {
  return {
    id: String(r.id),
    code: String(r.code),
    name: String(r.name),
    category: String(r.category),
    unit: String(r.unit),
    current_stock: roundQty(Number(r.current_stock ?? 0)),
    is_line_item: Boolean(r.is_line_item),
    min_stock: roundQty(Number(r.min_stock ?? 0)),
    status: (r.status === 'inactive' ? 'inactive' : 'active') as Ingredient['status'],
    last_unit_cost_vnd:
      r.last_unit_cost_vnd === null || r.last_unit_cost_vnd === undefined
        ? null
        : Number(r.last_unit_cost_vnd),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

export function mapPublicUserRow(r: Record<string, unknown>): PublicUser {
  return {
    id: String(r.id),
    employee_code: String(r.employee_code),
    username: String(r.username),
    full_name: String(r.full_name),
    phone: String(r.phone ?? ''),
    role: r.role === 'owner' ? 'owner' : 'staff',
    warehouse_role: r.warehouse_role === 'stocktake' ? 'stocktake' : 'in_out',
    start_date: String(r.start_date).slice(0, 10),
    hourly_rate_vnd: Number(r.hourly_rate_vnd ?? 0),
    employment_status: r.employment_status === 'inactive' ? 'inactive' : 'active',
    account_status: r.account_status === 'locked' ? 'locked' : 'active',
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

export function mapAttendanceRow(r: Record<string, unknown>): AttendanceRecord {
  return {
    id: String(r.id),
    employee_id: String(r.employee_id),
    employee_code: String(r.employee_code),
    employee_name: String(r.employee_name),
    work_date: String(r.work_date).slice(0, 10),
    check_in_at: r.check_in_at ? String(r.check_in_at) : null,
    check_out_at: r.check_out_at ? String(r.check_out_at) : null,
    actual_work_minutes:
      r.actual_work_minutes === null || r.actual_work_minutes === undefined
        ? null
        : Number(r.actual_work_minutes),
    status: r.status as AttendanceRecord['status'],
    issue_type: (r.issue_type as AttendanceRecord['issue_type']) ?? null,
    note: r.note ? String(r.note) : null,
    qr_token_used: r.qr_token_used ? String(r.qr_token_used) : null,
    check_in_photo_url: r.check_in_photo_url ? String(r.check_in_photo_url) : null,
    check_out_photo_url: r.check_out_photo_url ? String(r.check_out_photo_url) : null,
    resolved_by_name: r.resolved_by_name ? String(r.resolved_by_name) : null,
    resolved_at: r.resolved_at ? String(r.resolved_at) : null,
  };
}

export function computeInventoryReport(params: {
  filter: InventoryReportFilter;
  generatedAtIso: string;
  ingredients: Ingredient[];
  stockInVouchers: StockInVoucher[];
  stockOutVouchers: StockOutVoucher[];
  stocktakes: StocktakeVoucher[];
  movements: StockMovement[];
}): InventoryReportData {
  const { filter, generatedAtIso } = params;
  const fromIso = getHCMDayRangeExclusive(filter.fromDate).from;
  const toExclusiveIso = getHCMDayRangeExclusive(filter.toDate).to;
  const fromMs = Date.parse(fromIso);
  const toExMs = Date.parse(toExclusiveIso);

  const ingById = new Map(params.ingredients.map((i) => [i.id, i]));

  const matchesIngredientFilter = (ingId: string, category?: string): boolean => {
    if (filter.ingredientId && ingId !== filter.ingredientId) return false;
    if (filter.category && filter.category !== 'all') {
      const cat = category ?? ingById.get(ingId)?.category;
      if (cat !== filter.category) return false;
    }
    return true;
  };

  // Current inventory sorted: out_of_stock -> low_stock -> normal
  const alertRank: Record<StockAlertState, number> = {
    out_of_stock: 0,
    low_stock: 1,
    normal: 2,
  };

  const currentInventory = params.ingredients
    .filter((i) => i.status === 'active' && matchesIngredientFilter(i.id, i.category))
    .map((ing) => {
      const alert_state = getStockAlertState(ing);
      const estimated_value_vnd =
        ing.last_unit_cost_vnd !== null
          ? Math.round(ing.current_stock * ing.last_unit_cost_vnd)
          : null;
      return { ...ing, alert_state, estimated_value_vnd };
    })
    .sort((a, b) => {
      const diff = alertRank[a.alert_state] - alertRank[b.alert_state];
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'vi');
    });

  let normalCount = 0;
  let lowCount = 0;
  let outCount = 0;
  let hasAnyVal = false;
  let totalEstVal = 0;
  for (const item of currentInventory) {
    if (item.alert_state === 'out_of_stock') outCount++;
    else if (item.alert_state === 'low_stock') lowCount++;
    else normalCount++;
    if (item.estimated_value_vnd !== null) {
      hasAnyVal = true;
      totalEstVal += item.estimated_value_vnd;
    }
  }

  const stockInFiltered = params.stockInVouchers
    .filter((v) => {
      if (v.status === 'cancelled') return false;
      const t = Date.parse(v.occurred_at);
      if (t < fromMs || t >= toExMs) return false;
      if (filter.staffId && v.created_by_id !== filter.staffId) return false;
      return true;
    })
    .map((v) => {
      const items = v.items.filter((it) =>
        matchesIngredientFilter(it.ingredient_id, it.category)
      );
      return {
        ...v,
        items,
        total_cost_vnd: items.reduce((s, it) => s + it.line_total_vnd, 0),
      };
    })
    .filter((v) => v.items.length > 0);

  const stockOutFiltered = params.stockOutVouchers
    .filter((v) => {
      const t = Date.parse(v.occurred_at);
      if (t < fromMs || t >= toExMs) return false;
      if (filter.staffId && v.created_by_id !== filter.staffId) return false;
      return true;
    })
    .map((v) => ({
      ...v,
      items: v.items.filter((it) =>
        matchesIngredientFilter(it.ingredient_id, it.category)
      ),
    }))
    .filter((v) => v.items.length > 0);

  const outMap = new Map<
    string,
    { ingredient_id: string; ingredient_name: string; category: string; unit: string; total_out: number }
  >();
  for (const v of stockOutFiltered) {
    for (const it of v.items) {
      const existing = outMap.get(it.ingredient_id);
      if (existing) {
        existing.total_out = roundQty(existing.total_out + it.quantity);
      } else {
        outMap.set(it.ingredient_id, {
          ingredient_id: it.ingredient_id,
          ingredient_name: it.ingredient_name,
          category: it.category,
          unit: it.unit,
          total_out: it.quantity,
        });
      }
    }
  }

  const stocktakesFiltered = params.stocktakes
    .filter((k) => {
      const t = Date.parse(k.occurred_at);
      if (t < fromMs || t >= toExMs) return false;
      if (filter.staffId && k.created_by_id !== filter.staffId) return false;
      if (
        filter.stocktakeStatus &&
        filter.stocktakeStatus !== 'all' &&
        k.status !== filter.stocktakeStatus
      ) {
        return false;
      }
      return true;
    })
    .map((k) => ({
      ...k,
      items: k.items.filter((it) =>
        matchesIngredientFilter(it.ingredient_id, it.category)
      ),
    }))
    .filter((k) => k.items.length > 0);

  // Stock Summary (Opening -> In -> Out -> Adj+ -> Adj- -> Closing)
  const stockSummary: StockSummaryRow[] = [];
  for (const ing of params.ingredients) {
    if (!matchesIngredientFilter(ing.id, ing.category)) continue;

    const ingMoves = params.movements.filter((m) => m.ingredient_id === ing.id);
    if (ing.status === 'inactive' && ingMoves.length === 0) continue;

    let opening = 0;
    let totalIn = 0;
    let totalOut = 0;
    let adjInc = 0;
    let adjDec = 0;

    for (const m of ingMoves) {
      const t = Date.parse(m.occurred_at);
      if (t < fromMs) {
        opening += m.signed_delta;
      } else if (t >= fromMs && t < toExMs) {
        if (filter.staffId && m.actor_id !== filter.staffId) continue;
        if (m.movement_type === 'in') totalIn += m.quantity;
        else if (m.movement_type === 'out') totalOut += m.quantity;
        else if (m.movement_type === 'adjust_increase') adjInc += m.quantity;
        else if (m.movement_type === 'adjust_decrease') adjDec += m.quantity;
      }
    }

    opening = roundQty(opening);
    totalIn = roundQty(totalIn);
    totalOut = roundQty(totalOut);
    adjInc = roundQty(adjInc);
    adjDec = roundQty(adjDec);
    const closing = roundQty(opening + totalIn - totalOut + adjInc - adjDec);

    stockSummary.push({
      ingredient_id: ing.id,
      ingredient_code: ing.code,
      ingredient_name: ing.name,
      category: ing.category,
      unit: ing.unit,
      ingredient_status: ing.status,
      opening_stock: opening,
      total_in: totalIn,
      total_out: totalOut,
      adjust_increase: adjInc,
      adjust_decrease: adjDec,
      closing_stock: closing,
      min_stock: ing.min_stock,
      alert_state: getStockAlertState({
        current_stock: closing,
        min_stock: ing.min_stock,
      }),
      last_unit_cost_vnd: ing.last_unit_cost_vnd,
    });
  }

  stockSummary.sort((a, b) => a.ingredient_name.localeCompare(b.ingredient_name, 'vi'));

  const discrepancyIds = new Set<string>();
  for (const k of stocktakesFiltered) {
    if (k.status !== 'approved') continue;
    for (const it of k.items) {
      if ((it.applied_delta ?? it.difference) !== 0) {
        discrepancyIds.add(it.ingredient_id);
      }
    }
  }

  return {
    filter,
    fromIso,
    toExclusiveIso,
    generatedAtIso,
    overview: {
      active_ingredients_count: currentInventory.length,
      normal_count: normalCount,
      low_stock_count: lowCount,
      out_of_stock_count: outCount,
      estimated_inventory_value_vnd: hasAnyVal ? totalEstVal : null,
      stock_in_voucher_count: stockInFiltered.length,
      stock_out_voucher_count: stockOutFiltered.length,
      total_stock_in_cost_vnd: stockInFiltered.reduce((s, v) => s + v.total_cost_vnd, 0),
      pending_stocktake_count: stocktakesFiltered.filter((k) => k.status === 'pending').length,
      discrepancy_ingredient_count: discrepancyIds.size,
    },
    current_inventory: currentInventory,
    stock_in_vouchers: stockInFiltered,
    stock_out_vouchers: stockOutFiltered,
    stock_out_by_ingredient: Array.from(outMap.values()).sort((a, b) =>
      a.ingredient_name.localeCompare(b.ingredient_name, 'vi')
    ),
    stock_summary: stockSummary,
    stocktakes: stocktakesFiltered,
  };
}

export function resolveEffectiveHourlyRate(params: {
  employee: PublicUser;
  periodMonth: string;
  rateHistory: HourlyRateHistory[];
}): number {
  const { to } = getHCMMonthRangeExclusive(params.periodMonth);
  const periodEndMs = Date.parse(to);

  const history = params.rateHistory
    .filter(
      (h) => h.employee_id === params.employee.id && Date.parse(h.effective_from) < periodEndMs
    )
    .sort((a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from));

  if (history.length > 0) return history[0].hourly_rate_vnd;
  return params.employee.hourly_rate_vnd;
}

/**
 * Exact payroll cost calculator shared by /api/reports/profit and reconciliation tests.
 * - Uses frozen hourly_rate_vnd from confirmed/paid payroll_records when available.
 * - Otherwise resolves historical rate via resolveEffectiveHourlyRate() + hourly_rate_history.
 * - Aggregates minutes per (employee_id, YYYY-MM) before multiplying & rounding once (matches Bảng lương to the exact dong).
 * - Only applies monthly adjustment_minutes when [from, to] covers the full month or month-to-date (up to todayKey).
 */
export function computePayrollCostForRange(params: {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  todayKey?: string; // YYYY-MM-DD (defaults to HCM today)
  employees: Array<{ id: string; hourly_rate_vnd: number }>;
  attendance: Array<{
    employee_id: string;
    work_date: string; // YYYY-MM-DD
    actual_work_minutes: number | null;
    status: string;
  }>;
  rateHistory: HourlyRateHistory[];
  payrollRecords: Array<{
    employee_id: string;
    period_month: string; // YYYY-MM
    hourly_rate_vnd: number;
    adjustment_minutes?: number | null;
    total_pay_vnd?: number | null;
    status?: string | null;
  }>;
}): number {
  const todayKey = params.todayKey ?? getHCMDateKey(new Date());
  const empMap = new Map(params.employees.map((e) => [e.id, e]));

  // Group completed shifts by (employee_id, period_month)
  const minutesByKey = new Map<string, number>();
  const monthsSeen = new Set<string>();
  const empsByMonth = new Map<string, Set<string>>();

  for (const shift of params.attendance) {
    if (shift.status !== 'completed' && shift.status !== 'resolved') continue;
    if (shift.work_date < params.from || shift.work_date > params.to) continue;
    const mins = Number(shift.actual_work_minutes) || 0;
    if (mins <= 0) continue;
    const month = shift.work_date.slice(0, 7);
    const key = `${shift.employee_id}::${month}`;
    minutesByKey.set(key, (minutesByKey.get(key) ?? 0) + mins);
    monthsSeen.add(month);
    const set = empsByMonth.get(month) ?? new Set<string>();
    set.add(shift.employee_id);
    empsByMonth.set(month, set);
  }

  const storedMap = new Map<string, (typeof params.payrollRecords)[number]>();
  for (const rec of params.payrollRecords) {
    const key = `${rec.employee_id}::${rec.period_month}`;
    storedMap.set(key, rec);
    if (rec.period_month >= params.from.slice(0, 7) && rec.period_month <= params.to.slice(0, 7)) {
      monthsSeen.add(rec.period_month);
      const set = empsByMonth.get(rec.period_month) ?? new Set<string>();
      set.add(rec.employee_id);
      empsByMonth.set(rec.period_month, set);
    }
  }

  const coversMonthForAdjustment = (month: string): boolean => {
    const [yStr, mStr] = month.split('-');
    const year = Number(yStr);
    const m = Number(mStr);
    if (!Number.isFinite(year) || !Number.isFinite(m) || m < 1 || m > 12) return false;
    const monthStart = `${month}-01`;
    const lastDay = String(getDaysInMonth(year, m)).padStart(2, '0');
    const monthEnd = `${month}-${lastDay}`;
    const startsAtBeginning = params.from <= monthStart;
    if (!startsAtBeginning) return false;
    // Full month OR current month-to-date
    return params.to >= monthEnd || (month === todayKey.slice(0, 7) && params.to >= todayKey);
  };

  let totalCost = 0;

  for (const month of monthsSeen) {
    const empIds = empsByMonth.get(month);
    if (!empIds) continue;
    const includeAdjustment = coversMonthForAdjustment(month);

    for (const empId of empIds) {
      const key = `${empId}::${month}`;
      const stored = storedMap.get(key);
      const shiftMins = minutesByKey.get(key) ?? 0;
      const isFrozen = stored && (stored.status === 'confirmed' || stored.status === 'paid');

      // When viewing a full/month-to-date period and payroll is confirmed/paid, match the frozen snapshot exactly
      if (includeAdjustment && isFrozen && stored.total_pay_vnd !== null && stored.total_pay_vnd !== undefined) {
        totalCost += Math.max(0, Number(stored.total_pay_vnd) || 0);
        continue;
      }

      // Resolve effective hourly rate: frozen snapshot -> hourly_rate_history -> current account rate
      let rate = 0;
      if (isFrozen && Number(stored.hourly_rate_vnd) > 0) {
        rate = Number(stored.hourly_rate_vnd);
      } else {
        const emp = empMap.get(empId);
        if (emp) {
          rate = resolveEffectiveHourlyRate({
            employee: emp as PublicUser,
            periodMonth: month,
            rateHistory: params.rateHistory,
          });
        } else if (stored && Number(stored.hourly_rate_vnd) > 0) {
          rate = Number(stored.hourly_rate_vnd);
        }
      }

      const adjMins = includeAdjustment ? Number(stored?.adjustment_minutes ?? 0) : 0;
      const effectiveMins = Math.max(0, shiftMins + adjMins);
      if (effectiveMins > 0 && rate > 0) {
        totalCost += Math.round((effectiveMins / 60) * rate);
      }
    }
  }

  return Math.max(0, totalCost);
}

export function computePayrollForPeriod(params: {
  periodMonth: string;
  employees: PublicUser[];
  attendance: AttendanceRecord[];
  rateHistory: HourlyRateHistory[];
  storedPayrolls: Array<
    Omit<PayrollRecord, 'history'> & { history: PayrollAuditEntry[] }
  >;
  employeeIdFilter?: string;
}): PayrollRecord[] {
  const staffList = params.employees.filter((e) => {
    if (e.role !== 'staff') return false;
    if (params.employeeIdFilter && e.id !== params.employeeIdFilter) return false;
    return true;
  });

  const storedMap = new Map(
    params.storedPayrolls
      .filter((p) => p.period_month === params.periodMonth)
      .map((p) => [p.employee_id, p])
  );

  const results: PayrollRecord[] = [];
  for (const emp of staffList) {
    const empShifts = params.attendance.filter(
      (a) => a.employee_id === emp.id && a.work_date.startsWith(params.periodMonth)
    );
    const stored = storedMap.get(emp.id);

    // Include inactive staff only if they have shifts or a stored payroll in this period
    if (emp.employment_status === 'inactive' && empShifts.length === 0 && !stored) {
      continue;
    }

    // Confirmed or Paid payrolls remain frozen snapshots
    if (stored && (stored.status === 'confirmed' || stored.status === 'paid')) {
      results.push(stored);
      continue;
    }

    const completedShifts = empShifts.filter(
      (s) => s.status === 'completed' && s.actual_work_minutes !== null
    );
    const shiftMinutes = completedShifts.reduce(
      (sum, s) => sum + (s.actual_work_minutes ?? 0),
      0
    );
    const adjustmentMinutes = Number(stored?.adjustment_minutes ?? 0);
    const totalMinutes = Math.max(0, shiftMinutes + adjustmentMinutes);
    const totalHours = Math.round((totalMinutes / 60) * 100) / 100;
    const rate = resolveEffectiveHourlyRate({
      employee: emp,
      periodMonth: params.periodMonth,
      rateHistory: params.rateHistory,
    });
    const totalPay = Math.round((totalMinutes / 60) * rate);
    const needsReview = empShifts.filter((s) => s.status === 'needs_review').length;

    results.push({
      id: stored?.id ?? `pay-${emp.id}-${params.periodMonth}`,
      employee_id: emp.id,
      employee_code: emp.employee_code,
      employee_name: emp.full_name,
      period_month: params.periodMonth,
      shift_count: completedShifts.length,
      total_work_hours: totalHours,
      adjustment_minutes: adjustmentMinutes,
      adjustment_note: stored?.adjustment_note ?? null,
      hourly_rate_vnd: rate,
      total_pay_vnd: totalPay,
      needs_review_count: needsReview,
      status: 'unconfirmed',
      confirmed_at: null,
      confirmed_by_name: null,
      paid_at: null,
      paid_by_name: null,
      history: stored?.history ?? [],
    });
  }

  return results.sort((a, b) => a.employee_code.localeCompare(b.employee_code));
}

export function buildStaffReportData(params: {
  periodMonth: string;
  employeeIdFilter?: string;
  generatedAtIso: string;
  employees: PublicUser[];
  attendance: AttendanceRecord[];
  payrollRows: PayrollRecord[];
}): StaffReportData {
  const periodAttendance = params.attendance.filter((a) => {
    if (!a.work_date.startsWith(params.periodMonth)) return false;
    if (params.employeeIdFilter && a.employee_id !== params.employeeIdFilter) return false;
    return true;
  });

  const activeStaff = params.employees.filter(
    (e) => e.role === 'staff' && e.employment_status === 'active'
  );
  const workingNow = params.attendance.filter((a) => a.status === 'working');
  const todayKey = getHCMDateKey(params.generatedAtIso);
  void todayKey;

  return {
    period_month: params.periodMonth,
    employee_filter_id: params.employeeIdFilter ?? null,
    generatedAtIso: params.generatedAtIso,
    overview: {
      active_staff_count: activeStaff.length,
      currently_working_count: workingNow.length,
      total_work_hours:
        Math.round(
          params.payrollRows.reduce((s, r) => s + r.total_work_hours, 0) * 100
        ) / 100,
      total_pay_vnd: params.payrollRows.reduce((s, r) => s + r.total_pay_vnd, 0),
      unconfirmed_count: params.payrollRows.filter((r) => r.status === 'unconfirmed').length,
      confirmed_count: params.payrollRows.filter((r) => r.status === 'confirmed').length,
      paid_count: params.payrollRows.filter((r) => r.status === 'paid').length,
      needs_review_count: periodAttendance.filter((a) => a.status === 'needs_review').length,
    },
    payroll_rows: params.payrollRows,
    attendance_rows: periodAttendance,
  };
}
