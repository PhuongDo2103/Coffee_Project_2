'use client';

import React from 'react';
import Link from 'next/link';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';

export default function AppErrorBoundary({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="min-h-screen bg-[#ECEAE2] flex items-center justify-center p-4">
      <div
        role="alert"
        className="w-full max-w-md rounded-xl bg-white border border-[#E8C5C5] p-6 sm:p-8 text-center space-y-4"
      >
        <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#FDF0F0] text-[#B83232]">
          <AlertCircle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-xl font-semibold text-[#1E2521]">
            Hệ thống vừa gặp sự cố hiển thị
          </h1>
          <p className="text-sm text-[#5A645E] leading-relaxed">
            Dữ liệu của quán vẫn an toàn trên máy chủ. Bạn có thể bấm Thử lại hoặc quay về màn hình Quản lý thẻ.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pt-2">
          <Button
            type="button"
            variant="primary"
            onClick={reset}
            leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
            className="w-full sm:w-auto"
          >
            Thử lại
          </Button>
          <Link
            href="/dashboard"
            className="inline-flex h-10 w-full sm:w-auto items-center justify-center rounded-md border border-[#DCE1DD] bg-white px-4 text-sm font-medium text-[#252B28] hover:bg-[#F5F6F3] transition-colors"
          >
            Quay lại Quản lý thẻ
          </Link>
        </div>
      </div>
    </div>
  );
}
