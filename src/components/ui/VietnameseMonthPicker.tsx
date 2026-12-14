'use client';

import React, { useMemo } from 'react';
import { getHCMDateKey, serverClock } from '@/lib/time';
import { cn } from '@/lib/utils';

const MONTH_OPTIONS = Array.from({ length: 12 }, (_, idx) => idx + 1);

interface VietnameseMonthPickerProps {
  /** Period string in YYYY-MM format */
  value: string;
  onChange: (nextPeriodMonth: string) => void;
  className?: string;
  selectClassName?: string;
  ariaLabelPrefix?: string;
}

export function VietnameseMonthPicker({
  value,
  onChange,
  className,
  selectClassName,
  ariaLabelPrefix = 'Kỳ',
}: VietnameseMonthPickerProps) {
  const currentYear = useMemo(
    () => Number(getHCMDateKey(serverClock.nowDate()).slice(0, 4)) || 2026,
    []
  );

  const [rawYear, rawMonth] = value.split('-');
  const parsedYear = Number(rawYear) || currentYear;
  const parsedMonth = Math.min(12, Math.max(1, Number(rawMonth) || 1));

  const yearOptions = useMemo(() => {
    const minYear = Math.min(parsedYear, currentYear - 2);
    const maxYear = Math.max(parsedYear, currentYear + 1);
    const years: number[] = [];
    for (let y = minYear; y <= maxYear; y++) {
      years.push(y);
    }
    return years;
  }, [parsedYear, currentYear]);

  const emitChange = (nextYear: number, nextMonth: number) => {
    const mm = String(nextMonth).padStart(2, '0');
    onChange(`${nextYear}-${mm}`);
  };

  const baseSelectClass = cn(
    'rounded-xl border border-[#DCE0DB] bg-white px-3 py-2 text-sm text-[#1E2521] tabular-nums focus:border-[#315C48] focus:outline-none focus:ring-2 focus:ring-[#315C48]/15 cursor-pointer',
    selectClassName
  );

  return (
    <div className={cn('grid grid-cols-2 sm:inline-flex items-center gap-2', className)}>
      <select
        value={parsedMonth}
        onChange={(e) => emitChange(parsedYear, Number(e.target.value))}
        aria-label={`${ariaLabelPrefix} — Chọn tháng`}
        className={baseSelectClass}
      >
        {MONTH_OPTIONS.map((m) => (
          <option key={m} value={m}>
            Tháng {m}
          </option>
        ))}
      </select>
      <select
        value={parsedYear}
        onChange={(e) => emitChange(Number(e.target.value), parsedMonth)}
        aria-label={`${ariaLabelPrefix} — Chọn năm`}
        className={baseSelectClass}
      >
        {yearOptions.map((y) => (
          <option key={y} value={y}>
            Năm {y}
          </option>
        ))}
      </select>
    </div>
  );
}
