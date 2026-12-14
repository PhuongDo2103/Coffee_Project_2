-- =============================================================================
-- Cà Phê Học Bài — Migration 0005: Distributed Login Rate Limiting (DEF-001)
--
-- Chính sách chống brute-force dùng chung giữa mọi Vercel Function instance:
--   - Theo dõi ĐỒNG THỜI theo tài khoản (`acct:<username>`) và địa chỉ IP (`ip:<client_ip>`).
--   - Sai lần 1–4: cho phép thử lại (HTTP 401, thông báo chung không lộ username tồn tại).
--   - Sai lần 5 liên tiếp: khóa đăng nhập tạm thời 5 phút (300 giây, HTTP 429 + Retry-After).
--   - Hết khóa, sai tiếp 5 lần: khóa 15 phút (900 giây).
--   - Tiếp tục vi phạm: khóa 30 phút (1800 giây).
--   - Đăng nhập đúng: reset bộ đếm về 0.
--   - Không bao giờ khóa vĩnh viễn hay sửa `employee_accounts.account_status`.
--   - Khóa dòng nguyên tử `FOR UPDATE` theo thứ tự bảng chữ cái chống vượt giới hạn đồng thời.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.login_rate_limits (
  bucket_key           TEXT PRIMARY KEY,
  bucket_type          TEXT NOT NULL CHECK (bucket_type IN ('account', 'ip')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  lockout_level        INTEGER NOT NULL DEFAULT 0 CHECK (lockout_level >= 0),
  locked_until         TIMESTAMPTZ NULL,
  last_failed_at       TIMESTAMPTZ NULL,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_login_rate_limits_locked_until
  ON public.login_rate_limits (locked_until)
  WHERE locked_until IS NOT NULL;

ALTER TABLE public.login_rate_limits ENABLE ROW LEVEL SECURITY;

-- Hàm quy đổi mức vi phạm sang số giây khóa: 1 -> 5p (300s), 2 -> 15p (900s), >=3 -> 30p (1800s)
CREATE OR REPLACE FUNCTION public.compute_login_lockout_seconds(p_level INTEGER)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $$
  SELECT CASE
    WHEN p_level <= 1 THEN 300
    WHEN p_level = 2 THEN 900
    ELSE 1800
  END;
$$;

-- RPC đăng nhập nguyên tử tích hợp rate-limiting phân tán theo (username + client_ip)
CREATE OR REPLACE FUNCTION public.login_with_rate_limit(
  p_username  TEXT,
  p_password  TEXT,
  p_client_ip TEXT DEFAULT 'unknown',
  p_now       TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now                TIMESTAMPTZ := COALESCE(p_now, now());
  v_username           TEXT := lower(trim(COALESCE(p_username, '')));
  v_ip                 TEXT := lower(trim(COALESCE(NULLIF(p_client_ip, ''), 'unknown')));
  v_acct_key           TEXT := 'acct:' || v_username;
  v_ip_key             TEXT := 'ip:' || left(v_ip, 64);
  v_acct_row           public.login_rate_limits%ROWTYPE;
  v_ip_row             public.login_rate_limits%ROWTYPE;
  v_max_locked_until   TIMESTAMPTZ := NULL;
  v_retry_after        INTEGER := 0;
  v_user               public.employee_accounts%ROWTYPE;
  v_password_ok        BOOLEAN := false;
  v_new_acct_fail      INTEGER;
  v_new_acct_level     INTEGER;
  v_new_acct_lock      TIMESTAMPTZ := NULL;
  v_new_ip_fail        INTEGER;
  v_new_ip_level       INTEGER;
  v_new_ip_lock        TIMESTAMPTZ := NULL;
  v_lock_sec           INTEGER;
BEGIN
  -- 1. Khởi tạo bucket nếu chưa có
  INSERT INTO public.login_rate_limits (bucket_key, bucket_type, updated_at)
  VALUES
    (v_acct_key, 'account', v_now),
    (v_ip_key,   'ip',      v_now)
  ON CONFLICT (bucket_key) DO NOTHING;

  -- 2. Khóa cả 2 dòng theo thứ tự cố định (tránh deadlock và chặn race condition đồng thời)
  PERFORM 1
  FROM public.login_rate_limits
  WHERE bucket_key IN (v_acct_key, v_ip_key)
  ORDER BY bucket_key ASC
  FOR UPDATE;

  SELECT * INTO v_acct_row FROM public.login_rate_limits WHERE bucket_key = v_acct_key;
  SELECT * INTO v_ip_row   FROM public.login_rate_limits WHERE bucket_key = v_ip_key;

  -- 3. Kiểm tra đang bị khóa tạm thời hay không (kiểm tra cả bucket tài khoản và bucket IP)
  IF v_acct_row.locked_until IS NOT NULL AND v_acct_row.locked_until > v_now THEN
    v_max_locked_until := v_acct_row.locked_until;
  END IF;
  IF v_ip_row.locked_until IS NOT NULL AND v_ip_row.locked_until > v_now THEN
    IF v_max_locked_until IS NULL OR v_ip_row.locked_until > v_max_locked_until THEN
      v_max_locked_until := v_ip_row.locked_until;
    END IF;
  END IF;

  IF v_max_locked_until IS NOT NULL THEN
    v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_max_locked_until - v_now)))::INTEGER);
    RETURN jsonb_build_object(
      'ok', false,
      'status', 429,
      'retry_after_seconds', v_retry_after,
      'locked_until', v_max_locked_until,
      'error', 'Đăng nhập tạm thời bị khóa do nhập sai nhiều lần. Vui lòng thử lại sau.'
    );
  END IF;

  -- 4. Reset cấp độ khóa cũ nếu đã qua 24 giờ yên ổn kể từ lần khóa trước
  IF v_acct_row.locked_until IS NOT NULL AND v_acct_row.locked_until <= (v_now - interval '24 hours') THEN
    v_acct_row.lockout_level := 0;
    v_acct_row.consecutive_failures := 0;
    v_acct_row.locked_until := NULL;
  END IF;
  IF v_ip_row.locked_until IS NOT NULL AND v_ip_row.locked_until <= (v_now - interval '24 hours') THEN
    v_ip_row.lockout_level := 0;
    v_ip_row.consecutive_failures := 0;
    v_ip_row.locked_until := NULL;
  END IF;

  -- 5. Kiểm tra thông tin đăng nhập (không tiết lộ username có tồn tại hay không khi sai)
  SELECT * INTO v_user
  FROM public.employee_accounts
  WHERE username = v_username
  LIMIT 1;

  IF FOUND AND v_user.password_hash = crypt(COALESCE(p_password, ''), v_user.password_hash) THEN
    v_password_ok := true;
  END IF;

  -- 6A. Mật khẩu đúng
  IF v_password_ok THEN
    IF v_user.account_status <> 'active' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 401,
        'error', 'Tài khoản này đã bị khóa. Vui lòng liên hệ Chủ quán.'
      );
    END IF;

    -- Đăng nhập thành công -> reset hoàn toàn bộ đếm sai của cả tài khoản và IP
    UPDATE public.login_rate_limits
    SET
      consecutive_failures = 0,
      lockout_level = 0,
      locked_until = NULL,
      updated_at = v_now
    WHERE bucket_key IN (v_acct_key, v_ip_key);

    RETURN jsonb_build_object(
      'ok', true,
      'status', 200,
      'session_version', v_user.session_version,
      'user', jsonb_build_object(
        'id', v_user.id,
        'employee_code', v_user.employee_code,
        'username', v_user.username,
        'full_name', v_user.full_name,
        'phone', v_user.phone,
        'role', v_user.role,
        'start_date', to_char(v_user.start_date, 'YYYY-MM-DD'),
        'hourly_rate_vnd', v_user.hourly_rate_vnd,
        'employment_status', v_user.employment_status,
        'account_status', v_user.account_status,
        'created_at', v_user.created_at,
        'updated_at', v_user.updated_at
      )
    );
  END IF;

  -- 6B. Sai mật khẩu hoặc tài khoản không tồn tại -> tăng bộ đếm cho cả bucket tài khoản và bucket IP
  v_new_acct_fail := v_acct_row.consecutive_failures + 1;
  v_new_acct_level := v_acct_row.lockout_level;
  IF v_new_acct_fail >= 5 THEN
    v_new_acct_level := LEAST(v_acct_row.lockout_level + 1, 3);
    v_lock_sec := public.compute_login_lockout_seconds(v_new_acct_level);
    v_new_acct_fail := 0;
    v_new_acct_lock := v_now + make_interval(secs => v_lock_sec);
  END IF;

  UPDATE public.login_rate_limits
  SET
    consecutive_failures = v_new_acct_fail,
    lockout_level = v_new_acct_level,
    locked_until = v_new_acct_lock,
    last_failed_at = v_now,
    updated_at = v_now
  WHERE bucket_key = v_acct_key;

  v_new_ip_fail := v_ip_row.consecutive_failures + 1;
  v_new_ip_level := v_ip_row.lockout_level;
  IF v_new_ip_fail >= 5 THEN
    v_new_ip_level := LEAST(v_ip_row.lockout_level + 1, 3);
    v_lock_sec := public.compute_login_lockout_seconds(v_new_ip_level);
    v_new_ip_fail := 0;
    v_new_ip_lock := v_now + make_interval(secs => v_lock_sec);
  END IF;

  UPDATE public.login_rate_limits
  SET
    consecutive_failures = v_new_ip_fail,
    lockout_level = v_new_ip_level,
    locked_until = v_new_ip_lock,
    last_failed_at = v_now,
    updated_at = v_now
  WHERE bucket_key = v_ip_key;

  -- Nếu lần sai thứ 5 vừa kích hoạt khóa -> trả ngay HTTP 429 + Retry-After
  IF v_new_acct_lock IS NOT NULL OR v_new_ip_lock IS NOT NULL THEN
    v_max_locked_until := GREATEST(
      COALESCE(v_new_acct_lock, '-infinity'::timestamptz),
      COALESCE(v_new_ip_lock, '-infinity'::timestamptz)
    );
    v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_max_locked_until - v_now)))::INTEGER);
    RETURN jsonb_build_object(
      'ok', false,
      'status', 429,
      'retry_after_seconds', v_retry_after,
      'locked_until', v_max_locked_until,
      'error', 'Đăng nhập tạm thời bị khóa do nhập sai nhiều lần. Vui lòng thử lại sau.'
    );
  END IF;

  -- Sai lần 1..4 -> thông báo chung, không tiết lộ username có tồn tại hay không
  RETURN jsonb_build_object(
    'ok', false,
    'status', 401,
    'error', 'Tên đăng nhập hoặc mật khẩu không đúng.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.compute_login_lockout_seconds(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.login_with_rate_limit(TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_login_lockout_seconds(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.login_with_rate_limit(TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;
