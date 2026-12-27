'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, SwitchCamera } from 'lucide-react';
import { AttendanceRecord, PayrollRecord } from '@/types/operations';
import { formatDateHCM, formatTimeHCM } from '@/lib/time';
import { formatVND } from '@/lib/money';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';

/**
 * Live Camera Attendance Capture Modal (NO file/gallery upload allowed).
 * Captures a real-time photo via getUserMedia and compresses to JPEG (<= 720px).
 */
export function AttendanceCameraModal({
  open,
  mode,
  submitting,
  onClose,
  onCaptured,
}: {
  open: boolean;
  mode: 'check_in' | 'check_out';
  submitting: boolean;
  onClose: () => void;
  onCaptured: (photoDataUrl: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isOpenRef = useRef(open);
  isOpenRef.current = open;

  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'error'>('starting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(
    async (facing: 'user' | 'environment') => {
      stopCamera();
      setCameraState('starting');
      setErrorMsg(null);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        setCameraState('error');
        setErrorMsg(
          'Trình duyệt không hỗ trợ mở máy ảnh trực tiếp. Vui lòng mở bằng Chrome (Android) hoặc Safari (iPhone).'
        );
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facing },
              width: { ideal: 720 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        if (!isOpenRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          stopCamera();
          return;
        }
        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        await video.play();
        setCameraState('active');
      } catch {
        setCameraState('error');
        setErrorMsg(
          'Chưa mở được máy ảnh. Vui lòng bấm Cho phép quyền máy ảnh trên trình duyệt rồi bấm Thử lại.'
        );
      }
    },
    [stopCamera]
  );

  useEffect(() => {
    if (!open) {
      stopCamera();
      setCapturedUrl(null);
      setErrorMsg(null);
      return;
    }
    setCapturedUrl(null);
    void startCamera(facingMode);
    return () => stopCamera();
  }, [open, facingMode, startCamera, stopCamera]);

  const handleCapture = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.videoWidth <= 0) return;

    const MAX_DIM = 720;
    let w = video.videoWidth;
    let h = video.videoHeight;
    if (w > MAX_DIM || h > MAX_DIM) {
      const scale = MAX_DIM / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }

    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    setCapturedUrl(dataUrl);
    stopCamera();
  };

  const handleRetake = () => {
    setCapturedUrl(null);
    void startCamera(facingMode);
  };

  const title = mode === 'check_in' ? 'Chụp ảnh vào ca' : 'Chụp ảnh ra ca';

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={title}
      subtitle="Chụp ảnh trực tiếp tại quầy để hệ thống ghi nhận giờ chấm công."
      maxWidthClass="max-w-md"
      preventBackdropClose={submitting}
      footer={
        capturedUrl ? (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={handleRetake}
            >
              Chụp lại
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={submitting}
              onClick={() => onCaptured(capturedUrl)}
            >
              {mode === 'check_in' ? 'Xác nhận vào ca' : 'Xác nhận ra ca'}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={onClose}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={cameraState !== 'active'}
              leftIcon={<Camera className="h-4 w-4" aria-hidden="true" />}
              onClick={handleCapture}
            >
              Chụp ảnh
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3">
        <canvas ref={canvasRef} className="hidden" />

        {capturedUrl ? (
          <div className="overflow-hidden rounded-xl border border-[#DCE0DB] bg-[#1E2521]">
            <img
              src={capturedUrl}
              alt="Ảnh chấm công vừa chụp"
              className="w-full max-h-[360px] object-contain mx-auto"
            />
          </div>
        ) : cameraState === 'error' ? (
          <div className="rounded-xl border border-[#EBC7C7] bg-[#FDF5F5] p-5 text-center space-y-3">
            <p className="text-sm text-[#9B2020] leading-relaxed">{errorMsg}</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void startCamera(facingMode)}
            >
              Thử lại
            </Button>
          </div>
        ) : (
          <div className="relative overflow-hidden rounded-xl border border-[#DCE0DB] bg-[#1E2521] aspect-[4/3]">
            <video
              ref={videoRef}
              muted
              playsInline
              className="w-full h-full object-cover"
            />
            {cameraState === 'starting' && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#1E2521]/80 text-xs text-white">
                Đang mở máy ảnh…
              </div>
            )}
            {cameraState === 'active' && (
              <button
                type="button"
                onClick={() =>
                  setFacingMode((prev) => (prev === 'user' ? 'environment' : 'user'))
                }
                aria-label="Đổi camera trước/sau"
                className="absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-lg bg-black/60 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-black/80 cursor-pointer"
              >
                <SwitchCamera className="h-3.5 w-3.5" aria-hidden="true" />
                Đổi camera
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * Owner modal to inspect check-in & check-out photos of a shift.
 */
export function AttendancePhotoModal({
  record,
  onClose,
}: {
  record: AttendanceRecord | null;
  onClose: () => void;
}) {
  if (!record) return null;

  return (
    <Modal
      open={Boolean(record)}
      onClose={onClose}
      title={`Ảnh chấm công - ${record.employee_name}`}
      subtitle={`Ngày ${formatDateHCM(`${record.work_date}T00:00:00+07:00`)}`}
      maxWidthClass="max-w-lg"
      footer={
        <Button type="button" variant="secondary" onClick={onClose}>
          Đóng
        </Button>
      }
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[#1E2521] tabular-nums">
            Ảnh vào ca ({record.check_in_at ? formatTimeHCM(record.check_in_at) : '-'})
          </div>
          {record.check_in_photo_url ? (
            <img
              src={record.check_in_photo_url}
              alt="Ảnh vào ca"
              className="w-full h-56 object-cover rounded-xl border border-[#DCE0DB]"
            />
          ) : (
            <div className="h-56 rounded-xl border border-dashed border-[#D4D9D3] bg-[#FAF9F6] flex items-center justify-center text-xs text-[#626B66]">
              Không có ảnh vào ca
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[#1E2521] tabular-nums">
            Ảnh ra ca ({record.check_out_at ? formatTimeHCM(record.check_out_at) : '-'})
          </div>
          {record.check_out_photo_url ? (
            <img
              src={record.check_out_photo_url}
              alt="Ảnh ra ca"
              className="w-full h-56 object-cover rounded-xl border border-[#DCE0DB]"
            />
          ) : (
            <div className="h-56 rounded-xl border border-dashed border-[#D4D9D3] bg-[#FAF9F6] flex items-center justify-center text-xs text-[#626B66]">
              Không có ảnh ra ca
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/**
 * Owner modal to adjust (+/-) total monthly work hours on an unconfirmed payroll row.
 */
export function AdjustPayrollHoursModal({
  record,
  onClose,
  onSaved,
  onSubmit,
}: {
  record: PayrollRecord | null;
  onClose: () => void;
  onSaved: () => void;
  onSubmit: (input: {
    employee_id: string;
    period_month: string;
    adjustment_minutes: number;
    note: string;
  }) => Promise<void>;
}) {
  const [targetHoursInput, setTargetHoursInput] = useState('0');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!record) return;
    setTargetHoursInput(String(record.total_work_hours));
    setNote(record.adjustment_note ?? '');
    setError(null);
    setSaving(false);
  }, [record]);

  if (!record) return null;

  const prevAdjMinutes = record.adjustment_minutes ?? 0;
  const baseMinutes = Math.max(0, Math.round(record.total_work_hours * 60) - prevAdjMinutes);
  const baseHours = Math.round((baseMinutes / 60) * 100) / 100;

  const parsedTargetHours = Number(targetHoursInput);
  const targetMinutes =
    Number.isFinite(parsedTargetHours) && parsedTargetHours >= 0
      ? Math.round(parsedTargetHours * 60)
      : baseMinutes;
  const nextAdjMinutes = targetMinutes - baseMinutes;
  const diffHours = Math.round((nextAdjMinutes / 60) * 100) / 100;
  const previewTotalHours = Math.round((targetMinutes / 60) * 100) / 100;
  const previewPay = Math.round((targetMinutes / 60) * record.hourly_rate_vnd);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!Number.isFinite(parsedTargetHours) || parsedTargetHours < 0) {
      setError('Vui lòng nhập tổng giờ làm hợp lệ (từ 0 trở lên).');
      return;
    }
    if (note.trim().length < 2) {
      setError('Vui lòng nhập lý do điều chỉnh giờ làm.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSubmit({
        employee_id: record.employee_id,
        period_month: record.period_month,
        adjustment_minutes: nextAdjMinutes,
        note: note.trim(),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể lưu điều chỉnh.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(record)}
      onClose={() => !saving && onClose()}
      title={`Chỉnh tổng giờ làm - ${record.employee_name}`}
      subtitle="Nhập trực tiếp tổng số giờ muốn tính lương trong tháng (VD: 6 hoặc 12.5)."
      maxWidthClass="max-w-md"
      preventBackdropClose={saving}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
            Hủy
          </Button>
          <Button type="submit" form="adjust-hours-form" variant="primary" loading={saving}>
            Lưu tổng giờ
          </Button>
        </>
      }
    >
      <form id="adjust-hours-form" onSubmit={(e) => void handleSave(e)} className="space-y-4">
        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Tổng giờ làm chính xác (giờ) <span className="text-[#B83232]">*</span>
          </label>
          <input
            type="number"
            min={0}
            step="0.01"
            required
            value={targetHoursInput}
            onChange={(e) => setTargetHoursInput(e.target.value)}
            placeholder="VD: 6 hoặc 12.5"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus:border-[#315C48] focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Lý do điều chỉnh <span className="text-[#B83232]">*</span>
          </label>
          <input
            type="text"
            required
            maxLength={400}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: Cộng 2 tiếng OT ca sáng ngày 26/12"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus:border-[#315C48] focus:outline-none"
          />
        </div>

        <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-3.5 space-y-1.5 text-sm tabular-nums">
          <div className="flex justify-between">
            <span className="text-[#5A645E]">Giờ theo chấm công</span>
            <span className="font-medium text-[#1E2521]">{baseHours.toFixed(2)} giờ</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#5A645E]">Chênh lệch điều chỉnh</span>
            <span className="font-medium text-[#315C48]">
              {diffHours > 0 ? `+${diffHours.toFixed(2)}` : diffHours.toFixed(2)} giờ
            </span>
          </div>
          <div className="pt-1.5 border-t border-[#E4E6E1] flex justify-between">
            <span className="font-semibold text-[#1E2521]">Tiền lương dự kiến ({previewTotalHours.toFixed(2)}h)</span>
            <strong className="text-[#244736]">{formatVND(previewPay)}</strong>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-sm font-medium text-[#B02A2A]">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
