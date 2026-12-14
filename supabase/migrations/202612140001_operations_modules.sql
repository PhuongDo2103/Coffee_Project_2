-- =============================================================================
-- Cà Phê Học Bài — Migration 0004: Operations Modules
-- (Tài khoản & Phân quyền Owner/Staff, Kho nguyên liệu & Kiểm kê nguyên tử,
--  Hồ sơ nhân viên, Chấm công QR động, Bảng lương & Lịch sử mức lương)
--
-- Thiết kế sạch dữ liệu sản phẩm:
--   - KHÔNG chứa dữ liệu mẫu (mock/demo) giao dịch, kho, hay nhân viên giả.
--   - CHỈ khởi tạo duy nhất 1 tài khoản Chủ quán ban đầu (`owner` / `owner123`)
--     nếu bảng `employee_accounts` chưa có tài khoản `owner` (nên đổi mật khẩu ngay
--     sau lần đăng nhập đầu tiên).
--   - Hỗ trợ chạy lại nhiều lần an toàn (idempotent).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =============================================================================
-- 1. TÀI KHOẢN & PHÂN QUYỀN (employee_accounts + hourly_rate_history)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.employee_accounts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code     TEXT NOT NULL UNIQUE,
  username          TEXT NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,
  full_name         TEXT NOT NULL,
  phone             TEXT NOT NULL DEFAULT '',
  role              TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  start_date        DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
  hourly_rate_vnd   INTEGER NOT NULL DEFAULT 0 CHECK (hourly_rate_vnd >= 0),
  employment_status TEXT NOT NULL DEFAULT 'active' CHECK (employment_status IN ('active', 'inactive')),
  account_status    TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'locked')),
  session_version   INTEGER NOT NULL DEFAULT 1,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_employee_accounts_role ON public.employee_accounts (role);
CREATE INDEX IF NOT EXISTS idx_employee_accounts_status ON public.employee_accounts (account_status, employment_status);

CREATE TABLE IF NOT EXISTS public.hourly_rate_history (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id     UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  hourly_rate_vnd INTEGER NOT NULL CHECK (hourly_rate_vnd >= 0),
  effective_from  TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by_name TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hourly_rate_history_emp_eff
  ON public.hourly_rate_history (employee_id, effective_from DESC);

-- Khởi tạo duy nhất 1 tài khoản Chủ quán ban đầu (chỉ chèn nếu chưa tồn tại username = 'owner')
INSERT INTO public.employee_accounts (
  employee_code, username, password_hash, full_name, phone,
  role, start_date, hourly_rate_vnd, employment_status, account_status
)
VALUES (
  'OWN-001',
  'owner',
  crypt('owner123', gen_salt('bf', 10)),
  'Chủ quán',
  '',
  'owner',
  (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE,
  0,
  'active',
  'active'
)
ON CONFLICT (username) DO NOTHING;

-- =============================================================================
-- 2. QUẢN LÝ KHO NGUYÊN LIỆU (ingredients, stock_in, stock_out, stocktake, movements)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ingredients (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code               TEXT NOT NULL UNIQUE,
  name               TEXT NOT NULL,
  category           TEXT NOT NULL,
  unit               TEXT NOT NULL,
  current_stock      NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (current_stock >= 0),
  min_stock          NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  last_unit_cost_vnd INTEGER CHECK (last_unit_cost_vnd IS NULL OR last_unit_cost_vnd >= 0),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ingredients_name_ci
  ON public.ingredients (lower(trim(name)));
CREATE INDEX IF NOT EXISTS idx_ingredients_status ON public.ingredients (status);

CREATE TABLE IF NOT EXISTS public.stock_in_vouchers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_code    TEXT NOT NULL UNIQUE,
  idempotency_key UUID UNIQUE,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  total_cost_vnd  BIGINT NOT NULL DEFAULT 0 CHECK (total_cost_vnd >= 0),
  created_by_id   UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  created_by_name TEXT NOT NULL,
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'confirmed' CHECK (status = 'confirmed')
);

CREATE INDEX IF NOT EXISTS idx_stock_in_vouchers_occurred ON public.stock_in_vouchers (occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.stock_in_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id      UUID NOT NULL REFERENCES public.stock_in_vouchers(id) ON DELETE CASCADE,
  ingredient_id   UUID NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  ingredient_name TEXT NOT NULL,
  category        TEXT NOT NULL,
  unit            TEXT NOT NULL,
  quantity        NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
  unit_price_vnd  INTEGER NOT NULL CHECK (unit_price_vnd >= 0),
  line_total_vnd  BIGINT NOT NULL CHECK (line_total_vnd >= 0),
  sort_order      SMALLINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_stock_in_items_voucher ON public.stock_in_items (voucher_id);

CREATE TABLE IF NOT EXISTS public.stock_out_vouchers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_code    TEXT NOT NULL UNIQUE,
  idempotency_key UUID UNIQUE,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason          TEXT NOT NULL,
  created_by_id   UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  created_by_name TEXT NOT NULL,
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'confirmed' CHECK (status = 'confirmed')
);

CREATE INDEX IF NOT EXISTS idx_stock_out_vouchers_occurred ON public.stock_out_vouchers (occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.stock_out_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id      UUID NOT NULL REFERENCES public.stock_out_vouchers(id) ON DELETE CASCADE,
  ingredient_id   UUID NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  ingredient_name TEXT NOT NULL,
  category        TEXT NOT NULL,
  unit            TEXT NOT NULL,
  quantity        NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
  sort_order      SMALLINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_stock_out_items_voucher ON public.stock_out_items (voucher_id);

CREATE TABLE IF NOT EXISTS public.stocktake_vouchers (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stocktake_code     TEXT NOT NULL UNIQUE,
  idempotency_key    UUID UNIQUE,
  occurred_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  note               TEXT,
  evidence_photo_url TEXT,
  created_by_id      UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  created_by_name    TEXT NOT NULL,
  submitted_at       TIMESTAMPTZ,
  reviewed_by_id     UUID REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  reviewed_by_name   TEXT,
  reviewed_at        TIMESTAMPTZ,
  review_note        TEXT,
  status             TEXT NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'pending', 'approved', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_stocktake_vouchers_status ON public.stocktake_vouchers (status, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.stocktake_items (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id            UUID NOT NULL REFERENCES public.stocktake_vouchers(id) ON DELETE CASCADE,
  ingredient_id         UUID NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  ingredient_name       TEXT NOT NULL,
  category              TEXT NOT NULL,
  unit                  TEXT NOT NULL,
  system_stock_at_count NUMERIC(14, 3) NOT NULL CHECK (system_stock_at_count >= 0),
  actual_stock          NUMERIC(14, 3) NOT NULL CHECK (actual_stock >= 0),
  difference            NUMERIC(14, 3) NOT NULL,
  reason                TEXT NOT NULL DEFAULT '',
  applied_delta         NUMERIC(14, 3),
  sort_order            SMALLINT NOT NULL DEFAULT 0,
  UNIQUE (voucher_id, ingredient_id)
);

CREATE INDEX IF NOT EXISTS idx_stocktake_items_voucher ON public.stocktake_items (voucher_id);

-- Sổ cái xuất nhập tồn bất biến (Append-only — cấm sửa/xóa)
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id   UUID NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  ingredient_name TEXT NOT NULL,
  category        TEXT NOT NULL,
  unit            TEXT NOT NULL,
  movement_type   TEXT NOT NULL CHECK (movement_type IN ('in', 'out', 'adjust_increase', 'adjust_decrease')),
  quantity        NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
  signed_delta    NUMERIC(14, 3) NOT NULL,
  unit_price_vnd  INTEGER,
  total_cost_vnd  BIGINT,
  reference_code  TEXT NOT NULL,
  reference_id    UUID NOT NULL,
  actor_id        UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  actor_name      TEXT NOT NULL,
  reason          TEXT,
  note            TEXT,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_ing_time
  ON public.stock_movements (ingredient_id, occurred_at ASC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_occurred
  ON public.stock_movements (occurred_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_immutable_stock_movements()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Không được phép sửa hoặc xóa sổ cái kho (stock_movements).';
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_movements_immutable ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_immutable
  BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_stock_movements();

-- =============================================================================
-- 3. CHẤM CÔNG QR & BẢNG LƯƠNG (shop_qr_tokens, attendance_records, payroll)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.shop_qr_tokens (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token           TEXT NOT NULL UNIQUE,
  generated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  generated_by_id UUID REFERENCES public.employee_accounts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_shop_qr_tokens_active
  ON public.shop_qr_tokens (is_active, expires_at DESC);

-- Khởi tạo 1 mã QR chấm công hợp lệ đầu tiên (hiệu lực 24h) nếu chưa có mã nào đang hoạt động
INSERT INTO public.shop_qr_tokens (token, generated_at, expires_at, is_active)
SELECT
  'CPHB-QR-' || upper(encode(gen_random_bytes(4), 'hex')),
  now(),
  now() + interval '24 hours',
  true
WHERE NOT EXISTS (SELECT 1 FROM public.shop_qr_tokens WHERE is_active = true);

-- Ghi chú tương thích dữ liệu cũ (nếu từng có cột breaks / total_break_minutes):
-- Nghiệp vụ hiện tại đã bỏ giờ nghỉ giữa ca; mỗi lần vào ca - ra ca là 1 ca riêng biệt.
-- Công thức giờ làm: ROUND(EXTRACT(EPOCH FROM (check_out_at - check_in_at)) / 60).
CREATE TABLE IF NOT EXISTS public.attendance_records (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id         UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  employee_code       TEXT NOT NULL,
  employee_name       TEXT NOT NULL,
  work_date           DATE NOT NULL,
  check_in_at         TIMESTAMPTZ,
  check_out_at        TIMESTAMPTZ,
  actual_work_minutes INTEGER CHECK (actual_work_minutes IS NULL OR actual_work_minutes >= 0),
  status              TEXT NOT NULL CHECK (status IN ('working', 'completed', 'needs_review')),
  issue_type          TEXT CHECK (issue_type IS NULL OR issue_type IN ('missing_check_in', 'missing_check_out')),
  note                TEXT,
  qr_token_used       TEXT,
  resolved_by_name    TEXT,
  resolved_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_one_working_per_employee
  ON public.attendance_records (employee_id)
  WHERE status = 'working';
CREATE INDEX IF NOT EXISTS idx_attendance_emp_date
  ON public.attendance_records (employee_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_date
  ON public.attendance_records (work_date DESC);

CREATE TABLE IF NOT EXISTS public.payroll_records (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  employee_code     TEXT NOT NULL,
  employee_name     TEXT NOT NULL,
  period_month      TEXT NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  shift_count       INTEGER NOT NULL DEFAULT 0 CHECK (shift_count >= 0),
  total_work_hours  NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (total_work_hours >= 0),
  hourly_rate_vnd   INTEGER NOT NULL DEFAULT 0 CHECK (hourly_rate_vnd >= 0),
  total_pay_vnd     BIGINT NOT NULL DEFAULT 0 CHECK (total_pay_vnd >= 0),
  needs_review_count INTEGER NOT NULL DEFAULT 0 CHECK (needs_review_count >= 0),
  status            TEXT NOT NULL DEFAULT 'unconfirmed'
                      CHECK (status IN ('unconfirmed', 'confirmed', 'paid')),
  confirmed_at      TIMESTAMPTZ,
  confirmed_by_name TEXT,
  paid_at           TIMESTAMPTZ,
  paid_by_name      TEXT,
  UNIQUE (employee_id, period_month)
);

CREATE INDEX IF NOT EXISTS idx_payroll_period ON public.payroll_records (period_month DESC);

CREATE TABLE IF NOT EXISTS public.payroll_audit_logs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payroll_id UUID NOT NULL REFERENCES public.payroll_records(id) ON DELETE CASCADE,
  action     TEXT NOT NULL CHECK (action IN ('confirmed', 'paid', 'reopened')),
  actor_name TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  note       TEXT
);

CREATE INDEX IF NOT EXISTS idx_payroll_audit_logs_payroll
  ON public.payroll_audit_logs (payroll_id, at DESC);

-- =============================================================================
-- 4. RPC NGHIỆP VỤ (Tất cả xử lý nguyên tử + khóa dòng FOR UPDATE)
-- =============================================================================

-- 4.1. Đăng nhập tài khoản (bcrypt verify bằng pgcrypto)
CREATE OR REPLACE FUNCTION public.authenticate_employee(
  p_username TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.employee_accounts%ROWTYPE;
BEGIN
  SELECT * INTO v_user
  FROM public.employee_accounts
  WHERE username = lower(trim(COALESCE(p_username, '')))
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Tên đăng nhập hoặc mật khẩu không đúng.');
  END IF;

  IF v_user.account_status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Tài khoản này đã bị khóa. Vui lòng liên hệ Chủ quán.');
  END IF;

  IF v_user.password_hash <> crypt(COALESCE(p_password, ''), v_user.password_hash) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Tên đăng nhập hoặc mật khẩu không đúng.');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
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
END;
$$;

-- 4.2. Tạo tài khoản nhân viên mới (chỉ Owner gọi qua server API)
CREATE OR REPLACE FUNCTION public.create_employee_account(
  p_username TEXT,
  p_password TEXT,
  p_full_name TEXT,
  p_phone TEXT,
  p_role TEXT,
  p_start_date DATE,
  p_hourly_rate_vnd INTEGER,
  p_actor_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_username TEXT := lower(trim(COALESCE(p_username, '')));
  v_full_name TEXT := trim(COALESCE(p_full_name, ''));
  v_now TIMESTAMPTZ := now();
  v_next_num INTEGER;
  v_prefix TEXT := CASE WHEN p_role = 'owner' THEN 'OWN' ELSE 'NV' END;
  v_emp_code TEXT;
  v_row public.employee_accounts%ROWTYPE;
BEGIN
  IF length(v_username) < 3 THEN
    RAISE EXCEPTION 'Tên đăng nhập phải có ít nhất 3 ký tự.';
  END IF;
  IF length(COALESCE(p_password, '')) < 6 THEN
    RAISE EXCEPTION 'Mật khẩu phải có ít nhất 6 ký tự.';
  END IF;
  IF length(v_full_name) < 2 THEN
    RAISE EXCEPTION 'Vui lòng nhập họ tên nhân viên.';
  END IF;
  IF p_role NOT IN ('owner', 'staff') THEN
    RAISE EXCEPTION 'Vai trò không hợp lệ.';
  END IF;
  IF COALESCE(p_hourly_rate_vnd, 0) < 0 THEN
    RAISE EXCEPTION 'Mức lương theo giờ không hợp lệ.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.employee_accounts WHERE username = v_username) THEN
    RAISE EXCEPTION 'Tên đăng nhập "%" đã tồn tại.', v_username;
  END IF;

  SELECT COALESCE(MAX(
    CASE
      WHEN employee_code ~ ('^' || v_prefix || '-\d+$')
      THEN substring(employee_code FROM '\d+$')::INTEGER
      ELSE 0
    END
  ), 0) + 1
  INTO v_next_num
  FROM public.employee_accounts;

  v_emp_code := v_prefix || '-' || lpad(v_next_num::TEXT, 3, '0');

  INSERT INTO public.employee_accounts (
    employee_code, username, password_hash, full_name, phone,
    role, start_date, hourly_rate_vnd, employment_status, account_status,
    created_at, updated_at
  )
  VALUES (
    v_emp_code,
    v_username,
    crypt(p_password, gen_salt('bf', 10)),
    v_full_name,
    trim(COALESCE(p_phone, '')),
    p_role,
    COALESCE(p_start_date, (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
    COALESCE(p_hourly_rate_vnd, 0),
    'active',
    'active',
    v_now,
    v_now
  )
  RETURNING * INTO v_row;

  IF v_row.role = 'staff' THEN
    INSERT INTO public.hourly_rate_history (
      employee_id, hourly_rate_vnd, effective_from, changed_by_name
    )
    VALUES (
      v_row.id, v_row.hourly_rate_vnd, v_now, COALESCE(NULLIF(trim(p_actor_name), ''), 'Chủ quán')
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'employee_code', v_row.employee_code,
    'username', v_row.username,
    'full_name', v_row.full_name,
    'phone', v_row.phone,
    'role', v_row.role,
    'start_date', to_char(v_row.start_date, 'YYYY-MM-DD'),
    'hourly_rate_vnd', v_row.hourly_rate_vnd,
    'employment_status', v_row.employment_status,
    'account_status', v_row.account_status,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
END;
$$;

-- 4.3. Cập nhật hồ sơ nhân viên (đổi mật khẩu sẽ tự tăng session_version để đá phiên cũ)
CREATE OR REPLACE FUNCTION public.update_employee_account(
  p_employee_id UUID,
  p_full_name TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_start_date DATE DEFAULT NULL,
  p_hourly_rate_vnd INTEGER DEFAULT NULL,
  p_employment_status TEXT DEFAULT NULL,
  p_new_password TEXT DEFAULT NULL,
  p_actor_name TEXT DEFAULT 'Chủ quán'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row public.employee_accounts%ROWTYPE;
  v_now TIMESTAMPTZ := now();
  v_rate_changed BOOLEAN := false;
  v_pw_changed BOOLEAN := false;
BEGIN
  SELECT * INTO v_row
  FROM public.employee_accounts
  WHERE id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy tài khoản nhân viên.';
  END IF;

  IF p_new_password IS NOT NULL AND length(p_new_password) > 0 THEN
    IF length(p_new_password) < 6 THEN
      RAISE EXCEPTION 'Mật khẩu mới phải có ít nhất 6 ký tự.';
    END IF;
    v_pw_changed := true;
  END IF;

  IF p_hourly_rate_vnd IS NOT NULL THEN
    IF p_hourly_rate_vnd < 0 THEN
      RAISE EXCEPTION 'Mức lương theo giờ không hợp lệ.';
    END IF;
    IF p_hourly_rate_vnd <> v_row.hourly_rate_vnd THEN
      v_rate_changed := true;
    END IF;
  END IF;

  IF p_employment_status IS NOT NULL AND p_employment_status NOT IN ('active', 'inactive') THEN
    RAISE EXCEPTION 'Trạng thái làm việc không hợp lệ.';
  END IF;

  UPDATE public.employee_accounts
  SET
    full_name = COALESCE(NULLIF(trim(p_full_name), ''), full_name),
    phone = CASE WHEN p_phone IS NOT NULL THEN trim(p_phone) ELSE phone END,
    start_date = COALESCE(p_start_date, start_date),
    hourly_rate_vnd = COALESCE(p_hourly_rate_vnd, hourly_rate_vnd),
    employment_status = COALESCE(p_employment_status, employment_status),
    password_hash = CASE
      WHEN v_pw_changed THEN crypt(p_new_password, gen_salt('bf', 10))
      ELSE password_hash
    END,
    session_version = CASE
      WHEN v_pw_changed THEN session_version + 1
      ELSE session_version
    END,
    updated_at = v_now
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  IF v_rate_changed THEN
    INSERT INTO public.hourly_rate_history (
      employee_id, hourly_rate_vnd, effective_from, changed_by_name
    )
    VALUES (
      v_row.id,
      v_row.hourly_rate_vnd,
      v_now,
      COALESCE(NULLIF(trim(p_actor_name), ''), 'Chủ quán')
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'employee_code', v_row.employee_code,
    'username', v_row.username,
    'full_name', v_row.full_name,
    'phone', v_row.phone,
    'role', v_row.role,
    'start_date', to_char(v_row.start_date, 'YYYY-MM-DD'),
    'hourly_rate_vnd', v_row.hourly_rate_vnd,
    'employment_status', v_row.employment_status,
    'account_status', v_row.account_status,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
END;
$$;

-- 4.4. Khóa / Mở khóa tài khoản nhân viên (tăng session_version khi khóa)
CREATE OR REPLACE FUNCTION public.toggle_employee_lock(
  p_employee_id UUID,
  p_lock BOOLEAN,
  p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row public.employee_accounts%ROWTYPE;
BEGIN
  IF p_employee_id = p_actor_id AND p_lock THEN
    RAISE EXCEPTION 'Không thể tự khóa tài khoản Chủ quán đang đăng nhập.';
  END IF;

  SELECT * INTO v_row
  FROM public.employee_accounts
  WHERE id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy tài khoản.';
  END IF;

  UPDATE public.employee_accounts
  SET
    account_status = CASE WHEN p_lock THEN 'locked' ELSE 'active' END,
    employment_status = CASE WHEN p_lock THEN 'inactive' ELSE 'active' END,
    session_version = CASE WHEN p_lock THEN session_version + 1 ELSE session_version END,
    updated_at = now()
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'employee_code', v_row.employee_code,
    'username', v_row.username,
    'full_name', v_row.full_name,
    'phone', v_row.phone,
    'role', v_row.role,
    'start_date', to_char(v_row.start_date, 'YYYY-MM-DD'),
    'hourly_rate_vnd', v_row.hourly_rate_vnd,
    'employment_status', v_row.employment_status,
    'account_status', v_row.account_status,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
END;
$$;

-- 4.5. Nhập kho nguyên tử + chống bấm đúp (idempotency_key)
CREATE OR REPLACE FUNCTION public.create_stock_in_voucher(
  p_actor_id UUID,
  p_items JSONB,
  p_note TEXT DEFAULT NULL,
  p_idempotency_key UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_actor public.employee_accounts%ROWTYPE;
  v_existing public.stock_in_vouchers%ROWTYPE;
  v_voucher public.stock_in_vouchers%ROWTYPE;
  v_code TEXT;
  v_total_cost BIGINT := 0;
  v_item JSONB;
  v_ing public.ingredients%ROWTYPE;
  v_qty NUMERIC(14, 3);
  v_price INTEGER;
  v_line_total BIGINT;
  v_idx SMALLINT := 0;
  v_items_json JSONB;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.stock_in_vouchers
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ingredient_id', ingredient_id,
        'ingredient_name', ingredient_name,
        'category', category,
        'unit', unit,
        'quantity', quantity::FLOAT8,
        'unit_price_vnd', unit_price_vnd,
        'line_total_vnd', line_total_vnd
      ) ORDER BY sort_order ASC), '[]'::jsonb)
      INTO v_items_json
      FROM public.stock_in_items
      WHERE voucher_id = v_existing.id;

      RETURN to_jsonb(v_existing) || jsonb_build_object('items', v_items_json);
    END IF;
  END IF;

  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện không hợp lệ hoặc đã bị khóa.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Phiếu nhập kho phải có ít nhất 1 nguyên liệu.';
  END IF;

  v_code := public.next_business_code('PN', v_now);

  INSERT INTO public.stock_in_vouchers (
    voucher_code, idempotency_key, occurred_at, total_cost_vnd,
    created_by_id, created_by_name, note, status
  )
  VALUES (
    v_code, p_idempotency_key, v_now, 0,
    v_actor.id, v_actor.full_name, NULLIF(trim(COALESCE(p_note, '')), ''), 'confirmed'
  )
  RETURNING * INTO v_voucher;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_idx := v_idx + 1;
    v_qty := round((v_item->>'quantity')::NUMERIC, 3);
    v_price := (v_item->>'unit_price_vnd')::INTEGER;

    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Số lượng nhập phải lớn hơn 0.';
    END IF;
    IF v_price IS NULL OR v_price < 0 THEN
      RAISE EXCEPTION 'Đơn giá nhập không được âm.';
    END IF;

    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = (v_item->>'ingredient_id')::UUID
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không tìm thấy nguyên liệu trong danh mục.';
    END IF;
    IF v_ing.status <> 'active' THEN
      RAISE EXCEPTION 'Nguyên liệu "%" đã ngừng sử dụng.', v_ing.name;
    END IF;

    v_line_total := round(v_qty * v_price)::BIGINT;
    v_total_cost := v_total_cost + v_line_total;

    INSERT INTO public.stock_in_items (
      voucher_id, ingredient_id, ingredient_name, category, unit,
      quantity, unit_price_vnd, line_total_vnd, sort_order
    )
    VALUES (
      v_voucher.id, v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
      v_qty, v_price, v_line_total, v_idx
    );

    UPDATE public.ingredients
    SET
      current_stock = round(current_stock + v_qty, 3),
      last_unit_cost_vnd = v_price,
      updated_at = v_now
    WHERE id = v_ing.id;

    INSERT INTO public.stock_movements (
      ingredient_id, ingredient_name, category, unit,
      movement_type, quantity, signed_delta, unit_price_vnd, total_cost_vnd,
      reference_code, reference_id, actor_id, actor_name, note, occurred_at
    )
    VALUES (
      v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
      'in', v_qty, v_qty, v_price, v_line_total,
      v_voucher.voucher_code, v_voucher.id, v_actor.id, v_actor.full_name,
      v_voucher.note, v_now
    );
  END LOOP;

  UPDATE public.stock_in_vouchers
  SET total_cost_vnd = v_total_cost
  WHERE id = v_voucher.id
  RETURNING * INTO v_voucher;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ingredient_id', ingredient_id,
    'ingredient_name', ingredient_name,
    'category', category,
    'unit', unit,
    'quantity', quantity::FLOAT8,
    'unit_price_vnd', unit_price_vnd,
    'line_total_vnd', line_total_vnd
  ) ORDER BY sort_order ASC), '[]'::jsonb)
  INTO v_items_json
  FROM public.stock_in_items
  WHERE voucher_id = v_voucher.id;

  RETURN to_jsonb(v_voucher) || jsonb_build_object('items', v_items_json);
END;
$$;

-- 4.6. Xuất kho nguyên tử + kiểm tra tồn gộp + chống bấm đúp (idempotency_key)
CREATE OR REPLACE FUNCTION public.create_stock_out_voucher(
  p_actor_id UUID,
  p_items JSONB,
  p_reason TEXT,
  p_note TEXT DEFAULT NULL,
  p_idempotency_key UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_actor public.employee_accounts%ROWTYPE;
  v_existing public.stock_out_vouchers%ROWTYPE;
  v_voucher public.stock_out_vouchers%ROWTYPE;
  v_reason TEXT := trim(COALESCE(p_reason, ''));
  v_code TEXT;
  v_rec RECORD;
  v_ing public.ingredients%ROWTYPE;
  v_idx SMALLINT := 0;
  v_items_json JSONB;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.stock_out_vouchers
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ingredient_id', ingredient_id,
        'ingredient_name', ingredient_name,
        'category', category,
        'unit', unit,
        'quantity', quantity::FLOAT8
      ) ORDER BY sort_order ASC), '[]'::jsonb)
      INTO v_items_json
      FROM public.stock_out_items
      WHERE voucher_id = v_existing.id;

      RETURN to_jsonb(v_existing) || jsonb_build_object('items', v_items_json);
    END IF;
  END IF;

  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện không hợp lệ hoặc đã bị khóa.';
  END IF;

  IF length(v_reason) < 2 THEN
    RAISE EXCEPTION 'Vui lòng nhập hoặc chọn lý do xuất kho.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Phiếu xuất kho phải có ít nhất 1 nguyên liệu.';
  END IF;

  -- Gộp số lượng theo từng nguyên liệu + khóa theo thứ tự ID để tránh deadlock và chống xuất âm
  FOR v_rec IN
    SELECT
      (elem->>'ingredient_id')::UUID AS ing_id,
      SUM(round((elem->>'quantity')::NUMERIC, 3)) AS total_qty,
      MIN(round((elem->>'quantity')::NUMERIC, 3)) AS min_qty
    FROM jsonb_array_elements(p_items) elem
    GROUP BY (elem->>'ingredient_id')::UUID
    ORDER BY (elem->>'ingredient_id')::UUID
  LOOP
    IF v_rec.min_qty IS NULL OR v_rec.min_qty <= 0 THEN
      RAISE EXCEPTION 'Số lượng xuất phải lớn hơn 0.';
    END IF;

    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = v_rec.ing_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không tìm thấy nguyên liệu trong danh mục.';
    END IF;
    IF v_ing.status <> 'active' THEN
      RAISE EXCEPTION 'Nguyên liệu "%" đã ngừng sử dụng.', v_ing.name;
    END IF;
    IF v_rec.total_qty > v_ing.current_stock THEN
      RAISE EXCEPTION 'Không thể xuất vượt tồn kho cho "%" (tồn hiện tại: % %, yêu cầu: % %).',
        v_ing.name, v_ing.current_stock, v_ing.unit, v_rec.total_qty, v_ing.unit;
    END IF;
  END LOOP;

  v_code := public.next_business_code('PX', v_now);

  INSERT INTO public.stock_out_vouchers (
    voucher_code, idempotency_key, occurred_at, reason,
    created_by_id, created_by_name, note, status
  )
  VALUES (
    v_code, p_idempotency_key, v_now, v_reason,
    v_actor.id, v_actor.full_name, NULLIF(trim(COALESCE(p_note, '')), ''), 'confirmed'
  )
  RETURNING * INTO v_voucher;

  FOR v_rec IN
    SELECT
      (elem->>'ingredient_id')::UUID AS ing_id,
      round((elem->>'quantity')::NUMERIC, 3) AS qty
    FROM jsonb_array_elements(p_items) elem
  LOOP
    v_idx := v_idx + 1;
    SELECT * INTO v_ing FROM public.ingredients WHERE id = v_rec.ing_id;

    INSERT INTO public.stock_out_items (
      voucher_id, ingredient_id, ingredient_name, category, unit, quantity, sort_order
    )
    VALUES (
      v_voucher.id, v_ing.id, v_ing.name, v_ing.category, v_ing.unit, v_rec.qty, v_idx
    );

    UPDATE public.ingredients
    SET
      current_stock = round(current_stock - v_rec.qty, 3),
      updated_at = v_now
    WHERE id = v_ing.id;

    INSERT INTO public.stock_movements (
      ingredient_id, ingredient_name, category, unit,
      movement_type, quantity, signed_delta,
      reference_code, reference_id, actor_id, actor_name,
      reason, note, occurred_at
    )
    VALUES (
      v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
      'out', v_rec.qty, -v_rec.qty,
      v_voucher.voucher_code, v_voucher.id, v_actor.id, v_actor.full_name,
      v_reason, v_voucher.note, v_now
    );
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ingredient_id', ingredient_id,
    'ingredient_name', ingredient_name,
    'category', category,
    'unit', unit,
    'quantity', quantity::FLOAT8
  ) ORDER BY sort_order ASC), '[]'::jsonb)
  INTO v_items_json
  FROM public.stock_out_items
  WHERE voucher_id = v_voucher.id;

  RETURN to_jsonb(v_voucher) || jsonb_build_object('items', v_items_json);
END;
$$;

-- 4.7. Tạo phiếu kiểm kê nhiều nguyên liệu (BUG-010)
CREATE OR REPLACE FUNCTION public.create_stocktake_voucher(
  p_actor_id UUID,
  p_items JSONB,
  p_note TEXT DEFAULT NULL,
  p_evidence_photo_url TEXT DEFAULT NULL,
  p_submit_immediately BOOLEAN DEFAULT true,
  p_idempotency_key UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_actor public.employee_accounts%ROWTYPE;
  v_existing public.stocktake_vouchers%ROWTYPE;
  v_voucher public.stocktake_vouchers%ROWTYPE;
  v_code TEXT;
  v_item JSONB;
  v_ing public.ingredients%ROWTYPE;
  v_actual NUMERIC(14, 3);
  v_diff NUMERIC(14, 3);
  v_idx SMALLINT := 0;
  v_items_json JSONB;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.stocktake_vouchers
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ingredient_id', ingredient_id,
        'ingredient_name', ingredient_name,
        'category', category,
        'unit', unit,
        'system_stock_at_count', system_stock_at_count::FLOAT8,
        'actual_stock', actual_stock::FLOAT8,
        'difference', difference::FLOAT8,
        'reason', reason,
        'applied_delta', applied_delta::FLOAT8
      ) ORDER BY sort_order ASC), '[]'::jsonb)
      INTO v_items_json
      FROM public.stocktake_items
      WHERE voucher_id = v_existing.id;

      RETURN to_jsonb(v_existing) || jsonb_build_object('items', v_items_json);
    END IF;
  END IF;

  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện không hợp lệ hoặc đã bị khóa.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Phiếu kiểm kê phải có ít nhất 1 nguyên liệu.';
  END IF;

  v_code := public.next_business_code('KK', v_now);

  INSERT INTO public.stocktake_vouchers (
    stocktake_code, idempotency_key, occurred_at, note, evidence_photo_url,
    created_by_id, created_by_name,
    submitted_at, status
  )
  VALUES (
    v_code, p_idempotency_key, v_now,
    NULLIF(trim(COALESCE(p_note, '')), ''),
    NULLIF(trim(COALESCE(p_evidence_photo_url, '')), ''),
    v_actor.id, v_actor.full_name,
    CASE WHEN COALESCE(p_submit_immediately, true) THEN v_now ELSE NULL END,
    CASE WHEN COALESCE(p_submit_immediately, true) THEN 'pending' ELSE 'draft' END
  )
  RETURNING * INTO v_voucher;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_idx := v_idx + 1;
    v_actual := round((v_item->>'actual_stock')::NUMERIC, 3);
    IF v_actual IS NULL OR v_actual < 0 THEN
      RAISE EXCEPTION 'Số lượng thực tế không được âm.';
    END IF;

    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = (v_item->>'ingredient_id')::UUID;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không tìm thấy nguyên liệu để kiểm kê.';
    END IF;

    v_diff := round(v_actual - v_ing.current_stock, 3);

    INSERT INTO public.stocktake_items (
      voucher_id, ingredient_id, ingredient_name, category, unit,
      system_stock_at_count, actual_stock, difference, reason, applied_delta, sort_order
    )
    VALUES (
      v_voucher.id, v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
      v_ing.current_stock, v_actual, v_diff,
      trim(COALESCE(v_item->>'reason', '')),
      NULL, v_idx
    );
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ingredient_id', ingredient_id,
    'ingredient_name', ingredient_name,
    'category', category,
    'unit', unit,
    'system_stock_at_count', system_stock_at_count::FLOAT8,
    'actual_stock', actual_stock::FLOAT8,
    'difference', difference::FLOAT8,
    'reason', reason,
    'applied_delta', applied_delta::FLOAT8
  ) ORDER BY sort_order ASC), '[]'::jsonb)
  INTO v_items_json
  FROM public.stocktake_items
  WHERE voucher_id = v_voucher.id;

  RETURN to_jsonb(v_voucher) || jsonb_build_object('items', v_items_json);
END;
$$;

-- 4.8. Duyệt phiếu kiểm kê nguyên tử 2 pha (BUG-010 Strict Atomic Approval)
CREATE OR REPLACE FUNCTION public.approve_stocktake_voucher(
  p_actor_id UUID,
  p_voucher_id UUID,
  p_review_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_actor public.employee_accounts%ROWTYPE;
  v_voucher public.stocktake_vouchers%ROWTYPE;
  v_item RECORD;
  v_ing public.ingredients%ROWTYPE;
  v_conflicts JSONB := '[]'::jsonb;
  v_delta NUMERIC(14, 3);
  v_items_json JSONB;
BEGIN
  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active' AND role = 'owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chỉ Chủ quán mới có quyền duyệt phiếu kiểm kê.';
  END IF;

  SELECT * INTO v_voucher
  FROM public.stocktake_vouchers
  WHERE id = p_voucher_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu kiểm kê.';
  END IF;
  IF v_voucher.status <> 'pending' THEN
    RAISE EXCEPTION 'Chỉ có thể duyệt phiếu đang ở trạng thái Chờ duyệt.';
  END IF;

  -- PHA 1: Khóa toàn bộ nguyên liệu theo thứ tự ID và kiểm tra drift cho TẤT CẢ các dòng
  FOR v_item IN
    SELECT * FROM public.stocktake_items
    WHERE voucher_id = v_voucher.id
    ORDER BY ingredient_id ASC
  LOOP
    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = v_item.ingredient_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Nguyên liệu "%" không còn tồn tại.', v_item.ingredient_name;
    END IF;

    IF v_ing.current_stock <> v_item.system_stock_at_count THEN
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
        'ingredient_id', v_ing.id,
        'ingredient_name', v_ing.name,
        'unit', v_ing.unit,
        'system_stock_at_count', v_item.system_stock_at_count::FLOAT8,
        'current_stock', v_ing.current_stock::FLOAT8,
        'actual_stock', v_item.actual_stock::FLOAT8
      ));
    END IF;
  END LOOP;

  -- Nếu BẤT KỲ dòng nào lệch tồn → từ chối toàn bộ phiếu, KHÔNG ghi bất kỳ movement nào!
  IF jsonb_array_length(v_conflicts) > 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'STOCKTAKE_DRIFT_CONFLICT',
      'conflicts', v_conflicts
    );
  END IF;

  -- PHA 2: Tất cả dòng đều khớp -> ghi sổ điều chỉnh & cập nhật tồn kho nguyên tử
  FOR v_item IN
    SELECT * FROM public.stocktake_items
    WHERE voucher_id = v_voucher.id
    ORDER BY sort_order ASC
  LOOP
    SELECT * INTO v_ing FROM public.ingredients WHERE id = v_item.ingredient_id;
    v_delta := round(v_item.actual_stock - v_ing.current_stock, 3);

    UPDATE public.stocktake_items
    SET
      difference = v_delta,
      applied_delta = v_delta
    WHERE id = v_item.id;

    IF v_delta <> 0 THEN
      UPDATE public.ingredients
      SET
        current_stock = round(v_ing.current_stock + v_delta, 3),
        updated_at = v_now
      WHERE id = v_ing.id;

      INSERT INTO public.stock_movements (
        ingredient_id, ingredient_name, category, unit,
        movement_type, quantity, signed_delta,
        reference_code, reference_id, actor_id, actor_name,
        reason, note, occurred_at
      )
      VALUES (
        v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
        CASE WHEN v_delta > 0 THEN 'adjust_increase' ELSE 'adjust_decrease' END,
        abs(v_delta),
        v_delta,
        v_voucher.stocktake_code,
        v_voucher.id,
        v_actor.id,
        v_actor.full_name,
        COALESCE(NULLIF(v_item.reason, ''), 'Điều chỉnh kiểm kê'),
        NULLIF(trim(COALESCE(p_review_note, '')), ''),
        v_now
      );
    END IF;
  END LOOP;

  UPDATE public.stocktake_vouchers
  SET
    status = 'approved',
    reviewed_by_id = v_actor.id,
    reviewed_by_name = v_actor.full_name,
    reviewed_at = v_now,
    review_note = NULLIF(trim(COALESCE(p_review_note, '')), '')
  WHERE id = v_voucher.id
  RETURNING * INTO v_voucher;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ingredient_id', ingredient_id,
    'ingredient_name', ingredient_name,
    'category', category,
    'unit', unit,
    'system_stock_at_count', system_stock_at_count::FLOAT8,
    'actual_stock', actual_stock::FLOAT8,
    'difference', difference::FLOAT8,
    'reason', reason,
    'applied_delta', applied_delta::FLOAT8
  ) ORDER BY sort_order ASC), '[]'::jsonb)
  INTO v_items_json
  FROM public.stocktake_items
  WHERE voucher_id = v_voucher.id;

  RETURN jsonb_build_object(
    'ok', true,
    'voucher', to_jsonb(v_voucher) || jsonb_build_object('items', v_items_json)
  );
END;
$$;

-- 4.9. Đối soát lại tồn kho xung đột trên phiếu đang Chờ duyệt (Owner)
CREATE OR REPLACE FUNCTION public.reconcile_stocktake_conflicts(
  p_actor_id UUID,
  p_voucher_id UUID,
  p_updates JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor public.employee_accounts%ROWTYPE;
  v_voucher public.stocktake_vouchers%ROWTYPE;
  v_item RECORD;
  v_ing public.ingredients%ROWTYPE;
  v_upd JSONB;
  v_new_actual NUMERIC(14, 3);
  v_new_reason TEXT;
  v_items_json JSONB;
BEGIN
  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active' AND role = 'owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chỉ Chủ quán mới có quyền đối soát phiếu kiểm kê.';
  END IF;

  SELECT * INTO v_voucher
  FROM public.stocktake_vouchers
  WHERE id = p_voucher_id
  FOR UPDATE;

  IF NOT FOUND OR v_voucher.status <> 'pending' THEN
    RAISE EXCEPTION 'Chỉ có thể đối soát phiếu đang ở trạng thái Chờ duyệt.';
  END IF;

  FOR v_item IN
    SELECT * FROM public.stocktake_items
    WHERE voucher_id = v_voucher.id
    ORDER BY sort_order ASC
  LOOP
    SELECT * INTO v_ing FROM public.ingredients WHERE id = v_item.ingredient_id;
    v_new_actual := v_item.actual_stock;
    v_new_reason := v_item.reason;

    IF p_updates IS NOT NULL AND jsonb_typeof(p_updates) = 'array' THEN
      SELECT elem INTO v_upd
      FROM jsonb_array_elements(p_updates) elem
      WHERE (elem->>'ingredient_id')::UUID = v_item.ingredient_id
      LIMIT 1;

      IF v_upd IS NOT NULL THEN
        IF v_upd ? 'actual_stock' THEN
          v_new_actual := round((v_upd->>'actual_stock')::NUMERIC, 3);
          IF v_new_actual < 0 THEN
            RAISE EXCEPTION 'Số lượng thực tế không được âm.';
          END IF;
        END IF;
        IF v_upd ? 'reason' THEN
          v_new_reason := trim(COALESCE(v_upd->>'reason', ''));
        END IF;
      END IF;
    END IF;

    UPDATE public.stocktake_items
    SET
      system_stock_at_count = v_ing.current_stock,
      actual_stock = v_new_actual,
      difference = round(v_new_actual - v_ing.current_stock, 3),
      reason = v_new_reason
    WHERE id = v_item.id;
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ingredient_id', ingredient_id,
    'ingredient_name', ingredient_name,
    'category', category,
    'unit', unit,
    'system_stock_at_count', system_stock_at_count::FLOAT8,
    'actual_stock', actual_stock::FLOAT8,
    'difference', difference::FLOAT8,
    'reason', reason,
    'applied_delta', applied_delta::FLOAT8
  ) ORDER BY sort_order ASC), '[]'::jsonb)
  INTO v_items_json
  FROM public.stocktake_items
  WHERE voucher_id = v_voucher.id;

  RETURN to_jsonb(v_voucher) || jsonb_build_object('items', v_items_json);
END;
$$;

-- 4.10. Xoay vòng mã QR chấm công tại quán (Owner)
CREATE OR REPLACE FUNCTION public.rotate_shop_qr_token(
  p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_row public.shop_qr_tokens%ROWTYPE;
BEGIN
  UPDATE public.shop_qr_tokens
  SET is_active = false
  WHERE is_active = true;

  INSERT INTO public.shop_qr_tokens (token, generated_at, expires_at, is_active, generated_by_id)
  VALUES (
    'CPHB-QR-' || upper(encode(gen_random_bytes(4), 'hex')),
    v_now,
    v_now + interval '24 hours',
    true,
    p_actor_id
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'token', v_row.token,
    'generated_at', v_row.generated_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

-- 4.11. Chấm công vào ca bằng QR (kiểm tra mã QR active & còn hạn + chống vào ca liên tiếp)
CREATE OR REPLACE FUNCTION public.attendance_check_in(
  p_employee_id UUID,
  p_qr_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_emp public.employee_accounts%ROWTYPE;
  v_qr public.shop_qr_tokens%ROWTYPE;
  v_rec public.attendance_records%ROWTYPE;
  v_clean_token TEXT := upper(trim(COALESCE(p_qr_token, '')));
BEGIN
  SELECT * INTO v_emp
  FROM public.employee_accounts
  WHERE id = p_employee_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản không hợp lệ hoặc đã bị khóa.';
  END IF;

  SELECT * INTO v_qr
  FROM public.shop_qr_tokens
  WHERE is_active = true
  ORDER BY generated_at DESC
  LIMIT 1;

  IF NOT FOUND OR upper(v_qr.token) <> v_clean_token THEN
    RAISE EXCEPTION 'Mã QR chấm công không đúng hoặc đã hết hiệu lực. Vui lòng quét lại mã QR mới nhất tại quầy.';
  END IF;

  IF v_now >= v_qr.expires_at THEN
    RAISE EXCEPTION 'Mã QR chấm công đã hết hạn. Vui lòng báo Chủ quán tạo mã QR mới.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.attendance_records
    WHERE employee_id = v_emp.id AND status = 'working'
  ) THEN
    RAISE EXCEPTION 'Bạn đang có một ca làm chưa ra ca. Không thể chấm công vào ca liên tiếp.';
  END IF;

  INSERT INTO public.attendance_records (
    employee_id, employee_code, employee_name, work_date,
    check_in_at, check_out_at, actual_work_minutes,
    status, issue_type, qr_token_used
  )
  VALUES (
    v_emp.id, v_emp.employee_code, v_emp.full_name,
    (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE,
    v_now, NULL, NULL,
    'working', NULL, v_qr.token
  )
  RETURNING * INTO v_rec;

  RETURN jsonb_build_object(
    'id', v_rec.id,
    'employee_id', v_rec.employee_id,
    'employee_code', v_rec.employee_code,
    'employee_name', v_rec.employee_name,
    'work_date', to_char(v_rec.work_date, 'YYYY-MM-DD'),
    'check_in_at', v_rec.check_in_at,
    'check_out_at', v_rec.check_out_at,
    'actual_work_minutes', v_rec.actual_work_minutes,
    'status', v_rec.status,
    'issue_type', v_rec.issue_type,
    'note', v_rec.note,
    'qr_token_used', v_rec.qr_token_used,
    'resolved_by_name', v_rec.resolved_by_name,
    'resolved_at', v_rec.resolved_at
  );
END;
$$;

-- 4.12. Chấm công ra ca bằng QR (không còn trừ giờ nghỉ, tính trực tiếp check_out - check_in)
CREATE OR REPLACE FUNCTION public.attendance_check_out(
  p_employee_id UUID,
  p_qr_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_emp public.employee_accounts%ROWTYPE;
  v_qr public.shop_qr_tokens%ROWTYPE;
  v_rec public.attendance_records%ROWTYPE;
  v_clean_token TEXT := upper(trim(COALESCE(p_qr_token, '')));
  v_minutes INTEGER;
BEGIN
  SELECT * INTO v_emp
  FROM public.employee_accounts
  WHERE id = p_employee_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản không hợp lệ hoặc đã bị khóa.';
  END IF;

  SELECT * INTO v_qr
  FROM public.shop_qr_tokens
  WHERE is_active = true
  ORDER BY generated_at DESC
  LIMIT 1;

  IF NOT FOUND OR upper(v_qr.token) <> v_clean_token THEN
    RAISE EXCEPTION 'Mã QR chấm công không đúng hoặc đã hết hiệu lực. Vui lòng quét lại mã QR mới nhất tại quầy.';
  END IF;

  IF v_now >= v_qr.expires_at THEN
    RAISE EXCEPTION 'Mã QR chấm công đã hết hạn. Vui lòng báo Chủ quán tạo mã QR mới.';
  END IF;

  SELECT * INTO v_rec
  FROM public.attendance_records
  WHERE employee_id = v_emp.id AND status = 'working'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bạn chưa chấm công vào ca nên không thể chấm công ra ca.';
  END IF;

  v_minutes := GREATEST(0, round(EXTRACT(EPOCH FROM (v_now - v_rec.check_in_at)) / 60.0)::INTEGER);

  UPDATE public.attendance_records
  SET
    check_out_at = v_now,
    actual_work_minutes = v_minutes,
    status = 'completed',
    issue_type = NULL
  WHERE id = v_rec.id
  RETURNING * INTO v_rec;

  RETURN jsonb_build_object(
    'id', v_rec.id,
    'employee_id', v_rec.employee_id,
    'employee_code', v_rec.employee_code,
    'employee_name', v_rec.employee_name,
    'work_date', to_char(v_rec.work_date, 'YYYY-MM-DD'),
    'check_in_at', v_rec.check_in_at,
    'check_out_at', v_rec.check_out_at,
    'actual_work_minutes', v_rec.actual_work_minutes,
    'status', v_rec.status,
    'issue_type', v_rec.issue_type,
    'note', v_rec.note,
    'qr_token_used', v_rec.qr_token_used,
    'resolved_by_name', v_rec.resolved_by_name,
    'resolved_at', v_rec.resolved_at
  );
END;
$$;

-- 4.13. Đối soát ca chấm công thiếu dữ liệu (Owner — chặn chồng lấn ca BUG-005 & ca trong ngày BUG-006)
CREATE OR REPLACE FUNCTION public.resolve_attendance_issue(
  p_actor_name TEXT,
  p_record_id UUID,
  p_check_in_at TIMESTAMPTZ,
  p_check_out_at TIMESTAMPTZ,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_rec public.attendance_records%ROWTYPE;
  v_minutes INTEGER;
  v_overlap_count INTEGER;
BEGIN
  IF p_check_in_at IS NULL OR p_check_out_at IS NULL OR p_check_out_at <= p_check_in_at THEN
    RAISE EXCEPTION 'Giờ ra ca phải lớn hơn giờ vào ca (trong cùng ngày).';
  END IF;

  SELECT * INTO v_rec
  FROM public.attendance_records
  WHERE id = p_record_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy bản ghi chấm công.';
  END IF;

  -- Chặn chồng lấn với các ca khác của cùng nhân viên (BUG-005)
  SELECT COUNT(*) INTO v_overlap_count
  FROM public.attendance_records
  WHERE employee_id = v_rec.employee_id
    AND id <> v_rec.id
    AND check_in_at IS NOT NULL
    AND check_out_at IS NOT NULL
    AND p_check_in_at < check_out_at
    AND p_check_out_at > check_in_at;

  IF v_overlap_count > 0 THEN
    RAISE EXCEPTION 'Khoảng thời gian đối soát bị trùng với một ca làm khác của nhân viên này.';
  END IF;

  v_minutes := GREATEST(0, round(EXTRACT(EPOCH FROM (p_check_out_at - p_check_in_at)) / 60.0)::INTEGER);

  UPDATE public.attendance_records
  SET
    check_in_at = p_check_in_at,
    check_out_at = p_check_out_at,
    actual_work_minutes = v_minutes,
    status = 'completed',
    issue_type = NULL,
    note = COALESCE(NULLIF(trim(COALESCE(p_note, '')), ''), note),
    resolved_by_name = COALESCE(NULLIF(trim(COALESCE(p_actor_name, '')), ''), 'Chủ quán'),
    resolved_at = v_now
  WHERE id = v_rec.id
  RETURNING * INTO v_rec;

  RETURN jsonb_build_object(
    'id', v_rec.id,
    'employee_id', v_rec.employee_id,
    'employee_code', v_rec.employee_code,
    'employee_name', v_rec.employee_name,
    'work_date', to_char(v_rec.work_date, 'YYYY-MM-DD'),
    'check_in_at', v_rec.check_in_at,
    'check_out_at', v_rec.check_out_at,
    'actual_work_minutes', v_rec.actual_work_minutes,
    'status', v_rec.status,
    'issue_type', v_rec.issue_type,
    'note', v_rec.note,
    'qr_token_used', v_rec.qr_token_used,
    'resolved_by_name', v_rec.resolved_by_name,
    'resolved_at', v_rec.resolved_at
  );
END;
$$;

-- =============================================================================
-- 5. BẬT RLS & KHÓA QUYỀN TRỰC TIẾP TRÊN TOÀN BỘ BẢNG MỚI
-- =============================================================================

ALTER TABLE public.employee_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hourly_rate_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_in_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_in_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_out_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_out_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stocktake_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stocktake_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_qr_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_audit_logs ENABLE ROW LEVEL SECURITY;

-- Khóa toàn bộ RPC nhạy cảm khỏi PUBLIC, anon, authenticated — chỉ service_role (Next.js Server API) được phép gọi
REVOKE ALL ON FUNCTION public.authenticate_employee(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_employee_account(TEXT, TEXT, TEXT, TEXT, TEXT, DATE, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_employee_account(UUID, TEXT, TEXT, DATE, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toggle_employee_lock(UUID, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_stock_in_voucher(UUID, JSONB, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_stock_out_voucher(UUID, JSONB, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_stocktake_voucher(UUID, JSONB, TEXT, TEXT, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_stocktake_voucher(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_stocktake_conflicts(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rotate_shop_qr_token(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_check_in(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_check_out(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_attendance_issue(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.authenticate_employee(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_employee_account(TEXT, TEXT, TEXT, TEXT, TEXT, DATE, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_employee_account(UUID, TEXT, TEXT, DATE, INTEGER, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.toggle_employee_lock(UUID, BOOLEAN, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_stock_in_voucher(UUID, JSONB, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_stock_out_voucher(UUID, JSONB, TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_stocktake_voucher(UUID, JSONB, TEXT, TEXT, BOOLEAN, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_stocktake_voucher(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_stocktake_conflicts(UUID, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.rotate_shop_qr_token(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.attendance_check_in(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.attendance_check_out(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_attendance_issue(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO service_role;
