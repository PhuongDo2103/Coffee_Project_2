-- =============================================================================
-- Bản vá nhanh 1 giây cho Supabase: bổ sung schema `extensions` vào search_path
-- của toàn bộ hàm RPC (để pgcrypto: crypt / gen_salt / gen_random_bytes hoạt động).
-- Chỉ cần copy dán vào SQL Editor -> bấm Run (không ảnh hưởng dữ liệu).
-- =============================================================================

ALTER FUNCTION public.get_server_time() SET search_path = public, extensions;
ALTER FUNCTION public.next_business_code(TEXT, TIMESTAMPTZ) SET search_path = public, extensions;
ALTER FUNCTION public.run_auto_maintenance_tick() SET search_path = public, extensions;
ALTER FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.checkout_session(UUID, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.cancel_session(UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.get_receipt_by_token(TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.get_session_detail(UUID) SET search_path = public, extensions;
ALTER FUNCTION public.revenue_report(TIMESTAMPTZ, TIMESTAMPTZ) SET search_path = public, extensions;
ALTER FUNCTION public.authenticate_employee(TEXT, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.create_employee_account(TEXT, TEXT, TEXT, TEXT, TEXT, DATE, INTEGER, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.update_employee_account(UUID, TEXT, TEXT, DATE, INTEGER, TEXT, TEXT, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.toggle_employee_lock(UUID, BOOLEAN, UUID) SET search_path = public, extensions;
ALTER FUNCTION public.create_stock_in_voucher(UUID, JSONB, TEXT, UUID) SET search_path = public, extensions;
ALTER FUNCTION public.create_stock_out_voucher(UUID, JSONB, TEXT, TEXT, UUID) SET search_path = public, extensions;
ALTER FUNCTION public.create_stocktake_voucher(UUID, JSONB, TEXT, TEXT, BOOLEAN, UUID) SET search_path = public, extensions;
ALTER FUNCTION public.approve_stocktake_voucher(UUID, UUID, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.reconcile_stocktake_conflicts(UUID, UUID, JSONB) SET search_path = public, extensions;
ALTER FUNCTION public.rotate_shop_qr_token(UUID) SET search_path = public, extensions;
ALTER FUNCTION public.attendance_check_in(UUID, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.attendance_check_out(UUID, TEXT) SET search_path = public, extensions;
ALTER FUNCTION public.resolve_attendance_issue(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) SET search_path = public, extensions;
