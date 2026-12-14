'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle } from 'lucide-react';
import { CancelReasonCode, DashboardMica } from '@/types/database';
import { CANCEL_REASON_LABELS } from '@/lib/schemas';
import { SERVICE_PACKAGES } from '@/lib/constants';
import { formatVND, parseVNDInput } from '@/lib/money';
import { formatDateTimeHCM, formatTimeHCM } from '@/lib/time';
import { useCancelSessionMutation } from '@/features/micas/hooks';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SuccessCheckAnimation } from '@/components/ui/SuccessCheckAnimation';
import { cn } from '@/lib/utils';

interface CancelDialogProps {
  mica: DashboardMica | null;
  onClose: () => void;
}

const REASON_OPTIONS: CancelReasonCode[] = [
  'staff_mistake',
  'customer_stopped',
  'shop_issue',
  'other',
];

const SUCCESS_AUTO_CLOSE_MS = 1450;

export function CancelDialog({ mica, onClose }: CancelDialogProps) {
  const [cachedMica, setCachedMica] = useState<DashboardMica | null>(null);
  const [step, setStep] = useState<'form' | 'confirm' | 'done'>('form');
  const [reasonCode, setReasonCode] = useState<CancelReasonCode | null>(null);
  const [customReason, setCustomReason] = useState('');
  const [hasRefund, setHasRefund] = useState<boolean>(false);
  const [refundAmountRaw, setRefundAmountRaw] = useState('');
  const [refundNote, setRefundNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const autoCloseTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const cancelMutation = useCancelSessionMutation();

  useEffect(() => {
    if (mica && mica.active_session) {
      setCachedMica(mica);
      setStep('form');
      setReasonCode(null);
      setCustomReason('');
      setHasRefund(false);
      setRefundAmountRaw('');
      setRefundNote('');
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
  const totalPaid = activeMica.total_paid_vnd;
  const parsedRefundAmount = hasRefund ? parseVNDInput(refundAmountRaw) : 0;

  const resolvedReasonText =
    reasonCode === 'other'
      ? customReason.trim()
      : reasonCode
        ? CANCEL_REASON_LABELS[reasonCode]
        : '';

  const handleGoToConfirm = () => {
    setErrorMsg(null);
    if (!reasonCode) {
      setErrorMsg('Vui lòng chọn lý do hủy.');
      return;
    }
    if (reasonCode === 'other' && customReason.trim().length < 3) {
      setErrorMsg('Vui lòng nhập nội dung lý do hủy (tối thiểu 3 ký tự).');
      return;
    }
    if (hasRefund) {
      if (parsedRefundAmount <= 0) {
        setErrorMsg('Vui lòng nhập số tiền đã hoàn lớn hơn 0đ.');
        return;
      }
      if (parsedRefundAmount > totalPaid) {
        setErrorMsg(
          `Số tiền hoàn không được vượt quá tổng tiền đã thanh toán (${formatVND(totalPaid)}).`
        );
        return;
      }
    }
    setStep('confirm');
  };

  const handleConfirmCancel = async () => {
    if (!reasonCode) return;
    setErrorMsg(null);
    try {
      await cancelMutation.mutateAsync({
        session_id: session.id,
        reason_code: reasonCode,
        custom_reason: reasonCode === 'other' ? customReason.trim() : undefined,
        has_refund: hasRefund,
        refund_amount_vnd: hasRefund ? parsedRefundAmount : 0,
        refund_note: hasRefund ? refundNote.trim() : undefined,
      });
      setStep('done');
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        onCloseRef.current();
      }, SUCCESS_AUTO_CLOSE_MS);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể hủy lượt dùng. Vui lòng thử lại.'
      );
    }
  };

  return (
    <Modal
      open={Boolean(mica)}
      onClose={onClose}
      title={
        step === 'form'
          ? `Hủy lượt: Thẻ ${activeMica.mica_code}`
          : step === 'confirm'
            ? `Xác nhận hủy: Thẻ ${activeMica.mica_code}`
            : `Đã hủy Thẻ ${activeMica.mica_code}`
      }
      subtitle={
        step === 'done'
          ? undefined
          : step === 'form'
            ? 'Dùng cho tình huống thao tác nhầm, khách dừng sử dụng hoặc sự cố quán.'
            : 'Vui lòng kiểm tra kỹ thông tin trước khi xác nhận hủy.'
      }
      hideHeader={step === 'done'}
      preventBackdropClose={cancelMutation.isPending}
      footer={
        step === 'done' ? undefined : step === 'form' ? (
          <>
            <Button variant="secondary" onClick={onClose} className="w-full sm:w-auto">
              Đóng
            </Button>
            <Button
              variant="danger"
              onClick={handleGoToConfirm}
              className="w-full sm:w-auto"
            >
              Tiếp tục xác nhận
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              onClick={() => setStep('form')}
              disabled={cancelMutation.isPending}
              className="w-full sm:w-auto"
            >
              Quay lại
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmCancel}
              loading={cancelMutation.isPending}
              className="w-full sm:w-auto"
            >
              Xác nhận hủy lượt
            </Button>
          </>
        )
      }
    >
      <AnimatePresence mode="wait" initial={false}>
      {step === 'form' ? (
        <motion.div
          key="cancel-form"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className="space-y-5"
        >
          {/* Session overview */}
          <div className="rounded-xl bg-[#F7F7F4] border border-[#E5E8E5] p-4 grid grid-cols-2 gap-y-2.5 gap-x-4 text-xs">
            <div>
              <span className="text-[#626B66]">Thẻ & gói</span>
              <p className="mt-0.5 text-sm font-semibold text-[#1F2622]">
                Thẻ {activeMica.mica_code} ({pkg.name})
              </p>
            </div>
            <div>
              <span className="text-[#626B66]">Tổng đã thanh toán</span>
              <p className="mt-0.5 text-sm font-bold text-[#315C48] tabular-nums">
                {formatVND(totalPaid)}
              </p>
            </div>
            <div>
              <span className="text-[#626B66]">Bắt đầu</span>
              <p className="mt-0.5 font-medium text-[#252B28] tabular-nums">
                {formatDateTimeHCM(session.started_at)}
              </p>
            </div>
            <div>
              <span className="text-[#626B66]">Hết hạn hiện tại</span>
              <p className="mt-0.5 font-medium text-[#252B28] tabular-nums">
                {formatTimeHCM(session.expires_at)}
              </p>
            </div>
          </div>

          {/* Mandatory cancel reason */}
          <div>
            <label className="block text-sm font-semibold text-[#1E2521] mb-2">
              Chọn lý do hủy <span className="text-[#B83232]">*</span>
            </label>
            <div className="space-y-2">
              {REASON_OPTIONS.map((code) => {
                const selected = reasonCode === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setReasonCode(code)}
                    className={cn(
                      'w-full flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors cursor-pointer',
                      selected
                        ? 'border-[#C93B3B] bg-[#FDF4F4] text-[#1E2521] font-semibold'
                        : 'border-[#E4E6E1] bg-white text-[#444D48] hover:border-[#C8CECA]'
                    )}
                  >
                    <span
                      className={cn(
                        'h-4 w-4 rounded-full border flex items-center justify-center shrink-0',
                        selected ? 'border-[#C93B3B]' : 'border-[#B8C0BC]'
                      )}
                    >
                      {selected && (
                        <span className="h-2 w-2 rounded-full bg-[#C93B3B]" />
                      )}
                    </span>
                    <span>{CANCEL_REASON_LABELS[code]}</span>
                  </button>
                );
              })}
            </div>

            {reasonCode === 'other' && (
              <div className="mt-2.5">
                <textarea
                  value={customReason}
                  onChange={(e) => setCustomReason(e.target.value)}
                  rows={2}
                  placeholder="Nhập lý do hủy chi tiết…"
                  className="w-full rounded-xl border border-[#D7DBD4] bg-white px-3.5 py-2.5 text-sm text-[#1E2521] placeholder:text-[#848E88] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
                />
              </div>
            )}
          </div>

          {/* Independent refund decision */}
          <div>
            <label className="block text-sm font-semibold text-[#1E2521] mb-2">
              Kết quả xử lý hoàn tiền
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
              <button
                type="button"
                onClick={() => setHasRefund(false)}
                className={cn(
                  'rounded-xl border p-3 text-left transition-colors cursor-pointer',
                  !hasRefund
                    ? 'border-[#315C48] bg-[#E9F0EA]/70 ring-1 ring-[#315C48]'
                    : 'border-[#E4E6E1] bg-white hover:border-[#C2CEC5]'
                )}
              >
                <p className="text-sm font-semibold text-[#252B28]">Không hoàn tiền</p>
                <p className="mt-0.5 text-xs text-[#626B66]">
                  Tiền đã thu vẫn tính vào doanh thu
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setHasRefund(true);
                  if (!refundAmountRaw) {
                    setRefundAmountRaw(String(totalPaid));
                  }
                }}
                className={cn(
                  'rounded-xl border p-3 text-left transition-colors cursor-pointer',
                  hasRefund
                    ? 'border-[#C93B3B] bg-[#FDF4F4] ring-1 ring-[#C93B3B]'
                    : 'border-[#E4E6E1] bg-white hover:border-[#C2CEC5]'
                )}
              >
                <p className="text-sm font-semibold text-[#252B28]">Có hoàn tiền</p>
                <p className="mt-0.5 text-xs text-[#626B66]">
                  Ghi nhận khoản hoàn để trừ doanh thu
                </p>
              </button>
            </div>

            {hasRefund && (
              <div className="mt-3 rounded-xl bg-[#FDF8F8] border border-[#F2D5D5] p-3.5 space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="refund-amount-input"
                      className="text-xs font-semibold text-[#252B28]"
                    >
                      Số tiền đã hoàn cho khách (tối đa {formatVND(totalPaid)})
                    </label>
                    <button
                      type="button"
                      onClick={() => setRefundAmountRaw(String(totalPaid))}
                      className="text-xs font-semibold text-[#315C48] hover:underline cursor-pointer"
                    >
                      Hoàn toàn bộ
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="refund-amount-input"
                      type="text"
                      inputMode="numeric"
                      value={
                        refundAmountRaw
                          ? new Intl.NumberFormat('vi-VN').format(
                              parseVNDInput(refundAmountRaw)
                            )
                          : ''
                      }
                      onChange={(e) => setRefundAmountRaw(e.target.value)}
                      placeholder="Nhập số tiền…"
                      className="w-full rounded-xl border border-[#D7DBD4] bg-white pl-3.5 pr-10 py-2.5 text-sm font-semibold tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
                    />
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#626B66]">
                      đ
                    </span>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="refund-note-input"
                    className="block text-xs font-semibold text-[#252B28] mb-1"
                  >
                    Ghi chú hoàn tiền (tùy chọn)
                  </label>
                  <input
                    id="refund-note-input"
                    type="text"
                    value={refundNote}
                    onChange={(e) => setRefundNote(e.target.value)}
                    placeholder="VD: Đã hoàn tiền mặt trực tiếp tại quầy…"
                    className="w-full rounded-xl border border-[#D7DBD4] bg-white px-3.5 py-2 text-sm text-[#1E2521] placeholder:text-[#848E88] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
                  />
                </div>

                <p className="text-[11px] text-[#7D4141] leading-relaxed">
                  Lưu ý: Nhân viên thực hiện hoàn tiền mặt hoặc chuyển khoản bên ngoài hệ thống trước khi ghi nhận. Giao dịch gốc không bị xóa để đảm bảo đối soát.
                </p>
              </div>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
            >
              {errorMsg}
            </div>
          )}
        </motion.div>
      ) : step === 'confirm' ? (
        <motion.div
          key="cancel-confirm"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className="space-y-4"
        >
          <div className="flex items-start gap-3 rounded-xl bg-[#FDF2F2] border border-[#F3C5C5] p-4">
            <AlertTriangle className="h-5 w-5 text-[#C93B3B] shrink-0 mt-0.5" />
            <div className="text-sm text-[#7B2323]">
              <p className="font-semibold">Xác nhận lần cuối trước khi hủy</p>
              <p className="mt-1 text-xs leading-relaxed">
                Sau khi hủy, Thẻ {activeMica.mica_code} sẽ trở về trạng thái trống. Toàn bộ lịch sử sử dụng, giao dịch thanh toán và bản ghi hoàn tiền (nếu có) vẫn được lưu trữ nguyên vẹn.
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-[#F7F7F4] border border-[#E5E8E5] p-4 space-y-2.5 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-[#626B66]">Mã thẻ</span>
              <span className="font-bold text-[#252B28] tabular-nums">
                Thẻ {activeMica.mica_code}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-[#626B66] shrink-0">Lý do hủy</span>
              <span className="font-semibold text-[#252B28] text-right">
                {resolvedReasonText}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-[#626B66]">Xử lý hoàn tiền</span>
              <span className="font-semibold text-[#252B28]">
                {hasRefund ? 'Có hoàn tiền' : 'Không hoàn tiền'}
              </span>
            </div>
            {hasRefund && (
              <div className="pt-2 border-t border-[#E2E6E2] flex justify-between items-baseline">
                <span className="font-semibold text-[#252B28]">Số tiền đã hoàn</span>
                <span className="text-lg font-bold text-[#C93B3B] tabular-nums">
                  {formatVND(parsedRefundAmount)}
                </span>
              </div>
            )}
          </div>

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
          key="cancel-done"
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
            Đã hủy Thẻ {activeMica.mica_code}
          </h3>
          <p className="mt-1 text-sm text-[#5A645E] max-w-[320px] leading-relaxed">
            {hasRefund
              ? `Đã ghi nhận hoàn tiền ${formatVND(parsedRefundAmount)}. Thẻ đã trở về trạng thái trống.`
              : 'Không hoàn tiền. Thẻ đã trở về trạng thái trống.'}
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
