-- =============================================================================
-- The Cúc Cu — Migration 202612300002
-- Cho phép nhân viên kiểm kê (stocktake) cũng dùng được nút "Xuất ra quầy line"
-- (nhưng vẫn giữ nguyên chặn xuất kho thường & nhập kho).
-- =============================================================================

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

  IF TG_TABLE_NAME = 'stock_in_vouchers' THEN
    IF v_actor.warehouse_role <> 'in_out' THEN
      RAISE EXCEPTION 'Tài khoản nhân viên kiểm kê không có quyền tạo phiếu nhập kho.';
    END IF;
  ELSIF TG_TABLE_NAME = 'stock_out_vouchers' THEN
    -- Cho phép nhân viên kiểm kê tạo phiếu xuất riêng cho quầy line
    IF v_actor.warehouse_role <> 'in_out' AND COALESCE(NEW.reason, '') <> 'Xuất ra quầy line' THEN
      RAISE EXCEPTION 'Tài khoản nhân viên kiểm kê không có quyền tạo phiếu xuất kho thường.';
    END IF;
  ELSIF TG_TABLE_NAME = 'stocktake_vouchers' THEN
    IF v_actor.warehouse_role <> 'stocktake' THEN
      RAISE EXCEPTION 'Tài khoản nhân viên nhập/xuất không có quyền tạo phiếu kiểm kê.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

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
