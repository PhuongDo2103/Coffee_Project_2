'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Clock,
  LogOut,
  Plus,
  QrCode,
  ReceiptText,
  Undo2,
  XCircle,
} from 'lucide-react';
import { Receipt } from '@/types/database';
import { SERVICE_PACKAGES } from '@/lib/constants';
import { formatVND } from '@/lib/money';
import {
  formatDateTimeHCM,
  formatDuration,
  formatRemainingLabel,
  formatTimeHCM,
  WARNING_THRESHOLD_MS,
} from '@/lib/time';
import { useLiveNow, useSessionDetail } from '@/features/micas/hooks';
import { Drawer } from '@/components/ui/Drawer';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { MicaTagIcon } from '@/components/ui/MicaTagIcon';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';

interface SessionDetailDrawerProps {
  sessionId: string | null;
  onClose: () => void;
  onOpenReceiptQR: (receipt: Receipt) => void;
  onQuickExtend?: (micaId: number) => void;
  onQuickCheckout?: (micaId: number) => void;
  onQuickCancel?: (micaId: number) => void;
}

export function SessionDetailDrawer({
  sessionId,
  onClose,
  onOpenReceiptQR,
  onQuickExtend,
  onQuickCheckout,
  onQuickCancel,
}: SessionDetailDrawerProps) {
  const [cachedSessionId, setCachedSessionId] = useState<string | null>(null);

  useEffect(() => {
    if (sessionId) {
      setCachedSessionId(sessionId);
    }
  }, [sessionId]);

  const activeSessionId = sessionId ?? cachedSessionId;
  const {
    data: detail,
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useSessionDetail(activeSessionId);
  const nowMs = useLiveNow(1000);

  if (!activeSessionId) return null;

  const session = detail?.session;
  const isActive = session?.status === 'active';
  const remainingMs =
    session && isActive ? Math.max(0, Date.parse(session.expires_at) - nowMs) : 0;
  const isWarning = isActive && remainingMs > 0 && remainingMs <= WARNING_THRESHOLD_MS;

  const elapsedMs = session
    ? Math.max(
        0,
        (isActive
          ? nowMs
          : Date.parse(
              session.checked_out_at ?? session.cancelled_at ?? session.expires_at
            )) - Date.parse(session.started_at)
      )
    : 0;

  return (
    <Drawer
      open={Boolean(sessionId)}
      onClose={onClose}
      title={session ? `Chi tiết Thẻ ${session.mica_code}` : 'Chi tiết lượt sử dụng'}
      subtitle={session ? `Mã lượt: ${session.session_code}` : undefined}
      footer={
        session && isActive && onQuickExtend && onQuickCheckout && onQuickCancel ? (
          <div className="w-full flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
            <Button
              variant="danger-outline"
              size="sm"
              leftIcon={<XCircle className="h-4 w-4" aria-hidden="true" />}
              onClick={() => {
                onClose();
                onQuickCancel(session.mica_id);
              }}
              className="w-full sm:w-auto"
            >
              Hủy lượt
            </Button>
            <div className="grid grid-cols-2 sm:flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<LogOut className="h-4 w-4" aria-hidden="true" />}
                onClick={() => {
                  onClose();
                  onQuickCheckout(session.mica_id);
                }}
                className="w-full sm:w-auto"
              >
                Kết thúc
              </Button>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                onClick={() => {
                  onClose();
                  onQuickExtend(session.mica_id);
                }}
                className="w-full sm:w-auto"
              >
                Gia hạn
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            Đóng
          </Button>
        )
      }
    >
      {isLoading ? (
        <div className="py-10 text-center text-sm text-[#5A645E]">
          Đang tải chi tiết…
        </div>
      ) : isError ? (
        <ErrorStateCard
          compact
          title="Không thể tải chi tiết thẻ"
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : !detail || !session ? (
        <div className="py-10 text-center text-sm text-[#5A645E]">
          Không tìm thấy thông tin lượt sử dụng này.
        </div>
      ) : (
        <div className="space-y-6">
          {/* Status + Time Summary — flat divided panel (zero nested cards) */}
          <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] overflow-hidden">
            <div className="p-4 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-3">
                <MicaTagIcon
                  code={session.mica_code}
                  state={isActive ? (isWarning ? 'warning' : 'active') : 'available'}
                  size="sm"
                />
                <div className="space-y-1">
                  <span className="block text-base font-bold text-[#1E2521] tabular-nums leading-none">
                    Thẻ {session.mica_code}
                  </span>
                  <StatusBadge
                    kind={
                      isActive
                        ? isWarning
                          ? 'warning'
                          : 'active'
                        : session.status
                    }
                  />
                </div>
              </div>
              <span className="text-xs font-medium text-[#4D5651] bg-white border border-[#E4E6E1] rounded-md px-2.5 py-1">
                {SERVICE_PACKAGES[session.current_package_code].name}
                {session.extension_count > 0 && ` (+${session.extension_count} gia hạn)`}
              </span>
            </div>

            <div className="grid grid-cols-2 divide-x divide-[#E4E6E1] border-y border-[#E4E6E1] bg-white">
              <div className="px-4 py-3">
                <div className="text-[11px] font-medium text-[#5A645E] flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Thời gian đã sử dụng
                </div>
                <div className="mt-1 font-mono text-xl font-bold text-[#1E2521] tabular-nums">
                  {formatDuration(elapsedMs)}
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11px] font-medium text-[#5A645E]">
                  {isActive ? 'Thời gian còn lại' : 'Tổng tiền đã thu'}
                </div>
                {isActive ? (
                  <div
                    className={`mt-1 text-base font-bold tabular-nums ${
                      isWarning ? 'text-[#9A5008]' : 'text-[#274A39]'
                    }`}
                  >
                    {formatRemainingLabel(remainingMs)}
                  </div>
                ) : (
                  <div className="mt-1 text-lg font-bold text-[#315C48] tabular-nums">
                    {formatVND(detail.total_paid_vnd)}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 space-y-3">
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-y-2.5 gap-x-4 text-xs">
                {session.customer_name && (
                  <div className="flex justify-between sm:flex-col sm:col-span-2">
                    <dt className="text-[#5A645E]">Khách hàng</dt>
                    <dd className="font-semibold text-[#1E2521]">
                      {session.customer_name}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between sm:flex-col">
                  <dt className="text-[#5A645E]">Giờ bắt đầu</dt>
                  <dd className="font-semibold text-[#1E2521] tabular-nums">
                    {formatDateTimeHCM(session.started_at)}
                  </dd>
                </div>
                <div className="flex justify-between sm:flex-col">
                  <dt className="text-[#5A645E]">Giờ kết thúc</dt>
                  <dd className="font-semibold text-[#1E2521] tabular-nums">
                    {formatDateTimeHCM(session.expires_at)}
                  </dd>
                </div>
                {session.checked_out_at && (
                  <div className="flex justify-between sm:flex-col">
                    <dt className="text-[#5A645E]">Kết thúc lúc</dt>
                    <dd className="font-semibold text-[#1E2521] tabular-nums">
                      {formatDateTimeHCM(session.checked_out_at)}
                    </dd>
                  </div>
                )}
                {session.cancelled_at && (
                  <div className="flex justify-between sm:flex-col">
                    <dt className="text-[#5A645E]">Hủy lúc</dt>
                    <dd className="font-semibold text-[#B42E2E] tabular-nums">
                      {formatDateTimeHCM(session.cancelled_at)}
                    </dd>
                  </div>
                )}
              </dl>

              {session.cancel_reason && (
                <div className="flex items-start gap-2 rounded-lg bg-[#FDF2F2] border border-[#F0C6C6] px-3 py-2.5 text-xs text-[#8E2525]">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <span className="font-semibold">Lý do hủy: </span>
                    {session.cancel_reason}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Payment History & Reopen QR */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-[#1E2521] flex items-center gap-2">
                <ReceiptText className="h-4 w-4 text-[#315C48]" aria-hidden="true" />
                Lịch sử thanh toán ({detail.transactions.length})
              </h3>
              <span className="text-xs font-semibold text-[#315C48] tabular-nums">
                Tổng thu: {formatVND(detail.total_paid_vnd)}
              </span>
            </div>

            <div className="space-y-2.5">
              {detail.transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="rounded-xl bg-white border border-[#E5E8E5] p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-semibold text-[#252B28]">
                          {tx.tx_code}
                        </span>
                        <StatusBadge kind={tx.type} />
                      </div>
                      <p className="text-xs text-[#626B66]">
                        {tx.package_name}, thanh toán lúc{' '}
                        <span className="font-medium text-[#1F2622] tabular-nums">
                          {formatDateTimeHCM(tx.paid_at)}
                        </span>
                      </p>
                    </div>
                    <span className="text-base font-bold text-[#315C48] tabular-nums shrink-0">
                      {formatVND(tx.amount_vnd)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[#F1F3F1] text-xs">
                    <div className="flex items-center gap-2 flex-wrap">
                      <StatusBadge kind={tx.payment_method} />
                      <span className="text-[#4A544E] tabular-nums">
                        Khung giờ: {formatTimeHCM(tx.period_start)} –{' '}
                        {formatTimeHCM(tx.period_end)}
                      </span>
                    </div>

                    {tx.receipt && (
                      <Button
                        variant="subtle"
                        size="sm"
                        leftIcon={<QrCode className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => onOpenReceiptQR(tx.receipt!)}
                      >
                        Hiển thị QR
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Refunds Section (if any) */}
          {detail.refunds.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-[#1E2521] flex items-center gap-2">
                  <Undo2 className="h-4 w-4 text-[#B83232]" aria-hidden="true" />
                  Thông tin hoàn tiền ({detail.refunds.length})
                </h3>
                <span className="text-xs font-semibold text-[#C93B3B] tabular-nums">
                  Tổng hoàn: -{formatVND(detail.total_refunded_vnd)}
                </span>
              </div>

              <div className="space-y-2">
                {detail.refunds.map((ref) => (
                  <div
                    key={ref.id}
                    className="rounded-xl bg-[#FDF6F6] border border-[#F3D1D1] p-3.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#7B2323]">
                        {ref.refund_code}
                      </span>
                      <span className="text-sm font-bold text-[#C93B3B] tabular-nums">
                        -{formatVND(ref.amount_vnd)}
                      </span>
                    </div>
                    <p className="text-[#6E4444] tabular-nums">
                      Thời điểm hoàn: {formatDateTimeHCM(ref.refunded_at)}
                    </p>
                    {ref.note && <p className="text-[#5C3A3A]">Ghi chú: {ref.note}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}
