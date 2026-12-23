'use client';

import React, { useEffect, useState } from 'react';
import { ArrowRight, Banknote, Check, Clock, Landmark, Minus, Plus } from 'lucide-react';
import { DashboardMica, PackageCode, PaymentMethod, Receipt } from '@/types/database';
import { generateUuid, PACKAGE_CODES, SERVICE_PACKAGES } from '@/lib/constants';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import { formatVND } from '@/lib/money';
import {
  formatDuration,
  formatRemainingLabel,
  formatTimeHCM,
} from '@/lib/time';
import { useExtendSessionMutation, useLiveNow } from '@/features/micas/hooks';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/ToastProvider';
import { cn } from '@/lib/utils';

interface ExtendDialogProps {
  mica: DashboardMica | null;
  onClose: () => void;
  onSuccess: (receipt: Receipt) => void;
}

export function ExtendDialog({ mica, onClose, onSuccess }: ExtendDialogProps) {
  const [cachedMica, setCachedMica] = useState<DashboardMica | null>(null);
  const [packageCode, setPackageCode] = useState<PackageCode>('2h');
  const [quantity, setQuantity] = useState<number>(1);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const nowMs = useLiveNow(1000);
  const extendMutation = useExtendSessionMutation();
  const { showToast } = useToast();

  useEffect(() => {
    if (mica && mica.active_session) {
      setCachedMica(mica);
      setPackageCode('2h');
      setQuantity(1);
      setPaymentMethod('cash');
      setIdempotencyKey(generateUuid());
      setErrorMsg(null);
    }
  }, [mica]);

  const activeMica = mica?.active_session ? mica : cachedMica;
  const session = activeMica?.active_session;
  if (!activeMica || !session) return null;

  const currentPkg = SERVICE_PACKAGES[session.current_package_code];
  const extPkg = SERVICE_PACKAGES[packageCode];
  const totalVnd = extPkg.price_vnd * quantity;
  const extDisplayLabel =
    quantity > 1 ? `${extPkg.name} × ${quantity}` : extPkg.name;

  const startedMs = Date.parse(session.started_at);
  const currentExpiresMs = Date.parse(session.expires_at);
  const elapsedMs = Math.max(0, nowMs - startedMs);
  const remainingMs = Math.max(0, currentExpiresMs - nowMs);

  // Consecutive calculation: period_start = max(currentExpiresMs, nowMs)
  const effectiveStartMs = currentExpiresMs >= nowMs ? currentExpiresMs : nowMs;
  const projectedNewExpiresIso = new Date(
    effectiveStartMs + extPkg.duration_minutes * 60 * 1000
  ).toISOString();

  const handleConfirm = async () => {
    setErrorMsg(null);
    try {
      const result = await extendMutation.mutateAsync({
        session_id: session.id,
        package_code: packageCode,
        payment_method: paymentMethod,
        idempotency_key: idempotencyKey || generateUuid(),
        quantity,
      });
      showToast({
        kind: 'success',
        title: `Đã gia hạn cho Thẻ ${activeMica.mica_code}`,
        description: `Giờ kết thúc mới: ${formatTimeHCM(result.session.expires_at)} (${formatVND(totalVnd)})`,
      });
      onClose();
      onSuccess(result.receipt);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể gia hạn. Vui lòng thử lại.'
      );
    }
  };

  return (
    <Modal
      open={Boolean(mica)}
      onClose={onClose}
      title={`Gia hạn dịch vụ: Thẻ ${activeMica.mica_code}`}
      subtitle="Thời gian gia hạn được cộng nối tiếp vào giờ kết thúc hiện tại."
      preventBackdropClose={extendMutation.isPending}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={extendMutation.isPending}
            className="w-full sm:w-auto"
          >
            Hủy
          </Button>
          <Button
            variant="primary"
            onClick={handleConfirm}
            loading={extendMutation.isPending}
            className="w-full sm:w-auto"
          >
            Xác nhận thanh toán & gia hạn
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {/* Current session info */}
        <div className="rounded-xl bg-[#F7F7F4] border border-[#E5E8E5] p-4 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <span className="text-[#626B66]">Gói hiện tại</span>
            <p className="mt-0.5 text-sm font-semibold text-[#252B28]">
              {currentPkg.name}
            </p>
          </div>
          <div>
            <span className="text-[#626B66]">Đã sử dụng</span>
            <p className="mt-0.5 text-sm font-mono font-bold text-[#252B28] tabular-nums">
              {formatDuration(elapsedMs)}
            </p>
          </div>
          <div>
            <span className="text-[#626B66]">Thời gian còn lại</span>
            <p className="mt-0.5 text-sm font-semibold text-[#274A39] tabular-nums">
              {formatRemainingLabel(remainingMs)}
            </p>
          </div>
        </div>

        {/* Select extension package */}
        <div>
          <label className="block text-sm font-semibold text-[#1E2521] mb-2">
            Chọn gói gia hạn
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
            {PACKAGE_CODES.map((code) => {
              const pkg = SERVICE_PACKAGES[code];
              const selected = packageCode === code;
              const hoursLabel =
                code === '1h' ? '1 tiếng' : code === '2h' ? '2 tiếng' : '3 tiếng';
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => setPackageCode(code)}
                  className={cn(
                    'rounded-xl border p-3 sm:p-3.5 text-left transition-colors cursor-pointer flex sm:block items-center justify-between gap-2',
                    selected
                      ? 'border-[#315C48] bg-[#E9F0EA]/70 ring-1 ring-[#315C48]'
                      : 'border-[#E4E6E1] bg-white hover:border-[#C2CEC5]'
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[13px] sm:text-sm font-semibold text-[#252B28] whitespace-nowrap">
                      <Clock className="hidden sm:inline h-3.5 w-3.5 text-[#315C48] shrink-0" />
                      +{hoursLabel}
                    </span>
                    {selected && (
                      <span className="h-5 w-5 rounded-full bg-[#315C48] text-white inline-flex items-center justify-center shrink-0">
                        <Check className="h-3 w-3" />
                      </span>
                    )}
                  </div>
                  <p className="sm:mt-2 text-lg sm:text-xl font-bold text-[#315C48] tabular-nums">
                    {formatVND(pkg.price_vnd)}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Quantity (for couples / groups sharing 1 card) */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E6E9E6] bg-white px-4 py-3">
          <div>
            <div className="text-sm font-medium text-[#252B28]">Số lượng suất / phiếu</div>
            <div className="text-xs text-[#626B66]">
              Khách đi cặp hoặc nhóm dùng chung 1 thẻ thì tăng số lượng
            </div>
          </div>
          <div className="inline-flex items-center gap-2 shrink-0">
            <button
              type="button"
              aria-label="Giảm số lượng"
              disabled={quantity <= 1}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-[#D4D9D3] bg-[#FAF9F6] text-[#1E2521] hover:bg-[#EFEFE9] disabled:opacity-40 cursor-pointer"
            >
              <Minus className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="w-8 text-center text-base font-bold text-[#1E2521] tabular-nums">
              {quantity}
            </span>
            <button
              type="button"
              aria-label="Tăng số lượng"
              disabled={quantity >= 20}
              onClick={() => setQuantity((q) => Math.min(20, q + 1))}
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-[#D4D9D3] bg-[#FAF9F6] text-[#1E2521] hover:bg-[#EFEFE9] disabled:opacity-40 cursor-pointer"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Payment method */}
        <div>
          <label className="block text-sm font-semibold text-[#1E2521] mb-2">
            Phương thức thanh toán
          </label>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                { value: 'cash', label: 'Tiền mặt', icon: Banknote },
                { value: 'transfer', label: 'Chuyển khoản', icon: Landmark },
              ] as const
            ).map(({ value, label, icon: Icon }) => {
              const selected = paymentMethod === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPaymentMethod(value)}
                  className={cn(
                    'flex items-center justify-center gap-1.5 sm:gap-2.5 rounded-xl border px-3 sm:px-4 py-3 text-[13px] sm:text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer',
                    selected
                      ? 'border-[#315C48] bg-[#E9F0EA]/70 text-[#254737] ring-1 ring-[#315C48]'
                      : 'border-[#E4E6E1] bg-white text-[#4A534E] hover:border-[#C2CEC5]'
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Extension summary with old -> new expiry */}
        <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-4 space-y-2 text-sm">
          <div className="text-xs font-semibold text-[#5A645E]">
            Tổng kết gia hạn
          </div>
          <div className="flex justify-between">
            <span className="text-[#626B66]">Mã thẻ</span>
            <span className="font-semibold text-[#252B28] tabular-nums">
              Thẻ {activeMica.mica_code}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#626B66]">Gói gia hạn</span>
            <span className="font-semibold text-[#252B28]">{extDisplayLabel}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#626B66]">Phương thức</span>
            <span className="font-semibold text-[#252B28]">
              {PAYMENT_METHOD_LABELS[paymentMethod]}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-[#626B66]">Giờ kết thúc</span>
            <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums">
              <span className="text-[#626B66]">
                {formatTimeHCM(session.expires_at)}
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-[#315C48]" />
              <span className="text-[#315C48] font-bold">
                {formatTimeHCM(projectedNewExpiresIso)}
              </span>
            </span>
          </div>
          <div className="pt-2 mt-2 border-t border-[#E2E6E2] flex justify-between items-baseline">
            <span className="font-semibold text-[#252B28]">Số tiền cần thu</span>
            <span className="text-lg font-bold text-[#315C48] tabular-nums">
              {formatVND(totalVnd)}
            </span>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
          >
            {errorMsg}
          </div>
        )}
      </div>
    </Modal>
  );
}
