'use client';

import React, { useEffect, useState } from 'react';
import { Banknote, Check, Landmark, Minus, Plus } from 'lucide-react';
import { DashboardMica, PackageCode, PaymentMethod, Receipt } from '@/types/database';
import { generateUuid, PACKAGE_CODES, SERVICE_PACKAGES } from '@/lib/constants';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import { formatVND } from '@/lib/money';
import { useStartSessionMutation } from '@/features/micas/hooks';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/ToastProvider';
import { cn } from '@/lib/utils';

interface StartSessionDialogProps {
  mica: DashboardMica | null;
  onClose: () => void;
  onSuccess: (receipt: Receipt) => void;
}

export function StartSessionDialog({
  mica,
  onClose,
  onSuccess,
}: StartSessionDialogProps) {
  const [cachedMica, setCachedMica] = useState<DashboardMica | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [packageCode, setPackageCode] = useState<PackageCode>('2h');
  const [quantity, setQuantity] = useState<number>(1);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const startMutation = useStartSessionMutation();
  const { showToast } = useToast();

  useEffect(() => {
    if (mica) {
      setCachedMica(mica);
      setCustomerName('');
      setPackageCode('2h');
      setQuantity(1);
      setPaymentMethod('cash');
      setIdempotencyKey(generateUuid());
      setErrorMsg(null);
    }
  }, [mica]);

  const activeMica = mica ?? cachedMica;
  if (!activeMica) return null;

  const selectedPkg = SERVICE_PACKAGES[packageCode];
  const totalVnd = selectedPkg.price_vnd * quantity;
  const pkgDisplayLabel =
    quantity > 1 ? `${selectedPkg.name} × ${quantity}` : selectedPkg.name;

  const handleConfirm = async () => {
    setErrorMsg(null);
    const trimmedName = customerName.trim();
    if (!trimmedName) {
      setErrorMsg('Vui lòng nhập tên khách hàng trước khi mở thẻ.');
      return;
    }
    try {
      const result = await startMutation.mutateAsync({
        mica_id: activeMica.mica_id,
        package_code: packageCode,
        payment_method: paymentMethod,
        idempotency_key: idempotencyKey || generateUuid(),
        quantity,
        customer_name: trimmedName,
      });
      showToast({
        kind: 'success',
        title: trimmedName
          ? `Đã mở Thẻ ${activeMica.mica_code} — ${trimmedName}`
          : `Đã mở Thẻ ${activeMica.mica_code}`,
        description: `${pkgDisplayLabel}, ${formatVND(totalVnd)} (${PAYMENT_METHOD_LABELS[paymentMethod]})`,
      });
      onClose();
      onSuccess(result.receipt);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể mở thẻ. Vui lòng thử lại.'
      );
    }
  };

  return (
    <Modal
      open={Boolean(mica)}
      onClose={onClose}
      title={`Mở thẻ: Thẻ ${activeMica.mica_code}`}
      preventBackdropClose={startMutation.isPending}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={startMutation.isPending}
            className="w-full sm:w-auto"
          >
            Hủy
          </Button>
          <Button
            variant="primary"
            onClick={handleConfirm}
            loading={startMutation.isPending}
            className="w-full sm:w-auto"
          >
            Xác nhận thanh toán & mở thẻ
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {/* Required customer name */}
        <div>
          <label
            htmlFor="start-session-customer-name"
            className="block text-sm font-medium text-[#252B28] mb-1.5"
          >
            Tên khách hàng <span className="text-[#B83232]">*</span>
          </label>
          <input
            id="start-session-customer-name"
            type="text"
            required
            maxLength={100}
            value={customerName}
            onChange={(e) => {
              setCustomerName(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="VD: Anh Minh, Chị Lan…"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] placeholder:text-[#8E9691] focus:border-[#315C48] focus:outline-none focus:ring-2 focus:ring-[#315C48]/15"
          />
        </div>

        {/* Step 1: Select package */}
        <div>
          <label className="block text-sm font-medium text-[#252B28] mb-2">
            Chọn gói dịch vụ
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
            {PACKAGE_CODES.map((code) => {
              const pkg = SERVICE_PACKAGES[code];
              const selected = packageCode === code;
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => setPackageCode(code)}
                  className={cn(
                    'rounded-xl border p-3.5 sm:p-4 text-left transition-colors cursor-pointer flex sm:block items-center justify-between gap-2',
                    selected
                      ? 'border-[#315C48] bg-[#E9F0EA]/60'
                      : 'border-[#E6E9E6] bg-white hover:border-[#C2CEC5]'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#252B28] whitespace-nowrap">
                      {pkg.name}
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

        {/* Step 1.5: Quantity (for couples / groups sharing 1 card) */}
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

        {/* Step 2: Payment method */}
        <div>
          <label className="block text-sm font-medium text-[#252B28] mb-2">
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
                    'flex items-center justify-center gap-1.5 sm:gap-2 rounded-xl border px-3 sm:px-4 py-3 text-[13px] sm:text-sm font-medium whitespace-nowrap transition-colors cursor-pointer',
                    selected
                      ? 'border-[#315C48] bg-[#E9F0EA]/60 text-[#254737] font-semibold'
                      : 'border-[#E6E9E6] bg-white text-[#4A534E] hover:border-[#C2CEC5]'
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Summary */}
        <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] px-4 py-3.5 flex items-center justify-between gap-4">
          <div className="space-y-0.5 text-sm">
            <div className="font-semibold text-[#1F2622]">
              Thẻ {activeMica.mica_code} ({pkgDisplayLabel})
              {customerName.trim() ? ` — ${customerName.trim()}` : ''}
            </div>
            <div className="text-xs text-[#5E6762]">
              Thanh toán bằng {PAYMENT_METHOD_LABELS[paymentMethod]}
            </div>
          </div>
          <span className="text-lg font-bold text-[#315C48] tabular-nums shrink-0">
            {formatVND(totalVnd)}
          </span>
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
