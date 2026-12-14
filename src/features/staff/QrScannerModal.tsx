'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ImageUp, RefreshCw } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';

export function extractQrTokenFromPayload(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    const param = url.searchParams.get('qr');
    if (param && param.trim()) {
      return param.trim();
    }
  } catch {
    // Not a URL — treat payload directly as token
  }
  return trimmed;
}

interface QrScannerModalProps {
  open: boolean;
  mode: 'check_in' | 'check_out';
  onClose: () => void;
  onDetected: (token: string) => void;
}

export function QrScannerModal({
  open,
  mode,
  onClose,
  onDetected,
}: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastScanRef = useRef<number>(0);
  const handledRef = useRef<boolean>(false);

  const [cameraState, setCameraState] = useState<
    'starting' | 'active' | 'error'
  >('starting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleSuccess = useCallback(
    (rawPayload: string) => {
      if (handledRef.current) return;
      const token = extractQrTokenFromPayload(rawPayload);
      if (!token) return;
      handledRef.current = true;
      stopCamera();
      onDetected(token);
      onClose();
    },
    [onClose, onDetected, stopCamera]
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    handledRef.current = false;
    setCameraState('starting');
    setErrorMsg(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraState('error');
      setErrorMsg(
        'Trình duyệt không hỗ trợ mở máy ảnh trực tiếp. Bạn có thể chọn ảnh mã QR hoặc nhập mã dự phòng.'
      );
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 720 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        // Fallback to any available camera (e.g., laptop webcam)
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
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

      const scanFrame = (timestamp: number) => {
        if (handledRef.current) return;
        const v = videoRef.current;
        const c = canvasRef.current;
        if (
          v &&
          c &&
          v.readyState >= 2 &&
          v.videoWidth > 0 &&
          timestamp - lastScanRef.current >= 120
        ) {
          lastScanRef.current = timestamp;
          c.width = v.videoWidth;
          c.height = v.videoHeight;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(v, 0, 0, c.width, c.height);
            const imgData = ctx.getImageData(0, 0, c.width, c.height);
            const code = jsQR(imgData.data, imgData.width, imgData.height, {
              inversionAttempts: 'dontInvert',
            });
            if (code && code.data) {
              handleSuccess(code.data);
              return;
            }
          }
        }
        rafRef.current = window.requestAnimationFrame(scanFrame);
      };

      rafRef.current = window.requestAnimationFrame(scanFrame);
    } catch {
      setCameraState('error');
      setErrorMsg(
        'Chưa mở được máy ảnh. Vui lòng cấp quyền máy ảnh cho trình duyệt, hoặc chọn ảnh mã QR bên dưới.'
      );
    }
  }, [handleSuccess, stopCamera]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }
    void startCamera();
    return () => {
      stopCamera();
    };
  }, [open, startCamera, stopCamera]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imgData.data, imgData.width, imgData.height);
        if (code && code.data) {
          handleSuccess(code.data);
        } else {
          setErrorMsg(
            'Không nhận diện được mã QR trong ảnh này. Vui lòng chụp rõ hơn hoặc đưa sát mã QR.'
          );
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const title =
    mode === 'check_in' ? 'Quét mã QR vào ca' : 'Quét mã QR ra ca';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      subtitle="Đưa khung máy ảnh hướng vào mã QR chấm công đặt tại quầy."
      maxWidthClass="sm:max-w-md"
      footer={
        <Button variant="secondary" onClick={onClose} className="w-full sm:w-auto">
          Đóng
        </Button>
      }
    >
      <div className="space-y-4">
        {/* Live Camera Viewfinder */}
        <div className="relative overflow-hidden rounded-2xl bg-[#141C18] aspect-square max-h-[320px] w-full mx-auto flex items-center justify-center">
          <video
            ref={videoRef}
            muted
            playsInline
            autoPlay
            className={
              cameraState === 'active'
                ? 'h-full w-full object-cover'
                : 'hidden'
            }
          />
          <canvas ref={canvasRef} className="hidden" />

          {cameraState === 'active' && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div className="h-52 w-52 rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(14,22,18,0.45)]" />
            </div>
          )}

          {cameraState === 'starting' && (
            <div className="flex flex-col items-center gap-2 px-6 text-center text-white/85">
              <Camera className="h-7 w-7 text-[#E5B863]" aria-hidden="true" />
              <span className="text-xs">Đang mở máy ảnh…</span>
            </div>
          )}

          {cameraState === 'error' && (
            <div className="flex flex-col items-center gap-3 px-6 text-center text-white/85">
              <Camera className="h-7 w-7 text-[#E5B863]" aria-hidden="true" />
              <p className="text-xs leading-relaxed text-white/80">
                {errorMsg || 'Không thể truy cập máy ảnh.'}
              </p>
              <button
                type="button"
                onClick={() => void startCamera()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Thử mở lại máy ảnh
              </button>
            </div>
          )}
        </div>

        {errorMsg && cameraState === 'active' && (
          <div
            role="alert"
            className="rounded-xl border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]"
          >
            {errorMsg}
          </div>
        )}

        {/* Fallback: Pick QR photo from device (handy on devices without live camera) */}
        <div className="flex flex-col items-center gap-2 pt-1">
          <label className="inline-flex items-center gap-2 rounded-xl border border-[#DCE0DB] bg-[#FAF9F6] hover:bg-[#F0F1EC] px-3.5 py-2 text-xs font-medium text-[#244736] cursor-pointer transition-colors">
            <ImageUp className="h-4 w-4" aria-hidden="true" />
            <span>Hoặc chọn ảnh chụp mã QR từ máy</span>
            <input
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              className="sr-only"
            />
          </label>
          <p className="text-[11px] text-[#6B746F] text-center">
            Khi nhận diện được mã QR hợp lệ, hệ thống sẽ tự ghi nhận chấm công cho tài khoản của bạn.
          </p>
        </div>
      </div>
    </Modal>
  );
}
