'use client';

import React from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

export type BadgeKind =
  | 'available'
  | 'active'
  | 'warning'
  | 'expired'
  | 'checked_out'
  | 'cancelled'
  | 'initial'
  | 'extension'
  | 'cash'
  | 'transfer';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium leading-5 whitespace-nowrap',
  {
    variants: {
      kind: {
        // Real operational states (calm neutral available, brand forest active, amber warning, red alert)
        available: 'bg-[#ECECE6] text-[#5B645F]',
        active: 'bg-[#E7F1EA] text-[#224A37]',
        warning: 'bg-[#FEF4DF] text-[#944D08]',
        expired: 'bg-[#FDF0F0] text-[#B02A2A]',
        checked_out: 'bg-[#F0F1EE] text-[#4E5752]',
        cancelled: 'bg-[#FDF0F0] text-[#B02A2A]',
        // Quiet category tags (no status dot — calmer in dense tables)
        initial: 'bg-[#EBF2ED] text-[#264D3A]',
        extension: 'bg-[#FAF2E1] text-[#8E520D]',
        cash: 'bg-[#F2F2EC] text-[#3F4843]',
        transfer: 'bg-[#F2F2EC] text-[#3F4843]',
      },
    },
  }
);

const dotColors: Partial<Record<BadgeKind, string>> = {
  available: 'bg-[#949B96]',
  active: 'bg-[#315C48]',
  warning: 'bg-[#D99A42]',
  expired: 'bg-[#C93636]',
  checked_out: 'bg-[#7A847E]',
  cancelled: 'bg-[#C93636]',
};

const defaultLabels: Record<BadgeKind, string> = {
  available: 'Còn trống',
  active: 'Đang sử dụng',
  warning: 'Sắp hết giờ',
  expired: 'Hết giờ',
  checked_out: 'Đã thanh toán',
  cancelled: 'Đã hủy',
  initial: 'Mua gói mới',
  extension: 'Gia hạn',
  cash: 'Tiền mặt',
  transfer: 'Chuyển khoản',
};

export function StatusBadge({
  kind,
  customLabel,
  className,
}: {
  kind: BadgeKind;
  customLabel?: string;
  className?: string;
}) {
  const dot = dotColors[kind];
  return (
    <span className={cn(badgeVariants({ kind }), className)}>
      {dot && (
        <span
          className={cn('h-1.5 w-1.5 rounded-full shrink-0', dot)}
          aria-hidden="true"
        />
      )}
      <span>{customLabel ?? defaultLabels[kind]}</span>
    </span>
  );
}
