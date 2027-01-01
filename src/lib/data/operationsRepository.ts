import {
  AttendanceRecord,
  EmploymentStatus,
  Ingredient,
  InventoryReportData,
  InventoryReportFilter,
  LineCounterData,
  PayrollRecord,
  PublicUser,
  ShopQrToken,
  StaffReportData,
  StockInVoucher,
  StockOutVoucher,
  StocktakeDriftConflict,
  StocktakeVoucher,
  UserRole,
} from '@/types/operations';
import { StocktakeDriftConflictError } from '@/lib/constants';
import {
  AppHttpError,
  fetchWithTimeout,
  getHttpErrorMessage,
  parseRetryAfterHeader,
} from '@/lib/net/fetchClient';

export const AUTH_EXPIRED_EVENT = 'cphb:auth-expired';

export function notifyAuthExpired(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
}

async function opsFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithTimeout(url, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
    conflicts?: StocktakeDriftConflict[];
  };

  if (res.status === 401) {
    notifyAuthExpired();
    throw new AppHttpError(getHttpErrorMessage(401, body?.error), {
      status: 401,
      code: body?.code,
    });
  }

  if (res.status === 409 && body?.code === 'STOCKTAKE_DRIFT_CONFLICT') {
    throw new StocktakeDriftConflictError(body.conflicts ?? []);
  }

  if (!res.ok) {
    const retryAfter = parseRetryAfterHeader(res);
    throw new AppHttpError(getHttpErrorMessage(res.status, body?.error, retryAfter), {
      status: res.status,
      code: body?.code,
      retryAfterSeconds: retryAfter,
    });
  }

  return body;
}

export const operationsRepository = {
  // ---- INVENTORY ----
  async listIngredients(includeInactive = true): Promise<Ingredient[]> {
    const res = await opsFetch<{ ingredients: Ingredient[] }>(
      `/api/inventory/ingredients?includeInactive=${includeInactive ? 'true' : 'false'}`
    );
    return res.ingredients ?? [];
  },

  async createIngredient(input: {
    name: string;
    category: string;
    unit: string;
    min_stock: number;
    initial_stock?: number;
    is_line_item?: boolean;
  }): Promise<Ingredient> {
    const res = await opsFetch<{ ingredient: Ingredient }>(
      '/api/inventory/ingredients',
      { method: 'POST', body: JSON.stringify(input) }
    );
    return res.ingredient;
  },

  async updateIngredient(input: {
    id: string;
    name?: string;
    category?: string;
    unit?: string;
    min_stock?: number;
    is_line_item?: boolean;
  }): Promise<Ingredient> {
    const res = await opsFetch<{ ingredient: Ingredient }>(
      '/api/inventory/ingredients',
      { method: 'PATCH', body: JSON.stringify({ action: 'update', ...input }) }
    );
    return res.ingredient;
  },

  async toggleIngredientStatus(id: string, active: boolean): Promise<Ingredient> {
    const res = await opsFetch<{ ingredient: Ingredient }>(
      '/api/inventory/ingredients',
      { method: 'PATCH', body: JSON.stringify({ action: 'toggle_status', id, active }) }
    );
    return res.ingredient;
  },

  async listStockIn(): Promise<StockInVoucher[]> {
    const res = await opsFetch<{ vouchers: StockInVoucher[] }>('/api/inventory/stock-in');
    return res.vouchers ?? [];
  },

  async createStockIn(input: {
    items: Array<{ ingredient_id: string; quantity: number; unit_price_vnd: number }>;
    note?: string;
    idempotency_key?: string;
  }): Promise<StockInVoucher> {
    const res = await opsFetch<{ voucher: StockInVoucher }>('/api/inventory/stock-in', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.voucher;
  },

  async cancelStockIn(input: {
    voucher_id: string;
    reason: string;
  }): Promise<StockInVoucher> {
    const res = await opsFetch<{ voucher: StockInVoucher }>('/api/inventory/stock-in', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'cancel', ...input }),
    });
    return res.voucher;
  },

  async listStockOut(): Promise<StockOutVoucher[]> {
    const res = await opsFetch<{ vouchers: StockOutVoucher[] }>('/api/inventory/stock-out');
    return res.vouchers ?? [];
  },

  async createStockOut(input: {
    items: Array<{ ingredient_id: string; quantity: number }>;
    reason: string;
    note?: string;
    idempotency_key?: string;
  }): Promise<StockOutVoucher> {
    const res = await opsFetch<{ voucher: StockOutVoucher }>('/api/inventory/stock-out', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.voucher;
  },

  async listStocktakes(): Promise<StocktakeVoucher[]> {
    const res = await opsFetch<{ stocktakes: StocktakeVoucher[] }>(
      '/api/inventory/stocktakes'
    );
    return res.stocktakes ?? [];
  },

  async createStocktake(input: {
    items: Array<{ ingredient_id: string; actual_stock: number; reason?: string }>;
    staff_name: string;
    shift_label: string;
    note: string;
    evidence_photo_url?: string | null;
    submit_immediately?: boolean;
    idempotency_key?: string;
  }): Promise<StocktakeVoucher> {
    const res = await opsFetch<{ voucher: StocktakeVoucher }>(
      '/api/inventory/stocktakes',
      { method: 'POST', body: JSON.stringify(input) }
    );
    return res.voucher;
  },

  async submitStocktake(voucherId: string): Promise<StocktakeVoucher> {
    const res = await opsFetch<{ voucher: StocktakeVoucher }>(
      '/api/inventory/stocktakes',
      { method: 'PATCH', body: JSON.stringify({ action: 'submit', voucher_id: voucherId }) }
    );
    return res.voucher;
  },

  async approveStocktake(
    voucherId: string,
    opts?: { review_note?: string }
  ): Promise<StocktakeVoucher> {
    const res = await opsFetch<{ voucher: StocktakeVoucher }>(
      '/api/inventory/stocktakes',
      {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'approve',
          voucher_id: voucherId,
          review_note: opts?.review_note,
        }),
      }
    );
    return res.voucher;
  },

  async reconcileStocktakeConflicts(
    voucherId: string,
    updates?: Array<{ ingredient_id: string; actual_stock?: number; reason?: string }>
  ): Promise<StocktakeVoucher> {
    const res = await opsFetch<{ voucher: StocktakeVoucher }>(
      '/api/inventory/stocktakes',
      {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'reconcile',
          voucher_id: voucherId,
          updates: updates ?? [],
        }),
      }
    );
    return res.voucher;
  },

  async rejectStocktake(voucherId: string, reviewNote: string): Promise<StocktakeVoucher> {
    const res = await opsFetch<{ voucher: StocktakeVoucher }>(
      '/api/inventory/stocktakes',
      {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'reject',
          voucher_id: voucherId,
          review_note: reviewNote,
        }),
      }
    );
    return res.voucher;
  },

  async getInventoryReportData(
    filter: InventoryReportFilter
  ): Promise<InventoryReportData> {
    const qs = new URLSearchParams({
      fromDate: filter.fromDate,
      toDate: filter.toDate,
    });
    if (filter.ingredientId) qs.set('ingredientId', filter.ingredientId);
    if (filter.category) qs.set('category', filter.category);
    if (filter.staffId) qs.set('staffId', filter.staffId);
    if (filter.stocktakeStatus) qs.set('stocktakeStatus', filter.stocktakeStatus);

    const res = await opsFetch<{ report: InventoryReportData }>(
      `/api/inventory/report?${qs.toString()}`
    );
    return res.report;
  },

  async getLineCounterData(from: string, to: string): Promise<LineCounterData> {
    const qs = new URLSearchParams({ from, to });
    return opsFetch<LineCounterData>(`/api/inventory/line?${qs.toString()}`);
  },

  async refillLineFromWarehouse(input: {
    items: Array<{ ingredient_id: string; quantity: number }>;
    note?: string;
    idempotency_key?: string;
  }): Promise<{ replayed: boolean }> {
    return opsFetch<{ replayed: boolean }>('/api/inventory/line/refill', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async submitLineDailyCount(input: {
    count_date?: string;
    items: Array<{ ingredient_id: string; closing_stock: number }>;
    note?: string;
  }): Promise<{ count_date: string }> {
    return opsFetch<{ count_date: string }>('/api/inventory/line/count', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // ---- STAFF, QR ATTENDANCE & PAYROLL ----
  async listAccounts(): Promise<PublicUser[]> {
    const res = await opsFetch<{ accounts: PublicUser[] }>('/api/staff/accounts');
    return res.accounts ?? [];
  },

  async createAccount(input: {
    username: string;
    password: string;
    full_name: string;
    phone: string;
    role: UserRole;
    warehouse_role?: 'in_out' | 'stocktake';
    start_date: string;
    hourly_rate_vnd: number;
  }): Promise<PublicUser> {
    const res = await opsFetch<{ account: PublicUser }>('/api/staff/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.account;
  },

  async updateAccount(input: {
    id: string;
    full_name?: string;
    phone?: string;
    start_date?: string;
    hourly_rate_vnd?: number;
    employment_status?: EmploymentStatus;
    warehouse_role?: 'in_out' | 'stocktake';
    new_password?: string;
  }): Promise<PublicUser> {
    const res = await opsFetch<{ account: PublicUser }>('/api/staff/accounts', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'update', ...input }),
    });
    return res.account;
  },

  async toggleAccountLock(id: string, lock: boolean): Promise<PublicUser> {
    const res = await opsFetch<{ account: PublicUser }>('/api/staff/accounts', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'toggle_lock', id, lock }),
    });
    return res.account;
  },

  async getShopQr(): Promise<ShopQrToken> {
    const res = await opsFetch<{ qr: ShopQrToken }>('/api/staff/qr');
    return res.qr;
  },

  async rotateShopQr(): Promise<ShopQrToken> {
    const res = await opsFetch<{ qr: ShopQrToken }>('/api/staff/qr', {
      method: 'POST',
    });
    return res.qr;
  },

  async listAttendance(filters?: {
    periodMonth?: string;
    employeeId?: string;
  }): Promise<{ records: AttendanceRecord[]; activeShift: AttendanceRecord | null }> {
    const qs = new URLSearchParams();
    if (filters?.periodMonth) qs.set('periodMonth', filters.periodMonth);
    if (filters?.employeeId) qs.set('employeeId', filters.employeeId);
    const query = qs.toString();
    return opsFetch<{ records: AttendanceRecord[]; activeShift: AttendanceRecord | null }>(
      `/api/staff/attendance${query ? `?${query}` : ''}`
    );
  },

  async checkIn(photoUrl: string): Promise<AttendanceRecord> {
    const res = await opsFetch<{ record: AttendanceRecord }>('/api/staff/attendance', {
      method: 'POST',
      body: JSON.stringify({ action: 'check_in', photo_url: photoUrl }),
    });
    return res.record;
  },

  async checkOut(photoUrl: string): Promise<AttendanceRecord> {
    const res = await opsFetch<{ record: AttendanceRecord }>('/api/staff/attendance', {
      method: 'POST',
      body: JSON.stringify({ action: 'check_out', photo_url: photoUrl }),
    });
    return res.record;
  },

  async resolveAttendanceIssue(input: {
    record_id: string;
    check_in_at: string;
    check_out_at: string;
    note?: string;
  }): Promise<AttendanceRecord> {
    const res = await opsFetch<{ record: AttendanceRecord }>('/api/staff/attendance', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    return res.record;
  },

  async listPayroll(periodMonth: string, employeeId?: string): Promise<PayrollRecord[]> {
    const qs = new URLSearchParams({ periodMonth });
    if (employeeId) qs.set('employeeId', employeeId);
    const res = await opsFetch<{ payroll: PayrollRecord[] }>(
      `/api/staff/payroll?${qs.toString()}`
    );
    return res.payroll ?? [];
  },

  async adjustPayrollHours(input: {
    employee_id: string;
    period_month: string;
    adjustment_minutes: number;
    note: string;
  }): Promise<void> {
    await opsFetch('/api/staff/payroll', {
      method: 'POST',
      body: JSON.stringify({
        action: 'adjust_hours',
        ...input,
      }),
    });
  },

  async confirmPayroll(
    employeeId: string,
    periodMonth: string,
    note?: string
  ): Promise<void> {
    await opsFetch('/api/staff/payroll', {
      method: 'POST',
      body: JSON.stringify({
        action: 'confirm',
        employee_id: employeeId,
        period_month: periodMonth,
        note,
      }),
    });
  },

  async reopenPayroll(
    employeeId: string,
    periodMonth: string,
    note: string
  ): Promise<void> {
    await opsFetch('/api/staff/payroll', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reopen',
        employee_id: employeeId,
        period_month: periodMonth,
        note,
      }),
    });
  },

  async markPayrollPaid(
    employeeId: string,
    periodMonth: string,
    paidAtIso?: string,
    note?: string
  ): Promise<void> {
    await opsFetch('/api/staff/payroll', {
      method: 'POST',
      body: JSON.stringify({
        action: 'mark_paid',
        employee_id: employeeId,
        period_month: periodMonth,
        paid_at_iso: paidAtIso,
        note,
      }),
    });
  },

  async getStaffReportData(
    periodMonth: string,
    employeeId?: string
  ): Promise<StaffReportData> {
    const qs = new URLSearchParams({ periodMonth });
    if (employeeId) qs.set('employeeId', employeeId);
    const res = await opsFetch<{ report: StaffReportData }>(
      `/api/staff/report?${qs.toString()}`
    );
    return res.report;
  },
};
