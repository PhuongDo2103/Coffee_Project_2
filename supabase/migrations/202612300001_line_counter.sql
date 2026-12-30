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
