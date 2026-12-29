'use client';

import React from 'react';
import { SlidingNumber } from '@/components/ui/SlidingNumber';

interface MicaStatsProps {
  total: number;
  active: number;
  available: number;
  warningCount: number;
  overdueCount?: number;
}

export function MicaStats({
  total,
  active,
  available,
  warningCount,
  overdueCount = 0,
}: MicaStatsProps) {
  const occupancyPct = Math.round((active / Math.max(1, total)) * 100);

  return (
    <section
      aria-label={`Thống kê nhanh ${total} thẻ`}
      className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3.5"
    >
      {/* Card 1: Total Micas */}
      <div className="rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[84px] sm:min-h-[96px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs sm:text-[13px] font-medium text-[#5A645E]">
            Tổng số thẻ
          </span>
          <span className="hidden sm:inline text-xs font-medium text-[#7A837E] tabular-nums">
            Thẻ 01 – {String(total).padStart(2, '0')}
          </span>
        </div>
        <div className="mt-2.5 sm:mt-3 flex items-baseline justify-between gap-2">
          <SlidingNumber
            value={total}
            className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#1E2521] leading-none"
          />
          <span className="sm:hidden text-[11px] font-medium text-[#7A837E] tabular-nums">
            01 – {String(total).padStart(2, '0')}
          </span>
        </div>
      </div>

      {/* Card 2: Active Micas — spans top row on mobile so live occupancy & warnings come first */}
      <div className="col-span-2 sm:col-span-1 order-first sm:order-none rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[88px] sm:min-h-[96px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-[#1E2521]">Đang sử dụng</span>
          {overdueCount > 0 ? (
            <span className="inline-flex items-center rounded-md bg-[#FDF0F0] border border-[#E5B8B8] px-2 py-0.5 text-xs font-semibold text-[#B02A2A] tabular-nums whitespace-nowrap">
              {overdueCount} quá giờ
            </span>
          ) : warningCount > 0 ? (
            <span className="inline-flex items-center rounded-md bg-[#FEF4DF] border border-[#EAC682] px-2 py-0.5 text-xs font-semibold text-[#8E4906] tabular-nums whitespace-nowrap">
              {warningCount} sắp hết giờ
            </span>
          ) : (
            <span className="text-xs font-medium text-[#315C48] tabular-nums whitespace-nowrap">
              {occupancyPct}% công suất
            </span>
          )}
        </div>
        <div className="mt-2.5 sm:mt-3 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <SlidingNumber
              value={active}
              className="text-[28px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#274A39] leading-none"
            />
            {warningCount > 0 && (
              <span className="text-xs text-[#66706A] tabular-nums whitespace-nowrap">
                {occupancyPct}% công suất
              </span>
            )}
          </div>
          <div className="h-1.5 w-full rounded-full bg-[#E8ECE9] overflow-hidden">
            <div
              style={{ width: `${occupancyPct}%` }}
              className="h-full rounded-full bg-[#315C48] transition-[width] duration-300 ease-out"
            />
          </div>
        </div>
      </div>

      {/* Card 3: Available Micas */}
      <div className="rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[84px] sm:min-h-[96px]">
        <span className="text-xs sm:text-[13px] font-medium text-[#5A645E]">Còn trống</span>
        <div className="mt-2.5 sm:mt-3 flex items-baseline justify-between gap-2">
          <SlidingNumber
            value={available}
            className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#1E2521] leading-none"
          />
          <span className="text-[11px] sm:text-xs text-[#7A837E] tabular-nums whitespace-nowrap">
            {100 - occupancyPct}% trống
          </span>
        </div>
      </div>
    </section>
  );
}
