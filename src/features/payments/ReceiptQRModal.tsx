'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import QRCode from 'qrcode';
import { ExternalLink, QrCode } from 'lucide-react';
import { Receipt } from '@/types/database';
import { formatVND } from '@/lib/money';
import { formatDateTimeHCM } from '@/lib/time';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { SuccessCheckAnimation } from '@/components/ui/SuccessCheckAnimation';
import { MicaTagIcon } from '@/components/ui/MicaTagIcon';

interface ReceiptQRModalProps {
  receipt: Receipt | null;
  isJustPaid?: boolean;
  onClose: () => void;
}

export function ReceiptQRModal({
  receipt,
  isJustPaid = false,
  onClose,
}: ReceiptQRModalProps) {
  const [cachedReceipt, setCachedReceipt] = useState<Receipt | null>(null);
  const [svgMarkup, setSvgMarkup] = useState<string>('');

  useEffect(() => {
    if (!receipt) return;
    setCachedReceipt(receipt);

    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://coffeetime.vn';
    const url = `${origin}/r/${receipt.access_token}`;

    let cancelled = false;
    QRCode.toString(url, {
      type: 'svg',
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#252B28',
        light: '#FFFFFF',
      },
    })
      .then((svg) => {
        if (!cancelled) setSvgMarkup(svg);
      })
      .catch(() => {
        if (!cancelled) setSvgMarkup('');
      });

    return () => {
      cancelled = true;
    };
  }, [receipt]);

  const activeReceipt = receipt ?? cachedReceipt;
  if (!activeReceipt) return null;

  const snap = activeReceipt.snapshot;
  const isExtension = snap.transaction_type === 'extension';

  return (
    <Modal
      open={Boolean(receipt)}
      onClose={onClose}
      title={isJustPaid ? 'Thanh toán thành công' : 'Phiếu xác nhận thanh toán'}
      subtitle={
        isJustPaid
          ? 'Đưa mã QR dưới đây để khách quét xem và tải phiếu xác nhận điện tử.'
          : 'Mở lại mã QR gốc của giao dịch đã lưu (không tạo giao dịch mới).'
      }
      maxWidthClass="sm:max-w-lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} className="w-full sm:w-auto">
            Đóng
          </Button>
          <Link
            href={`/r/${activeReceipt.access_token}`}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full sm:w-auto"
          >
            <Button
              variant="primary"
              className="w-full"
              leftIcon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
            >
              Xem phiếu đầy đủ
            </Button>
          </Link>
        </>
      }
    >
      <div className="space-y-5">
        {isJustPaid && (
          <div className="flex items-center gap-3.5 rounded-xl bg-[#EEF5F0] border border-[#CFE0D5] px-4 py-3">
            <SuccessCheckAnimation size="md" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#1E3B2D]">
                Thanh toán đã được ghi nhận
              </p>
              <p className="mt-0.5 text-xs text-[#3C5849]">
                {isExtension
                  ? `Đã gia hạn ${snap.package_name} cho Thẻ ${snap.mica_code}`
                  : `Đã mở ${snap.package_name} cho Thẻ ${snap.mica_code}`}
              </p>
            </div>
          </div>
        )}

        {/* Prominent QR Code area — single clean frame, zero ghost shadow */}
        <div className="flex flex-col items-center rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] px-5 py-5">
          <div className="rounded-lg bg-white p-3">
            {svgMarkup ? (
              <div
                className="w-52 h-52 sm:w-56 sm:h-56 [&>svg]:w-full [&>svg]:h-full"
                dangerouslySetInnerHTML={{ __html: svgMarkup }}
                aria-label={`Mã QR phiếu ${snap.receipt_code}`}
              />
            ) : (
              <div className="w-52 h-52 flex items-center justify-center text-[#6C7670]">
                <QrCode className="h-10 w-10" aria-hidden="true" />
              </div>
            )}
          </div>
          <p className="mt-3 text-xs font-medium text-[#1E2521] text-center">
            Quét mã QR để xem & tải phiếu xác nhận (không phải QR chuyển khoản)
          </p>
        </div>

        {/* Receipt details */}
        <div className="rounded-xl bg-white border border-[#E4E6E1] p-4 space-y-2.5 text-sm">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#EEF0EE]">
            <div className="flex items-center gap-2.5">
              <MicaTagIcon code={snap.mica_code} state="active" size="sm" />
              <span className="font-bold text-base text-[#1F2622] tabular-nums">
                Thẻ {snap.mica_code}
              </span>
            </div>
            <StatusBadge kind={snap.transaction_type} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-2 gap-x-4 text-xs sm:text-sm">
            <div className="flex justify-between sm:flex-col">
              <span className="text-[#626B66] text-xs">Mã phiếu</span>
              <span className="font-mono font-semibold text-[#252B28]">
                {snap.receipt_code}
              </span>
            </div>
            <div className="flex justify-between sm:flex-col">
              <span className="text-[#626B66] text-xs">Mã giao dịch</span>
              <span className="font-mono font-semibold text-[#252B28]">
                {snap.tx_code}
              </span>
            </div>
            <div className="flex justify-between sm:flex-col">
              <span className="text-[#626B66] text-xs">Mã lượt</span>
              <span className="font-mono font-medium text-[#252B28]">
                {snap.session_code}
              </span>
            </div>
            <div className="flex justify-between sm:flex-col">
              <span className="text-[#626B66] text-xs">Gói dịch vụ</span>
              <span className="font-semibold text-[#252B28]">{snap.package_name}</span>
            </div>
            <div className="flex justify-between sm:flex-col">
              <span className="text-[#626B66] text-xs">Phương thức</span>
              <span className="font-medium text-[#252B28]">
                {PAYMENT_METHOD_LABELS[snap.payment_method]}
              </span>
            </div>
            <div className="flex justify-between sm:flex-col">
              <span className="text-[#626B66] text-xs">Thời điểm thanh toán</span>
              <span className="font-medium text-[#252B28] tabular-nums">
                {formatDateTimeHCM(snap.paid_at)}
              </span>
            </div>
          </div>

          <div className="pt-2.5 mt-1 border-t border-[#EEF0EE] space-y-1.5 text-xs sm:text-sm">
            {isExtension && (
              <div className="flex justify-between gap-2">
                <span className="text-[#626B66]">Bắt đầu ban đầu</span>
                <span className="font-medium text-[#252B28] tabular-nums">
                  {formatDateTimeHCM(snap.session_started_at)}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-[#626B66]">
                {isExtension ? 'Bắt đầu áp dụng gói gia hạn' : 'Bắt đầu áp dụng gói'}
              </span>
              <span className="font-semibold text-[#252B28] tabular-nums">
                {formatDateTimeHCM(snap.period_start)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[#626B66]">
                {isExtension ? 'Kết thúc gói gia hạn' : 'Kết thúc gói'}
              </span>
              <span className="font-semibold text-[#315C48] tabular-nums">
                {formatDateTimeHCM(snap.period_end)}
              </span>
            </div>
          </div>

          <div className="pt-2.5 mt-1 border-t border-[#EEF0EE] flex justify-between items-baseline">
            <span className="font-semibold text-[#252B28]">Số tiền thanh toán</span>
            <span className="text-xl font-bold text-[#315C48] tabular-nums">
              {formatVND(snap.amount_vnd)}
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
