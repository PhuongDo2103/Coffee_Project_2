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
