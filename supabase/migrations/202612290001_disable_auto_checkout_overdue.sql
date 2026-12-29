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
    RETURNING id, session_code, mica_code
  ),
  logged AS (
    INSERT INTO public.audit_logs (action, entity_id, actor_id, actor_name, detail, created_at)
    SELECT
      'warning_triggered',
      id,
      'system',
      'Hệ thống tự động',
      'Cảnh báo sắp hết giờ (<=' || v_warn_mins || ' phút) cho Thẻ ' || mica_code || ' (' || session_code || ')',
      v_now
    FROM warned_rows
    RETURNING entity_id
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
