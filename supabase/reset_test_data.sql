-- =============================================================================
-- Cà Phê Học Bài — Xóa sạch dữ liệu test trên Supabase trước ngày khai trương
-- GIỮ NGUYÊN: 20 thẻ (01..20), bảng giá 3 gói (1h/2h/3h), cấu hình quán,
--             tài khoản Chủ quán (owner), mã QR chấm công hiện tại,
--             tất cả hàm RPC, bảo mật RLS và lịch pg_cron 1 phút.
-- CHỈ XÓA:    Lượt sử dụng thẻ, giao dịch, hoàn tiền, phiếu QR, nhật ký audit,
--             phiếu nhập/xuất/kiểm kê kho, sổ cái kho, nguyên liệu test,
--             chấm công, bảng lương, nhân viên test (giữ lại tài khoản owner).
-- =============================================================================

TRUNCATE TABLE
  public.audit_logs,
  public.receipts,
  public.refunds,
  public.transaction_items,
  public.transactions,
  public.sessions,
  public.daily_code_counters,
  public.stock_movements,
  public.stocktake_items,
  public.stocktake_vouchers,
  public.stock_out_items,
  public.stock_out_vouchers,
  public.stock_in_items,
  public.stock_in_vouchers,
  public.ingredients,
  public.payroll_audit_logs,
  public.payroll_records,
  public.attendance_records,
  public.hourly_rate_history,
  public.login_rate_limits
RESTART IDENTITY CASCADE;

DELETE FROM public.employee_accounts WHERE username <> 'owner';
