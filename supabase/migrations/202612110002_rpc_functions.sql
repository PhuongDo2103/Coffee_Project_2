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
