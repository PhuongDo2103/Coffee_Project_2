'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/features/auth/StaffAuthGate';
import {
  resetRepository,
  SystemResetAuditLog,
} from '@/lib/data/resetRepository';
import { formatDateTimeHCM } from '@/lib/time';
import { Button } from '@/components/ui/Button';
import { ResetKeySetupModal, SystemResetModal } from './ResetModals';

const AUDIT_ACTION_LABELS: Record<SystemResetAuditLog['action'], string> = {
  configure_reset_key: 'Thiết lập Reset Key',
  rotate_reset_key: 'Đổi Reset Key',
  verify_key_failed: 'Nhập sai Reset Key',
  verify_key_locked: 'Tạm khóa xác thực',
  verify_key_success: 'Xác thực Reset Key',
  backup_created: 'Tạo bản sao lưu',
  backup_failed: 'Sao lưu thất bại',
  reset_duplicate_blocked: 'Chặn yêu cầu trùng lặp',
  reset_executed: 'Đã Reset dữ liệu',
  reset_failed: 'Reset thất bại',
};

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdvancedSettingsView() {
  const { isOwner } = useAuth();
  const queryClient = useQueryClient();

  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);

  const statusQuery = useQuery({
    queryKey: ['settings', 'reset', 'status'],
    enabled: isOwner,
    queryFn: () => resetRepository.getStatus(),
    retry: false,
  });

  if (!isOwner) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-[#DCE0DB] bg-white p-6 text-center space-y-3 mt-8">
        <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#FDF0F0] text-[#B02A2A]">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="text-lg font-semibold text-[#1E2521]">
          Chức năng dành riêng cho Chủ quán
        </h1>
        <p className="text-sm text-[#5A645E]">
          Tài khoản nhân viên không có quyền truy cập Cài đặt nâng cao và Reset dữ liệu hệ thống.
        </p>
        <div className="pt-2">
          <Link
            href="/dashboard"
            className="inline-flex items-center justify-center rounded-md bg-[#315C48] px-4 py-2 text-sm font-medium text-white hover:bg-[#274A39]"
          >
            Quay lại Quản lý thẻ
          </Link>
        </div>
      </div>
    );
  }

  const data = statusQuery.data;

  const handleAfterReset = () => {
    void queryClient.invalidateQueries();
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
          Cài đặt nâng cao
        </h1>
        <p className="mt-1 text-sm text-[#4A544E]">
          Quản lý khóa bảo mật Reset dữ liệu, bản sao lưu an toàn và nhật ký hệ thống (chỉ dành cho Chủ quán).
        </p>
      </div>

      {statusQuery.isLoading ? (
        <div className="space-y-4">
          <div className="h-36 rounded-xl bg-white border border-[#E4E6E1] animate-pulse" />
          <div className="h-44 rounded-xl bg-white border border-[#E4E6E1] animate-pulse" />
        </div>
      ) : statusQuery.isError || !data ? (
        <div
          role="alert"
          className="rounded-xl border border-[#E5B8B8] bg-white p-5 space-y-3"
        >
          <p className="text-sm font-semibold text-[#9B2020]">
            Không thể tải trạng thái Cài đặt nâng cao
          </p>
          <p className="text-xs text-[#5A645E] leading-relaxed">
            {statusQuery.error instanceof Error
              ? statusQuery.error.message
              : 'Vui lòng kiểm tra kết nối và đảm bảo đã chạy migration 202612140004_safe_system_reset.sql trên Supabase.'}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void statusQuery.refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : (
        <>
          {/* 1. RESET KEY MANAGEMENT */}
          <section className="rounded-xl border border-[#DCDCD3] bg-white p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base font-semibold text-[#1E2521]">
                    Khóa bảo mật Reset (Reset Key)
                  </h2>
                  {data.configured ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" aria-hidden="true" />
                      Đã thiết lập
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#944D08]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#D99A42]" aria-hidden="true" />
                      Chưa thiết lập
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm text-[#5A645E] leading-relaxed">
                  Reset Key là mã bí mật riêng chỉ Chủ quán giữ, bắt buộc khác với mật khẩu đăng nhập. Mã được lưu dạng băm bảo mật ở máy chủ và không thể xem lại.
                </p>
                {data.configured && data.configured_at && (
                  <p className="text-xs text-[#4A544E] tabular-nums pt-0.5">
                    Cập nhật gần nhất: <strong>{formatDateTimeHCM(data.configured_at)}</strong>
                    {data.configured_by_name ? ` bởi ${data.configured_by_name}` : ''}.
                  </p>
                )}
              </div>

              <Button
                type="button"
                variant={data.configured ? 'secondary' : 'primary'}
                size="sm"
                leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setKeyModalOpen(true)}
                className="shrink-0"
              >
                {data.configured ? 'Đổi Reset Key' : 'Thiết lập Reset Key'}
              </Button>
            </div>
          </section>

          {/* 2. DANGER ZONE: SAFE SYSTEM RESET */}
          <section className="rounded-xl border border-[#E5BEBE] bg-white overflow-hidden">
            <div className="bg-[#FDF4F4] border-b border-[#F0D4D4] px-5 py-3.5 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[#B82525] shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-bold text-[#8E1D1D]">
                Vùng nguy hiểm — Xóa toàn bộ dữ liệu nghiệp vụ (Reset Data)
              </h2>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-xs sm:text-sm text-[#4A544E] leading-relaxed">
                Chức năng này xóa toàn bộ dữ liệu phát sinh (lượt thẻ, doanh thu, kho, chấm công, bảng lương, nhân viên) để đưa quán về trạng thái sạch ban đầu. Hệ thống <strong>luôn tự sao lưu và kiểm tra toàn vẹn</strong> trước khi xóa.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-[#EFE5E5] bg-[#FAF7F7] p-3.5 space-y-1">
                  <p className="font-semibold text-[#8E1D1D]">Sẽ xóa</p>
                  <p className="text-[#5A645E] leading-relaxed">
                    Lượt sử dụng thẻ, giao dịch, hoàn tiền, phiếu QR, nguyên liệu, phiếu nhập/xuất/kiểm kê, chấm công, bảng lương và tài khoản nhân viên.
                  </p>
                </div>
                <div className="rounded-lg border border-[#DDE8E0] bg-[#F5F9F6] p-3.5 space-y-1">
                  <p className="font-semibold text-[#224A37]">Được giữ lại</p>
                  <p className="text-[#4A544E] leading-relaxed">
                    Tài khoản Chủ quán, 20 thẻ bàn, bảng giá 3 gói, thông tin quán, mã QR chấm công, Reset Key, nhật ký bảo mật Reset và toàn bộ bản sao lưu.
                  </p>
                </div>
              </div>

              {!data.configured && (
                <div className="rounded-lg border border-[#EED29E] bg-[#FEF7E8] px-3.5 py-2.5 text-xs text-[#8A4A08]">
                  Bạn cần <strong>Thiết lập Reset Key</strong> ở mục phía trên trước khi có thể mở chức năng Reset dữ liệu.
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <div className="text-xs text-[#5A645E] tabular-nums">
                  {data.last_reset_at
                    ? `Lần Reset gần nhất: ${formatDateTimeHCM(data.last_reset_at)}`
                    : 'Chưa từng thực hiện Reset dữ liệu.'}
                </div>
                <Button
                  type="button"
                  variant="danger"
                  disabled={!data.configured}
                  leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => setResetModalOpen(true)}
                  className="shrink-0"
                >
                  Reset dữ liệu hệ thống
                </Button>
              </div>
            </div>
          </section>

          {/* 3. VERIFIED BACKUPS */}
          <section className="rounded-xl border border-[#DCDCD3] bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEE9] bg-[#F7F7F4] flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#1E2521]">
                Bản sao lưu trước khi Reset ({data.backups.length})
              </h2>
            </div>

            {data.backups.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs sm:text-sm text-[#5A645E]">
                Chưa có bản sao lưu Reset nào. Khi thực hiện Reset, hệ thống sẽ tự động lưu bản sao lưu tại đây.
              </div>
            ) : (
              <div className="divide-y divide-[#F0EFEA]">
                {data.backups.map((b) => (
                  <div
                    key={b.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs tabular-nums"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-[#1E2521]">
                          {b.backup_code}
                        </span>
                        {b.verified && b.status === 'verified' ? (
                          <span className="rounded-md bg-[#E7F1EA] px-2 py-0.5 text-[11px] font-medium text-[#224A37]">
                            Đã xác minh
                          </span>
                        ) : (
                          <span className="rounded-md bg-[#FDF0F0] px-2 py-0.5 text-[11px] font-medium text-[#B02A2A]">
                            Lỗi sao lưu
                          </span>
                        )}
                      </div>
                      <p className="text-[#5A645E]">
                        {formatDateTimeHCM(b.created_at)} — {b.created_by_name} — {b.total_rows} bản ghi ({formatByteSize(b.byte_size)})
                      </p>
                    </div>

                    {b.verified && b.status === 'verified' && (
                      <a
                        href={resetRepository.getBackupDownloadUrl(b.id)}
                        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-[#D4D9D3] bg-white px-3 text-xs font-medium text-[#244736] hover:bg-[#E9F0EA] shrink-0"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Tải bản sao lưu
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. RESET AUDIT LOGS */}
          <section className="rounded-xl border border-[#DCDCD3] bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEE9] bg-[#F7F7F4]">
              <h2 className="text-sm font-semibold text-[#1E2521]">
                Nhật ký bảo mật Reset ({data.audit_logs.length})
              </h2>
            </div>

            {data.audit_logs.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs sm:text-sm text-[#5A645E]">
                Chưa có hoạt động nào được ghi nhận.
              </div>
            ) : (
              <div className="divide-y divide-[#F0EFEA]">
                {data.audit_logs.map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs tabular-nums"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-[#1E2521]">
                          {AUDIT_ACTION_LABELS[log.action] ?? log.action}
                        </span>
                        <span
                          className={
                            log.status === 'success'
                              ? 'rounded-md bg-[#E7F1EA] px-1.5 py-0.5 text-[11px] font-medium text-[#224A37]'
                              : 'rounded-md bg-[#FDF0F0] px-1.5 py-0.5 text-[11px] font-medium text-[#B02A2A]'
                          }
                        >
                          {log.status === 'success'
                            ? 'Thành công'
                            : log.status === 'denied'
                              ? 'Bị từ chối'
                              : 'Thất bại'}
                        </span>
                        {log.backup_code && (
                          <span className="font-mono text-[11px] text-[#4A544E]">
                            {log.backup_code}
                          </span>
                        )}
                      </div>
                      <p className="text-[#5A645E]">{log.detail}</p>
                    </div>
                    <div className="text-[11px] text-[#5A645E] sm:text-right shrink-0">
                      <div className="font-medium text-[#3C4540]">{log.actor_name}</div>
                      <div>{formatDateTimeHCM(log.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <ResetKeySetupModal
        open={keyModalOpen}
        configured={Boolean(data?.configured)}
        onClose={() => setKeyModalOpen(false)}
        onSaved={() => {
          void statusQuery.refetch();
        }}
      />

      <SystemResetModal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        onResetCompleted={handleAfterReset}
      />
    </div>
  );
}
