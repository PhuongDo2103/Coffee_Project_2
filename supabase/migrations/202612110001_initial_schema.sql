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
