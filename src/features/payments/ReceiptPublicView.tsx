'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { AlertCircle, Coffee, Download, FileCheck2, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import { Receipt } from '@/types/database';
import { dataRepository } from '@/lib/data/repository';
import { AppHttpError, deduplicateErrorCopy, normalizeClientError } from '@/lib/net/fetchClient';
import { formatVND } from '@/lib/money';
import { formatDateTimeHCM } from '@/lib/time';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';

type ReceiptLoadState =
  | { status: 'loading' }
  | { status: 'not_found' }
  | { status: 'network_error'; message: string }
  | { status: 'server_error'; message: string }
  | { status: 'ready'; receipt: Receipt };

export function ReceiptPublicView({ token }: { token: string }) {
  const [state, setState] = useState<ReceiptLoadState>({ status: 'loading' });
  const [retrying, setRetrying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const loadReceipt = useCallback(async () => {
    try {
      const found = await dataRepository.getReceiptByToken(token);
      if (!found) {
        setState({ status: 'not_found' });
      } else {
        setState({ status: 'ready', receipt: found });
      }
    } catch (err) {
      if (err instanceof AppHttpError && (err.isNetworkError || err.isTimeout)) {
        setState({
          status: 'network_error',
          message: err.message,
        });
      } else {
        setState({
          status: 'server_error',
          message: normalizeClientError(
            err,
            'Hệ thống đang gặp sự cố tạm thời khi tải phiếu. Vui lòng thử lại sau vài giây.'
          ),
        });
      }
    }
  }, [token]);

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    void dataRepository
      .getReceiptByToken(token)
      .then((found) => {
        if (!active) return;
        setState(found ? { status: 'ready', receipt: found } : { status: 'not_found' });
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof AppHttpError && (err.isNetworkError || err.isTimeout)) {
          setState({ status: 'network_error', message: err.message });
        } else {
          setState({
            status: 'server_error',
            message: normalizeClientError(
              err,
              'Hệ thống đang gặp sự cố tạm thời khi tải phiếu. Vui lòng thử lại sau vài giây.'
            ),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [token]);

  const receipt = state.status === 'ready' ? state.receipt : null;

  const renderFallbackReceiptPngBlob = async (): Promise<Blob | null> => {
    if (!receipt) return null;
    const s = receipt.snapshot;
    const isExt = s.transaction_type === 'extension';
    const canvas = document.createElement('canvas');
    const W = 760;
    const rows: Array<[string, string]> = [
      ...(s.customer_name ? [['Khách hàng', s.customer_name] as [string, string]] : []),
      ['Mã phiếu', s.receipt_code],
      ['Mã thẻ', `Thẻ ${s.mica_code}`],
      ['Gói dịch vụ', s.package_name],
      ['Phương thức', PAYMENT_METHOD_LABELS[s.payment_method]],
      ['Thanh toán lúc', formatDateTimeHCM(s.paid_at)],
      [isExt ? 'Giờ bắt đầu gia hạn' : 'Giờ bắt đầu', formatDateTimeHCM(s.period_start)],
      [isExt ? 'Giờ kết thúc mới' : 'Giờ kết thúc', formatDateTimeHCM(s.period_end)],
    ];
    const H = 380 + rows.length * 46 + 120;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    // Brand header
    ctx.fillStyle = '#315C48';
    ctx.fillRect(0, 0, W, 150);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(s.shop_name, W / 2, 62);
    ctx.font = '18px sans-serif';
    ctx.fillStyle = '#E6F0EA';
    ctx.fillText(s.shop_address, W / 2, 98);
    ctx.fillText(`SĐT: ${s.shop_hotline}`, W / 2, 126);

    // Amount
    ctx.fillStyle = '#626B66';
    ctx.font = '20px sans-serif';
    ctx.fillText('Phiếu xác nhận thanh toán điện tử', W / 2, 200);
    ctx.fillStyle = '#252B28';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText(formatVND(s.amount_vnd), W / 2, 260);
    ctx.fillStyle = '#315C48';
    ctx.font = '600 20px sans-serif';
    ctx.fillText(isExt ? 'Gia hạn thêm giờ' : 'Mua gói mới', W / 2, 298);

    // Divider
    ctx.strokeStyle = '#E5E8E5';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(48, 326);
    ctx.lineTo(W - 48, 326);
    ctx.stroke();

    // Rows
    let y = 374;
    for (const [label, value] of rows) {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#626B66';
      ctx.font = '22px sans-serif';
      ctx.fillText(label, 52, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = label.includes('kết thúc') ? '#315C48' : '#252B28';
      ctx.font = label.includes('kết thúc') || label === 'Khách hàng' ? 'bold 22px sans-serif' : '600 22px sans-serif';
      ctx.fillText(value, W - 52, y);
      y += 46;
    }

    // Footer thank you
    ctx.fillStyle = '#EFF5F0';
    ctx.fillRect(48, y + 8, W - 96, 82);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#1E3B2D';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(`Cảm ơn quý khách đã ghé ${s.shop_name}!`, W / 2, y + 46);
    ctx.fillStyle = '#3C5849';
    ctx.font = '17px sans-serif';
    ctx.fillText('Phiếu xác nhận thanh toán điện tử, không phải hóa đơn thuế GTGT.', W / 2, y + 74);

    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
  };

  const handleDownloadPng = async () => {
    if (!cardRef.current || !receipt) return;
    setDownloading(true);
    try {
      const fileName = `CaPheHocBai-${receipt.snapshot.receipt_code}.png`;
      let blob: Blob | null = null;
      try {
        const dataUrl = await toPng(cardRef.current, {
          cacheBust: true,
          pixelRatio: 2,
          backgroundColor: '#FFFFFF',
        });
        const res = await fetch(dataUrl);
        blob = await res.blob();
      } catch {
        blob = await renderFallbackReceiptPngBlob();
      }

      if (!blob) {
        window.print();
        return;
      }

      // Only use Web Share API on iOS (which has "Save Image"); Android Chrome downloads PNG directly
      const isIOS =
        typeof navigator !== 'undefined' &&
        /iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (isIOS && typeof navigator.share === 'function' && typeof File !== 'undefined') {
        try {
          const file = new File([blob], fileName, { type: 'image/png' });
          if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: `Phiếu thanh toán ${receipt.snapshot.receipt_code}`,
            });
            return;
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }

      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = fileName;
      link.href = blobUrl;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch {
      window.print();
    } finally {
      setDownloading(false);
    }
  };

  if (state.status === 'loading') {
    return (
      <div className="min-h-screen bg-[#F5F4EF] flex items-center justify-center p-4">
        <div className="text-sm text-[#5A645E]">Đang tải phiếu xác nhận thanh toán…</div>
      </div>
    );
  }

  if (state.status === 'network_error' || state.status === 'server_error') {
    const isNet = state.status === 'network_error';
    const heading = isNet ? 'Không thể kết nối mạng' : 'Chưa thể tải phiếu thanh toán';
    const bodyText = deduplicateErrorCopy(heading, state.message);
    return (
      <div className="min-h-screen bg-[#F5F4EF] flex items-center justify-center p-4">
        <div
          role="alert"
          className="w-full max-w-md rounded-xl bg-white border border-[#E8C5C5] p-6 text-center space-y-3"
        >
          <div className="mx-auto h-11 w-11 rounded-full bg-[#FDF0F0] text-[#B83232] flex items-center justify-center">
            {isNet ? (
              <WifiOff className="h-5 w-5" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <h1 className="font-display text-xl font-semibold text-[#1E2521]">
            {heading}
          </h1>
          <p className="text-sm text-[#5A645E] leading-relaxed">
            {bodyText}
          </p>
          <div className="pt-1">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={retrying}
              leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              onClick={() => {
                setRetrying(true);
                void loadReceipt().finally(() => setRetrying(false));
              }}
            >
              {retrying ? 'Đang tải lại…' : 'Thử lại'}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (state.status === 'not_found' || !receipt) {
    return (
      <div className="min-h-screen bg-[#F5F4EF] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-xl bg-white border border-[#E4E6E1] p-6 text-center">
          <div className="mx-auto h-11 w-11 rounded-xl bg-[#FDF0F0] text-[#B83232] flex items-center justify-center">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 font-display text-xl font-semibold text-[#1E2521]">
            Không tìm thấy phiếu thanh toán
          </h1>
          <p className="mt-1.5 text-sm text-[#5A645E] leading-relaxed">
            Đường dẫn phiếu không tồn tại hoặc mã QR không hợp lệ. Vui lòng yêu cầu nhân viên quầy mở lại mã QR chính xác.
          </p>
        </div>
      </div>
    );
  }

  const snap = receipt.snapshot;
  const isExtension = snap.transaction_type === 'extension';

  return (
    <div className="min-h-screen bg-[#F5F4EF] py-6 px-4 sm:py-10 flex flex-col items-center">
      <div className="w-full max-w-md space-y-4">
        {/* Printable / Downloadable Receipt Card — crisp border, zero ghost shadow */}
        <div
          ref={cardRef}
          className="rounded-2xl bg-white border border-[#E4E6E1] overflow-hidden"
        >
          {/* Brand Header */}
          <div className="bg-[#315C48] text-white px-6 py-5 text-center">
            <div className="mx-auto h-11 w-11 rounded-xl bg-white/15 flex items-center justify-center">
              <Coffee className="h-5 w-5 text-white" aria-hidden="true" />
            </div>
            <h1 className="mt-2.5 font-display text-[22px] font-semibold tracking-[-0.01em]">
              {snap.shop_name}
            </h1>
            <p className="mt-0.5 text-xs text-white/80">{snap.shop_address}</p>
            <p className="text-xs text-white/80 tabular-nums">Điện thoại: {snap.shop_hotline}</p>
          </div>

          {/* Receipt Body */}
          <div className="p-6 space-y-5">
            <div className="text-center space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#315C48]">
                <FileCheck2 className="h-4 w-4" />
                Phiếu xác nhận thanh toán điện tử
              </div>
              <div className="text-3xl font-bold text-[#252B28] tabular-nums">
                {formatVND(snap.amount_vnd)}
              </div>
              <div className="flex justify-center pt-1">
                <StatusBadge kind={snap.transaction_type} />
              </div>
            </div>

            <div className="border-t border-[#ECEEE9]" />

            <dl className="space-y-2.5 text-sm">
              {snap.customer_name && (
                <div className="flex justify-between gap-4">
                  <dt className="text-[#626B66] shrink-0">Khách hàng</dt>
                  <dd className="font-semibold text-[#252B28] text-right">
                    {snap.customer_name}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-[#626B66] shrink-0">Mã hóa đơn</dt>
                <dd className="font-mono font-semibold text-[#252B28] text-right break-all">
                  {snap.tx_code}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#626B66]">Thẻ</dt>
                <dd className="font-bold text-[#252B28] tabular-nums">
                  Thẻ {snap.mica_code}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#626B66]">Gói dịch vụ</dt>
                <dd className="font-semibold text-[#252B28]">{snap.package_name}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#626B66]">Phương thức</dt>
                <dd className="font-medium text-[#252B28]">
                  {PAYMENT_METHOD_LABELS[snap.payment_method]}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-[#626B66]">Thanh toán lúc</dt>
                <dd className="font-medium text-[#252B28] tabular-nums text-right">
                  {formatDateTimeHCM(snap.paid_at)}
                </dd>
              </div>
            </dl>

            <div className="rounded-xl bg-[#F7F7F4] border border-[#E5E8E5] p-3.5 space-y-2 text-xs sm:text-sm">
              {isExtension && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#626B66]">Giờ vào ban đầu</span>
                  <span className="font-medium text-[#252B28] tabular-nums">
                    {formatDateTimeHCM(snap.session_started_at)}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-[#626B66]">
                  {isExtension ? 'Giờ bắt đầu gia hạn' : 'Giờ bắt đầu'}
                </span>
                <span className="font-semibold text-[#252B28] tabular-nums">
                  {formatDateTimeHCM(snap.period_start)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#626B66]">
                  {isExtension ? 'Giờ kết thúc mới' : 'Giờ kết thúc'}
                </span>
                <span className="font-bold text-[#315C48] tabular-nums">
                  {formatDateTimeHCM(snap.period_end)}
                </span>
              </div>
            </div>

            {/* Prominent, warm thank-you block separated from legal disclaimer */}
            <div className="rounded-xl bg-[#EFF5F0] border border-[#D4E3D8] px-4 py-3.5 text-center space-y-1">
              <p className="font-display text-[16px] font-semibold text-[#1E3B2D]">
                Cảm ơn quý khách đã ghé {snap.shop_name}!
              </p>
              <p className="text-xs text-[#3C5849] leading-relaxed">
                Chúc quý khách có một buổi học tập và làm việc thật tập trung, hiệu quả.
              </p>
            </div>

            <p className="text-[11px] text-[#737B76] text-center leading-relaxed">
              Phiếu xác nhận thanh toán điện tử, không phải hóa đơn thuế GTGT.
            </p>
          </div>
        </div>

        {/* Download CTA */}
        <Button
          variant="primary"
          size="lg"
          className="w-full"
          loading={downloading}
          onClick={handleDownloadPng}
          leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
        >
          Lưu ảnh phiếu về máy
        </Button>
      </div>
    </div>
  );
}
