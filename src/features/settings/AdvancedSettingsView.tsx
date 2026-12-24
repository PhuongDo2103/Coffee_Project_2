'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  KeyRound,
  Lock,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/features/auth/StaffAuthGate';
import {
  resetRepository,
  SystemResetAuditLog,
} from '@/lib/data/resetRepository';
import { normalizeClientError } from '@/lib/net/fetchClient';
import { formatDateTimeHCM } from '@/lib/time';
import { Button } from '@/components/ui/Button';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { useToast } from '@/components/ui/ToastProvider';
import { ResetKeySetupModal, SystemResetModal } from './ResetModals';

const AUDIT_ACTION_LABELS: Record<SystemResetAuditLog['action'], string> = {
  configure_reset_key: 'Tạo mã bảo mật',
  rotate_reset_key: 'Đổi mã bảo mật',
  verify_key_failed: 'Nhập sai mã bảo mật',
  verify_key_locked: 'Tạm khóa do nhập sai nhiều lần',
  verify_key_success: 'Xác thực mã bảo mật',
  backup_created: 'Tạo bản sao lưu',
  backup_failed: 'Sao lưu thất bại',
  reset_duplicate_blocked: 'Chặn thao tác trùng lặp',
  reset_executed: 'Đã xóa dữ liệu hệ thống',
  reset_failed: 'Xóa dữ liệu thất bại',
};

type HistoryTab = 'backups' | 'logs';

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdvancedSettingsView() {
  const { isOwner } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<HistoryTab>('backups');
  const [micaCountInput, setMicaCountInput] = useState('20');
  const [savingMicas, setSavingMicas] = useState(false);
  const [micaError, setMicaError] = useState<string | null>(null);

  const micaConfigQuery = useQuery({
    queryKey: ['settings', 'micas'],
    enabled: isOwner,
    queryFn: () => resetRepository.getMicaCount(),
    retry: false,
  });

  useEffect(() => {
    if (micaConfigQuery.data?.active_count) {
      setMicaCountInput(String(micaConfigQuery.data.active_count));
    }
  }, [micaConfigQuery.data?.active_count]);

  const handleSaveMicaCount = async () => {
    const parsed = Number(micaCountInput);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      setMicaError('Vui lòng nhập số nguyên từ 1 đến 100.');
      return;
    }
    setMicaError(null);
    setSavingMicas(true);
    try {
      const res = await resetRepository.updateMicaCount(parsed);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['settings', 'micas'] }),
        queryClient.invalidateQueries({ queryKey: ['micas'] }),
      ]);
      showToast({
        kind: 'success',
        title: `Đã cập nhật thành ${res.active_count} thẻ`,
        description: `Hệ thống hiện hiển thị từ Thẻ 01 đến Thẻ ${String(res.active_count).padStart(2, '0')}.`,
      });
    } catch (err) {
      setMicaError(normalizeClientError(err, 'Không thể cập nhật số lượng thẻ.'));
    } finally {
      setSavingMicas(false);
    }
  };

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
        <p className="text-sm text-[#4A544E]">
          Tài khoản nhân viên không có quyền truy cập Cài đặt nâng cao.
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
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
          Cài đặt nâng cao
        </h1>
        <p className="mt-1 text-sm text-[#4A544E]">
          Quản lý mã bảo mật, xóa dữ liệu cũ khi cần làm mới quán và tải bản sao lưu.
        </p>
      </div>

      {statusQuery.isLoading ? (
        <div className="space-y-4">
          <div className="h-52 rounded-xl bg-white border border-[#E4E6E1] animate-pulse" />
          <div className="h-40 rounded-xl bg-white border border-[#E4E6E1] animate-pulse" />
        </div>
      ) : statusQuery.isError || !data ? (
        <div
          role="alert"
          className="rounded-xl border border-[#E5B8B8] bg-white p-5 space-y-3"
        >
          <p className="text-sm font-semibold text-[#9B2020]">
            Không thể tải trang Cài đặt nâng cao
          </p>
          <p className="text-sm text-[#4A544E] leading-relaxed">
            {statusQuery.error instanceof Error
              ? statusQuery.error.message
              : 'Hệ thống đang gặp sự cố tạm thời. Vui lòng bấm Thử lại.'}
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
          {/* 1. UNIFIED SETTINGS CARD: MICA COUNT + RESET KEY + RESET DATA */}
          <section className="rounded-xl border border-[#DCDCD3] bg-white divide-y divide-[#ECEEE9]">
            {/* Row 0: Active Mica Card Count */}
            <div className="p-5 sm:p-6 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h2 className="text-base font-semibold text-[#1E2521]">
                      Số lượng thẻ hoạt động
                    </h2>
                    {micaConfigQuery.data && (
                      <span className="inline-flex items-center rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] tabular-nums">
                        Đang dùng {micaConfigQuery.data.active_count} thẻ
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-[#4A544E] leading-relaxed">
                    Tăng hoặc giảm số thẻ của quán (từ 1 đến 100 thẻ). Giảm thẻ sẽ ẩn thẻ thừa nhưng vẫn giữ nguyên toàn bộ lịch sử cũ.
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    aria-label="Số lượng thẻ hoạt động"
                    value={micaCountInput}
                    onChange={(e) => {
                      setMicaCountInput(e.target.value);
                      if (micaError) setMicaError(null);
                    }}
                    className="w-24 h-9 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm font-semibold tabular-nums text-[#1E2521] focus:border-[#315C48] focus:outline-none"
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={savingMicas}
                    leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                    onClick={() => void handleSaveMicaCount()}
                  >
                    Lưu
                  </Button>
                </div>
              </div>
              {micaError && (
                <p role="alert" className="text-sm font-medium text-[#B02A2A]">
                  {micaError}
                </p>
              )}
            </div>

            {/* Row 1: Secret Reset Key */}
            <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="text-base font-semibold text-[#1E2521]">
                    Mã bảo mật xóa dữ liệu (Reset Key)
                  </h2>
                  {data.configured ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" aria-hidden="true" />
                      Đã tạo
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#944D08]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#D99A42]" aria-hidden="true" />
                      Chưa tạo
                    </span>
                  )}
                </div>
                <p className="text-sm text-[#4A544E] leading-relaxed">
                  Mã bí mật riêng của Chủ quán (khác mật khẩu đăng nhập), dùng để xác nhận khi xóa dữ liệu.
                </p>
                {data.configured && data.configured_at && (
                  <p className="text-xs text-[#626B66] tabular-nums">
                    Cập nhật gần nhất: {formatDateTimeHCM(data.configured_at)}
                  </p>
                )}
              </div>

              <Button
                type="button"
                variant={data.configured ? 'secondary' : 'primary'}
                size="sm"
                leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setKeyModalOpen(true)}
                className="shrink-0 self-start sm:self-center"
              >
                {data.configured ? 'Đổi mã bảo mật' : 'Tạo mã bảo mật'}
              </Button>
            </div>

            {/* Row 2: Reset Business Data */}
            <div className="p-5 sm:p-6 space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#9B2020]">
                  Xóa dữ liệu cũ để bắt đầu lại
                </h2>
                <p className="text-sm text-[#4A544E] leading-relaxed">
                  Đưa quán về trạng thái sạch ban đầu. Hệ thống luôn tự lưu bản sao lưu trước khi xóa.
                </p>
              </div>

              <dl className="space-y-2.5 text-sm leading-relaxed border-l-2 border-[#E5E8E5] pl-4">
                <div>
                  <dt className="inline font-semibold text-[#9B2020]">Sẽ xóa: </dt>
                  <dd className="inline text-[#3F4843]">
                    Lượt thẻ, doanh thu, hoàn tiền, phiếu QR, kho nguyên liệu, chấm công, bảng lương và tài khoản nhân viên.
                  </dd>
                </div>
                <div>
                  <dt className="inline font-semibold text-[#224A37]">Giữ nguyên: </dt>
                  <dd className="inline text-[#3F4843]">
                    Tài khoản Chủ quán, danh sách thẻ bàn, 3 gói giá, thông tin quán, mã QR chấm công, Reset Key, nhật ký bảo mật Reset và toàn bộ bản sao lưu.
                  </dd>
                </div>
              </dl>

              {!data.configured && (
                <p className="text-sm text-[#8A4A08] bg-[#FEF7E8] border border-[#EED29E] rounded-lg px-3.5 py-2.5">
                  Vui lòng bấm <strong>Tạo mã bảo mật</strong> ở mục phía trên trước khi dùng chức năng này.
                </p>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <span className="text-xs sm:text-sm text-[#626B66] tabular-nums">
                  {data.last_reset_at
                    ? `Lần xóa gần nhất: ${formatDateTimeHCM(data.last_reset_at)}`
                    : 'Chưa từng xóa dữ liệu.'}
                </span>
                <Button
                  type="button"
                  variant="danger"
                  disabled={!data.configured}
                  leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => setResetModalOpen(true)}
                  className="shrink-0 self-start sm:self-auto"
                >
                  Xóa toàn bộ dữ liệu
                </Button>
              </div>
            </div>
          </section>

          {/* 2. BACKUPS & HISTORY (Tabbed single container — calm and scannable) */}
          <section className="rounded-xl border border-[#DCDCD3] bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#ECEEE9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <SegmentedTabs
                layoutId="settings-history-tabs"
                ariaLabel="Xem bản sao lưu và lịch sử"
                surface="muted"
                value={historyTab}
                onChange={setHistoryTab}
                options={[
                  { id: 'backups', label: `Bản sao lưu (${data.backups.length})` },
                  { id: 'logs', label: `Lịch sử thao tác (${data.audit_logs.length})` },
                ]}
              />
            </div>

            {historyTab === 'backups' ? (
              data.backups.length === 0 ? (
                <div className="px-5 py-9 text-center text-sm text-[#5A645E]">
                  Chưa có bản sao lưu nào. Khi xóa dữ liệu, bản sao lưu tự động sẽ lưu tại đây.
                </div>
              ) : (
                <div className="divide-y divide-[#F0EFEA]">
                  {data.backups.map((b) => (
                    <div
                      key={b.id}
                      className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 tabular-nums"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm font-semibold text-[#1E2521]">
                            {b.backup_code}
                          </span>
                          {b.verified && b.status === 'verified' ? (
                            <span className="rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37]">
                              Hợp lệ
                            </span>
                          ) : (
                            <span className="rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A]">
                              Lỗi sao lưu
                            </span>
                          )}
                        </div>
                        <p className="text-xs sm:text-sm text-[#5A645E]">
                          {formatDateTimeHCM(b.created_at)} · {b.total_rows} bản ghi ({formatByteSize(b.byte_size)})
                        </p>
                      </div>

                      {b.verified && b.status === 'verified' && (
                        <a
                          href={resetRepository.getBackupDownloadUrl(b.id)}
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-[#D4D9D3] bg-white px-3.5 text-xs sm:text-sm font-medium text-[#244736] hover:bg-[#E9F0EA] shrink-0 self-start sm:self-center"
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          Tải về
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : data.audit_logs.length === 0 ? (
              <div className="px-5 py-9 text-center text-sm text-[#5A645E]">
                Chưa có thao tác nào được ghi nhận.
              </div>
            ) : (
              <div className="divide-y divide-[#F0EFEA]">
                {data.audit_logs.map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-sm tabular-nums"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-[#1E2521]">
                          {AUDIT_ACTION_LABELS[log.action] ?? log.action}
                        </span>
                        <span
                          className={
                            log.status === 'success'
                              ? 'rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37]'
                              : 'rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A]'
                          }
                        >
                          {log.status === 'success'
                            ? 'Thành công'
                            : log.status === 'denied'
                              ? 'Bị từ chối'
                              : 'Thất bại'}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-[#5A645E]">{log.detail}</p>
                    </div>
                    <div className="text-xs text-[#626B66] sm:text-right shrink-0">
                      {formatDateTimeHCM(log.created_at)}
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
