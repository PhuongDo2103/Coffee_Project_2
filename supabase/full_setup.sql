-- =============================================================================
-- Cà Phê Học Bài — Migration 0001: Core Schema, Constraints, Triggers & Views
-- Target: Supabase PostgreSQL 15+ (Region recommended: ap-southeast-1 Singapore)
-- Timezone nghiệp vụ: Asia/Ho_Chi_Minh (lưu UTC timestamptz, tính báo cáo theo VN)
--
-- Thiết kế sẵn mở rộng tương lai (KHÔNG cần sửa bảng cũ):
--   1. Bảng `transaction_items` lưu từng dòng hạng mục trên hóa đơn/giao dịch:
--      - Hiện tại: mỗi giao dịch mở phiên / gia hạn tự động ghi 1 dòng item_type = 'package'.
--      - Tương lai: có thể thêm dòng item_type = 'drink' | 'food' | 'fee' | 'custom'
--        (nhập tay tên món + đơn giá + số lượng) chung vào hóa đơn hoặc tách đơn lẻ (type = 'addon')
--        mà KHÔNG phá vỡ cấu trúc transactions, refunds, receipts hay báo cáo doanh thu.
--   2. Dữ liệu tiền là append-only: trigger chặn UPDATE/DELETE trực tiếp trên
--      transactions, transaction_items, refunds và receipts.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Cấu hình cửa hàng (1 dòng duy nhất, dùng để chụp snapshot lên phiếu thu)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shop_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  shop_name TEXT NOT NULL DEFAULT 'Cà Phê Học Bài',
  shop_address TEXT NOT NULL DEFAULT '30 Trung Mỹ Tây 1, phường Trung Mỹ Tây',
  shop_hotline TEXT NOT NULL DEFAULT '0909805403',
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  warning_threshold_minutes SMALLINT NOT NULL DEFAULT 15 CHECK (warning_threshold_minutes > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.shop_settings (id, shop_name, shop_address, shop_hotline, timezone, warning_threshold_minutes)
VALUES (1, 'Cà Phê Học Bài', '30 Trung Mỹ Tây 1, phường Trung Mỹ Tây', '0909805403', 'Asia/Ho_Chi_Minh', 15)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Danh mục 20 thẻ mica (01 .. 20)
-- Trạng thái trống / đang dùng LUÔN suy ra từ bảng sessions (không lưu cột status
-- trên bảng micas để tránh lệch dữ liệu).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.micas (
  id SMALLINT PRIMARY KEY CHECK (id BETWEEN 1 AND 100),
  code TEXT NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.micas (id, code)
SELECT gs, lpad(gs::TEXT, 2, '0')
FROM generate_series(1, 20) AS gs
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Bảng giá gói dịch vụ (hiện tại: 1h, 2h, 3h; dễ thêm gói mới sau này)
-- Giá thực thu luôn được chụp lại vào transactions & transaction_items để đổi giá
-- trong tương lai không làm sai lệch báo cáo cũ.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.packages (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  price_vnd INTEGER NOT NULL CHECK (price_vnd > 0),
  active BOOLEAN NOT NULL DEFAULT true,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.packages (code, name, duration_minutes, price_vnd, active, sort_order)
VALUES
  ('1h', 'Gói 1 tiếng', 60, 39000, true, 1),
  ('2h', 'Gói 2 tiếng', 120, 59000, true, 2),
  ('3h', 'Gói 3 tiếng', 180, 79000, true, 3)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  duration_minutes = EXCLUDED.duration_minutes,
  price_vnd = EXCLUDED.price_vnd,
  active = EXCLUDED.active,
  sort_order = EXCLUDED.sort_order;

UPDATE public.packages SET active = false WHERE code = '4h';

-- -----------------------------------------------------------------------------
-- 4. Bộ đếm sinh mã nghiệp vụ theo ngày VN (an toàn đồng thời, không trùng mã)
-- VD: PH-20261211-001, GD-20261211-001, PXN-20261211-001, HT-20261211-001
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_code_counters (
  prefix TEXT NOT NULL,
  date_key DATE NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, date_key)
);

-- -----------------------------------------------------------------------------
-- 5. Phiên sử dụng thẻ mica (sessions)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_code TEXT NOT NULL UNIQUE,
  mica_id SMALLINT NOT NULL REFERENCES public.micas(id) ON DELETE RESTRICT,
  mica_code TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  checked_out_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'checked_out', 'cancelled')),
  cancel_reason_code TEXT NULL CHECK (
    cancel_reason_code IS NULL OR
    cancel_reason_code IN ('staff_mistake', 'customer_stopped', 'shop_issue', 'other')
  ),
  cancel_reason TEXT NULL,
  warned_at TIMESTAMPTZ NULL,
  current_package_code TEXT NOT NULL REFERENCES public.packages(code) ON DELETE RESTRICT,
  extension_count INTEGER NOT NULL DEFAULT 0 CHECK (extension_count >= 0),
  created_by TEXT NOT NULL DEFAULT 'counter_staff',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_sessions_time_order CHECK (expires_at > started_at),
  CONSTRAINT chk_sessions_checkout_state CHECK (
    (status = 'checked_out' AND checked_out_at IS NOT NULL) OR
    (status <> 'checked_out' AND checked_out_at IS NULL)
  ),
  CONSTRAINT chk_sessions_cancel_state CHECK (
    (status = 'cancelled' AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL) OR
    (status <> 'cancelled' AND cancelled_at IS NULL)
  )
);

-- Ràng buộc cứng ở mức DB: 1 thẻ mica tại 1 thời điểm chỉ có TỐI ĐA 1 phiên active
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_session_per_mica
  ON public.sessions (mica_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_sessions_status_expires
  ON public.sessions (status, expires_at)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_sessions_started_at
  ON public.sessions (started_at DESC);

-- -----------------------------------------------------------------------------
-- 6. Giao dịch thanh toán (transactions — append-only, nguồn tính doanh thu)
--
-- Mở rộng tương lai:
--   - `type = 'initial' | 'extension'`: giao dịch mua/gia hạn gói giờ (bắt buộc gắn session & period).
--   - `type = 'addon'`: dành sẵn cho hóa đơn đồ uống / đồ ăn / phụ thu nhập tay (có thể gắn
--     hoặc không gắn session_id, không yêu cầu package_code/period).
--   - `amount_vnd`: tổng số tiền thu thực tế của giao dịch (gói + món nhập thêm nếu có).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_code TEXT NOT NULL UNIQUE,
  session_id UUID NULL REFERENCES public.sessions(id) ON DELETE RESTRICT,
  session_code TEXT NULL,
  mica_code TEXT NULL,
  type TEXT NOT NULL CHECK (type IN ('initial', 'extension', 'addon')),
  package_code TEXT NULL REFERENCES public.packages(code) ON DELETE RESTRICT,
  package_name TEXT NOT NULL,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'transfer')),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  period_start TIMESTAMPTZ NULL,
  period_end TIMESTAMPTZ NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed')),
  note TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key UUID NOT NULL UNIQUE,
  created_by TEXT NOT NULL DEFAULT 'counter_staff',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_tx_package_fields CHECK (
    (
      type IN ('initial', 'extension')
      AND session_id IS NOT NULL
      AND package_code IS NOT NULL
      AND period_start IS NOT NULL
      AND period_end IS NOT NULL
      AND period_end > period_start
    )
    OR (
      type = 'addon'
      AND (period_start IS NULL OR period_end IS NULL OR period_end > period_start)
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_transactions_paid_at
  ON public.transactions (paid_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_session_id
  ON public.transactions (session_id)
  WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_type_paid_at
  ON public.transactions (type, paid_at DESC);

-- -----------------------------------------------------------------------------
-- 7. Chi tiết dòng hóa đơn (transaction_items — SẴN SÀNG cho nhập tay nước/đồ ăn)
--
-- Hôm nay:
--   - Giao dịch mở phiên 1h tự tạo 1 dòng: item_type='package', item_code='1h', qty=1, unit_price=39000.
-- Tương lai (không cần sửa schema):
--   - Nhân viên nhập tay "Cà phê sữa đá x2 = 50.000đ" hoặc "Bánh mì = 25.000đ" vào cùng
--     hóa đơn (hoặc đơn addon riêng): thêm dòng item_type = 'drink' | 'food' | 'fee' | 'custom'.
--   - Báo cáo tách riêng doanh thu Gói giờ vs Đồ uống vs Đồ ăn chỉ cần GROUP BY item_type.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transaction_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES public.transactions(id) ON DELETE RESTRICT,
  item_type TEXT NOT NULL CHECK (item_type IN ('package', 'drink', 'food', 'fee', 'custom')),
  item_code TEXT NULL, -- VD: '1h', '2h', '3h', hoặc NULL nếu nhân viên nhập tay tự do
  item_name TEXT NOT NULL CHECK (length(trim(item_name)) > 0),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_vnd INTEGER NOT NULL CHECK (unit_price_vnd >= 0),
  line_total_vnd INTEGER GENERATED ALWAYS AS (quantity * unit_price_vnd) STORED,
  note TEXT NULL,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transaction_items_tx_id
  ON public.transaction_items (transaction_id);

CREATE INDEX IF NOT EXISTS idx_transaction_items_type_created
  ON public.transaction_items (item_type, created_at DESC);

-- -----------------------------------------------------------------------------
-- 8. Hoàn tiền (refunds — append-only, KHÔNG sửa/xóa giao dịch gốc)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_code TEXT NOT NULL UNIQUE,
  transaction_id UUID NOT NULL REFERENCES public.transactions(id) ON DELETE RESTRICT,
  session_id UUID NULL REFERENCES public.sessions(id) ON DELETE RESTRICT,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0),
  refunded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note TEXT NULL,
  created_by TEXT NOT NULL DEFAULT 'counter_staff',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refunds_refunded_at
  ON public.refunds (refunded_at DESC);

CREATE INDEX IF NOT EXISTS idx_refunds_transaction_id
  ON public.refunds (transaction_id);

CREATE INDEX IF NOT EXISTS idx_refunds_session_id
  ON public.refunds (session_id)
  WHERE session_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 9. Phiếu xác nhận điện tử / QR (receipts — snapshot bất biến)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_code TEXT NOT NULL UNIQUE,
  transaction_id UUID NOT NULL UNIQUE REFERENCES public.transactions(id) ON DELETE RESTRICT,
  access_token TEXT NOT NULL UNIQUE CHECK (length(access_token) >= 32),
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_receipts_created_at
  ON public.receipts (created_at DESC);

-- -----------------------------------------------------------------------------
-- 10. Nhật ký kiểm toán (audit_logs — append-only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL CHECK (
    action IN (
      'start_session',
      'extend_session',
      'checkout_session',
      'cancel_session',
      'refund',
      'addon_sale',
      'auto_checkout'
    )
  ),
  entity_id UUID NOT NULL,
  actor_id TEXT NOT NULL DEFAULT 'counter_staff',
  actor_name TEXT NOT NULL DEFAULT 'Quầy thu ngân',
  detail TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON public.audit_logs (created_at DESC);

-- -----------------------------------------------------------------------------
-- 11. Triggers bảo vệ toàn vẹn tài chính ở tầng Database
-- -----------------------------------------------------------------------------

-- 11a. Chặn UPDATE / DELETE trên các bảng tài chính bất biến (append-only)
CREATE OR REPLACE FUNCTION public.prevent_financial_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Bảng % là dữ liệu kế toán bất biến (append-only), không cho phép %.', TG_TABLE_NAME, TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_immutable ON public.transactions;
CREATE TRIGGER trg_transactions_immutable
  BEFORE UPDATE OR DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_mutation();

DROP TRIGGER IF EXISTS trg_transaction_items_immutable ON public.transaction_items;
CREATE TRIGGER trg_transaction_items_immutable
  BEFORE UPDATE OR DELETE ON public.transaction_items
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_mutation();

DROP TRIGGER IF EXISTS trg_refunds_immutable ON public.refunds;
CREATE TRIGGER trg_refunds_immutable
  BEFORE UPDATE OR DELETE ON public.refunds
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_mutation();

DROP TRIGGER IF EXISTS trg_receipts_immutable ON public.receipts;
CREATE TRIGGER trg_receipts_immutable
  BEFORE UPDATE OR DELETE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_mutation();

-- 11b. Khóa dòng giao dịch gốc & kiểm tra tổng hoàn tiền KHÔNG vượt quá tiền đã thu
CREATE OR REPLACE FUNCTION public.enforce_refund_cap()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_tx_amount INTEGER;
  v_already_refunded INTEGER;
BEGIN
  SELECT amount_vnd
  INTO v_tx_amount
  FROM public.transactions
  WHERE id = NEW.transaction_id
  FOR UPDATE;

  IF v_tx_amount IS NULL THEN
    RAISE EXCEPTION 'Không tìm thấy giao dịch gốc (%) để hoàn tiền.', NEW.transaction_id;
  END IF;

  SELECT COALESCE(SUM(amount_vnd), 0)
  INTO v_already_refunded
  FROM public.refunds
  WHERE transaction_id = NEW.transaction_id;

  IF v_already_refunded + NEW.amount_vnd > v_tx_amount THEN
    RAISE EXCEPTION
      'Tổng số tiền hoàn (%đ) vượt quá số tiền đã thanh toán của giao dịch gốc (%đ).',
      v_already_refunded + NEW.amount_vnd,
      v_tx_amount;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_refunds_check_cap ON public.refunds;
CREATE TRIGGER trg_refunds_check_cap
  BEFORE INSERT ON public.refunds
  FOR EACH ROW EXECUTE FUNCTION public.enforce_refund_cap();

-- -----------------------------------------------------------------------------
-- 12. View dashboard_micas (20 thẻ mica LEFT JOIN phiên đang active)
-- Trạng thái trống/đang dùng luôn nhất quán 100% với bảng sessions.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.dashboard_micas AS
SELECT
  m.id AS mica_id,
  m.code AS mica_code,
  CASE
    WHEN s.id IS NULL THEN NULL
    ELSE jsonb_build_object(
      'id', s.id,
      'session_code', s.session_code,
      'mica_id', s.mica_id,
      'mica_code', s.mica_code,
      'started_at', s.started_at,
      'expires_at', s.expires_at,
      'checked_out_at', s.checked_out_at,
      'cancelled_at', s.cancelled_at,
      'status', s.status,
      'cancel_reason_code', s.cancel_reason_code,
      'cancel_reason', s.cancel_reason,
      'warned_at', s.warned_at,
      'created_by', s.created_by,
      'current_package_code', s.current_package_code,
      'extension_count', s.extension_count
    )
  END AS active_session,
  COALESCE(tx_agg.total_paid_vnd, 0)::INTEGER AS total_paid_vnd,
  latest_rc.receipt_json AS latest_receipt
FROM public.micas m
LEFT JOIN public.sessions s
  ON s.mica_id = m.id
  AND s.status = 'active'
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(t.amount_vnd), 0) AS total_paid_vnd
  FROM public.transactions t
  WHERE t.session_id = s.id
) tx_agg ON s.id IS NOT NULL
LEFT JOIN LATERAL (
  SELECT jsonb_build_object(
    'id', r.id,
    'receipt_code', r.receipt_code,
    'transaction_id', r.transaction_id,
    'access_token', r.access_token,
    'snapshot', r.snapshot,
    'created_at', r.created_at
  ) AS receipt_json
  FROM public.transactions t
  JOIN public.receipts r ON r.transaction_id = t.id
  WHERE t.session_id = s.id
  ORDER BY t.paid_at DESC
  LIMIT 1
) latest_rc ON s.id IS NOT NULL
WHERE m.active = true
ORDER BY m.id ASC;


-- =============================================================================
-- Cà Phê Học Bài — Migration 0002: Atomic Business RPC Functions
-- Mọi logic tiền và thời gian chạy trong Postgres transaction với khóa dòng
-- FOR UPDATE và dùng now() của DB làm nguồn thời gian duy nhất.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helper nội bộ: Sinh mã chứng từ theo ngày Việt Nam (an toàn đồng thời)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.next_business_code(
  p_prefix TEXT,
  p_ts TIMESTAMPTZ DEFAULT now()
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_vn_date DATE;
  v_seq INTEGER;
BEGIN
  v_vn_date := (p_ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE;

  INSERT INTO public.daily_code_counters (prefix, date_key, last_seq)
  VALUES (p_prefix, v_vn_date, 1)
  ON CONFLICT (prefix, date_key)
  DO UPDATE SET last_seq = public.daily_code_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN p_prefix || '-' || to_char(v_vn_date, 'YYYYMMDD') || '-' || lpad(v_seq::TEXT, 3, '0');
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. RPC: get_server_time() — Đồng bộ đồng hồ client theo giờ server DB
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_server_time()
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT now();
$$;

-- -----------------------------------------------------------------------------
-- 2. RPC: run_auto_maintenance_tick()
-- Được pg_cron gọi mỗi phút VÀ được gọi đầu các RPC thao tác phiên:
--   a) Phiên active có expires_at <= now() -> checked_out (checked_out_at = expires_at)
--   b) Phiên active còn <= warning_threshold_minutes và warned_at IS NULL -> warned_at = now()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_auto_maintenance_tick()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_warn_mins SMALLINT := 15;
  v_checked_out_micas TEXT[] := ARRAY[]::TEXT[];
  v_warned_micas TEXT[] := ARRAY[]::TEXT[];
BEGIN
  SELECT COALESCE(warning_threshold_minutes, 15)
  INTO v_warn_mins
  FROM public.shop_settings
  WHERE id = 1;

  -- 1. Tự động checkout các phiên đã hết giờ (checked_out_at = đúng mốc expires_at)
  WITH expired_rows AS (
    UPDATE public.sessions
    SET
      status = 'checked_out',
      checked_out_at = expires_at
    WHERE status = 'active'
      AND expires_at <= v_now
    RETURNING id, session_code, mica_code, expires_at
  ),
  logged AS (
    INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
    SELECT
      'auto_checkout',
      id,
      'system_cron',
      'Hệ thống tự động',
      'Tự động checkout hết giờ Mica ' || mica_code || ' (' || session_code || ')',
      v_now
    FROM expired_rows
  )
  SELECT COALESCE(array_agg(mica_code ORDER BY mica_code), ARRAY[]::TEXT[])
  INTO v_checked_out_micas
  FROM expired_rows;

  -- 2. Đánh dấu cảnh báo sắp hết giờ (<= 15 phút)
  WITH warned_rows AS (
    UPDATE public.sessions
    SET warned_at = v_now
    WHERE status = 'active'
      AND warned_at IS NULL
      AND expires_at > v_now
      AND expires_at <= (v_now + make_interval(mins => v_warn_mins))
    RETURNING mica_code
  )
  SELECT COALESCE(array_agg(mica_code ORDER BY mica_code), ARRAY[]::TEXT[])
  INTO v_warned_micas
  FROM warned_rows;

  RETURN jsonb_build_object(
    'server_time', v_now,
    'auto_checked_out_micas', to_jsonb(v_checked_out_micas),
    'newly_warned_micas', to_jsonb(v_warned_micas)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. RPC: start_session(mica_id, package_code, payment_method, idempotency_key)
-- Nguyên tử + chống bấm đúp (idempotency) + tự tạo transaction_items & receipt
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_session(
  p_mica_id SMALLINT,
  p_package_code TEXT,
  p_payment_method TEXT,
  p_idempotency_key UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_existing_tx public.transactions%ROWTYPE;
  v_existing_session public.sessions%ROWTYPE;
  v_existing_receipt public.receipts%ROWTYPE;
  v_mica public.micas%ROWTYPE;
  v_pkg public.packages%ROWTYPE;
  v_shop public.shop_settings%ROWTYPE;
  v_active_session public.sessions%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_tx public.transactions%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_expires_at TIMESTAMPTZ;
  v_session_code TEXT;
  v_tx_code TEXT;
  v_receipt_code TEXT;
  v_access_token TEXT;
  v_snapshot JSONB;
BEGIN
  IF p_payment_method NOT IN ('cash', 'transfer') THEN
    RAISE EXCEPTION 'Phương thức thanh toán không hợp lệ (%).', p_payment_method;
  END IF;

  -- Dọn các phiên đã hết giờ trước khi mở phiên mới
  PERFORM public.run_auto_maintenance_tick();

  -- Kiểm tra idempotency key (nếu trùng trả kết quả cũ, không tạo giao dịch thứ 2)
  SELECT * INTO v_existing_tx
  FROM public.transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_session FROM public.sessions WHERE id = v_existing_tx.session_id;
    SELECT * INTO v_existing_receipt FROM public.receipts WHERE transaction_id = v_existing_tx.id;
    RETURN jsonb_build_object(
      'session', to_jsonb(v_existing_session),
      'transaction', to_jsonb(v_existing_tx),
      'receipt', to_jsonb(v_existing_receipt),
      'deduplicated', true
    );
  END IF;

  -- Khóa dòng thẻ mica để ngăn 2 nhân viên mở cùng 1 thẻ cùng lúc
  SELECT * INTO v_mica
  FROM public.micas
  WHERE id = p_mica_id AND active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy thẻ mica được chọn (%).', p_mica_id;
  END IF;

  SELECT * INTO v_active_session
  FROM public.sessions
  WHERE mica_id = v_mica.id AND status = 'active'
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Mica % hiện đang có phiên hoạt động.', v_mica.code;
  END IF;

  SELECT * INTO v_pkg
  FROM public.packages
  WHERE code = p_package_code AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gói dịch vụ không hợp lệ hoặc đã ngưng áp dụng (%).', p_package_code;
  END IF;

  SELECT * INTO v_shop FROM public.shop_settings WHERE id = 1;

  v_expires_at := v_now + make_interval(mins => v_pkg.duration_minutes);
  v_session_code := public.next_business_code('PH', v_now);
  v_tx_code := public.next_business_code('GD', v_now);
  v_receipt_code := public.next_business_code('PXN', v_now);
  v_access_token := encode(gen_random_bytes(16), 'hex');

  INSERT INTO public.sessions (
    session_code, mica_id, mica_code, started_at, expires_at,
    status, current_package_code, extension_count, created_by
  )
  VALUES (
    v_session_code, v_mica.id, v_mica.code, v_now, v_expires_at,
    'active', v_pkg.code, 0, COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân')
  )
  RETURNING * INTO v_session;

  INSERT INTO public.transactions (
    tx_code, session_id, session_code, mica_code, type,
    package_code, package_name, amount_vnd, payment_method,
    paid_at, period_start, period_end, status, idempotency_key, created_by
  )
  VALUES (
    v_tx_code, v_session.id, v_session.session_code, v_mica.code, 'initial',
    v_pkg.code, v_pkg.name, v_pkg.price_vnd, p_payment_method,
    v_now, v_now, v_expires_at, 'completed', p_idempotency_key, v_session.created_by
  )
  RETURNING * INTO v_tx;

  -- Ghi dòng chi tiết hóa đơn (sẵn sàng mở rộng cho đồ uống / đồ ăn về sau)
  INSERT INTO public.transaction_items (
    transaction_id, item_type, item_code, item_name, quantity, unit_price_vnd, sort_order
  )
  VALUES (
    v_tx.id, 'package', v_pkg.code, v_pkg.name, 1, v_pkg.price_vnd, 1
  );

  v_snapshot := jsonb_build_object(
    'receipt_code', v_receipt_code,
    'tx_code', v_tx.tx_code,
    'session_code', v_session.session_code,
    'mica_code', v_mica.code,
    'transaction_type', 'initial',
    'package_code', v_pkg.code,
    'package_name', v_pkg.name,
    'amount_vnd', v_tx.amount_vnd,
    'payment_method', v_tx.payment_method,
    'paid_at', v_tx.paid_at,
    'session_started_at', v_session.started_at,
    'period_start', v_tx.period_start,
    'period_end', v_tx.period_end,
    'shop_name', COALESCE(v_shop.shop_name, 'Cà Phê Học Bài'),
    'shop_address', COALESCE(v_shop.shop_address, ''),
    'shop_hotline', COALESCE(v_shop.shop_hotline, ''),
    'items', jsonb_build_array(
      jsonb_build_object(
        'item_type', 'package',
        'item_code', v_pkg.code,
        'item_name', v_pkg.name,
        'quantity', 1,
        'unit_price_vnd', v_pkg.price_vnd,
        'line_total_vnd', v_pkg.price_vnd
      )
    )
  );

  INSERT INTO public.receipts (
    receipt_code, transaction_id, access_token, snapshot, created_at
  )
  VALUES (
    v_receipt_code, v_tx.id, v_access_token, v_snapshot, v_now
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
  VALUES (
    'start_session',
    v_session.id,
    'counter_staff',
    v_session.created_by,
    'Bắt đầu phiên ' || v_session.session_code || ' cho Mica ' || v_mica.code || ' (' || v_pkg.name || ')',
    v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transaction', to_jsonb(v_tx),
    'receipt', to_jsonb(v_receipt),
    'deduplicated', false
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. RPC: extend_session(session_id, package_code, payment_method, idempotency_key)
-- Cộng nối tiếp: period_start = GREATEST(expires_at cũ, now()), giữ nguyên started_at
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.extend_session(
  p_session_id UUID,
  p_package_code TEXT,
  p_payment_method TEXT,
  p_idempotency_key UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_existing_tx public.transactions%ROWTYPE;
  v_existing_session public.sessions%ROWTYPE;
  v_existing_receipt public.receipts%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_pkg public.packages%ROWTYPE;
  v_shop public.shop_settings%ROWTYPE;
  v_warn_mins SMALLINT := 15;
  v_period_start TIMESTAMPTZ;
  v_period_end TIMESTAMPTZ;
  v_tx public.transactions%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_tx_code TEXT;
  v_receipt_code TEXT;
  v_access_token TEXT;
  v_snapshot JSONB;
  v_actor TEXT := COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân');
BEGIN
  IF p_payment_method NOT IN ('cash', 'transfer') THEN
    RAISE EXCEPTION 'Phương thức thanh toán không hợp lệ (%).', p_payment_method;
  END IF;

  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_existing_tx
  FROM public.transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_session FROM public.sessions WHERE id = v_existing_tx.session_id;
    SELECT * INTO v_existing_receipt FROM public.receipts WHERE transaction_id = v_existing_tx.id;
    RETURN jsonb_build_object(
      'session', to_jsonb(v_existing_session),
      'transaction', to_jsonb(v_existing_tx),
      'receipt', to_jsonb(v_existing_receipt),
      'deduplicated', true
    );
  END IF;

  SELECT * INTO v_session
  FROM public.sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiên sử dụng.';
  END IF;

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Chỉ có thể gia hạn phiên đang hoạt động.';
  END IF;

  SELECT * INTO v_pkg
  FROM public.packages
  WHERE code = p_package_code AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gói dịch vụ không hợp lệ (%).', p_package_code;
  END IF;

  SELECT * INTO v_shop FROM public.shop_settings WHERE id = 1;
  v_warn_mins := COALESCE(v_shop.warning_threshold_minutes, 15);

  v_period_start := GREATEST(v_session.expires_at, v_now);
  v_period_end := v_period_start + make_interval(mins => v_pkg.duration_minutes);

  UPDATE public.sessions
  SET
    expires_at = v_period_end,
    current_package_code = v_pkg.code,
    extension_count = extension_count + 1,
    warned_at = CASE
      WHEN v_period_end > (v_now + make_interval(mins => v_warn_mins)) THEN NULL
      ELSE warned_at
    END
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  v_tx_code := public.next_business_code('GD', v_now);
  v_receipt_code := public.next_business_code('PXN', v_now);
  v_access_token := encode(gen_random_bytes(16), 'hex');

  INSERT INTO public.transactions (
    tx_code, session_id, session_code, mica_code, type,
    package_code, package_name, amount_vnd, payment_method,
    paid_at, period_start, period_end, status, idempotency_key, created_by
  )
  VALUES (
    v_tx_code, v_session.id, v_session.session_code, v_session.mica_code, 'extension',
    v_pkg.code, v_pkg.name, v_pkg.price_vnd, p_payment_method,
    v_now, v_period_start, v_period_end, 'completed', p_idempotency_key, v_actor
  )
  RETURNING * INTO v_tx;

  INSERT INTO public.transaction_items (
    transaction_id, item_type, item_code, item_name, quantity, unit_price_vnd, sort_order
  )
  VALUES (
    v_tx.id, 'package', v_pkg.code, v_pkg.name, 1, v_pkg.price_vnd, 1
  );

  v_snapshot := jsonb_build_object(
    'receipt_code', v_receipt_code,
    'tx_code', v_tx.tx_code,
    'session_code', v_session.session_code,
    'mica_code', v_session.mica_code,
    'transaction_type', 'extension',
    'package_code', v_pkg.code,
    'package_name', v_pkg.name,
    'amount_vnd', v_tx.amount_vnd,
    'payment_method', v_tx.payment_method,
    'paid_at', v_tx.paid_at,
    'session_started_at', v_session.started_at,
    'period_start', v_tx.period_start,
    'period_end', v_tx.period_end,
    'shop_name', COALESCE(v_shop.shop_name, 'Cà Phê Học Bài'),
    'shop_address', COALESCE(v_shop.shop_address, ''),
    'shop_hotline', COALESCE(v_shop.shop_hotline, ''),
    'items', jsonb_build_array(
      jsonb_build_object(
        'item_type', 'package',
        'item_code', v_pkg.code,
        'item_name', v_pkg.name,
        'quantity', 1,
        'unit_price_vnd', v_pkg.price_vnd,
        'line_total_vnd', v_pkg.price_vnd
      )
    )
  );

  INSERT INTO public.receipts (
    receipt_code, transaction_id, access_token, snapshot, created_at
  )
  VALUES (
    v_receipt_code, v_tx.id, v_access_token, v_snapshot, v_now
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
  VALUES (
    'extend_session',
    v_session.id,
    'counter_staff',
    v_actor,
    'Gia hạn ' || v_pkg.name || ' cho Mica ' || v_session.mica_code || ' (' || v_session.session_code || ')',
    v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transaction', to_jsonb(v_tx),
    'receipt', to_jsonb(v_receipt),
    'deduplicated', false
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. RPC: checkout_session(session_id)
-- Chỉ kết thúc phiên, tuyệt đối không động tới giao dịch thanh toán
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checkout_session(
  p_session_id UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_session public.sessions%ROWTYPE;
  v_actor TEXT := COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân');
BEGIN
  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_session
  FROM public.sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiên sử dụng.';
  END IF;

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Phiên này đã kết thúc trước đó.';
  END IF;

  UPDATE public.sessions
  SET
    status = 'checked_out',
    checked_out_at = v_now
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
  VALUES (
    'checkout_session',
    v_session.id,
    'counter_staff',
    v_actor,
    'Checkout chủ động Mica ' || v_session.mica_code || ' (' || v_session.session_code || ')',
    v_now
  );

  RETURN to_jsonb(v_session);
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. RPC: cancel_session(session_id, reason_code, custom_reason, has_refund, refund_amount_vnd, refund_note)
-- Hủy phiên đang hoạt động + ghi nhận hoàn tiền độc lập (nếu có), không sửa/xóa giao dịch gốc
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_session(
  p_session_id UUID,
  p_reason_code TEXT,
  p_custom_reason TEXT DEFAULT NULL,
  p_has_refund BOOLEAN DEFAULT false,
  p_refund_amount_vnd INTEGER DEFAULT 0,
  p_refund_note TEXT DEFAULT NULL,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_session public.sessions%ROWTYPE;
  v_reason_text TEXT;
  v_total_paid INTEGER := 0;
  v_existing_refunded INTEGER := 0;
  v_requested_refund INTEGER := 0;
  v_remaining INTEGER := 0;
  v_tx RECORD;
  v_tx_refunded INTEGER;
  v_available INTEGER;
  v_slice INTEGER;
  v_refund public.refunds%ROWTYPE;
  v_created_refunds JSONB := '[]'::jsonb;
  v_actor TEXT := COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân');
BEGIN
  IF p_reason_code NOT IN ('staff_mistake', 'customer_stopped', 'shop_issue', 'other') THEN
    RAISE EXCEPTION 'Mã lý do hủy không hợp lệ (%).', p_reason_code;
  END IF;

  IF p_reason_code = 'other' THEN
    IF p_custom_reason IS NULL OR length(trim(p_custom_reason)) < 3 THEN
      RAISE EXCEPTION 'Vui lòng nhập nội dung lý do hủy (tối thiểu 3 ký tự).';
    END IF;
    v_reason_text := trim(p_custom_reason);
  ELSE
    v_reason_text := CASE p_reason_code
      WHEN 'staff_mistake' THEN 'Nhân viên thao tác nhầm'
      WHEN 'customer_stopped' THEN 'Khách dừng sử dụng sớm'
      WHEN 'shop_issue' THEN 'Sự cố từ quán'
    END;
  END IF;

  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_session
  FROM public.sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiên sử dụng.';
  END IF;

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Chỉ cho phép hủy phiên đang hoạt động.';
  END IF;

  v_requested_refund := CASE WHEN COALESCE(p_has_refund, false) THEN COALESCE(p_refund_amount_vnd, 0) ELSE 0 END;
  IF v_requested_refund < 0 THEN
    RAISE EXCEPTION 'Số tiền hoàn không hợp lệ.';
  END IF;

  SELECT COALESCE(SUM(amount_vnd), 0)
  INTO v_total_paid
  FROM public.transactions
  WHERE session_id = v_session.id;

  SELECT COALESCE(SUM(amount_vnd), 0)
  INTO v_existing_refunded
  FROM public.refunds
  WHERE session_id = v_session.id;

  IF v_existing_refunded + v_requested_refund > v_total_paid THEN
    RAISE EXCEPTION 'Tổng số tiền hoàn không được vượt quá tổng số tiền đã thanh toán (%đ).', v_total_paid;
  END IF;

  UPDATE public.sessions
  SET
    status = 'cancelled',
    cancelled_at = v_now,
    cancel_reason_code = p_reason_code,
    cancel_reason = v_reason_text
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  IF v_requested_refund > 0 THEN
    v_remaining := v_requested_refund;

    FOR v_tx IN
      SELECT id, amount_vnd
      FROM public.transactions
      WHERE session_id = v_session.id
      ORDER BY paid_at DESC
      FOR UPDATE
    LOOP
      EXIT WHEN v_remaining <= 0;

      SELECT COALESCE(SUM(amount_vnd), 0)
      INTO v_tx_refunded
      FROM public.refunds
      WHERE transaction_id = v_tx.id;

      v_available := v_tx.amount_vnd - v_tx_refunded;
      IF v_available <= 0 THEN
        CONTINUE;
      END IF;

      v_slice := LEAST(v_remaining, v_available);

      INSERT INTO public.refunds (
        refund_code, transaction_id, session_id, amount_vnd, refunded_at, note, created_by
      )
      VALUES (
        public.next_business_code('HT', v_now),
        v_tx.id,
        v_session.id,
        v_slice,
        v_now,
        COALESCE(NULLIF(trim(p_refund_note), ''), 'Hoàn tiền khi hủy phiên: ' || v_reason_text),
        v_actor
      )
      RETURNING * INTO v_refund;

      v_created_refunds := v_created_refunds || jsonb_build_array(to_jsonb(v_refund));
      v_remaining := v_remaining - v_slice;
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
  VALUES (
    'cancel_session',
    v_session.id,
    'counter_staff',
    v_actor,
    'Hủy phiên ' || v_session.session_code || ' (Mica ' || v_session.mica_code || '), lý do: ' || v_reason_text
      || CASE WHEN v_requested_refund > 0 THEN ', hoàn: ' || v_requested_refund || 'đ' ELSE ', không hoàn tiền' END,
    v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'refunds', v_created_refunds
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. RPC: get_receipt_by_token(access_token)
-- Truy vấn công khai đúng 1 phiếu theo token 128-bit (RLS chặn đọc trực tiếp bảng receipts)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_receipt_by_token(
  p_access_token TEXT
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT to_jsonb(r)
  FROM public.receipts r
  WHERE r.access_token = p_access_token
  LIMIT 1;
$$;

-- -----------------------------------------------------------------------------
-- 8. RPC: get_session_detail(session_id)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_session_detail(
  p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_session public.sessions%ROWTYPE;
  v_transactions JSONB;
  v_refunds JSONB;
  v_total_paid INTEGER;
  v_total_refunded INTEGER;
BEGIN
  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_session FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(tx_obj ORDER BY paid_at ASC), '[]'::jsonb)
  INTO v_transactions
  FROM (
    SELECT
      t.paid_at,
      to_jsonb(t) || jsonb_build_object(
        'receipt', to_jsonb(r),
        'refunded_vnd', COALESCE((
          SELECT SUM(rf.amount_vnd) FROM public.refunds rf WHERE rf.transaction_id = t.id
        ), 0),
        'items', COALESCE((
          SELECT jsonb_agg(to_jsonb(ti) ORDER BY ti.sort_order ASC, ti.created_at ASC)
          FROM public.transaction_items ti
          WHERE ti.transaction_id = t.id
        ), '[]'::jsonb)
      ) AS tx_obj
    FROM public.transactions t
    LEFT JOIN public.receipts r ON r.transaction_id = t.id
    WHERE t.session_id = v_session.id
  ) sub;

  SELECT COALESCE(jsonb_agg(to_jsonb(rf) ORDER BY rf.refunded_at DESC), '[]'::jsonb)
  INTO v_refunds
  FROM public.refunds rf
  WHERE rf.session_id = v_session.id;

  SELECT COALESCE(SUM(amount_vnd), 0) INTO v_total_paid
  FROM public.transactions WHERE session_id = v_session.id;

  SELECT COALESCE(SUM(amount_vnd), 0) INTO v_total_refunded
  FROM public.refunds WHERE session_id = v_session.id;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transactions', v_transactions,
    'refunds', v_refunds,
    'total_paid_vnd', v_total_paid,
    'total_refunded_vnd', v_total_refunded
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. RPC: revenue_report(from_ts, to_ts)
-- Khoảng nửa mở [p_from_ts, p_to_ts) theo múi giờ Asia/Ho_Chi_Minh:
--   - Tiền thu tính theo transactions.paid_at
--   - Tiền hoàn tính theo refunds.refunded_at
--   - Doanh thu thực = Tổng thu - Tổng hoàn
--   - Trả kèm revenue_by_item_type (package/drink/food/fee/custom) sẵn cho báo cáo F&B tương lai!
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revenue_report(
  p_from_ts TIMESTAMPTZ,
  p_to_ts TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  WITH period_txs AS (
    SELECT *
    FROM public.transactions
    WHERE status = 'completed'
      AND paid_at >= p_from_ts
      AND paid_at < p_to_ts
  ),
  period_refunds AS (
    SELECT
      rf.*,
      t.tx_code,
      t.mica_code,
      s.cancel_reason
    FROM public.refunds rf
    JOIN public.transactions t ON t.id = rf.transaction_id
    LEFT JOIN public.sessions s ON s.id = rf.session_id
    WHERE rf.refunded_at >= p_from_ts
      AND rf.refunded_at < p_to_ts
  ),
  tx_totals AS (
    SELECT
      COALESCE(SUM(amount_vnd), 0)::BIGINT AS total_collected_vnd,
      COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount_vnd ELSE 0 END), 0)::BIGINT AS cash_vnd,
      COALESCE(SUM(CASE WHEN payment_method = 'transfer' THEN amount_vnd ELSE 0 END), 0)::BIGINT AS transfer_vnd,
      COUNT(*) FILTER (WHERE payment_method = 'cash')::INTEGER AS cash_count,
      COUNT(*) FILTER (WHERE payment_method = 'transfer')::INTEGER AS transfer_count,
      COUNT(*)::INTEGER AS total_transactions,
      COUNT(*) FILTER (WHERE type = 'initial' AND package_code = '1h')::INTEGER AS initial_1h,
      COUNT(*) FILTER (WHERE type = 'initial' AND package_code = '2h')::INTEGER AS initial_2h,
      COUNT(*) FILTER (WHERE type = 'initial' AND package_code = '3h')::INTEGER AS initial_3h,
      COUNT(*) FILTER (WHERE type = 'extension' AND package_code = '1h')::INTEGER AS extension_1h,
      COUNT(*) FILTER (WHERE type = 'extension' AND package_code = '2h')::INTEGER AS extension_2h,
      COUNT(*) FILTER (WHERE type = 'extension' AND package_code = '3h')::INTEGER AS extension_3h,
      COALESCE(SUM(CASE WHEN package_code = '1h' THEN amount_vnd ELSE 0 END), 0)::BIGINT AS revenue_1h_vnd,
      COALESCE(SUM(CASE WHEN package_code = '2h' THEN amount_vnd ELSE 0 END), 0)::BIGINT AS revenue_2h_vnd,
      COALESCE(SUM(CASE WHEN package_code = '3h' THEN amount_vnd ELSE 0 END), 0)::BIGINT AS revenue_3h_vnd
    FROM period_txs
  ),
  rf_totals AS (
    SELECT
      COALESCE(SUM(amount_vnd), 0)::BIGINT AS total_refunded_vnd,
      COUNT(*)::INTEGER AS refund_count
    FROM period_refunds
  ),
  item_breakdown AS (
    SELECT
      COALESCE(jsonb_object_agg(item_type, revenue_vnd), '{}'::jsonb) AS by_type
    FROM (
      SELECT
        ti.item_type,
        COALESCE(SUM(ti.line_total_vnd), 0)::BIGINT AS revenue_vnd
      FROM public.transaction_items ti
      JOIN period_txs t ON t.id = ti.transaction_id
      GROUP BY ti.item_type
    ) agg
  ),
  daily_agg AS (
    SELECT
      date_key,
      COALESCE(SUM(collected_vnd), 0)::BIGINT AS collected_vnd,
      COALESCE(SUM(refunded_vnd), 0)::BIGINT AS refunded_vnd,
      (COALESCE(SUM(collected_vnd), 0) - COALESCE(SUM(refunded_vnd), 0))::BIGINT AS net_vnd,
      COALESCE(SUM(tx_count), 0)::INTEGER AS tx_count,
      COALESCE(SUM(refund_count), 0)::INTEGER AS refund_count
    FROM (
      SELECT
        (paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE AS date_key,
        amount_vnd::BIGINT AS collected_vnd,
        0::BIGINT AS refunded_vnd,
        1 AS tx_count,
        0 AS refund_count
      FROM period_txs
      UNION ALL
      SELECT
        (refunded_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE AS date_key,
        0::BIGINT AS collected_vnd,
        amount_vnd::BIGINT AS refunded_vnd,
        0 AS tx_count,
        1 AS refund_count
      FROM period_refunds
    ) combined
    GROUP BY date_key
    ORDER BY date_key ASC
  )
  SELECT jsonb_build_object(
    'from', p_from_ts,
    'to', p_to_ts,
    'total_collected_vnd', tt.total_collected_vnd,
    'total_refunded_vnd', rt.total_refunded_vnd,
    'net_revenue_vnd', tt.total_collected_vnd - rt.total_refunded_vnd,
    'cash_vnd', tt.cash_vnd,
    'transfer_vnd', tt.transfer_vnd,
    'cash_count', tt.cash_count,
    'transfer_count', tt.transfer_count,
    'total_transactions', tt.total_transactions,
    'refund_count', rt.refund_count,
    'package_stats', jsonb_build_object(
      'initial_1h', tt.initial_1h,
      'initial_2h', tt.initial_2h,
      'initial_3h', tt.initial_3h,
      'extension_1h', tt.extension_1h,
      'extension_2h', tt.extension_2h,
      'extension_3h', tt.extension_3h,
      'revenue_1h_vnd', tt.revenue_1h_vnd,
      'revenue_2h_vnd', tt.revenue_2h_vnd,
      'revenue_3h_vnd', tt.revenue_3h_vnd
    ),
    'revenue_by_item_type', ib.by_type,
    'daily_series', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'date_key', to_char(d.date_key, 'YYYY-MM-DD'),
        'label', to_char(d.date_key, 'DD/MM'),
        'collected_vnd', d.collected_vnd,
        'refunded_vnd', d.refunded_vnd,
        'net_vnd', d.net_vnd,
        'tx_count', d.tx_count,
        'refund_count', d.refund_count
      ) ORDER BY d.date_key ASC)
      FROM daily_agg d
    ), '[]'::jsonb),
    'transactions', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(t) || jsonb_build_object(
          'receipt', to_jsonb(r),
          'refunded_vnd', COALESCE((
            SELECT SUM(rf.amount_vnd) FROM public.refunds rf WHERE rf.transaction_id = t.id
          ), 0)
        )
        ORDER BY t.paid_at DESC
      )
      FROM period_txs t
      LEFT JOIN public.receipts r ON r.transaction_id = t.id
    ), '[]'::jsonb),
    'refunds', COALESCE((
      SELECT jsonb_agg(to_jsonb(pr) ORDER BY pr.refunded_at DESC)
      FROM period_refunds pr
    ), '[]'::jsonb)
  )
  FROM tx_totals tt
  CROSS JOIN rf_totals rt
  CROSS JOIN item_breakdown ib;
$$;


-- =============================================================================
-- Cà Phê Học Bài — Migration 0003: Row Level Security (RLS), Permissions,
-- Realtime & pg_cron Auto-Checkout (mỗi 1 phút)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Bật RLS trên TẤT CẢ các bảng (bảo mật mặc định từ chối truy cập trực tiếp)
-- -----------------------------------------------------------------------------
ALTER TABLE public.shop_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.micas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_code_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 2. Phân quyền bảng & hàm RPC
--
-- Nguyên tắc bảo mật:
--   - `anon` (khách công khai / trình duyệt chưa qua server):
--       * KHÔNG được đọc/ghi trực tiếp bảng sessions, transactions, refunds, receipts, audit_logs.
--       * CHỈ được gọi `get_receipt_by_token(token)` (trả đúng 1 phiếu theo token 128-bit)
--         và `get_server_time()`.
--   - `service_role` (Next.js Server Actions / API Routes trên Vercel sau khi xác thực mã quầy):
--       * Toàn quyền gọi mọi RPC nghiệp vụ & đọc view `dashboard_micas`.
--   - `authenticated` (nếu sau này bật Supabase Auth cho từng tài khoản nhân viên):
--       * Đọc được dữ liệu vận hành, gọi RPC; KHÔNG được INSERT/UPDATE/DELETE trực tiếp bảng tiền.
-- -----------------------------------------------------------------------------

-- Policy đọc cho `authenticated` (nếu dùng Supabase Auth về sau)
DROP POLICY IF EXISTS "authenticated_read_shop_settings" ON public.shop_settings;
CREATE POLICY "authenticated_read_shop_settings" ON public.shop_settings
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_micas" ON public.micas;
CREATE POLICY "authenticated_read_micas" ON public.micas
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_packages" ON public.packages;
CREATE POLICY "authenticated_read_packages" ON public.packages
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_sessions" ON public.sessions;
CREATE POLICY "authenticated_read_sessions" ON public.sessions
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_transactions" ON public.transactions;
CREATE POLICY "authenticated_read_transactions" ON public.transactions
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_transaction_items" ON public.transaction_items;
CREATE POLICY "authenticated_read_transaction_items" ON public.transaction_items
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_refunds" ON public.refunds;
CREATE POLICY "authenticated_read_refunds" ON public.refunds
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_receipts" ON public.receipts;
CREATE POLICY "authenticated_read_receipts" ON public.receipts
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated_read_audit_logs" ON public.audit_logs;
CREATE POLICY "authenticated_read_audit_logs" ON public.audit_logs
  FOR SELECT TO authenticated USING (true);

-- Khóa quyền gọi trực tiếp các hàm RPC nhạy cảm khỏi `PUBLIC` và `anon`
REVOKE ALL ON FUNCTION public.next_business_code(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.run_auto_maintenance_tick() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkout_session(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_session(UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_session_detail(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revenue_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;

-- Cấp quyền cho `service_role` & `authenticated`
GRANT EXECUTE ON FUNCTION public.run_auto_maintenance_tick() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkout_session(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_session(UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_session_detail(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revenue_report(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

-- Riêng 2 hàm công khai an toàn: lấy 1 phiếu theo token 128-bit và lấy giờ server
GRANT EXECUTE ON FUNCTION public.get_receipt_by_token(TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_server_time() TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Bật Supabase Realtime cho bảng `sessions`
-- (Dashboard nhiều thiết bị tự đồng bộ ngay khi có mở phiên / gia hạn / checkout / cron)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'sessions'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.sessions;
    END IF;
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Lên lịch `pg_cron` chạy tự động mỗi 1 phút (không cần mở trình duyệt)
-- Lưu ý: Trên Supabase Dashboard vào Database -> Extensions -> bật `pg_cron` trước,
-- hoặc chạy lại block này sau khi bật `pg_cron`.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'caphehocbai_auto_maintenance_every_minute';

    PERFORM cron.schedule(
      'caphehocbai_auto_maintenance_every_minute',
      '* * * * *',
      $cron$SELECT public.run_auto_maintenance_tick();$cron$
    );
  END IF;
END;
$$;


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

-- =============================================================================
-- Cà Phê Học Bài (CoffeeTime) — Migration 0006: Optional customer_name on sessions
-- =============================================================================
-- Cho phép nhân viên nhập tên khách hàng (không bắt buộc) khi mở thẻ mica,
-- lưu trên phiên sử dụng và in kèm trên phiếu thanh toán QR + lịch sử.
-- =============================================================================

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS customer_name TEXT;

-- Cập nhật view dashboard_micas để trả về customer_name trong active_session
CREATE OR REPLACE VIEW public.dashboard_micas AS
SELECT
  m.id AS mica_id,
  m.code AS mica_code,
  CASE
    WHEN s.id IS NULL THEN NULL
    ELSE jsonb_build_object(
      'id', s.id,
      'session_code', s.session_code,
      'mica_id', s.mica_id,
      'mica_code', s.mica_code,
      'customer_name', s.customer_name,
      'started_at', s.started_at,
      'expires_at', s.expires_at,
      'checked_out_at', s.checked_out_at,
      'cancelled_at', s.cancelled_at,
      'status', s.status,
      'cancel_reason_code', s.cancel_reason_code,
      'cancel_reason', s.cancel_reason,
      'warned_at', s.warned_at,
      'created_by', s.created_by,
      'current_package_code', s.current_package_code,
      'extension_count', s.extension_count
    )
  END AS active_session,
  COALESCE(tx_agg.total_paid_vnd, 0)::INTEGER AS total_paid_vnd,
  latest_rc.receipt_json AS latest_receipt
FROM public.micas m
LEFT JOIN public.sessions s
  ON s.mica_id = m.id
  AND s.status = 'active'
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(t.amount_vnd), 0) AS total_paid_vnd
  FROM public.transactions t
  WHERE t.session_id = s.id
) tx_agg ON s.id IS NOT NULL
LEFT JOIN LATERAL (
  SELECT jsonb_build_object(
    'id', r.id,
    'receipt_code', r.receipt_code,
    'transaction_id', r.transaction_id,
    'access_token', r.access_token,
    'snapshot', r.snapshot,
    'created_at', r.created_at
  ) AS receipt_json
  FROM public.transactions t
  JOIN public.receipts r ON r.transaction_id = t.id
  WHERE t.session_id = s.id
  ORDER BY t.paid_at DESC
  LIMIT 1
) latest_rc ON s.id IS NOT NULL
WHERE m.active = true
ORDER BY m.id ASC;

-- Xóa overload 5 tham số cũ để PostgREST không bị nhầm chữ ký hàm
DROP FUNCTION IF EXISTS public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT);

CREATE OR REPLACE FUNCTION public.start_session(
  p_mica_id SMALLINT,
  p_package_code TEXT,
  p_payment_method TEXT,
  p_idempotency_key UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân',
  p_customer_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_existing_tx public.transactions%ROWTYPE;
  v_existing_session public.sessions%ROWTYPE;
  v_existing_receipt public.receipts%ROWTYPE;
  v_mica public.micas%ROWTYPE;
  v_pkg public.packages%ROWTYPE;
  v_shop public.shop_settings%ROWTYPE;
  v_active_session public.sessions%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_tx public.transactions%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_expires_at TIMESTAMPTZ;
  v_session_code TEXT;
  v_tx_code TEXT;
  v_receipt_code TEXT;
  v_access_token TEXT;
  v_snapshot JSONB;
  v_customer_name TEXT := NULLIF(left(trim(COALESCE(p_customer_name, '')), 100), '');
BEGIN
  IF p_payment_method NOT IN ('cash', 'transfer') THEN
    RAISE EXCEPTION 'Phương thức thanh toán không hợp lệ (%).', p_payment_method;
  END IF;

  -- Dọn các phiên đã hết giờ trước khi mở phiên mới
  PERFORM public.run_auto_maintenance_tick();

  -- Kiểm tra idempotency key (nếu trùng trả kết quả cũ, không tạo giao dịch thứ 2)
  SELECT * INTO v_existing_tx
  FROM public.transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_session FROM public.sessions WHERE id = v_existing_tx.session_id;
    SELECT * INTO v_existing_receipt FROM public.receipts WHERE transaction_id = v_existing_tx.id;
    RETURN jsonb_build_object(
      'session', to_jsonb(v_existing_session),
      'transaction', to_jsonb(v_existing_tx),
      'receipt', to_jsonb(v_existing_receipt),
      'deduplicated', true
    );
  END IF;

  -- Khóa dòng thẻ mica để ngăn 2 nhân viên mở cùng 1 thẻ cùng lúc
  SELECT * INTO v_mica
  FROM public.micas
  WHERE id = p_mica_id AND active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy thẻ mica được chọn (%).', p_mica_id;
  END IF;

  SELECT * INTO v_active_session
  FROM public.sessions
  WHERE mica_id = v_mica.id AND status = 'active'
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Mica % hiện đang có phiên hoạt động.', v_mica.code;
  END IF;

  SELECT * INTO v_pkg
  FROM public.packages
  WHERE code = p_package_code AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gói dịch vụ không hợp lệ hoặc đã ngưng áp dụng (%).', p_package_code;
  END IF;

  SELECT * INTO v_shop FROM public.shop_settings WHERE id = 1;

  v_expires_at := v_now + make_interval(mins => v_pkg.duration_minutes);
  v_session_code := public.next_business_code('PH', v_now);
  v_tx_code := public.next_business_code('GD', v_now);
  v_receipt_code := public.next_business_code('PXN', v_now);
  v_access_token := encode(gen_random_bytes(16), 'hex');

  INSERT INTO public.sessions (
    session_code, mica_id, mica_code, customer_name, started_at, expires_at,
    status, current_package_code, extension_count, created_by
  )
  VALUES (
    v_session_code, v_mica.id, v_mica.code, v_customer_name, v_now, v_expires_at,
    'active', v_pkg.code, 0, COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân')
  )
  RETURNING * INTO v_session;

  INSERT INTO public.transactions (
    tx_code, session_id, session_code, mica_code, type,
    package_code, package_name, amount_vnd, payment_method,
    paid_at, period_start, period_end, status, idempotency_key, created_by
  )
  VALUES (
    v_tx_code, v_session.id, v_session.session_code, v_mica.code, 'initial',
    v_pkg.code, v_pkg.name, v_pkg.price_vnd, p_payment_method,
    v_now, v_now, v_expires_at, 'completed', p_idempotency_key, v_session.created_by
  )
  RETURNING * INTO v_tx;

  INSERT INTO public.transaction_items (
    transaction_id, item_type, item_code, item_name, quantity, unit_price_vnd, sort_order
  )
  VALUES (
    v_tx.id, 'package', v_pkg.code, v_pkg.name, 1, v_pkg.price_vnd, 1
  );

  v_snapshot := jsonb_build_object(
    'receipt_code', v_receipt_code,
    'tx_code', v_tx.tx_code,
    'session_code', v_session.session_code,
    'mica_code', v_mica.code,
    'customer_name', v_session.customer_name,
    'transaction_type', 'initial',
    'package_code', v_pkg.code,
    'package_name', v_pkg.name,
    'amount_vnd', v_tx.amount_vnd,
    'payment_method', v_tx.payment_method,
    'paid_at', v_tx.paid_at,
    'session_started_at', v_session.started_at,
    'period_start', v_tx.period_start,
    'period_end', v_tx.period_end,
    'shop_name', COALESCE(v_shop.shop_name, 'Cà Phê Học Bài'),
    'shop_address', COALESCE(v_shop.shop_address, ''),
    'shop_hotline', COALESCE(v_shop.shop_hotline, ''),
    'items', jsonb_build_array(
      jsonb_build_object(
        'item_type', 'package',
        'item_code', v_pkg.code,
        'item_name', v_pkg.name,
        'quantity', 1,
        'unit_price_vnd', v_pkg.price_vnd,
        'line_total_vnd', v_pkg.price_vnd
      )
    )
  );

  INSERT INTO public.receipts (
    receipt_code, transaction_id, access_token, snapshot, created_at
  )
  VALUES (
    v_receipt_code, v_tx.id, v_access_token, v_snapshot, v_now
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
  VALUES (
    'start_session',
    v_session.id,
    'counter_staff',
    v_session.created_by,
    'Bắt đầu phiên ' || v_session.session_code || ' cho Mica ' || v_mica.code ||
      COALESCE(' — Khách: ' || v_customer_name, '') || ' (' || v_pkg.name || ')',
    v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transaction', to_jsonb(v_tx),
    'receipt', to_jsonb(v_receipt),
    'deduplicated', false
  );
END;
$$;

-- Cập nhật extend_session để phiếu gia hạn cũng đính kèm tên khách hàng
CREATE OR REPLACE FUNCTION public.extend_session(
  p_session_id UUID,
  p_package_code TEXT,
  p_payment_method TEXT,
  p_idempotency_key UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_existing_tx public.transactions%ROWTYPE;
  v_existing_session public.sessions%ROWTYPE;
  v_existing_receipt public.receipts%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_pkg public.packages%ROWTYPE;
  v_shop public.shop_settings%ROWTYPE;
  v_warn_mins SMALLINT := 15;
  v_period_start TIMESTAMPTZ;
  v_period_end TIMESTAMPTZ;
  v_tx public.transactions%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_tx_code TEXT;
  v_receipt_code TEXT;
  v_access_token TEXT;
  v_snapshot JSONB;
  v_actor TEXT := COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân');
BEGIN
  IF p_payment_method NOT IN ('cash', 'transfer') THEN
    RAISE EXCEPTION 'Phương thức thanh toán không hợp lệ (%).', p_payment_method;
  END IF;

  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_existing_tx
  FROM public.transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_session FROM public.sessions WHERE id = v_existing_tx.session_id;
    SELECT * INTO v_existing_receipt FROM public.receipts WHERE transaction_id = v_existing_tx.id;
    RETURN jsonb_build_object(
      'session', to_jsonb(v_existing_session),
      'transaction', to_jsonb(v_existing_tx),
      'receipt', to_jsonb(v_existing_receipt),
      'deduplicated', true
    );
  END IF;

  SELECT * INTO v_session
  FROM public.sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiên sử dụng.';
  END IF;

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Chỉ có thể gia hạn phiên đang hoạt động.';
  END IF;

  SELECT * INTO v_pkg
  FROM public.packages
  WHERE code = p_package_code AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gói dịch vụ không hợp lệ (%).', p_package_code;
  END IF;

  SELECT * INTO v_shop FROM public.shop_settings WHERE id = 1;
  v_warn_mins := COALESCE(v_shop.warning_threshold_minutes, 15);

  v_period_start := GREATEST(v_session.expires_at, v_now);
  v_period_end := v_period_start + make_interval(mins => v_pkg.duration_minutes);

  UPDATE public.sessions
  SET
    expires_at = v_period_end,
    current_package_code = v_pkg.code,
    extension_count = extension_count + 1,
    warned_at = CASE
      WHEN v_period_end > (v_now + make_interval(mins => v_warn_mins)) THEN NULL
      ELSE warned_at
    END
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  v_tx_code := public.next_business_code('GD', v_now);
  v_receipt_code := public.next_business_code('PXN', v_now);
  v_access_token := encode(gen_random_bytes(16), 'hex');

  INSERT INTO public.transactions (
    tx_code, session_id, session_code, mica_code, type,
    package_code, package_name, amount_vnd, payment_method,
    paid_at, period_start, period_end, status, idempotency_key, created_by
  )
  VALUES (
    v_tx_code, v_session.id, v_session.session_code, v_session.mica_code, 'extension',
    v_pkg.code, v_pkg.name, v_pkg.price_vnd, p_payment_method,
    v_now, v_period_start, v_period_end, 'completed', p_idempotency_key, v_actor
  )
  RETURNING * INTO v_tx;

  INSERT INTO public.transaction_items (
    transaction_id, item_type, item_code, item_name, quantity, unit_price_vnd, sort_order
  )
  VALUES (
    v_tx.id, 'package', v_pkg.code, v_pkg.name, 1, v_pkg.price_vnd, 1
  );

  v_snapshot := jsonb_build_object(
    'receipt_code', v_receipt_code,
    'tx_code', v_tx.tx_code,
    'session_code', v_session.session_code,
    'mica_code', v_session.mica_code,
    'customer_name', v_session.customer_name,
    'transaction_type', 'extension',
    'package_code', v_pkg.code,
    'package_name', v_pkg.name,
    'amount_vnd', v_tx.amount_vnd,
    'payment_method', v_tx.payment_method,
    'paid_at', v_tx.paid_at,
    'session_started_at', v_session.started_at,
    'period_start', v_tx.period_start,
    'period_end', v_tx.period_end,
    'shop_name', COALESCE(v_shop.shop_name, 'Cà Phê Học Bài'),
    'shop_address', COALESCE(v_shop.shop_address, ''),
    'shop_hotline', COALESCE(v_shop.shop_hotline, ''),
    'items', jsonb_build_array(
      jsonb_build_object(
        'item_type', 'package',
        'item_code', v_pkg.code,
        'item_name', v_pkg.name,
        'quantity', 1,
        'unit_price_vnd', v_pkg.price_vnd,
        'line_total_vnd', v_pkg.price_vnd
      )
    )
  );

  INSERT INTO public.receipts (
    receipt_code, transaction_id, access_token, snapshot, created_at
  )
  VALUES (
    v_receipt_code, v_tx.id, v_access_token, v_snapshot, v_now
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
  VALUES (
    'extend_session',
    v_session.id,
    'counter_staff',
    v_actor,
    'Gia hạn ' || v_pkg.name || ' cho Mica ' || v_session.mica_code || ' (' || v_session.session_code || ')',
    v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transaction', to_jsonb(v_tx),
    'receipt', to_jsonb(v_receipt),
    'deduplicated', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT, TEXT) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT) TO authenticated, service_role;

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


-- =============================================================================
-- Cà Phê Học Bài (CoffeeTime) — Migration 202612160001
-- Quản lý chi phí & danh mục chi phí, kiểm kê bắt buộc, phân quyền nhân viên kho
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  is_default BOOLEAN NOT NULL DEFAULT false,
  active BOOLEAN NOT NULL DEFAULT true,
  sort_order SMALLINT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.expense_categories (name, is_default, active, sort_order)
VALUES
  ('Thuê nhà', true, true, 1),
  ('Điện', true, true, 2),
  ('Nước', true, true, 3),
  ('Internet', true, true, 4),
  ('Hao hụt', true, true, 5),
  ('Sửa chữa', true, true, 6),
  ('Vật tư tiêu hao', true, true, 7),
  ('Marketing', true, true, 8),
  ('Chi phí khác', true, true, 99)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES public.expense_categories(id) ON DELETE SET NULL,
  category_name TEXT NOT NULL,
  amount_vnd BIGINT NOT NULL CHECK (amount_vnd > 0),
  expense_date DATE NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES public.employee_accounts(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL DEFAULT 'Chủ quán',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_expenses_date ON public.expenses (expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON public.expenses (category_id);

ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.expense_categories FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.expenses FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.expense_categories TO service_role;
GRANT ALL ON TABLE public.expenses TO service_role;

ALTER TABLE public.stocktake_vouchers
  ADD COLUMN IF NOT EXISTS staff_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS shift_label TEXT NOT NULL DEFAULT '';

ALTER TABLE public.employee_accounts
  ADD COLUMN IF NOT EXISTS warehouse_role TEXT NOT NULL DEFAULT 'in_out'
  CHECK (warehouse_role IN ('in_out', 'stocktake'));

CREATE OR REPLACE FUNCTION public.enforce_warehouse_role_permission()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor public.employee_accounts%ROWTYPE;
BEGIN
  IF NEW.created_by_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = NEW.created_by_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện thao tác kho không tồn tại.';
  END IF;

  IF v_actor.role = 'owner' THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME IN ('stock_in_vouchers', 'stock_out_vouchers') THEN
    IF v_actor.warehouse_role <> 'in_out' THEN
      RAISE EXCEPTION 'Tài khoản nhân viên kiểm kê không có quyền tạo phiếu nhập hoặc xuất kho.';
    END IF;
  ELSIF TG_TABLE_NAME = 'stocktake_vouchers' THEN
    IF v_actor.warehouse_role <> 'stocktake' THEN
      RAISE EXCEPTION 'Tài khoản nhân viên nhập/xuất không có quyền tạo phiếu kiểm kê.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_stock_in_role ON public.stock_in_vouchers;
CREATE TRIGGER trg_enforce_stock_in_role
  BEFORE INSERT ON public.stock_in_vouchers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_warehouse_role_permission();

DROP TRIGGER IF EXISTS trg_enforce_stock_out_role ON public.stock_out_vouchers;
CREATE TRIGGER trg_enforce_stock_out_role
  BEFORE INSERT ON public.stock_out_vouchers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_warehouse_role_permission();

DROP TRIGGER IF EXISTS trg_enforce_stocktake_role ON public.stocktake_vouchers;
CREATE TRIGGER trg_enforce_stocktake_role
  BEFORE INSERT ON public.stocktake_vouchers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_warehouse_role_permission();
-- =============================================================================
-- Cà Phê Học Bài (CoffeeTime) — Migration 202612230001
-- Hỗ trợ chọn Số lượng suất (p_quantity >= 1) khi Mở thẻ và Gia hạn
-- (VD: khách đi cặp mở 1 thẻ nhưng mua 2 suất buffet -> tiền = đơn giá × 2,
--  thời gian sử dụng vẫn tính theo gói dịch vụ).
--
-- AN TOÀN 100% CHO PRODUCTION: chỉ cập nhật 2 hàm RPC, KHÔNG xóa dữ liệu cũ.
-- =============================================================================

DROP FUNCTION IF EXISTS public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.start_session(
  p_mica_id SMALLINT,
  p_package_code TEXT,
  p_payment_method TEXT,
  p_idempotency_key UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân',
  p_customer_name TEXT DEFAULT NULL,
  p_quantity INTEGER DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_existing_tx public.transactions%ROWTYPE;
  v_existing_session public.sessions%ROWTYPE;
  v_existing_receipt public.receipts%ROWTYPE;
  v_mica public.micas%ROWTYPE;
  v_pkg public.packages%ROWTYPE;
  v_shop public.shop_settings%ROWTYPE;
  v_active_session public.sessions%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_tx public.transactions%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_expires_at TIMESTAMPTZ;
  v_session_code TEXT;
  v_tx_code TEXT;
  v_receipt_code TEXT;
  v_access_token TEXT;
  v_snapshot JSONB;
  v_customer_name TEXT := NULLIF(left(trim(COALESCE(p_customer_name, '')), 100), '');
  v_qty INTEGER := COALESCE(p_quantity, 1);
  v_total_vnd INTEGER;
  v_pkg_display TEXT;
BEGIN
  IF p_payment_method NOT IN ('cash', 'transfer') THEN
    RAISE EXCEPTION 'Phương thức thanh toán không hợp lệ (%).', p_payment_method;
  END IF;

  IF v_qty < 1 OR v_qty > 20 THEN
    RAISE EXCEPTION 'Số lượng suất phải từ 1 đến 20.';
  END IF;

  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_existing_tx
  FROM public.transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_session FROM public.sessions WHERE id = v_existing_tx.session_id;
    SELECT * INTO v_existing_receipt FROM public.receipts WHERE transaction_id = v_existing_tx.id;
    RETURN jsonb_build_object(
      'session', to_jsonb(v_existing_session),
      'transaction', to_jsonb(v_existing_tx),
      'receipt', to_jsonb(v_existing_receipt),
      'deduplicated', true
    );
  END IF;

  SELECT * INTO v_mica
  FROM public.micas
  WHERE id = p_mica_id AND active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy thẻ mica được chọn (%).', p_mica_id;
  END IF;

  SELECT * INTO v_active_session
  FROM public.sessions
  WHERE mica_id = v_mica.id AND status = 'active'
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Thẻ % hiện đang có lượt hoạt động.', v_mica.code;
  END IF;

  SELECT * INTO v_pkg
  FROM public.packages
  WHERE code = p_package_code AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gói dịch vụ không hợp lệ hoặc đã ngưng áp dụng (%).', p_package_code;
  END IF;

  SELECT * INTO v_shop FROM public.shop_settings WHERE id = 1;

  v_total_vnd := v_pkg.price_vnd * v_qty;
  v_pkg_display := CASE WHEN v_qty > 1 THEN v_pkg.name || ' × ' || v_qty ELSE v_pkg.name END;
  v_expires_at := v_now + make_interval(mins => v_pkg.duration_minutes);
  v_session_code := public.next_business_code('PH', v_now);
  v_tx_code := public.next_business_code('GD', v_now);
  v_receipt_code := public.next_business_code('PXN', v_now);
  v_access_token := encode(gen_random_bytes(16), 'hex');

  INSERT INTO public.sessions (
    session_code, mica_id, mica_code, customer_name, started_at, expires_at,
    status, current_package_code, extension_count, created_by
  )
  VALUES (
    v_session_code, v_mica.id, v_mica.code, v_customer_name, v_now, v_expires_at,
    'active', v_pkg.code, 0, COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân')
  )
  RETURNING * INTO v_session;

  INSERT INTO public.transactions (
    tx_code, session_id, session_code, mica_code, type,
    package_code, package_name, amount_vnd, payment_method,
    paid_at, period_start, period_end, status, idempotency_key, created_by
  )
  VALUES (
    v_tx_code, v_session.id, v_session.session_code, v_mica.code, 'initial',
    v_pkg.code, v_pkg_display, v_total_vnd, p_payment_method,
    v_now, v_now, v_expires_at, 'completed', p_idempotency_key, v_session.created_by
  )
  RETURNING * INTO v_tx;

  INSERT INTO public.transaction_items (
    transaction_id, item_type, item_code, item_name, quantity, unit_price_vnd, sort_order
  )
  VALUES (
    v_tx.id, 'package', v_pkg.code, v_pkg.name, v_qty, v_pkg.price_vnd, 1
  );

  v_snapshot := jsonb_build_object(
    'receipt_code', v_receipt_code,
    'tx_code', v_tx.tx_code,
    'session_code', v_session.session_code,
    'mica_code', v_mica.code,
    'customer_name', v_session.customer_name,
    'transaction_type', 'initial',
    'package_code', v_pkg.code,
    'package_name', v_pkg_display,
    'amount_vnd', v_tx.amount_vnd,
    'payment_method', v_tx.payment_method,
    'paid_at', v_tx.paid_at,
    'session_started_at', v_session.started_at,
    'period_start', v_tx.period_start,
    'period_end', v_tx.period_end,
    'shop_name', COALESCE(v_shop.shop_name, 'Cà Phê Học Bài'),
    'shop_address', COALESCE(v_shop.shop_address, ''),
    'shop_hotline', COALESCE(v_shop.shop_hotline, ''),
    'items', jsonb_build_array(
      jsonb_build_object(
        'item_type', 'package',
        'item_code', v_pkg.code,
        'item_name', v_pkg.name,
        'quantity', v_qty,
        'unit_price_vnd', v_pkg.price_vnd,
        'line_total_vnd', v_total_vnd
      )
    )
  );

  INSERT INTO public.receipts (
    receipt_code, transaction_id, access_token, snapshot, created_at
  )
  VALUES (
    v_receipt_code, v_tx.id, v_access_token, v_snapshot, v_now
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, mica_code, summary, actor, created_at
  )
  VALUES (
    'session_started', 'session', v_session.id, v_mica.code,
    'Mở Thẻ ' || v_mica.code ||
      COALESCE(' — Khách: ' || v_customer_name, '') ||
      ' (' || v_pkg_display || ')',
    v_session.created_by, v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transaction', to_jsonb(v_tx),
    'receipt', to_jsonb(v_receipt),
    'deduplicated', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_session(SMALLINT, TEXT, TEXT, UUID, TEXT, TEXT, INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- Cập nhật extend_session hỗ trợ p_quantity (mặc định 1)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.extend_session(UUID, TEXT, TEXT, UUID, TEXT);
DROP FUNCTION IF EXISTS public.extend_session(UUID, TEXT, TEXT, UUID, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.extend_session(
  p_session_id UUID,
  p_package_code TEXT,
  p_payment_method TEXT,
  p_idempotency_key UUID,
  p_actor_label TEXT DEFAULT 'Quầy thu ngân',
  p_quantity INTEGER DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_existing_tx public.transactions%ROWTYPE;
  v_existing_session public.sessions%ROWTYPE;
  v_existing_receipt public.receipts%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_pkg public.packages%ROWTYPE;
  v_shop public.shop_settings%ROWTYPE;
  v_warn_mins SMALLINT := 15;
  v_period_start TIMESTAMPTZ;
  v_period_end TIMESTAMPTZ;
  v_tx public.transactions%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_tx_code TEXT;
  v_receipt_code TEXT;
  v_access_token TEXT;
  v_snapshot JSONB;
  v_actor TEXT := COALESCE(NULLIF(trim(p_actor_label), ''), 'Quầy thu ngân');
  v_qty INTEGER := COALESCE(p_quantity, 1);
  v_total_vnd INTEGER;
  v_pkg_display TEXT;
BEGIN
  IF p_payment_method NOT IN ('cash', 'transfer') THEN
    RAISE EXCEPTION 'Phương thức thanh toán không hợp lệ (%).', p_payment_method;
  END IF;

  IF v_qty < 1 OR v_qty > 20 THEN
    RAISE EXCEPTION 'Số lượng suất phải từ 1 đến 20.';
  END IF;

  PERFORM public.run_auto_maintenance_tick();

  SELECT * INTO v_existing_tx
  FROM public.transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_session FROM public.sessions WHERE id = v_existing_tx.session_id;
    SELECT * INTO v_existing_receipt FROM public.receipts WHERE transaction_id = v_existing_tx.id;
    RETURN jsonb_build_object(
      'session', to_jsonb(v_existing_session),
      'transaction', to_jsonb(v_existing_tx),
      'receipt', to_jsonb(v_existing_receipt),
      'deduplicated', true
    );
  END IF;

  SELECT * INTO v_session
  FROM public.sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiên sử dụng.';
  END IF;

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Chỉ có thể gia hạn phiên đang hoạt động.';
  END IF;

  SELECT * INTO v_pkg
  FROM public.packages
  WHERE code = p_package_code AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gói dịch vụ không hợp lệ (%).', p_package_code;
  END IF;

  SELECT * INTO v_shop FROM public.shop_settings WHERE id = 1;
  v_warn_mins := COALESCE(v_shop.warning_threshold_minutes, 15);

  v_total_vnd := v_pkg.price_vnd * v_qty;
  v_pkg_display := CASE WHEN v_qty > 1 THEN v_pkg.name || ' × ' || v_qty ELSE v_pkg.name END;
  v_period_start := GREATEST(v_session.expires_at, v_now);
  v_period_end := v_period_start + make_interval(mins => v_pkg.duration_minutes);

  UPDATE public.sessions
  SET
    expires_at = v_period_end,
    current_package_code = v_pkg.code,
    extension_count = extension_count + 1,
    warned_at = CASE
      WHEN v_period_end > (v_now + make_interval(mins => v_warn_mins)) THEN NULL
      ELSE warned_at
    END
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  v_tx_code := public.next_business_code('GD', v_now);
  v_receipt_code := public.next_business_code('PXN', v_now);
  v_access_token := encode(gen_random_bytes(16), 'hex');

  INSERT INTO public.transactions (
    tx_code, session_id, session_code, mica_code, type,
    package_code, package_name, amount_vnd, payment_method,
    paid_at, period_start, period_end, status, idempotency_key, created_by
  )
  VALUES (
    v_tx_code, v_session.id, v_session.session_code, v_session.mica_code, 'extension',
    v_pkg.code, v_pkg_display, v_total_vnd, p_payment_method,
    v_now, v_period_start, v_period_end, 'completed', p_idempotency_key, v_actor
  )
  RETURNING * INTO v_tx;

  INSERT INTO public.transaction_items (
    transaction_id, item_type, item_code, item_name, quantity, unit_price_vnd, sort_order
  )
  VALUES (
    v_tx.id, 'package', v_pkg.code, v_pkg.name, v_qty, v_pkg.price_vnd, 1
  );

  v_snapshot := jsonb_build_object(
    'receipt_code', v_receipt_code,
    'tx_code', v_tx.tx_code,
    'session_code', v_session.session_code,
    'mica_code', v_session.mica_code,
    'customer_name', v_session.customer_name,
    'transaction_type', 'extension',
    'package_code', v_pkg.code,
    'package_name', v_pkg_display,
    'amount_vnd', v_tx.amount_vnd,
    'payment_method', v_tx.payment_method,
    'paid_at', v_tx.paid_at,
    'session_started_at', v_session.started_at,
    'period_start', v_tx.period_start,
    'period_end', v_tx.period_end,
    'shop_name', COALESCE(v_shop.shop_name, 'Cà Phê Học Bài'),
    'shop_address', COALESCE(v_shop.shop_address, ''),
    'shop_hotline', COALESCE(v_shop.shop_hotline, ''),
    'items', jsonb_build_array(
      jsonb_build_object(
        'item_type', 'package',
        'item_code', v_pkg.code,
        'item_name', v_pkg.name,
        'quantity', v_qty,
        'unit_price_vnd', v_pkg.price_vnd,
        'line_total_vnd', v_total_vnd
      )
    )
  );

  INSERT INTO public.receipts (
    receipt_code, transaction_id, access_token, snapshot, created_at
  )
  VALUES (
    v_receipt_code, v_tx.id, v_access_token, v_snapshot, v_now
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, mica_code, summary, actor, created_at
  )
  VALUES (
    'session_extended', 'session', v_session.id, v_session.mica_code,
    'Gia hạn Thẻ ' || v_session.mica_code || ' (' || v_pkg_display || ')',
    v_actor, v_now
  );

  RETURN jsonb_build_object(
    'session', to_jsonb(v_session),
    'transaction', to_jsonb(v_tx),
    'receipt', to_jsonb(v_receipt),
    'deduplicated', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_session(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) TO service_role;
-- =============================================================================
-- Cà Phê Học Bài (CoffeeTime) — Migration 202612260001
-- 1. Chấm công bằng chụp ảnh trực tiếp tại quầy (không cần quét QR)
-- 2. Cho phép Chủ quán sửa giờ bất kỳ ca nào (khi bảng lương chưa chốt)
--    và cộng/trừ tổng giờ làm trên bảng lương tháng (đồng bộ sang Lợi nhuận).
--
-- AN TOÀN 100% CHO PRODUCTION: chỉ thêm cột mới & cập nhật hàm RPC,
-- KHÔNG xóa hay làm ảnh hưởng dữ liệu chấm công / lương cũ.
-- =============================================================================

-- 1. Thêm cột ảnh chụp vào/ra ca trên bảng attendance_records
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS check_in_photo_url TEXT,
  ADD COLUMN IF NOT EXISTS check_out_photo_url TEXT;

-- 2. Thêm cột điều chỉnh tổng giờ trên bảng payroll_records
ALTER TABLE public.payroll_records
  ADD COLUMN IF NOT EXISTS adjustment_minutes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS adjustment_note TEXT;

-- 3. Cập nhật RPC attendance_check_in: hỗ trợ chấm công bằng ảnh trực tiếp (không bắt buộc QR)
DROP FUNCTION IF EXISTS public.attendance_check_in(UUID, TEXT);
DROP FUNCTION IF EXISTS public.attendance_check_in(UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.attendance_check_in(
  p_employee_id UUID,
  p_qr_token TEXT DEFAULT NULL,
  p_photo_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_work_date DATE := (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE;
  v_emp public.employee_accounts%ROWTYPE;
  v_open public.attendance_records%ROWTYPE;
  v_rec public.attendance_records%ROWTYPE;
BEGIN
  SELECT * INTO v_emp FROM public.employee_accounts WHERE id = p_employee_id;
  IF NOT FOUND OR v_emp.account_status <> 'active' THEN
    RAISE EXCEPTION 'Tài khoản không hợp lệ hoặc đã bị khóa.';
  END IF;

  -- Kiểm tra chưa có ca nào đang mở
  SELECT * INTO v_open
  FROM public.attendance_records
  WHERE employee_id = p_employee_id AND status = 'working'
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Bạn đang có một ca làm chưa chấm công ra ca.';
  END IF;

  INSERT INTO public.attendance_records (
    employee_id, employee_code, employee_name, work_date,
    check_in_at, status, qr_token_used, check_in_photo_url, created_at
  )
  VALUES (
    v_emp.id, v_emp.employee_code, v_emp.full_name, v_work_date,
    v_now, 'working', COALESCE(NULLIF(trim(p_qr_token), ''), 'PHOTO_CHECKIN'), p_photo_url, v_now
  )
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;

REVOKE ALL ON FUNCTION public.attendance_check_in(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_check_in(UUID, TEXT, TEXT) TO service_role;

-- 4. Cập nhật RPC attendance_check_out: hỗ trợ chấm công ra ca bằng ảnh trực tiếp
DROP FUNCTION IF EXISTS public.attendance_check_out(UUID, TEXT);
DROP FUNCTION IF EXISTS public.attendance_check_out(UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.attendance_check_out(
  p_employee_id UUID,
  p_qr_token TEXT DEFAULT NULL,
  p_photo_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_emp public.employee_accounts%ROWTYPE;
  v_open public.attendance_records%ROWTYPE;
  v_minutes INTEGER;
  v_rec public.attendance_records%ROWTYPE;
BEGIN
  SELECT * INTO v_emp FROM public.employee_accounts WHERE id = p_employee_id;
  IF NOT FOUND OR v_emp.account_status <> 'active' THEN
    RAISE EXCEPTION 'Tài khoản không hợp lệ hoặc đã bị khóa.';
  END IF;

  SELECT * INTO v_open
  FROM public.attendance_records
  WHERE employee_id = p_employee_id AND status = 'working'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hiện không có ca làm nào đang mở để chấm công ra ca.';
  END IF;

  v_minutes := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_now - v_open.check_in_at)) / 60.0)::INTEGER);

  UPDATE public.attendance_records
  SET
    check_out_at = v_now,
    actual_work_minutes = v_minutes,
    status = 'completed',
    check_out_photo_url = COALESCE(p_photo_url, check_out_photo_url)
  WHERE id = v_open.id
  RETURNING * INTO v_rec;

  RETURN to_jsonb(v_rec);
END;
$$;

REVOKE ALL ON FUNCTION public.attendance_check_out(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_check_out(UUID, TEXT, TEXT) TO service_role;
-- =============================================================================
-- Cà Phê Học Bài (The Cúc Cu) — Migration 202612290001
-- Tắt tự động đóng thẻ khi hết giờ để thẻ giữ nguyên trạng thái hoạt động,
-- tiếp tục đếm giờ và chuyển màu đỏ "Quá giờ" cho đến khi nhân viên/chủ quán
-- bấm "Kết thúc" thủ công (hoặc bấm "Gia hạn").
--
-- AN TOÀN 100% CHO PRODUCTION: chỉ cập nhật 1 hàm RPC, KHÔNG thay đổi bảng hay dữ liệu.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.run_auto_maintenance_tick()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_warn_mins SMALLINT := 15;
  v_warned_micas TEXT[] := ARRAY[]::TEXT[];
BEGIN
  SELECT COALESCE(warning_threshold_minutes, 15)
  INTO v_warn_mins
  FROM public.shop_settings
  WHERE id = 1;

  -- KHÔNG tự động checkout khi hết giờ nữa:
  -- Thẻ quá giờ sẽ giữ status = 'active' và hiện màu đỏ "Quá giờ" trên màn hình
  -- cho đến khi nhân viên/chủ quán thu thẻ vật lý và bấm Kết thúc thủ công.

  -- Chỉ đánh dấu cảnh báo sắp hết giờ (còn <= 15 phút và chưa quá hạn)
  WITH warned_rows AS (
    UPDATE public.sessions
    SET warned_at = v_now
    WHERE status = 'active'
      AND warned_at IS NULL
      AND expires_at > v_now
      AND expires_at <= (v_now + make_interval(mins => v_warn_mins))
    RETURNING mica_code
  )
  SELECT COALESCE(array_agg(mica_code ORDER BY mica_code), ARRAY[]::TEXT[])
  INTO v_warned_micas
  FROM warned_rows;

  RETURN jsonb_build_object(
    'server_time', v_now,
    'auto_checked_out_micas', to_jsonb(ARRAY[]::TEXT[]),
    'newly_warned_micas', to_jsonb(v_warned_micas)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.run_auto_maintenance_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_auto_maintenance_tick() TO service_role;

-- =============================================================================
-- The Cúc Cu — Migration 202612300001
-- Tính năng: Tách kho trong và Quầy line tự phục vụ (Phương án 1)
-- - Thêm cột line_stock vào public.ingredients (default 0, không ảnh hưởng dữ liệu cũ)
-- - Bảng line_refills: lưu lịch sử châm hàng từ kho trong ra quầy line
-- - Bảng line_daily_counts: lưu lịch sử chốt cuối ngày và số gói đã sử dụng
-- - RPC refill_line_from_warehouse: tự tạo phiếu xuất kho + trừ kho trong + cộng quầy line
-- - RPC submit_line_daily_count: web tự tính đã dùng = tồn đầu + châm thêm - còn lại
-- =============================================================================

ALTER TABLE public.ingredients
  ADD COLUMN IF NOT EXISTS line_stock NUMERIC(14, 3) NOT NULL DEFAULT 0
  CHECK (line_stock >= 0);

ALTER TABLE public.ingredients
  ADD COLUMN IF NOT EXISTS is_line_item BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.line_refills (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refill_date          DATE NOT NULL,
  ingredient_id        UUID NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  ingredient_name      TEXT NOT NULL,
  category             TEXT NOT NULL,
  unit                 TEXT NOT NULL,
  quantity             NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
  stock_out_voucher_id UUID REFERENCES public.stock_out_vouchers(id) ON DELETE SET NULL,
  stock_out_code       TEXT,
  idempotency_key      UUID,
  actor_id             UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  actor_name           TEXT NOT NULL,
  note                 TEXT,
  occurred_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_line_refills_date
  ON public.line_refills (refill_date DESC, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_line_refills_ing_date
  ON public.line_refills (ingredient_id, refill_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_line_refills_idemp_ing
  ON public.line_refills (idempotency_key, ingredient_id)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.line_daily_counts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  count_date       DATE NOT NULL,
  ingredient_id    UUID NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  ingredient_name  TEXT NOT NULL,
  category         TEXT NOT NULL,
  unit             TEXT NOT NULL,
  opening_stock    NUMERIC(14, 3) NOT NULL CHECK (opening_stock >= 0),
  refilled_qty     NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (refilled_qty >= 0),
  closing_stock    NUMERIC(14, 3) NOT NULL CHECK (closing_stock >= 0),
  consumed_qty     NUMERIC(14, 3) NOT NULL CHECK (consumed_qty >= 0),
  counted_by_id    UUID NOT NULL REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  counted_by_name  TEXT NOT NULL,
  note             TEXT,
  counted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (count_date, ingredient_id)
);

CREATE INDEX IF NOT EXISTS idx_line_daily_counts_date
  ON public.line_daily_counts (count_date DESC, ingredient_name ASC);

ALTER TABLE public.line_refills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.line_daily_counts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.line_refills FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.line_daily_counts FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- RPC 1: refill_line_from_warehouse
-- Tạo phiếu xuất kho chuẩn (lý do: "Xuất ra quầy line"), trừ current_stock,
-- cộng line_stock và lưu vào line_refills trong 1 transaction nguyên tử.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refill_line_from_warehouse(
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
  v_today DATE := (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE;
  v_actor public.employee_accounts%ROWTYPE;
  v_voucher_json JSONB;
  v_voucher_id UUID;
  v_voucher_code TEXT;
  v_existing_count INTEGER;
  v_rec RECORD;
  v_ing public.ingredients%ROWTYPE;
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
  v_refills_json JSONB;
BEGIN
  -- Kiểm tra idempotency trước
  IF p_idempotency_key IS NOT NULL THEN
    SELECT COUNT(*) INTO v_existing_count
    FROM public.line_refills
    WHERE idempotency_key = p_idempotency_key;

    IF v_existing_count > 0 THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.ingredient_name ASC), '[]'::jsonb)
      INTO v_refills_json
      FROM public.line_refills r
      WHERE r.idempotency_key = p_idempotency_key;

      RETURN jsonb_build_object(
        'replayed', true,
        'refills', v_refills_json
      );
    END IF;
  END IF;

  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện không hợp lệ hoặc đã bị khóa.';
  END IF;

  IF v_actor.role <> 'owner' AND COALESCE(v_actor.warehouse_role, 'in_out') <> 'in_out' THEN
    RAISE EXCEPTION 'Bạn không có quyền xuất hàng ra quầy line (chỉ Chủ quán hoặc NV nhập/xuất).';
  END IF;

  -- Tạo phiếu xuất kho chuẩn (tự kiểm tra tồn kho, khóa dòng, chống âm, ghi stock_movements)
  v_voucher_json := public.create_stock_out_voucher(
    p_actor_id := p_actor_id,
    p_items := p_items,
    p_reason := 'Xuất ra quầy line',
    p_note := v_clean_note,
    p_idempotency_key := p_idempotency_key
  );

  v_voucher_id := (v_voucher_json->>'id')::UUID;
  v_voucher_code := v_voucher_json->>'voucher_code';

  -- Cộng tồn trên quầy line & ghi nhận lịch sử châm quầy
  FOR v_rec IN
    SELECT
      (elem->>'ingredient_id')::UUID AS ing_id,
      SUM(round((elem->>'quantity')::NUMERIC, 3)) AS total_qty
    FROM jsonb_array_elements(p_items) elem
    GROUP BY (elem->>'ingredient_id')::UUID
    ORDER BY (elem->>'ingredient_id')::UUID
  LOOP
    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = v_rec.ing_id
    FOR UPDATE;

    UPDATE public.ingredients
    SET
      line_stock = round(line_stock + v_rec.total_qty, 3),
      updated_at = v_now
    WHERE id = v_ing.id;

    INSERT INTO public.line_refills (
      refill_date, ingredient_id, ingredient_name, category, unit,
      quantity, stock_out_voucher_id, stock_out_code, idempotency_key,
      actor_id, actor_name, note, occurred_at
    )
    VALUES (
      v_today, v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
      v_rec.total_qty, v_voucher_id, v_voucher_code, p_idempotency_key,
      v_actor.id, v_actor.full_name, v_clean_note, v_now
    );
  END LOOP;

  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.ingredient_name ASC), '[]'::jsonb)
  INTO v_refills_json
  FROM public.line_refills r
  WHERE r.stock_out_voucher_id = v_voucher_id;

  RETURN jsonb_build_object(
    'replayed', false,
    'voucher', v_voucher_json,
    'refills', v_refills_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refill_line_from_warehouse(UUID, JSONB, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refill_line_from_warehouse(UUID, JSONB, TEXT, UUID) TO service_role;

-- -----------------------------------------------------------------------------
-- RPC 2: submit_line_daily_count
-- Chốt cuối ngày trên quầy line:
--   consumed_qty = opening_stock + refilled_qty - closing_stock
-- Hỗ trợ sửa lại số đếm trong cùng ngày mà không bị lệch tồn đầu.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_line_daily_count(
  p_actor_id UUID,
  p_count_date DATE,
  p_items JSONB,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_date DATE := COALESCE(p_count_date, (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);
  v_actor public.employee_accounts%ROWTYPE;
  v_rec RECORD;
  v_ing public.ingredients%ROWTYPE;
  v_existing public.line_daily_counts%ROWTYPE;
  v_has_existing BOOLEAN;
  v_refilled NUMERIC(14, 3);
  v_opening NUMERIC(14, 3);
  v_available NUMERIC(14, 3);
  v_closing NUMERIC(14, 3);
  v_consumed NUMERIC(14, 3);
  v_clean_note TEXT := NULLIF(trim(COALESCE(p_note, '')), '');
  v_saved JSONB := '[]'::jsonb;
  v_row public.line_daily_counts%ROWTYPE;
BEGIN
  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id AND account_status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện không hợp lệ hoặc đã bị khóa.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Vui lòng nhập ít nhất 1 món trên quầy line.';
  END IF;

  FOR v_rec IN
    SELECT
      (elem->>'ingredient_id')::UUID AS ing_id,
      round((elem->>'closing_stock')::NUMERIC, 3) AS closing_stock
    FROM jsonb_array_elements(p_items) elem
    ORDER BY (elem->>'ingredient_id')::UUID
  LOOP
    v_closing := v_rec.closing_stock;
    IF v_closing IS NULL OR v_closing < 0 THEN
      RAISE EXCEPTION 'Số lượng còn lại trên quầy không được âm.';
    END IF;

    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = v_rec.ing_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không tìm thấy nguyên liệu trong danh mục.';
    END IF;

    SELECT COALESCE(SUM(quantity), 0)
    INTO v_refilled
    FROM public.line_refills
    WHERE ingredient_id = v_ing.id
      AND refill_date = v_date;

    SELECT * INTO v_existing
    FROM public.line_daily_counts
    WHERE count_date = v_date
      AND ingredient_id = v_ing.id;
    v_has_existing := FOUND;

    IF v_has_existing THEN
      v_opening := v_existing.opening_stock;
      v_available := round(v_opening + v_refilled, 3);
    ELSE
      -- line_stock hiện tại đã bao gồm lượng châm trong ngày
      v_available := v_ing.line_stock;
      v_opening := GREATEST(0, round(v_available - v_refilled, 3));
    END IF;

    IF v_closing > v_available THEN
      RAISE EXCEPTION 'Số còn lại của "%" (% %) không thể lớn hơn tổng có trên quầy (% %).',
        v_ing.name, v_closing, v_ing.unit, v_available, v_ing.unit;
    END IF;

    v_consumed := round(v_available - v_closing, 3);

    INSERT INTO public.line_daily_counts (
      count_date, ingredient_id, ingredient_name, category, unit,
      opening_stock, refilled_qty, closing_stock, consumed_qty,
      counted_by_id, counted_by_name, note, counted_at, updated_at
    )
    VALUES (
      v_date, v_ing.id, v_ing.name, v_ing.category, v_ing.unit,
      v_opening, v_refilled, v_closing, v_consumed,
      v_actor.id, v_actor.full_name, v_clean_note, v_now, v_now
    )
    ON CONFLICT (count_date, ingredient_id) DO UPDATE SET
      refilled_qty = EXCLUDED.refilled_qty,
      closing_stock = EXCLUDED.closing_stock,
      consumed_qty = EXCLUDED.consumed_qty,
      counted_by_id = EXCLUDED.counted_by_id,
      counted_by_name = EXCLUDED.counted_by_name,
      note = COALESCE(EXCLUDED.note, public.line_daily_counts.note),
      updated_at = v_now
    RETURNING * INTO v_row;

    -- Cập nhật tồn quầy line để làm tồn đầu cho ngày kế tiếp
    UPDATE public.ingredients
    SET
      line_stock = v_closing,
      updated_at = v_now
    WHERE id = v_ing.id;

    v_saved := v_saved || jsonb_build_array(to_jsonb(v_row));
  END LOOP;

  RETURN jsonb_build_object(
    'count_date', v_date,
    'counts', v_saved
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_line_daily_count(UUID, DATE, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_line_daily_count(UUID, DATE, JSONB, TEXT) TO service_role;

-- =============================================================================
-- The Cúc Cu - Migration 202701010001
-- Tính năng: Chủ quán hủy phiếu nhập kho (giữ nguyên phiếu để minh bạch)
-- - Mở rộng stock_in_vouchers.status sang ('confirmed', 'cancelled')
-- - Thêm 4 cột lưu dấu vết hủy: cancelled_at, cancelled_by_id, cancelled_by_name, cancel_reason
-- - RPC cancel_stock_in_voucher:
--     * Chỉ Chủ quán (role = 'owner', đang hoạt động) mới gọi được
--     * Bắt buộc lý do hủy (>= 3 ký tự)
--     * Chống hủy đúp (FOR UPDATE + kiểm tra status)
--     * Chống âm kho (khóa theo thứ tự ingredient_id, kiểm tra current_stock >= tổng lượng nhập)
--     * Trừ current_stock và ghi bút toán đối ứng vào stock_movements (movement_type = 'adjust_decrease')
--     * Không đụng audit_logs, không xóa dữ liệu phiếu gốc
-- =============================================================================

-- 1. Mở rộng CHECK constraint cột status trên stock_in_vouchers (tìm động theo pg_constraint)
DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'stock_in_vouchers'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.stock_in_vouchers DROP CONSTRAINT %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.stock_in_vouchers
  ADD CONSTRAINT stock_in_vouchers_status_check
  CHECK (status IN ('confirmed', 'cancelled'));

-- 2. Thêm các cột lưu lịch sử hủy phiếu
ALTER TABLE public.stock_in_vouchers
  ADD COLUMN IF NOT EXISTS cancelled_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by_id   UUID REFERENCES public.employee_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT,
  ADD COLUMN IF NOT EXISTS cancel_reason     TEXT;

CREATE INDEX IF NOT EXISTS idx_stock_in_vouchers_status
  ON public.stock_in_vouchers (status, occurred_at DESC);

-- 3. RPC: cancel_stock_in_voucher
CREATE OR REPLACE FUNCTION public.cancel_stock_in_voucher(
  p_actor_id   UUID,
  p_voucher_id UUID,
  p_reason     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now         TIMESTAMPTZ := now();
  v_actor       public.employee_accounts%ROWTYPE;
  v_voucher     public.stock_in_vouchers%ROWTYPE;
  v_reason      TEXT := trim(COALESCE(p_reason, ''));
  v_rec         RECORD;
  v_ing         public.ingredients%ROWTYPE;
  v_items_json  JSONB;
BEGIN
  -- Chỉ Chủ quán đang hoạt động mới được hủy phiếu nhập
  SELECT * INTO v_actor
  FROM public.employee_accounts
  WHERE id = p_actor_id
    AND account_status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tài khoản thực hiện không hợp lệ hoặc đã bị khóa.';
  END IF;

  IF v_actor.role <> 'owner' THEN
    RAISE EXCEPTION 'Chỉ Chủ quán mới có quyền hủy phiếu nhập kho.';
  END IF;

  IF length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Vui lòng nhập lý do hủy phiếu (ít nhất 3 ký tự).';
  END IF;

  -- Khóa dòng phiếu nhập để chống hủy đúp
  SELECT * INTO v_voucher
  FROM public.stock_in_vouchers
  WHERE id = p_voucher_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu nhập kho.';
  END IF;

  IF v_voucher.status = 'cancelled' THEN
    RAISE EXCEPTION 'Phiếu nhập "%" đã được hủy trước đó.', v_voucher.voucher_code;
  END IF;

  -- Khóa các nguyên liệu liên quan theo thứ tự ID để tránh deadlock
  FOR v_rec IN
    SELECT DISTINCT ingredient_id
    FROM public.stock_in_items
    WHERE voucher_id = v_voucher.id
    ORDER BY ingredient_id
  LOOP
    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = v_rec.ingredient_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không tìm thấy nguyên liệu trong danh mục.';
    END IF;
  END LOOP;

  -- Trừ lại tồn kho (nếu kho đã xuất bớt thì đưa về 0, không chặn hủy)
  -- và ghi đúng số lượng thực trừ vào sổ cái kho (stock_movements)
  FOR v_rec IN
    SELECT
      ingredient_id,
      ingredient_name,
      category,
      unit,
      quantity,
      unit_price_vnd,
      line_total_vnd
    FROM public.stock_in_items
    WHERE voucher_id = v_voucher.id
    ORDER BY sort_order ASC
  LOOP
    SELECT * INTO v_ing
    FROM public.ingredients
    WHERE id = v_rec.ingredient_id;

    DECLARE
      v_deduct NUMERIC(14, 3) := LEAST(v_ing.current_stock, v_rec.quantity);
    BEGIN
      UPDATE public.ingredients
      SET
        current_stock = GREATEST(0, round(current_stock - v_deduct, 3)),
        updated_at = v_now
      WHERE id = v_rec.ingredient_id;

      IF v_deduct > 0 THEN
        INSERT INTO public.stock_movements (
          ingredient_id, ingredient_name, category, unit,
          movement_type, quantity, signed_delta,
          unit_price_vnd, total_cost_vnd,
          reference_code, reference_id, actor_id, actor_name,
          reason, note, occurred_at
        )
        VALUES (
          v_rec.ingredient_id, v_rec.ingredient_name, v_rec.category, v_rec.unit,
          'adjust_decrease', v_deduct, -v_deduct,
          v_rec.unit_price_vnd, -round(v_deduct * v_rec.unit_price_vnd),
          'HUY-' || v_voucher.voucher_code, v_voucher.id, v_actor.id, v_actor.full_name,
          'Hủy phiếu nhập kho',
          CASE
            WHEN v_deduct < v_rec.quantity THEN
              v_reason || ' (đã xuất bớt, trừ thực ' || trim_scale(v_deduct) || '/' || trim_scale(v_rec.quantity) || ' ' || v_rec.unit || ')'
            ELSE v_reason
          END,
          v_now
        );
      END IF;
    END;
  END LOOP;

  -- Cập nhật trạng thái phiếu nhập sang cancelled (giữ nguyên toàn bộ dữ liệu gốc)
  UPDATE public.stock_in_vouchers
  SET
    status = 'cancelled',
    cancelled_at = v_now,
    cancelled_by_id = v_actor.id,
    cancelled_by_name = v_actor.full_name,
    cancel_reason = v_reason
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

REVOKE ALL ON FUNCTION public.cancel_stock_in_voucher(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_stock_in_voucher(UUID, UUID, TEXT) TO service_role;
