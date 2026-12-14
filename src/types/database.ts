export type PackageCode = '1h' | '2h' | '3h';
export type PaymentMethod = 'cash' | 'transfer';
export type SessionStatus = 'active' | 'checked_out' | 'cancelled';
export type TransactionType = 'initial' | 'extension';
export type TransactionStatus = 'completed';
export type StaffRole = 'staff' | 'admin';

export type CancelReasonCode =
  | 'staff_mistake'
  | 'customer_stopped'
  | 'shop_issue'
  | 'other';

export interface StaffProfile {
  user_id: string;
  full_name: string;
  email: string;
  role: StaffRole;
}

export interface Mica {
  id: number;
  code: string; // '01' .. '20'
}

export interface ServicePackage {
  code: PackageCode;
  name: string;
  duration_minutes: number;
  price_vnd: number;
  active: boolean;
}

export interface Session {
  id: string;
  session_code: string; // e.g., PH-20261209-001
  mica_id: number;
  mica_code: string;
  customer_name?: string | null;
  started_at: string; // ISO timestamptz (UTC)
  expires_at: string; // ISO timestamptz (UTC)
  checked_out_at: string | null;
  cancelled_at: string | null;
  status: SessionStatus;
  cancel_reason_code: CancelReasonCode | null;
  cancel_reason: string | null;
  warned_at: string | null;
  created_by: string;
  current_package_code: PackageCode;
  extension_count: number;
}

export interface Transaction {
  id: string;
  tx_code: string; // e.g., GD-20261209-001
  session_id: string;
  session_code: string;
  mica_code: string;
  type: TransactionType;
  package_code: PackageCode;
  package_name: string;
  amount_vnd: number; // integer VND
  payment_method: PaymentMethod;
  paid_at: string; // ISO timestamptz
  period_start: string; // ISO timestamptz
  period_end: string; // ISO timestamptz
  status: TransactionStatus;
  idempotency_key: string;
  created_by: string;
}

export interface Refund {
  id: string;
  refund_code: string;
  transaction_id: string;
  session_id: string;
  amount_vnd: number;
  refunded_at: string;
  note: string | null;
  created_by: string;
}

export interface ReceiptSnapshot {
  receipt_code: string;
  tx_code: string;
  session_code: string;
  mica_code: string;
  customer_name?: string | null;
  transaction_type: TransactionType;
  package_code: PackageCode;
  package_name: string;
  amount_vnd: number;
  payment_method: PaymentMethod;
  paid_at: string;
  session_started_at: string;
  period_start: string;
  period_end: string;
  shop_name: string;
  shop_address: string;
  shop_hotline: string;
}

export interface Receipt {
  id: string;
  receipt_code: string;
  transaction_id: string;
  access_token: string; // >= 128-bit random hex string
  snapshot: ReceiptSnapshot;
  created_at: string;
}

export interface AuditLog {
  id: string;
  action: 'start_session' | 'extend_session' | 'checkout_session' | 'cancel_session' | 'refund';
  entity_id: string;
  actor_id: string;
  actor_name: string;
  detail: string;
  created_at: string;
}

/** Derived dashboard view row: 1 per mica (01..20) joined with its active session (if any) */
export interface DashboardMica {
  mica_id: number;
  mica_code: string;
  active_session: Session | null;
  total_paid_vnd: number;
  latest_receipt: Receipt | null;
}

export interface SessionDetailData {
  session: Session;
  transactions: Array<Transaction & { receipt: Receipt | null; refunded_vnd: number }>;
  refunds: Refund[];
  total_paid_vnd: number;
  total_refunded_vnd: number;
}

export interface TransactionWithReceipt extends Transaction {
  receipt: Receipt | null;
  refunded_vnd: number;
}

export interface RevenueDailyPoint {
  date_key: string; // YYYY-MM-DD in Asia/Ho_Chi_Minh
  label: string; // dd/MM
  collected_vnd: number;
  refunded_vnd: number;
  net_vnd: number;
  tx_count: number;
}

export interface RevenueReport {
  from: string;
  to: string;
  total_collected_vnd: number;
  total_refunded_vnd: number;
  net_revenue_vnd: number;
  cash_vnd: number;
  transfer_vnd: number;
  total_transactions: number;
  package_stats: {
    initial_1h: number;
    initial_2h: number;
    initial_3h: number;
    extension_1h: number;
    extension_2h: number;
    extension_3h: number;
  };
  daily_series: RevenueDailyPoint[];
  transactions: TransactionWithReceipt[];
}

export interface StartSessionResult {
  session: Session;
  transaction: Transaction;
  receipt: Receipt;
  deduplicated?: boolean;
}

export interface ExtendSessionResult {
  session: Session;
  transaction: Transaction;
  receipt: Receipt;
  deduplicated?: boolean;
}

export interface CancelSessionResult {
  session: Session;
  refunds: Refund[];
}
