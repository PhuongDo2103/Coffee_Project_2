export type UserRole = 'owner' | 'staff';
export type WarehouseRole = 'in_out' | 'stocktake';
export type EmploymentStatus = 'active' | 'inactive';
export type AccountStatus = 'active' | 'locked';

export interface EmployeeAccount {
  id: string;
  employee_code: string; // OWN-001, NV-001, ...
  username: string;
  password_hash: string; // salted hash — never plain text
  full_name: string;
  phone: string;
  role: UserRole;
  warehouse_role?: WarehouseRole; // 'in_out' (default) | 'stocktake' (owner always has full access)
  start_date: string; // YYYY-MM-DD
  hourly_rate_vnd: number; // integer VND >= 0
  employment_status: EmploymentStatus;
  account_status: AccountStatus;
  created_at: string;
  updated_at: string;
}

export type PublicUser = Omit<EmployeeAccount, 'password_hash'>;

export interface HourlyRateHistory {
  id: string;
  employee_id: string;
  hourly_rate_vnd: number;
  effective_from: string; // ISO timestamptz
  changed_by_name: string;
}

// =============================================================================
// INVENTORY MODULE
// =============================================================================

export type IngredientStatus = 'active' | 'inactive';
export type StockAlertState = 'normal' | 'low_stock' | 'out_of_stock';

export const DEFAULT_INGREDIENT_CATEGORIES = [
  'Trà',
  'Cà phê',
  'Sữa',
  'Đường',
  'Si rô',
  'Đồ thêm',
  'Nguyên liệu khác',
] as const;

export const DEFAULT_INGREDIENT_UNITS = [
  'kg',
  'g',
  'lít',
  'ml',
  'túi',
  'hộp',
  'chai',
  'gói',
  'lon',
] as const;

export interface Ingredient {
  id: string;
  code: string; // NL-001
  name: string;
  category: string;
  unit: string;
  current_stock: number;
  line_stock?: number;
  is_line_item?: boolean;
  min_stock: number;
  status: IngredientStatus;
  last_unit_cost_vnd: number | null;
  created_at: string;
  updated_at: string;
}

export interface LineRefillRecord {
  id: string;
  refill_date: string; // YYYY-MM-DD
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  unit: string;
  quantity: number;
  stock_out_voucher_id: string | null;
  stock_out_code: string | null;
  actor_id: string;
  actor_name: string;
  note: string | null;
  occurred_at: string;
}

export interface LineDailyCountRecord {
  id: string;
  count_date: string; // YYYY-MM-DD
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  unit: string;
  opening_stock: number;
  refilled_qty: number;
  closing_stock: number;
  consumed_qty: number;
  counted_by_id: string;
  counted_by_name: string;
  note: string | null;
  counted_at: string;
  updated_at: string;
}

export interface LineCurrentItem {
  ingredient_id: string;
  code: string;
  name: string;
  category: string;
  unit: string;
  warehouse_stock: number;
  line_stock: number;
  opening_today: number;
  refilled_today: number;
  consumed_today: number | null;
  counted_today: boolean;
  last_closing_today: number | null;
}

export interface LineCounterData {
  today: string;
  from: string;
  to: string;
  items: LineCurrentItem[];
  refills: LineRefillRecord[];
  daily_counts: LineDailyCountRecord[];
}

export type StockMovementType =
  | 'in'
  | 'out'
  | 'adjust_increase'
  | 'adjust_decrease';

export interface StockMovement {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  unit: string;
  movement_type: StockMovementType;
  quantity: number; // always > 0
  signed_delta: number; // +quantity or -quantity
  unit_price_vnd: number | null;
  total_cost_vnd: number | null;
  reference_code: string; // PN-..., PX-..., KK-...
  reference_id: string;
  actor_id: string;
  actor_name: string;
  reason: string | null;
  note: string | null;
  occurred_at: string;
}

export interface StockInItem {
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  unit: string;
  quantity: number;
  unit_price_vnd: number;
  line_total_vnd: number;
}

export interface StockInVoucher {
  id: string;
  voucher_code: string; // PN-YYYYMMDD-001
  idempotency_key?: string;
  occurred_at: string;
  items: StockInItem[];
  total_cost_vnd: number;
  created_by_id: string;
  created_by_name: string;
  staff_name?: string;
  shift_label?: string;
  note: string | null;
  status: 'confirmed' | 'cancelled';
  cancelled_at?: string | null;
  cancelled_by_id?: string | null;
  cancelled_by_name?: string | null;
  cancel_reason?: string | null;
}

export interface StockOutItem {
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  unit: string;
  quantity: number;
}

export interface StockOutVoucher {
  id: string;
  voucher_code: string; // PX-YYYYMMDD-001
  idempotency_key?: string;
  occurred_at: string;
  items: StockOutItem[];
  reason: string;
  created_by_id: string;
  created_by_name: string;
  staff_name?: string;
  shift_label?: string;
  note: string | null;
  status: 'confirmed';
}

export type StocktakeStatus = 'draft' | 'pending' | 'approved' | 'rejected';

export interface StocktakeItem {
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  unit: string;
  system_stock_at_count: number;
  actual_stock: number;
  difference: number; // actual_stock - system_stock_at_count
  reason: string;
  applied_delta: number | null; // actual adjustment written on approval
}

export interface StocktakeDriftConflict {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  system_stock_at_count: number;
  current_stock: number;
  actual_stock: number;
}

export interface StocktakeVoucher {
  id: string;
  stocktake_code: string; // KK-YYYYMMDD-001
  idempotency_key?: string;
  occurred_at: string;
  items: StocktakeItem[];
  note: string | null;
  evidence_photo_url: string | null;
  created_by_id: string;
  created_by_name: string;
  submitted_at: string | null;
  reviewed_by_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  status: StocktakeStatus;
}

export interface StockSummaryRow {
  ingredient_id: string;
  ingredient_code: string;
  ingredient_name: string;
  category: string;
  unit: string;
  ingredient_status: IngredientStatus;
  opening_stock: number;
  total_in: number;
  total_out: number;
  adjust_increase: number;
  adjust_decrease: number;
  closing_stock: number;
  min_stock: number;
  alert_state: StockAlertState;
  last_unit_cost_vnd: number | null;
}

export interface InventoryReportFilter {
  fromDate: string; // YYYY-MM-DD (Asia/Ho_Chi_Minh)
  toDate: string; // YYYY-MM-DD (Asia/Ho_Chi_Minh)
  ingredientId?: string;
  category?: string;
  staffId?: string;
  stocktakeStatus?: 'all' | StocktakeStatus;
}

export interface InventoryReportData {
  filter: InventoryReportFilter;
  fromIso: string;
  toExclusiveIso: string;
  generatedAtIso: string;
  overview: {
    active_ingredients_count: number;
    normal_count: number;
    low_stock_count: number;
    out_of_stock_count: number;
    estimated_inventory_value_vnd: number | null;
    stock_in_voucher_count: number;
    stock_out_voucher_count: number;
    total_stock_in_cost_vnd: number;
    pending_stocktake_count: number;
    discrepancy_ingredient_count: number;
  };
  current_inventory: Array<
    Ingredient & {
      alert_state: StockAlertState;
      estimated_value_vnd: number | null;
    }
  >;
  stock_in_vouchers: StockInVoucher[];
  stock_out_vouchers: StockOutVoucher[];
  stock_out_by_ingredient: Array<{
    ingredient_id: string;
    ingredient_name: string;
    category: string;
    unit: string;
    total_out: number;
  }>;
  stock_summary: StockSummaryRow[];
  stocktakes: StocktakeVoucher[];
}

// =============================================================================
// STAFF, QR ATTENDANCE, BREAKS & PAYROLL MODULE
// =============================================================================

export interface ShopQrToken {
  token: string;
  generated_at: string;
  expires_at: string;
}

export type AttendanceStatus =
  | 'working'
  | 'completed'
  | 'needs_review';

export type AttendanceIssueType =
  | 'missing_check_in'
  | 'missing_check_out';

export interface AttendanceRecord {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  work_date: string; // YYYY-MM-DD in Asia/Ho_Chi_Minh
  check_in_at: string | null;
  check_out_at: string | null;
  actual_work_minutes: number | null; // null if incomplete/needs_review
  status: AttendanceStatus;
  issue_type: AttendanceIssueType | null;
  note: string | null;
  qr_token_used: string | null;
  check_in_photo_url?: string | null;
  check_out_photo_url?: string | null;
  resolved_by_name: string | null;
  resolved_at: string | null;
}

export type PayrollStatus = 'unconfirmed' | 'confirmed' | 'paid';

export interface PayrollAuditEntry {
  action: 'confirmed' | 'paid' | 'reopened';
  actor_name: string;
  at: string;
  note: string | null;
}

export interface PayrollRecord {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  period_month: string; // YYYY-MM
  shift_count: number;
  total_work_hours: number; // rounded 2 decimals
  adjustment_minutes?: number; // owner manual +/- minutes adjustment
  adjustment_note?: string | null;
  hourly_rate_vnd: number; // frozen snapshot once confirmed
  total_pay_vnd: number; // integer VND
  needs_review_count: number;
  status: PayrollStatus;
  confirmed_at: string | null;
  confirmed_by_name: string | null;
  paid_at: string | null;
  paid_by_name: string | null;
  history: PayrollAuditEntry[];
}

export interface StaffReportData {
  period_month: string; // YYYY-MM
  employee_filter_id: string | null;
  generatedAtIso: string;
  overview: {
    active_staff_count: number;
    currently_working_count: number;
    total_work_hours: number;
    total_pay_vnd: number;
    unconfirmed_count: number;
    confirmed_count: number;
    paid_count: number;
    needs_review_count: number;
  };
  payroll_rows: PayrollRecord[];
  attendance_rows: AttendanceRecord[];
}
