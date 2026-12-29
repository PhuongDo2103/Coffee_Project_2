'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { DashboardMica } from '@/types/database';
import { SERVICE_PACKAGES } from '@/lib/constants';
import {
  formatDateTimeHCM,
  formatDuration,
  formatRemainingLabel,
  formatTimeHCM,
} from '@/lib/time';
import { useCheckoutSessionMutation, useLiveNow } from '@/features/micas/hooks';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SuccessCheckAnimation } from '@/components/ui/SuccessCheckAnimation';

interface CheckoutDialogProps {
  mica: DashboardMica | null;
  onClose: () => void;
}

type CheckoutStep = 'confirm' | 'success';

const SUCCESS_AUTO_CLOSE_MS = 1450;

export function CheckoutDialog({ mica, onClose }: CheckoutDialogProps) {
  const [cachedMica, setCachedMica] = useState<DashboardMica | null>(null);
  const [step, setStep] = useState<CheckoutStep>('confirm');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const autoCloseTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const nowMs = useLiveNow(1000);
  const checkoutMutation = useCheckoutSessionMutation();

  // Keep snapshot cached so modal exit fade never flickers
  useEffect(() => {
    if (mica && mica.active_session) {
      setCachedMica(mica);
      setStep('confirm');
      setErrorMsg(null);
    }
  }, [mica]);

  useEffect(() => {
    if (!mica && autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
    return () => {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
    };
  }, [mica]);

  const activeMica = mica?.active_session ? mica : cachedMica;
  const session = activeMica?.active_session;

  if (!activeMica || !session) return null;

  const pkg = SERVICE_PACKAGES[session.current_package_code];
  const elapsedMs = Math.max(0, nowMs - Date.parse(session.started_at));
  const rawRemainingMs = Date.parse(session.expires_at) - nowMs;
  const remainingMs = Math.max(0, rawRemainingMs);
  const overdueMs = Math.max(0, -rawRemainingMs);
  const isOverdue = rawRemainingMs <= 0;
  const hasRemainingTime = rawRemainingMs > 60_000;

  const handleConfirmCheckout = async () => {
    setErrorMsg(null);
    try {
      await checkoutMutation.mutateAsync({ session_id: session.id });
      setStep('success');
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        onCloseRef.current();
      }, SUCCESS_AUTO_CLOSE_MS);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Không thể kết thúc lượt. Vui lòng thử lại.'
      );
    }
  };

  return (
    <Modal
      open={Boolean(mica)}
      onClose={onClose}
      title={
        step === 'success'
          ? `Đã kết thúc Thẻ ${activeMica.mica_code}`
          : `Kết thúc lượt: Thẻ ${activeMica.mica_code}`
      }
      subtitle={
        step === 'success'
          ? undefined
          : isOverdue
            ? 'Xác nhận đã thu lại thẻ vật lý và kết thúc lượt quá giờ.'
            : 'Xác nhận kết thúc lượt sử dụng cho khách.'
      }
      hideHeader={step === 'success'}
      maxWidthClass="sm:max-w-md"
      preventBackdropClose={checkoutMutation.isPending}
      footer={
        step === 'success' ? undefined : (
          <>
            <Button
              variant="secondary"
              onClick={onClose}
              disabled={checkoutMutation.isPending}
              className="w-full sm:w-auto"
            >
              Hủy
            </Button>
            <Button
              variant="primary"
              onClick={handleConfirmCheckout}
              loading={checkoutMutation.isPending}
              className="w-full sm:w-auto"
            >
              Xác nhận kết thúc
            </Button>
          </>
        )
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {step === 'confirm' ? (
          <motion.div
            key="checkout-confirm"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="space-y-4"
          >
            <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-4 space-y-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-[#626B66]">Mã thẻ</span>
                <span className="font-bold text-[#252B28] tabular-nums">
                  Thẻ {activeMica.mica_code}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#626B66]">Gói dịch vụ</span>
                <span className="font-semibold text-[#252B28]">{pkg.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#626B66]">Giờ bắt đầu</span>
                <span className="font-medium text-[#252B28] tabular-nums">
                  {formatDateTimeHCM(session.started_at)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#626B66]">Giờ kết thúc</span>
                <span className="font-medium text-[#252B28] tabular-nums">
                  {formatTimeHCM(session.expires_at)}
                </span>
              </div>
              <div className="pt-2 border-t border-[#E2E6E2] flex justify-between items-baseline">
                <span className="text-[#626B66]">Thời gian đã sử dụng</span>
                <span className="font-mono text-base font-bold text-[#315C48] tabular-nums">
                  {formatDuration(elapsedMs)}
                </span>
              </div>
              {isOverdue ? (
                <div className="flex justify-between items-baseline text-xs pt-0.5">
                  <span className="text-[#B02A2A] font-medium">Đã quá giờ</span>
                  <span className="font-bold text-[#B02A2A] tabular-nums">
                    {formatDuration(overdueMs)}
                  </span>
                </div>
              ) : (
                hasRemainingTime && (
                  <div className="flex justify-between items-baseline text-xs pt-0.5">
                    <span className="text-[#626B66]">Thời gian còn lại</span>
                    <span className="font-semibold text-[#9A5008] tabular-nums">
                      {formatRemainingLabel(remainingMs)}
                    </span>
                  </div>
                )
              )}
            </div>

            <p className="text-xs text-[#626B66] leading-relaxed">
              Sau khi xác nhận, lượt này sẽ kết thúc ngay, thẻ trở về trống và không thu thêm tiền.
            </p>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
              >
                {errorMsg}
              </div>
            )}
          </motion.div>
        ) : (
          <motion.div
            key="checkout-success"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="py-5 px-2 flex flex-col items-center text-center"
            role="status"
            aria-live="polite"
          >
            <SuccessCheckAnimation size="lg" />

            <h3 className="mt-4 text-lg font-semibold tracking-tight text-[#1E2521]">
              Đã kết thúc Thẻ {activeMica.mica_code}
            </h3>
            <p className="mt-1 text-sm text-[#5A645E] max-w-[300px] leading-relaxed">
              Lượt sử dụng đã kết thúc và thẻ đã trở về trạng thái trống.
            </p>

            <div className="mt-6 h-1 w-28 rounded-full bg-[#E6EBE7] overflow-hidden">
              <motion.div
                initial={{ scaleX: 1 }}
                animate={{ scaleX: 0 }}
                transition={{
                  duration: SUCCESS_AUTO_CLOSE_MS / 1000,
                  ease: 'linear',
                }}
                style={{ transformOrigin: 'left center' }}
                className="h-full w-full bg-[#315C48]"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Modal>
  );
}
