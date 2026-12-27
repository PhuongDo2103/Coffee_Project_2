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
