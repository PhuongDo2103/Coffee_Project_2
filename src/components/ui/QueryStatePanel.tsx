'use client';

import React from 'react';
import { AlertCircle, RefreshCw, WifiOff } from 'lucide-react';
import {
  AppHttpError,
  deduplicateErrorCopy,
  normalizeClientError,
} from '@/lib/net/fetchClient';
import { Button } from '@/components/ui/Button';

const DEFAULT_ERROR_GUIDANCE =
  'Hệ thống đang gặp sự cố tạm thời. Vui lòng bấm Thử lại sau vài giây.';

interface ErrorStateCardProps {
  title?: string;
  error?: unknown;
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
}

export function ErrorStateCard({
  title,
  error,
  message,
  onRetry,
  retrying = false,
  compact = false,
}: ErrorStateCardProps) {
  const isNet =
    error instanceof AppHttpError && (error.isNetworkError || error.isTimeout);

  const resolvedTitle =
    title ??
    (isNet ? 'Không thể kết nối máy chủ' : 'Không thể tải dữ liệu');

  const rawResolvedMessage =
    message ??
    normalizeClientError(error, DEFAULT_ERROR_GUIDANCE);

  const resolvedMessage = deduplicateErrorCopy(resolvedTitle, rawResolvedMessage);

  return (
    <div
      role="alert"
      className={
        compact
          ? 'rounded-xl border border-[#E8C5C5] bg-white px-4 py-5 text-center space-y-2.5'
          : 'rounded-xl border border-[#E8C5C5] bg-white px-6 py-10 text-center space-y-3'
      }
    >
      <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#FDF0F0] text-[#B83232]">
        {isNet ? (
          <WifiOff className="h-5 w-5" aria-hidden="true" />
        ) : (
          <AlertCircle className="h-5 w-5" aria-hidden="true" />
        )}
      </div>
      <div className="space-y-1 max-w-md mx-auto">
        <p className="text-sm font-semibold text-[#1E2521]">{resolvedTitle}</p>
        <p className="text-xs sm:text-sm text-[#5A645E] leading-relaxed">
          {resolvedMessage}
        </p>
      </div>
      {onRetry && (
        <div className="pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={retrying}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={onRetry}
          >
            {retrying ? 'Đang tải lại…' : 'Thử lại'}
          </Button>
        </div>
      )}
    </div>
  );
}
