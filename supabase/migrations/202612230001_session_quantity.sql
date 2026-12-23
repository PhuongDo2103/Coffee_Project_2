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
