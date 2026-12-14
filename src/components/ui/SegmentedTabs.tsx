'use client';

import React from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  mobileLabel?: string;
}

interface SegmentedTabsProps<T extends string> {
  layoutId: string;
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  surface?: 'white' | 'muted';
  className?: string;
}

export function SegmentedTabs<T extends string>({
  layoutId,
  options,
  value,
  onChange,
  ariaLabel,
  surface = 'white',
  className,
}: SegmentedTabsProps<T>) {
  const isCompactBar = options.length <= 3;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        isCompactBar
          ? cn(
              'grid w-full sm:inline-flex sm:w-auto max-w-full items-center gap-0.5 rounded-lg p-1 self-start',
              options.length === 2 ? 'grid-cols-2' : 'grid-cols-3',
              surface === 'white'
                ? 'bg-white border border-[#E4E6E1]'
                : 'bg-[#EFEFE9] border border-transparent'
            )
          : cn(
              // On mobile, 4+ tabs render as clean individual chips (no awkward empty-hole wrapper);
              // on desktop/tablet (sm:+), they unify into a single segmented bar.
              'flex flex-wrap gap-1.5 sm:inline-flex sm:flex-nowrap sm:gap-0.5 max-w-full items-center sm:rounded-lg sm:p-1 self-start',
              surface === 'white'
                ? 'sm:bg-white sm:border sm:border-[#E4E6E1]'
                : 'sm:bg-[#EFEFE9] sm:border sm:border-transparent'
            ),
        className
      )}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            role="tab"
            aria-selected={active}
            type="button"
            onClick={() => onChange(opt.id)}
            className={cn(
              'relative shrink-0 whitespace-nowrap rounded-md py-1.5 text-xs sm:text-[13px] font-medium transition-colors cursor-pointer select-none text-center',
              isCompactBar
                ? 'px-2 sm:px-3'
                : cn(
                    'px-3 border sm:border-transparent',
                    active
                      ? 'border-[#315C48] sm:border-transparent'
                      : 'bg-white border-[#E4E6E1] sm:bg-transparent'
                  ),
              active ? 'text-white' : 'text-[#5A645E] hover:text-[#1E2521]'
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                className="absolute inset-0 rounded-md bg-[#315C48]"
              />
            )}
            <span className="relative z-10">
              {opt.mobileLabel ? (
                <>
                  <span className="sm:hidden">{opt.mobileLabel}</span>
                  <span className="hidden sm:inline">{opt.label}</span>
                </>
              ) : (
                opt.label
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
