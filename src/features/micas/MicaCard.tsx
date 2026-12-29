'use client';

import React from 'react';
import { DashboardMica } from '@/types/database';
import {
  formatDuration,
  formatRemainingLabel,
  formatTimeHCM,
  WARNING_THRESHOLD_MS,
} from '@/lib/time';
import { SERVICE_PACKAGES } from '@/lib/constants';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { MicaTagIcon, MicaTagState } from '@/components/ui/MicaTagIcon';
import { cn } from '@/lib/utils';

interface MicaCardProps {
  mica: DashboardMica;
  nowMs: number;
  onStart: (mica: DashboardMica) => void;
  onExtend: (mica: DashboardMica) => void;
  onCheckout: (mica: DashboardMica) => void;
  onCancel: (mica: DashboardMica) => void;
  onOpenDetail: (sessionId: string) => void;
}

export function MicaCard({
  mica,
  nowMs,
  onStart,
  onExtend,
  onCheckout,
  onCancel,
  onOpenDetail,
}: MicaCardProps) {
  const session = mica.active_session;

  // --- AVAILABLE CARD: quiet warm neutral, compact on mobile (no giant empty belly) ---
  if (!session) {
    return (
      <div className="group rounded-xl bg-[#F6F5F0] hover:bg-white border border-[#DDDBD2] hover:border-[#BFC4BD] p-3.5 sm:p-4 transition-colors duration-150 flex flex-col justify-between min-h-0 sm:min-h-[192px]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <MicaTagIcon
              code={mica.mica_code}
              state="available"
              size="md"
              className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5"
            />
            <h3 className="text-[15px] font-semibold text-[#2A332E] tabular-nums leading-tight">
              Thẻ {mica.mica_code}
            </h3>
          </div>
          <StatusBadge kind="available" />
        </div>

        <button
          type="button"
          onClick={() => onStart(mica)}
          className="mt-3.5 sm:mt-5 w-full h-9 rounded-md bg-white border border-[#D4D6CE] group-hover:bg-[#315C48] group-hover:border-[#315C48] hover:bg-[#274A39] text-[#2A332E] group-hover:text-white text-[13px] font-semibold transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.98] cursor-pointer"
        >
          Mở thẻ
        </button>
      </div>
    );
  }

  // --- ACTIVE / WARNING / EXPIRED CARD: clean white surface with focused semantic state ---
  const startedMs = Date.parse(session.started_at);
  const expiresMs = Date.parse(session.expires_at);
  const totalDurationMs = Math.max(1, expiresMs - startedMs);
  const elapsedMs = Math.max(0, nowMs - startedMs);
  const rawRemainingMs = expiresMs - nowMs;
  const remainingMs = Math.max(0, rawRemainingMs);
  const overdueMs = Math.max(0, -rawRemainingMs);
  const progressPct = Math.min(100, Math.max(0, (elapsedMs / totalDurationMs) * 100));

  const isWarning = rawRemainingMs > 0 && rawRemainingMs <= WARNING_THRESHOLD_MS;
  const isExpired = rawRemainingMs <= 0;
  const tagState: MicaTagState = isExpired
    ? 'expired'
    : isWarning
      ? 'warning'
      : 'active';
  const pkg = SERVICE_PACKAGES[session.current_package_code];

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpenDetail(session.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenDetail(session.id);
        }
      }}
      className={cn(
        'group rounded-xl border p-4 transition-colors duration-150 flex flex-col justify-between min-h-[192px] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#315C48]',
        isExpired
          ? 'bg-[#FFF9F9] border-[#E09B9B] hover:border-[#C96E6E]'
          : isWarning
            ? 'bg-white border-[#DFB562] hover:border-[#C89635]'
            : 'bg-white border-[#C5D6CB] hover:border-[#8DB09C]'
      )}
    >
      {/* Top Row: Physical Mica standee + Title/Package + State */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <MicaTagIcon
            code={mica.mica_code}
            state={tagState}
            size="md"
            className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5"
          />
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[#1E2521] tabular-nums leading-tight">
              Thẻ {mica.mica_code}
            </h3>
            <p className="mt-1 text-xs text-[#5A645E] truncate" title={session.customer_name ? `${session.customer_name}, ${pkg.name}` : pkg.name}>
              {session.customer_name && (
                <>
                  <span className="font-medium text-[#274A39]">{session.customer_name}</span>
                  <span>, </span>
                </>
              )}
              {pkg.name}
              {session.extension_count > 0 && (
                <span className="ml-1 font-semibold text-[#315C48]">
                  (+{session.extension_count})
                </span>
              )}
            </p>
          </div>
        </div>
        <StatusBadge kind={tagState} />
      </div>

      {/* Center: Crisp Sans Tabular Timer + Progress Bar + Expiry */}
      <div className="my-3.5">
        <span className="block text-[11px] font-medium text-[#4A544E] mb-1">
          Đã sử dụng
        </span>
        <div
          className={cn(
            'text-[25px] font-bold tracking-[-0.025em] tabular-nums leading-none',
            isExpired
              ? 'text-[#B02A2A]'
              : isWarning
                ? 'text-[#924C06]'
                : 'text-[#1E2521]'
          )}
        >
          {formatDuration(elapsedMs)}
        </div>

        <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#EAE9E2] overflow-hidden">
          <div
            style={{ width: `${progressPct}%` }}
            className={cn(
              'h-full rounded-full transition-[width] duration-500',
              isExpired
                ? 'bg-[#C93636]'
                : isWarning
                  ? 'bg-[#D99A42]'
                  : 'bg-[#315C48]'
            )}
          />
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 text-xs tabular-nums">
          <span className="text-[#5A645E]">
            Kết thúc{' '}
            <strong className="font-semibold text-[#1E2521]">
              {formatTimeHCM(session.expires_at)}
            </strong>
          </span>
          {(isWarning || isExpired) && (
            <span
              className={cn(
                'font-semibold',
                isExpired ? 'text-[#B02A2A]' : 'text-[#924C06]'
              )}
            >
              {isExpired
                ? `Quá giờ ${formatDuration(overdueMs)}`
                : formatRemainingLabel(remainingMs)}
            </span>
          )}
        </div>
      </div>

      {/* Bottom: State-Harmonized Action Row */}
      <div
        className={cn(
          'pt-3 border-t flex items-center gap-1.5',
          isExpired ? 'border-[#F0D5D5]' : isWarning ? 'border-[#F2E3C6]' : 'border-[#ECEBE4]'
        )}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => onExtend(mica)}
          className={cn(
            'flex-1 h-8 rounded-md text-xs font-semibold transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer',
            isExpired
              ? 'bg-white border border-[#E4C2C2] hover:bg-[#FDF2F2] text-[#252B28]'
              : isWarning
                ? 'bg-[#B86A14] hover:bg-[#9A570E] text-white'
                : 'bg-[#315C48] hover:bg-[#274A39] text-white'
          )}
        >
          Gia hạn
        </button>
        <button
          type="button"
          onClick={() => onCheckout(mica)}
          className={cn(
            'flex-1 h-8 rounded-md text-xs font-semibold transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] cursor-pointer',
            isExpired
              ? 'bg-[#B83232] hover:bg-[#9B2424] text-white'
              : 'bg-[#F5F4EE] border border-[#D4D6CE] hover:bg-[#E8E7DF] text-[#1E2521]'
          )}
        >
          Kết thúc
        </button>
        <span className="w-px h-4 bg-[#DCDCD3] mx-0.5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={() => onCancel(mica)}
          className="h-8 px-2.5 rounded-md text-[#B42E2E] hover:bg-[#FDF0F0] text-xs font-semibold transition-[background-color,transform] duration-150 ease-out active:scale-[0.96] cursor-pointer shrink-0"
        >
          Hủy
        </button>
      </div>
    </div>
  );
}
