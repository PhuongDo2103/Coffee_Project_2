-- =============================================================================
-- Cà Phê Học Bài (CoffeeTime) — Migration 0007: Safe Owner-Only System Reset
-- =============================================================================
-- Triển khai hệ thống Reset Data an toàn dành riêng cho Owner:
--   1. public.system_reset_config      — Lưu Reset Key dạng bcrypt hash (pgcrypto),
--                                        tuyệt đối không lưu plaintext.
--   2. public.system_reset_backups     — Lưu bản sao lưu đầy đủ dạng JSONB + SHA-256
--                                        checksum xác minh trước khi xóa dữ liệu.
--   3. public.system_reset_audit_logs  — Nhật ký bảo mật (không bao giờ ghi key/mật khẩu).
--   4. RPCs SECURITY DEFINER:
--        - set_system_reset_key(...)
--        - verify_system_reset_key(...)        (kèm chống dò 3 lần -> 15/30/60 phút)
--        - create_verified_system_backup(...)  (tạo backup + kiểm tra SHA-256 bắt buộc)
--        - execute_verified_system_reset(...)  (xóa có kiểm soát theo thứ tự FK,
--                                               giữ nguyên Owner, 20 thẻ, 3 gói, cấu hình)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Cấu hình Reset Key (1 dòng duy nhất id = 1)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.system_reset_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  reset_key_hash TEXT,
  configured_at TIMESTAMPTZ,
  configured_by_id UUID REFERENCES public.employee_accounts(id) ON DELETE SET NULL,
  configured_by_name TEXT,
  last_reset_at TIMESTAMPTZ,
  last_backup_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.system_reset_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Kho bản sao lưu bắt buộc trước khi Reset (KHÔNG BAO GIỜ bị Reset xóa)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.system_reset_backups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('creating', 'verified', 'failed')),
  verified BOOLEAN NOT NULL DEFAULT false,
  checksum_sha256 TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  byte_size INTEGER NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
  table_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_id UUID REFERENCES public.employee_accounts(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  error_detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_system_reset_backups_created_at
  ON public.system_reset_backups (created_at DESC);

-- -----------------------------------------------------------------------------
-- 3. Nhật ký bảo mật cho mọi thao tác liên quan tới Reset (KHÔNG chứa Reset Key)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.system_reset_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL CHECK (
    action IN (
      'configure_reset_key',
      'rotate_reset_key',
      'verify_key_failed',
      'verify_key_locked',
      'verify_key_success',
      'backup_created',
      'backup_failed',
      'reset_duplicate_blocked',
      'reset_executed',
      'reset_failed'
    )
  ),
  status TEXT NOT NULL CHECK (status IN ('success', 'denied', 'failed')),
  actor_id UUID REFERENCES public.employee_accounts(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  backup_id UUID REFERENCES public.system_reset_backups(id) ON DELETE SET NULL,
  backup_code TEXT,
  idempotency_key UUID,
  client_ip TEXT,
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_system_reset_audit_logs_created_at
  ON public.system_reset_audit_logs (created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_system_reset_audit_executed_idempotency
  ON public.system_reset_audit_logs (idempotency_key)
  WHERE action = 'reset_executed' AND status = 'success' AND idempotency_key IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 4. Bật RLS & khóa tuyệt đối bảng bảo mật khỏi anon / authenticated
-- -----------------------------------------------------------------------------
ALTER TABLE public.system_reset_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_reset_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_reset_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.system_reset_config FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.system_reset_backups FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.system_reset_audit_logs FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. Helper: Tính thời gian khóa chống dò Reset Key (3 lần -> 15p -> 30p -> 60p)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_reset_key_lockout_seconds(p_level INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_level <= 1 THEN
    RETURN 900;   -- 15 phút
  ELSIF p_level = 2 THEN
    RETURN 1800;  -- 30 phút
  ELSE
    RETURN 3600;  -- 60 phút
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. RPC: set_system_reset_key — Thiết lập lần đầu hoặc đổi Reset Key (Owner only)
--    Bắt buộc xác thực lại mật khẩu đăng nhập hiện tại của Owner,
--    và Reset Key phải khác mật khẩu đăng nhập hiện tại.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_system_reset_key(
  p_actor_id UUID,
  p_current_login_password TEXT,
  p_new_reset_key TEXT,
  p_current_reset_key TEXT DEFAULT NULL,
  p_client_ip TEXT DEFAULT 'unknown'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_owner public.employee_accounts%ROWTYPE;
  v_cfg public.system_reset_config%ROWTYPE;
  v_new_key TEXT := COALESCE(p_new_reset_key, '');
  v_is_rotation BOOLEAN := false;
  v_new_hash TEXT;
BEGIN
  SELECT * INTO v_owner
  FROM public.employee_accounts
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND OR v_owner.role <> 'owner' OR v_owner.account_status <> 'active' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 403,
      'error', 'Chỉ Chủ quán đang hoạt động mới được thiết lập Reset Key.'
    );
  END IF;

  IF p_current_login_password IS NULL
     OR extensions.crypt(p_current_login_password, v_owner.password_hash) <> v_owner.password_hash THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 401,
      'error', 'Mật khẩu đăng nhập hiện tại không đúng.'
    );
  END IF;

  IF char_length(v_new_key) < 10 OR char_length(v_new_key) > 128 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 400,
      'error', 'Reset Key phải dài từ 10 đến 128 ký tự.'
    );
  END IF;

  IF v_new_key !~ '[A-Za-z]' OR v_new_key !~ '[0-9]' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 400,
      'error', 'Reset Key phải gồm cả chữ và số để đảm bảo an toàn.'
    );
  END IF;

  -- Bắt buộc khác mật khẩu đăng nhập thông thường
  IF extensions.crypt(v_new_key, v_owner.password_hash) = v_owner.password_hash THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 400,
      'error', 'Reset Key không được trùng với mật khẩu đăng nhập hiện tại.'
    );
  END IF;

  SELECT * INTO v_cfg
  FROM public.system_reset_config
  WHERE id = 1
  FOR UPDATE;

  v_is_rotation := (v_cfg.reset_key_hash IS NOT NULL);

  IF v_is_rotation THEN
    IF p_current_reset_key IS NULL
       OR extensions.crypt(p_current_reset_key, v_cfg.reset_key_hash) <> v_cfg.reset_key_hash THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 401,
        'error', 'Reset Key hiện tại không đúng.'
      );
    END IF;
  END IF;

  v_new_hash := extensions.crypt(v_new_key, extensions.gen_salt('bf', 12));

  UPDATE public.system_reset_config
  SET
    reset_key_hash = v_new_hash,
    configured_at = v_now,
    configured_by_id = v_owner.id,
    configured_by_name = v_owner.full_name,
    updated_at = v_now
  WHERE id = 1;

  INSERT INTO public.system_reset_audit_logs (
    action, status, actor_id, actor_name, client_ip, detail, created_at
  )
  VALUES (
    CASE WHEN v_is_rotation THEN 'rotate_reset_key' ELSE 'configure_reset_key' END,
    'success',
    v_owner.id,
    v_owner.full_name,
    COALESCE(NULLIF(trim(p_client_ip), ''), 'unknown'),
    CASE
      WHEN v_is_rotation THEN 'Chủ quán đã đổi Reset Key bảo mật.'
      ELSE 'Chủ quán đã thiết lập Reset Key bảo mật lần đầu.'
    END,
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'status', 200,
    'configured_at', v_now,
    'configured_by_name', v_owner.full_name
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. RPC: verify_system_reset_key — Xác thực Reset Key kèm chống dò phân tán
--    (3 lần sai liên tiếp -> khóa 15 phút -> 30 phút -> 60 phút,
--     dùng chung bảng public.login_rate_limits với bucket prefix reset_acct:/reset_ip:)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_system_reset_key(
  p_actor_id UUID,
  p_reset_key TEXT,
  p_client_ip TEXT DEFAULT 'unknown',
  p_now TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := COALESCE(p_now, now());
  v_ip TEXT := lower(left(COALESCE(NULLIF(trim(p_client_ip), ''), 'unknown'), 64));
  v_acct_bucket TEXT;
  v_ip_bucket TEXT;
  v_owner public.employee_accounts%ROWTYPE;
  v_cfg public.system_reset_config%ROWTYPE;
  v_acct_rl public.login_rate_limits%ROWTYPE;
  v_ip_rl public.login_rate_limits%ROWTYPE;
  v_max_locked_until TIMESTAMPTZ := NULL;
  v_retry_after INTEGER := 0;
  v_new_fails INTEGER;
  v_new_level INTEGER;
  v_lock_secs INTEGER;
BEGIN
  SELECT * INTO v_owner
  FROM public.employee_accounts
  WHERE id = p_actor_id;

  IF NOT FOUND OR v_owner.role <> 'owner' OR v_owner.account_status <> 'active' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 403,
      'error', 'Chỉ Chủ quán đang hoạt động mới có quyền thực hiện Reset dữ liệu.'
    );
  END IF;

  SELECT * INTO v_cfg
  FROM public.system_reset_config
  WHERE id = 1;

  IF v_cfg.reset_key_hash IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 400,
      'error', 'Chưa thiết lập Reset Key. Vui lòng tạo Reset Key trước khi thực hiện Reset.'
    );
  END IF;

  v_acct_bucket := 'reset_acct:' || v_owner.id::text;
  v_ip_bucket := 'reset_ip:' || v_ip;

  -- Khóa 2 bucket theo thứ tự cố định tránh deadlock
  INSERT INTO public.login_rate_limits (bucket_key, bucket_type, updated_at)
  VALUES
    (v_acct_bucket, 'account', v_now),
    (v_ip_bucket, 'ip', v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  PERFORM 1
  FROM public.login_rate_limits
  WHERE bucket_key IN (v_acct_bucket, v_ip_bucket)
  ORDER BY bucket_key ASC
  FOR UPDATE;

  SELECT * INTO v_acct_rl FROM public.login_rate_limits WHERE bucket_key = v_acct_bucket;
  SELECT * INTO v_ip_rl FROM public.login_rate_limits WHERE bucket_key = v_ip_bucket;

  IF v_acct_rl.locked_until IS NOT NULL AND v_acct_rl.locked_until > v_now THEN
    v_max_locked_until := v_acct_rl.locked_until;
  END IF;
  IF v_ip_rl.locked_until IS NOT NULL AND v_ip_rl.locked_until > v_now THEN
    IF v_max_locked_until IS NULL OR v_ip_rl.locked_until > v_max_locked_until THEN
      v_max_locked_until := v_ip_rl.locked_until;
    END IF;
  END IF;

  IF v_max_locked_until IS NOT NULL THEN
    v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_max_locked_until - v_now)))::INTEGER);
    INSERT INTO public.system_reset_audit_logs (
      action, status, actor_id, actor_name, client_ip, detail, created_at
    )
    VALUES (
      'verify_key_locked', 'denied', v_owner.id, v_owner.full_name, v_ip,
      'Bị tạm khóa xác thực Reset Key do nhập sai nhiều lần.', v_now
    );
    RETURN jsonb_build_object(
      'ok', false,
      'status', 429,
      'retry_after_seconds', v_retry_after,
      'locked_until', v_max_locked_until,
      'error', 'Bạn đã nhập sai Reset Key quá số lần cho phép. Vui lòng thử lại sau.'
    );
  END IF;

  -- Kiểm tra Reset Key bằng bcrypt constant-time
  IF p_reset_key IS NOT NULL
     AND extensions.crypt(p_reset_key, v_cfg.reset_key_hash) = v_cfg.reset_key_hash THEN
    UPDATE public.login_rate_limits
    SET consecutive_failures = 0, lockout_level = 0, locked_until = NULL, updated_at = v_now
    WHERE bucket_key IN (v_acct_bucket, v_ip_bucket);

    INSERT INTO public.system_reset_audit_logs (
      action, status, actor_id, actor_name, client_ip, detail, created_at
    )
    VALUES (
      'verify_key_success', 'success', v_owner.id, v_owner.full_name, v_ip,
      'Xác thực Reset Key thành công.', v_now
    );

    RETURN jsonb_build_object(
      'ok', true,
      'status', 200
    );
  END IF;

  -- Sai Reset Key -> tăng bộ đếm (tối đa 3 lần sai -> khóa 15p -> 30p -> 60p)
  v_new_fails := v_acct_rl.consecutive_failures + 1;
  IF v_new_fails >= 3 THEN
    v_new_level := LEAST(3, v_acct_rl.lockout_level + 1);
    v_lock_secs := public.compute_reset_key_lockout_seconds(v_new_level);
    v_max_locked_until := v_now + make_interval(secs => v_lock_secs);

    UPDATE public.login_rate_limits
    SET consecutive_failures = 0, lockout_level = v_new_level, locked_until = v_max_locked_until, last_failed_at = v_now, updated_at = v_now
    WHERE bucket_key = v_acct_bucket;
  ELSE
    UPDATE public.login_rate_limits
    SET consecutive_failures = v_new_fails, locked_until = NULL, last_failed_at = v_now, updated_at = v_now
    WHERE bucket_key = v_acct_bucket;
  END IF;

  v_new_fails := v_ip_rl.consecutive_failures + 1;
  IF v_new_fails >= 3 THEN
    v_new_level := LEAST(3, v_ip_rl.lockout_level + 1);
    v_lock_secs := public.compute_reset_key_lockout_seconds(v_new_level);
    IF v_max_locked_until IS NULL OR (v_now + make_interval(secs => v_lock_secs)) > v_max_locked_until THEN
      v_max_locked_until := v_now + make_interval(secs => v_lock_secs);
    END IF;

    UPDATE public.login_rate_limits
    SET consecutive_failures = 0, lockout_level = v_new_level, locked_until = v_now + make_interval(secs => v_lock_secs), last_failed_at = v_now, updated_at = v_now
    WHERE bucket_key = v_ip_bucket;
  ELSE
    UPDATE public.login_rate_limits
    SET consecutive_failures = v_new_fails, locked_until = NULL, last_failed_at = v_now, updated_at = v_now
    WHERE bucket_key = v_ip_bucket;
  END IF;

  IF v_max_locked_until IS NOT NULL THEN
    v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_max_locked_until - v_now)))::INTEGER);
    INSERT INTO public.system_reset_audit_logs (
      action, status, actor_id, actor_name, client_ip, detail, created_at
    )
    VALUES (
      'verify_key_locked', 'denied', v_owner.id, v_owner.full_name, v_ip,
      'Nhập sai Reset Key 3 lần liên tiếp — kích hoạt khóa tạm thời.', v_now
    );
    RETURN jsonb_build_object(
      'ok', false,
      'status', 429,
      'retry_after_seconds', v_retry_after,
      'locked_until', v_max_locked_until,
      'error', 'Bạn đã nhập sai Reset Key quá 3 lần. Vui lòng thử lại sau.'
    );
  END IF;

  INSERT INTO public.system_reset_audit_logs (
    action, status, actor_id, actor_name, client_ip, detail, created_at
  )
  VALUES (
    'verify_key_failed', 'denied', v_owner.id, v_owner.full_name, v_ip,
    'Nhập sai Reset Key.', v_now
  );

  RETURN jsonb_build_object(
    'ok', false,
    'status', 401,
    'remaining_attempts', GREATEST(0, 3 - (v_acct_rl.consecutive_failures + 1)),
    'error', 'Reset Key không đúng. Vui lòng kiểm tra lại.'
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. RPC: create_verified_system_backup — Tạo bản sao lưu đầy đủ + kiểm tra SHA-256
--    Phải thành công và được xác minh toàn vẹn TRƯỚC KHI được phép xóa bất kỳ dòng nào.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_verified_system_backup(
  p_actor_id UUID,
  p_client_ip TEXT DEFAULT 'unknown'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_owner public.employee_accounts%ROWTYPE;
  v_backup_code TEXT;
  v_tables JSONB;
  v_counts JSONB;
  v_payload JSONB;
  v_checksum TEXT;
  v_total_rows INTEGER := 0;
  v_byte_size INTEGER := 0;
  v_backup_id UUID;
  v_stored public.system_reset_backups%ROWTYPE;
  v_recomputed_checksum TEXT;
BEGIN
  SELECT * INTO v_owner
  FROM public.employee_accounts
  WHERE id = p_actor_id;

  IF NOT FOUND OR v_owner.role <> 'owner' OR v_owner.account_status <> 'active' THEN
    RAISE EXCEPTION 'Chỉ Chủ quán đang hoạt động mới được tạo bản sao lưu hệ thống.';
  END IF;

  v_backup_code := 'BKP-' || to_char(v_now AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYYMMDD-HH24MISS') ||
                   '-' || upper(substring(encode(extensions.gen_random_bytes(3), 'hex') FROM 1 FOR 4));

  v_tables := jsonb_build_object(
    'sessions', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.sessions t), '[]'::jsonb),
    'transactions', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.transactions t), '[]'::jsonb),
    'transaction_items', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.transaction_items t), '[]'::jsonb),
    'refunds', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.refunds t), '[]'::jsonb),
    'receipts', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.receipts t), '[]'::jsonb),
    'audit_logs', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.audit_logs t), '[]'::jsonb),
    'daily_code_counters', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.daily_code_counters t), '[]'::jsonb),
    'ingredients', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.ingredients t), '[]'::jsonb),
    'stock_in_vouchers', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stock_in_vouchers t), '[]'::jsonb),
    'stock_in_items', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stock_in_items t), '[]'::jsonb),
    'stock_out_vouchers', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stock_out_vouchers t), '[]'::jsonb),
    'stock_out_items', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stock_out_items t), '[]'::jsonb),
    'stocktake_vouchers', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stocktake_vouchers t), '[]'::jsonb),
    'stocktake_items', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stocktake_items t), '[]'::jsonb),
    'stock_movements', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.stock_movements t), '[]'::jsonb),
    'attendance_records', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.attendance_records t), '[]'::jsonb),
    'payroll_records', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.payroll_records t), '[]'::jsonb),
    'payroll_audit_logs', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.payroll_audit_logs t), '[]'::jsonb),
    'hourly_rate_history', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public.hourly_rate_history t), '[]'::jsonb),
    -- Sao lưu hồ sơ nhân viên Staff (loại trừ password_hash để giảm rủi ro lộ băm mật khẩu trong file tải về)
    'staff_accounts', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(t) - 'password_hash'
      )
      FROM public.employee_accounts t
      WHERE t.role <> 'owner'
    ), '[]'::jsonb)
  );

  SELECT
    jsonb_object_agg(k, jsonb_array_length(v)),
    COALESCE(SUM(jsonb_array_length(v)), 0)::INTEGER
  INTO v_counts, v_total_rows
  FROM jsonb_each(v_tables) AS e(k, v);

  v_payload := jsonb_build_object(
    'backup_code', v_backup_code,
    'schema_version', '202612140004',
    'captured_at', v_now,
    'captured_by', v_owner.full_name,
    'table_counts', v_counts,
    'tables', v_tables
  );

  v_byte_size := octet_length(v_payload::text);
  v_checksum := encode(extensions.digest(convert_to(v_payload::text, 'UTF8'), 'sha256'), 'hex');

  INSERT INTO public.system_reset_backups (
    backup_code, status, verified, checksum_sha256,
    total_rows, byte_size, table_counts, payload,
    created_by_id, created_by_name, created_at
  )
  VALUES (
    v_backup_code, 'creating', false, v_checksum,
    v_total_rows, v_byte_size, v_counts, v_payload,
    v_owner.id, v_owner.full_name, v_now
  )
  RETURNING id INTO v_backup_id;

  -- Xác minh lại bản sao lưu vừa lưu (đọc lại từ đĩa + tính lại SHA-256)
  SELECT * INTO v_stored
  FROM public.system_reset_backups
  WHERE id = v_backup_id;

  v_recomputed_checksum := encode(
    extensions.digest(convert_to(v_stored.payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  IF NOT FOUND
     OR v_stored.payload IS NULL
     OR jsonb_typeof(v_stored.payload -> 'tables') <> 'object'
     OR v_recomputed_checksum <> v_checksum THEN
    UPDATE public.system_reset_backups
    SET status = 'failed', verified = false, error_detail = 'Xác minh mã kiểm tra SHA-256 thất bại.'
    WHERE id = v_backup_id;

    INSERT INTO public.system_reset_audit_logs (
      action, status, actor_id, actor_name, backup_id, backup_code, client_ip, detail, created_at
    )
    VALUES (
      'backup_failed', 'failed', v_owner.id, v_owner.full_name, v_backup_id, v_backup_code,
      COALESCE(NULLIF(trim(p_client_ip), ''), 'unknown'),
      'Bản sao lưu không vượt qua bước xác minh tính toàn vẹn.', v_now
    );

    RETURN jsonb_build_object(
      'ok', false,
      'status', 500,
      'error', 'Tạo bản sao lưu thất bại. Hệ thống đã hủy thao tác Reset, dữ liệu của bạn vẫn an toàn.'
    );
  END IF;

  UPDATE public.system_reset_backups
  SET status = 'verified', verified = true, verified_at = now()
  WHERE id = v_backup_id;

  INSERT INTO public.system_reset_audit_logs (
    action, status, actor_id, actor_name, backup_id, backup_code, client_ip, detail, created_at
  )
  VALUES (
    'backup_created', 'success', v_owner.id, v_owner.full_name, v_backup_id, v_backup_code,
    COALESCE(NULLIF(trim(p_client_ip), ''), 'unknown'),
    'Đã tạo và xác minh bản sao lưu ' || v_backup_code || ' (' || v_total_rows || ' bản ghi).',
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'status', 200,
    'backup_id', v_backup_id,
    'backup_code', v_backup_code,
    'checksum_sha256', v_checksum,
    'total_rows', v_total_rows,
    'byte_size', v_byte_size,
    'table_counts', v_counts,
    'created_at', v_now
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8b. Cập nhật 2 hàm trigger bất biến để CHỈ cho phép DELETE trong giao dịch
--     Reset đã xác minh (`cphb.allow_verified_reset = 'on'`, local transaction).
--     Mọi thao tác UPDATE/DELETE thông thường vẫn bị chặn tuyệt đối.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_financial_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('cphb.allow_verified_reset', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Bảng % là dữ liệu kế toán bất biến (append-only), không cho phép %.', TG_TABLE_NAME, TG_OP;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_immutable_stock_movements()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('cphb.allow_verified_reset', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Không được phép sửa hoặc xóa sổ cái kho (stock_movements).';
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. RPC: execute_verified_system_reset — Thực hiện Reset nguyên tử sau khi có Backup
--    Kiểm tra lại toàn bộ điều kiện bảo mật ngay trong giao dịch:
--      - Quyền Owner đang hoạt động
--      - Reset Key khớp hash
--      - Cụm từ xác nhận đúng 'RESET COFFEETIME'
--      - Backup tồn tại, đã verified = true và vừa tạo trong vòng 10 phút
--      - Chống gửi trùng lặp bằng advisory lock + idempotency_key
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.execute_verified_system_reset(
  p_actor_id UUID,
  p_reset_key TEXT,
  p_confirmation_phrase TEXT,
  p_backup_id UUID,
  p_idempotency_key UUID,
  p_client_ip TEXT DEFAULT 'unknown'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_ip TEXT := lower(left(COALESCE(NULLIF(trim(p_client_ip), ''), 'unknown'), 64));
  v_owner public.employee_accounts%ROWTYPE;
  v_cfg public.system_reset_config%ROWTYPE;
  v_backup public.system_reset_backups%ROWTYPE;
  v_existing_log public.system_reset_audit_logs%ROWTYPE;
  v_deleted_counts JSONB := '{}'::jsonb;
  v_cnt INTEGER;
BEGIN
  -- Khóa tuần tự cấp transaction: tuyệt đối không cho 2 lệnh Reset chạy song song
  PERFORM pg_advisory_xact_lock(hashtext('cphb_system_reset_lock'));

  SELECT * INTO v_owner
  FROM public.employee_accounts
  WHERE id = p_actor_id;

  IF NOT FOUND OR v_owner.role <> 'owner' OR v_owner.account_status <> 'active' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 403,
      'error', 'Chỉ Chủ quán đang hoạt động mới có quyền thực hiện Reset dữ liệu.'
    );
  END IF;

  -- Chống gửi request trùng lặp theo idempotency_key
  SELECT * INTO v_existing_log
  FROM public.system_reset_audit_logs
  WHERE action = 'reset_executed'
    AND status = 'success'
    AND idempotency_key = p_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    INSERT INTO public.system_reset_audit_logs (
      action, status, actor_id, actor_name, backup_id, backup_code, client_ip, detail, created_at
    )
    VALUES (
      'reset_duplicate_blocked', 'denied', v_owner.id, v_owner.full_name,
      v_existing_log.backup_id, v_existing_log.backup_code, v_ip,
      'Chặn yêu cầu Reset trùng lặp (mã yêu cầu đã được xử lý trước đó).', v_now
    );
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'error', 'Yêu cầu Reset này đã được thực hiện trước đó. Không thể thực hiện trùng lặp.'
    );
  END IF;

  -- Kiểm tra cụm từ xác nhận tuyệt đối chính xác
  IF p_confirmation_phrase IS DISTINCT FROM 'RESET COFFEETIME' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 400,
      'error', 'Cụm từ xác nhận chưa chính xác. Vui lòng nhập đúng RESET COFFEETIME.'
    );
  END IF;

  SELECT * INTO v_cfg
  FROM public.system_reset_config
  WHERE id = 1
  FOR UPDATE;

  IF v_cfg.reset_key_hash IS NULL
     OR p_reset_key IS NULL
     OR extensions.crypt(p_reset_key, v_cfg.reset_key_hash) <> v_cfg.reset_key_hash THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 401,
      'error', 'Reset Key không hợp lệ.'
    );
  END IF;

  -- Bắt buộc phải có bản sao lưu đã xác minh thành công trong vòng 10 phút gần nhất
  SELECT * INTO v_backup
  FROM public.system_reset_backups
  WHERE id = p_backup_id
    AND status = 'verified'
    AND verified = true
    AND created_at >= (v_now - INTERVAL '10 minutes');

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 400,
      'error', 'Chưa có bản sao lưu hợp lệ được xác minh. Đã hủy Reset để bảo toàn dữ liệu.'
    );
  END IF;

  -- =========================================================================
  -- XÓA DỮ LIỆU NGHIỆP VỤ THEO ĐÚNG THỨ TỰ KHÓA NGOẠI (CON -> CHA)
  -- GIỮ NGUYÊN: shop_settings, micas (20 thẻ), packages (3 gói),
  --             employee_accounts (role = 'owner'), shop_qr_tokens,
  --             login_rate_limits, system_reset_*
  -- =========================================================================

  -- Mở cờ cục bộ CHỈ trong transaction Reset đã xác minh để xóa sổ cái append-only
  PERFORM set_config('cphb.allow_verified_reset', 'on', true);

  -- 1. Nhóm Thẻ / Giao dịch / Phiếu QR / Nhật ký phiên
  DELETE FROM public.receipts WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('receipts', v_cnt);

  DELETE FROM public.refunds WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('refunds', v_cnt);

  DELETE FROM public.transaction_items WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('transaction_items', v_cnt);

  DELETE FROM public.transactions WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('transactions', v_cnt);

  DELETE FROM public.sessions WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('sessions', v_cnt);

  DELETE FROM public.audit_logs WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('audit_logs', v_cnt);

  DELETE FROM public.daily_code_counters WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('daily_code_counters', v_cnt);

  -- 2. Nhóm Kho nguyên liệu
  DELETE FROM public.stock_movements WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stock_movements', v_cnt);

  DELETE FROM public.stocktake_items WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stocktake_items', v_cnt);

  DELETE FROM public.stocktake_vouchers WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stocktake_vouchers', v_cnt);

  DELETE FROM public.stock_out_items WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stock_out_items', v_cnt);

  DELETE FROM public.stock_out_vouchers WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stock_out_vouchers', v_cnt);

  DELETE FROM public.stock_in_items WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stock_in_items', v_cnt);

  DELETE FROM public.stock_in_vouchers WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('stock_in_vouchers', v_cnt);

  DELETE FROM public.ingredients WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('ingredients', v_cnt);

  -- 3. Nhóm Chấm công, Bảng lương & Tài khoản Staff (TUYỆT ĐỐI GIỮ Owner)
  DELETE FROM public.payroll_audit_logs WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('payroll_audit_logs', v_cnt);

  DELETE FROM public.payroll_records WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('payroll_records', v_cnt);

  DELETE FROM public.attendance_records WHERE true;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('attendance_records', v_cnt);

  DELETE FROM public.hourly_rate_history
  WHERE employee_id IN (
    SELECT id FROM public.employee_accounts WHERE role <> 'owner'
  );
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('hourly_rate_history', v_cnt);

  DELETE FROM public.employee_accounts
  WHERE role <> 'owner';
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_deleted_counts := v_deleted_counts || jsonb_build_object('staff_accounts', v_cnt);

  -- Cập nhật dấu mốc Reset gần nhất + ghi Audit Log (không chứa Reset Key)
  UPDATE public.system_reset_config
  SET last_reset_at = v_now, last_backup_id = v_backup.id, updated_at = v_now
  WHERE id = 1;

  INSERT INTO public.system_reset_audit_logs (
    action, status, actor_id, actor_name, backup_id, backup_code,
    idempotency_key, client_ip, detail, created_at
  )
  VALUES (
    'reset_executed',
    'success',
    v_owner.id,
    v_owner.full_name,
    v_backup.id,
    v_backup.backup_code,
    p_idempotency_key,
    v_ip,
    'Reset dữ liệu hệ thống thành công sau khi sao lưu ' || v_backup.backup_code || '.',
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'status', 200,
    'backup_id', v_backup.id,
    'backup_code', v_backup.backup_code,
    'executed_at', v_now,
    'deleted_counts', v_deleted_counts
  );
END;
$$;

-- Khóa quyền gọi trực tiếp các hàm nhạy cảm: CHỈ service_role được gọi qua Next.js Backend API
REVOKE ALL ON FUNCTION public.compute_reset_key_lockout_seconds(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_system_reset_key(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_system_reset_key(UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_verified_system_backup(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.execute_verified_system_reset(UUID, TEXT, TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.compute_reset_key_lockout_seconds(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_system_reset_key(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_system_reset_key(UUID, TEXT, TEXT, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_verified_system_backup(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.execute_verified_system_reset(UUID, TEXT, TEXT, UUID, UUID, TEXT) TO service_role;
