-- =============================================================================
-- Cà Phê Học Bài (CoffeeTime) — Migration 202612160001
-- 1. Quản lý chi phí & danh mục chi phí (Owner-only)
-- 2. Bắt buộc tên nhân viên, ca làm và ghi chú trên phiếu kiểm kê
-- 3. Phân quyền nhân viên kho (in_out vs stocktake) ở cả DB trigger & Backend
--
-- AN TOÀN 100% CHO PRODUCTION: chỉ thêm bảng/cột/trigger mới, KHÔNG xóa dữ liệu cũ.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Bảng danh mục chi phí (expense_categories) & khoản chi phí (expenses)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 2. Cột bổ sung trên phiếu kiểm kê (tên nhân viên kiểm kê + ca làm)
-- -----------------------------------------------------------------------------
ALTER TABLE public.stocktake_vouchers
  ADD COLUMN IF NOT EXISTS staff_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS shift_label TEXT NOT NULL DEFAULT '';

-- -----------------------------------------------------------------------------
-- 3. Phân quyền nhân viên kho (warehouse_role) trên employee_accounts
--    - 'in_out'    : Nhân viên nhập/xuất (mặc định cho nhân viên cũ)
--    - 'stocktake' : Nhân viên kiểm kê
--    - Owner luôn có toàn quyền bất kể giá trị warehouse_role
-- -----------------------------------------------------------------------------
ALTER TABLE public.employee_accounts
  ADD COLUMN IF NOT EXISTS warehouse_role TEXT NOT NULL DEFAULT 'in_out'
  CHECK (warehouse_role IN ('in_out', 'stocktake'));

-- Trigger bảo vệ phân quyền kho ở tầng PostgreSQL (không chỉ dựa vào UI/API)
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
