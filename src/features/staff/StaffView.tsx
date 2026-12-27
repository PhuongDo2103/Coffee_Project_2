'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Camera,
  CheckCircle2,
  FileSpreadsheet,
  Image as ImageIcon,
  Lock,
  Pencil,
  RotateCcw,
  Search,
  Unlock,
  UserPlus,
  Wrench,
} from 'lucide-react';
import {
  AttendanceRecord,
  PayrollRecord,
  PayrollStatus,
  PublicUser,
} from '@/types/operations';
import { operationsRepository } from '@/lib/data/operationsRepository';
import { useAuth } from '@/features/auth/StaffAuthGate';
import { formatVND } from '@/lib/money';
import {
  formatDateHCM,
  formatDateTimeHCM,
  formatDuration,
  formatTimeHCM,
  getHCMDateKey,
  serverClock,
} from '@/lib/time';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { VietnameseMonthPicker } from '@/components/ui/VietnameseMonthPicker';
import { useToast } from '@/components/ui/ToastProvider';
import { normalizeClientError } from '@/lib/net/fetchClient';
import {
  EmployeeFormModal,
  ExportStaffExcelModal,
  PayrollActionModal,
  PayrollModalMode,
  ResolveAttendanceModal,
  ShopQrModal,
} from './StaffModals';
import {
  AdjustPayrollHoursModal,
  AttendanceCameraModal,
  AttendancePhotoModal,
} from './AttendanceCameraModal';

type OwnerTab = 'employees' | 'attendance' | 'payroll';

function AttendanceStatusPill({ record }: { record: AttendanceRecord }) {
  if (record.status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" aria-hidden="true" />
        Hoàn thành
      </span>
    );
  }
  if (record.status === 'working') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E6F0FA] px-2 py-0.5 text-xs font-medium text-[#1D548A] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#2470B5]" aria-hidden="true" />
        Đang làm việc
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A] whitespace-nowrap">
      <span className="h-1.5 w-1.5 rounded-full bg-[#C93636]" aria-hidden="true" />
      {record.issue_type === 'missing_check_in'
        ? 'Thiếu giờ vào ca'
        : record.issue_type === 'missing_check_out'
          ? 'Thiếu giờ ra ca'
          : 'Cần kiểm tra'}
    </span>
  );
}

function PayrollStatusPill({ status }: { status: PayrollStatus }) {
  if (status === 'paid') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" aria-hidden="true" />
        Đã thanh toán
      </span>
    );
  }
  if (status === 'confirmed') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E6F0FA] px-2 py-0.5 text-xs font-medium text-[#1D548A] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#2470B5]" aria-hidden="true" />
        Đã chốt lương
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#944D08] whitespace-nowrap">
      <span className="h-1.5 w-1.5 rounded-full bg-[#D99A42]" aria-hidden="true" />
      Chưa chốt
    </span>
  );
}

function formatMinutesLabel(minutes: number | null): string {
  if (minutes === null) return '-';
  const hrs = Math.round((minutes / 60) * 100) / 100;
  return `${hrs.toLocaleString('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} giờ`;
}

function formatMonthVN(periodMonth: string): string {
  const parts = periodMonth.split('-');
  if (parts.length !== 2) return periodMonth;
  return `Tháng ${Number(parts[1])}/${parts[0]}`;
}

// =============================================================================
// STAFF SELF-SERVICE ATTENDANCE VIEW (Role: Staff)
// =============================================================================

function StaffPersonalAttendanceView() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [nowMs, setNowMs] = useState(() => serverClock.nowMs());
  const [qrInput, setQrInput] = useState('');
  const [showManualInput, setShowManualInput] = useState(false);
  const [scannerMode, setScannerMode] = useState<'check_in' | 'check_out' | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const todayMonth = useMemo(
    () => getHCMDateKey(serverClock.nowDate()).slice(0, 7),
    []
  );
  const [periodMonth, setPeriodMonth] = useState(todayMonth);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const qrParam = params.get('qr');
      if (qrParam) {
        setQrInput(qrParam.trim());
        setShowManualInput(true);
      }
    }
    const id = window.setInterval(() => setNowMs(serverClock.nowMs()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const bump = () => {
    void queryClient.invalidateQueries({ queryKey: ['staff', 'attendance'] });
  };

  const attendanceQuery = useQuery({
    queryKey: ['staff', 'attendance', 'self', periodMonth],
    queryFn: () => operationsRepository.listAttendance({ periodMonth }),
  });

  const attendanceRes = attendanceQuery.data;
  const activeShift = attendanceRes?.activeShift ?? null;
  const myHistory = attendanceRes?.records ?? [];

  const monthSummary = useMemo(() => {
    const completed = myHistory.filter(
      (r) => r.status === 'completed' && r.actual_work_minutes !== null
    );
    const totalMinutes = completed.reduce(
      (s, r) => s + (r.actual_work_minutes ?? 0),
      0
    );
    const needsReview = myHistory.filter((r) => r.status === 'needs_review').length;
    return {
      shifts: completed.length,
      hours: Math.round((totalMinutes / 60) * 100) / 100,
      needsReview,
    };
  }, [myHistory]);

  const elapsedWorkMs = useMemo(() => {
    if (!activeShift?.check_in_at) return 0;
    return Math.max(0, nowMs - Date.parse(activeShift.check_in_at));
  }, [activeShift, nowMs]);

  const handleCheckIn = async (photoUrl: string) => {
    if (submittingAction) return;
    setSubmittingAction(true);
    try {
      const rec = await operationsRepository.checkIn(photoUrl);
      setScannerMode(null);
      bump();
      showToast({
        kind: 'success',
        title: 'Đã chấm công vào ca',
        description: `Bắt đầu ca lúc ${formatTimeHCM(rec.check_in_at!)}`,
      });
    } catch (err) {
      showToast({
        kind: 'error',
        title: 'Không thể chấm công vào ca',
        description: normalizeClientError(err, 'Vui lòng thử chụp ảnh lại.'),
      });
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleCheckOut = async (photoUrl: string) => {
    if (submittingAction) return;
    setSubmittingAction(true);
    try {
      const rec = await operationsRepository.checkOut(photoUrl);
      setScannerMode(null);
      bump();
      showToast({
        kind: 'success',
        title: 'Đã chấm công ra ca hoàn tất',
        description: `Giờ làm thực tế: ${formatMinutesLabel(rec.actual_work_minutes)}`,
      });
    } catch (err) {
      showToast({
        kind: 'error',
        title: 'Không thể chấm công ra ca',
        description: normalizeClientError(err, 'Vui lòng thử chụp ảnh lại.'),
      });
    } finally {
      setSubmittingAction(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
          Chấm công cá nhân
        </h1>
        <p className="mt-1 text-sm text-[#4A544E]">
          {user.full_name} ({user.employee_code}). Quét mã QR tại quán khi bắt đầu ca và khi kết thúc ca.
        </p>
      </div>

      {attendanceQuery.isLoading ? (
        <div className="h-48 rounded-2xl border border-[#DCE0DB] bg-white animate-pulse" />
      ) : attendanceQuery.isError ? (
        <ErrorStateCard
          title="Không thể tải trạng thái chấm công"
          error={attendanceQuery.error}
          retrying={attendanceQuery.isFetching}
          onRetry={() => void attendanceQuery.refetch()}
        />
      ) : (
      <>
      {/* Live Shift & QR Action Card */}
      <section className="rounded-2xl border border-[#DCE0DB] bg-white p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-[#1E2521]">
              Trạng thái ca làm việc hiện tại
            </div>
            <p className="mt-1 text-xs text-[#5A645E]">
              {activeShift
                ? `Đã vào ca lúc ${formatTimeHCM(activeShift.check_in_at!)} ngày ${formatDateHCM(activeShift.work_date)}.`
                : 'Bạn hiện chưa bắt đầu ca làm việc nào.'}
            </p>
          </div>
          {activeShift ? (
            <AttendanceStatusPill record={activeShift} />
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#ECECE6] px-2.5 py-1 text-xs font-medium text-[#5B645F]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#949B96]" aria-hidden="true" />
              Chưa vào ca
            </span>
          )}
        </div>

        {activeShift && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-[#FAF9F6] border border-[#E5E8E5] p-4">
            <div>
              <div className="text-xs font-medium text-[#4A544E]">Thời gian làm việc trong ca</div>
              <div className="mt-1 text-2xl font-semibold text-[#244736] tabular-nums">
                {formatDuration(elapsedWorkMs)}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-[#4A544E]">Giờ bắt đầu ca</div>
              <div className="mt-1 text-2xl font-semibold text-[#1E2521] tabular-nums">
                {activeShift.check_in_at ? formatTimeHCM(activeShift.check_in_at) : '-'}
              </div>
            </div>
          </div>
        )}

        {/* Primary Action: Live Camera Photo Check-in / Check-out */}
        <div className="rounded-xl border border-[#E5E8E5] bg-[#FAF9F6] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-[#1E2521]">
              Chấm công bằng ảnh chụp tại quầy
            </div>
            <p className="mt-0.5 text-xs text-[#4A544E]">
              {!activeShift
                ? 'Bấm nút bên cạnh để mở máy ảnh và chụp ảnh bắt đầu ca.'
                : 'Chụp ảnh xác nhận khi kết thúc ca làm việc.'}
            </p>
          </div>

          <div className="flex flex-wrap gap-2 shrink-0">
            {!activeShift ? (
              <Button
                type="button"
                onClick={() => setScannerMode('check_in')}
                className="w-full sm:w-auto"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                Chấm công vào ca
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => setScannerMode('check_out')}
                className="w-full sm:w-auto"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                Chấm công ra ca
              </Button>
            )}
          </div>
        </div>

        {/* Clean shift card — no break list clutter */}
      </section>

      {/* Personal Monthly Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-[#DCE0DB] bg-white p-4">
          <div className="text-xs font-medium text-[#4A544E]">
            Số ca hoàn thành {formatMonthVN(periodMonth).toLowerCase()}
          </div>
          <div className="mt-2 text-2xl font-semibold text-[#1E2521] tabular-nums">
            {monthSummary.shifts} ca
          </div>
        </div>
        <div className="rounded-2xl border border-[#DCE0DB] bg-white p-4">
          <div className="text-xs font-medium text-[#4A544E]">Tổng giờ làm thực tế</div>
          <div className="mt-2 text-2xl font-semibold text-[#244736] tabular-nums">
            {monthSummary.hours} giờ
          </div>
        </div>
        <div className="rounded-2xl border border-[#DCE0DB] bg-white p-4">
          <div className="text-xs font-medium text-[#4A544E]">Ca cần Chủ quán kiểm tra</div>
          <div className="mt-2 text-2xl font-semibold text-[#1E2521] tabular-nums">
            {monthSummary.needsReview} ca
          </div>
        </div>
      </div>

      {/* Personal Attendance History */}
      <section className="rounded-2xl border border-[#DCE0DB] bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E8E5] px-5 py-4">
          <h2 className="text-sm font-semibold text-[#1E2521]">
            Lịch sử chấm công cá nhân
          </h2>
          <VietnameseMonthPicker
            value={periodMonth}
            onChange={setPeriodMonth}
            ariaLabelPrefix="Lịch sử chấm công cá nhân"
            className="w-full sm:w-auto"
            selectClassName="py-1.5"
          />
        </div>

        {myHistory.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#4A544E]">
            Chưa có dữ liệu chấm công trong {formatMonthVN(periodMonth).toLowerCase()}.
          </div>
        ) : (
          <>
            {/* Mobile Personal Shift Cards */}
            <div className="md:hidden divide-y divide-[#ECEEEB]">
              {myHistory.map((row) => (
                <div key={row.id} className="p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[15px] text-[#1E2521] tabular-nums">
                      {formatDateHCM(row.work_date)}
                    </span>
                    <AttendanceStatusPill record={row} />
                  </div>
                  <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] p-2.5 text-xs tabular-nums">
                    <div>
                      <span className="block text-[#5A645E]">Vào ca</span>
                      <strong className="text-sm text-[#1E2521]">
                        {row.check_in_at ? formatTimeHCM(row.check_in_at) : '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-[#5A645E]">Ra ca</span>
                      <strong className="text-sm text-[#1E2521]">
                        {row.check_out_at ? formatTimeHCM(row.check_out_at) : '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-[#5A645E]">Giờ làm</span>
                      <strong className="text-sm text-[#244736]">
                        {formatMinutesLabel(row.actual_work_minutes)}
                      </strong>
                    </div>
                  </div>
                  {row.note && (
                    <p className="text-xs text-[#4A544E]">
                      Ghi chú: {row.note}
                    </p>
                  )}
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#F6F6F2] text-xs text-[#5A645E] border-b border-[#E5E8E5]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Ngày làm</th>
                    <th className="px-4 py-3 font-medium">Giờ vào ca</th>
                    <th className="px-4 py-3 font-medium">Giờ ra ca</th>
                    <th className="px-4 py-3 font-medium text-right">Giờ làm việc</th>
                    <th className="px-4 py-3 font-medium">Trạng thái</th>
                    <th className="px-4 py-3 font-medium">Ghi chú</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEEEB]">
                  {myHistory.map((row) => (
                    <tr key={row.id} className="hover:bg-[#FAF9F6]">
                      <td className="px-4 py-3 font-medium text-[#1E2521] tabular-nums whitespace-nowrap">
                        {formatDateHCM(row.work_date)}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-[#1E2521]">
                        {row.check_in_at ? formatTimeHCM(row.check_in_at) : '-'}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-[#1E2521]">
                        {row.check_out_at ? formatTimeHCM(row.check_out_at) : '-'}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-[#244736]">
                        {formatMinutesLabel(row.actual_work_minutes)}
                      </td>
                      <td className="px-4 py-3">
                        <AttendanceStatusPill record={row} />
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A645E] max-w-[260px]">
                        {row.note || '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
      </>
      )}

      <AttendanceCameraModal
        open={scannerMode !== null}
        mode={scannerMode ?? 'check_in'}
        submitting={submittingAction}
        onClose={() => setScannerMode(null)}
        onCaptured={(photoUrl) => {
          if (scannerMode === 'check_out') {
            void handleCheckOut(photoUrl);
          } else {
            void handleCheckIn(photoUrl);
          }
        }}
      />
    </div>
  );
}

// =============================================================================
// OWNER STAFF, ATTENDANCE & PAYROLL DASHBOARD (Role: Owner)
// =============================================================================

export function StaffView() {
  const { user, isOwner } = useAuth();
  const { showToast } = useToast();

  const todayMonth = useMemo(
    () => getHCMDateKey(serverClock.nowDate()).slice(0, 7),
    []
  );
  const [tab, setTab] = useState<OwnerTab>('employees');
  const [periodMonth, setPeriodMonth] = useState(todayMonth);
  const [employeeFilter, setEmployeeFilter] = useState('all');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [showLocked, setShowLocked] = useState(false);
  const [search, setSearch] = useState('');

  // Modals
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<PublicUser | null>(null);
  const [confirmLockTarget, setConfirmLockTarget] = useState<PublicUser | null>(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [resolvingShift, setResolvingShift] = useState<AttendanceRecord | null>(null);
  const [viewingPhotoShift, setViewingPhotoShift] = useState<AttendanceRecord | null>(null);
  const [adjustingPayroll, setAdjustingPayroll] = useState<PayrollRecord | null>(null);
  const [payrollModalTarget, setPayrollModalTarget] = useState<{
    record: PayrollRecord;
    mode: PayrollModalMode;
  } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const queryClient = useQueryClient();
  const bump = () => {
    void queryClient.invalidateQueries({ queryKey: ['staff'] });
  };

  const accountsQuery = useQuery({
    queryKey: ['staff', 'accounts'],
    enabled: isOwner,
    queryFn: () => operationsRepository.listAccounts(),
  });

  const reportQuery = useQuery({
    queryKey: ['staff', 'report', periodMonth, employeeFilter],
    enabled: isOwner,
    queryFn: () =>
      operationsRepository.getStaffReportData(
        periodMonth,
        employeeFilter === 'all' ? undefined : employeeFilter
      ),
  });

  const accounts = accountsQuery.data ?? [];
  const reportData = reportQuery.data ?? null;
  const ownerLoading = accountsQuery.isLoading || reportQuery.isLoading;
  const ownerError = accountsQuery.isError || reportQuery.isError;
  const firstOwnerError = accountsQuery.error ?? reportQuery.error;
  const ownerRetrying = accountsQuery.isFetching || reportQuery.isFetching;
  const retryOwnerStaff = () => {
    void Promise.all([accountsQuery.refetch(), reportQuery.refetch()]);
  };

  if (!isOwner) {
    return <StaffPersonalAttendanceView />;
  }

  const isInactiveAccount = (acc: PublicUser) =>
    acc.account_status === 'locked' || acc.employment_status === 'inactive';

  const lockedCount = accounts.filter(isInactiveAccount).length;
  const activeAccountsCount = accounts.length - lockedCount;

  const filteredAccounts = accounts.filter((acc) => {
    if (!showLocked && isInactiveAccount(acc)) return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      acc.full_name.toLowerCase().includes(q) ||
      acc.username.toLowerCase().includes(q) ||
      acc.employee_code.toLowerCase().includes(q) ||
      acc.phone.includes(q)
    );
  });

  const attendanceRows = (reportData?.attendance_rows ?? []).filter((row) =>
    onlyIssues ? row.status === 'needs_review' : true
  );
  const payrollRows = reportData?.payroll_rows ?? [];
  const overview = reportData?.overview;

  const handleToggleLock = async (acc: PublicUser) => {
    const willLock = acc.account_status === 'active';
    try {
      await operationsRepository.toggleAccountLock(acc.id, willLock);
      bump();
      showToast({
        kind: willLock ? 'info' : 'success',
        title: willLock ? 'Đã khóa tài khoản' : 'Đã mở khóa tài khoản',
        description: `${acc.full_name} (${acc.username}). Dữ liệu lịch sử vẫn được giữ nguyên.`,
      });
    } catch (err) {
      showToast({
        kind: 'error',
        title: 'Không thể thay đổi trạng thái tài khoản',
        description: normalizeClientError(err, 'Vui lòng thử lại.'),
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
            Nhân sự & Lương
          </h1>
          <p className="mt-1 text-sm text-[#4A544E]">
            Quản lý tài khoản nhân viên, chấm công bằng ảnh chụp và chốt bảng lương hàng tháng.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setExportOpen(true)}
          >
            <FileSpreadsheet className="h-4 w-4" />
            Xuất Excel
          </Button>
          <Button
            type="button"
            onClick={() => {
              setEditingEmp(null);
              setEmpModalOpen(true);
            }}
          >
            <UserPlus className="h-4 w-4" />
            Tạo tài khoản
          </Button>
        </div>
      </div>

      {/* Staff & Payroll KPI Strip — never drop silently or show fake empty tables on error */}
      {ownerLoading ? (
        <div className="space-y-4">
          <div className="h-24 rounded-xl border border-[#DCDCD3] bg-white animate-pulse" />
          <div className="h-56 rounded-2xl border border-[#DCE0DB] bg-white animate-pulse" />
        </div>
      ) : ownerError ? (
        <ErrorStateCard
          title="Không thể tải dữ liệu nhân sự và bảng lương"
          error={firstOwnerError}
          retrying={ownerRetrying}
          onRetry={retryOwnerStaff}
        />
      ) : (
        <>
      {overview && (
        <section
          aria-label="Tổng quan nhân sự và lương"
          className="rounded-xl border border-[#DCDCD3] bg-[#E8E7E0] grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-px overflow-hidden"
        >
          <div className="bg-white px-5 py-4 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#4A544E]">
              <span>Tổng nhân viên</span>
              <span className="font-semibold text-[#244736] tabular-nums whitespace-nowrap">
                {overview.currently_working_count} đang trong ca
              </span>
            </div>
            <div className="mt-2.5 text-[28px] leading-none font-bold text-[#1E2521] tabular-nums">
              {overview.active_staff_count}
            </div>
          </div>

          <div className="bg-white px-5 py-4 flex flex-col justify-between">
            <div className="text-xs font-medium text-[#4A544E]">
              Tổng giờ làm {formatMonthVN(periodMonth)}
            </div>
            <div className="mt-2.5 text-[28px] leading-none font-bold text-[#1E2521] tabular-nums">
              {overview.total_work_hours.toLocaleString('vi-VN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{' '}
              <span className="text-base font-medium text-[#4A544E]">giờ</span>
            </div>
          </div>

          <div className="bg-white px-5 py-4 flex flex-col justify-between">
            <div className="text-xs font-medium text-[#4A544E]">
              Chi phí lương {formatMonthVN(periodMonth)}
            </div>
            <div className="mt-2.5 text-[28px] leading-none font-bold text-[#244736] tabular-nums">
              {formatVND(overview.total_pay_vnd)}
            </div>
            <div className="mt-2 text-xs text-[#5A645E] tabular-nums">
              {overview.paid_count} đã trả, {overview.confirmed_count} đã chốt,{' '}
              {overview.unconfirmed_count} chưa chốt
            </div>
          </div>

          <div className="bg-white px-5 py-4 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#4A544E]">
              <span>Ca thiếu giờ làm</span>
              {overview.needs_review_count > 0 && (
                <span className="rounded-md bg-[#FDF0F0] px-2 py-0.5 font-semibold text-[#B02A2A] whitespace-nowrap">
                  Cần xác nhận
                </span>
              )}
            </div>
            <div
              className={`mt-2.5 text-[28px] leading-none font-bold tabular-nums ${
                overview.needs_review_count > 0 ? 'text-[#B02A2A]' : 'text-[#1E2521]'
              }`}
            >
              {overview.needs_review_count}
            </div>
            {overview.needs_review_count > 0 && (
              <div className="mt-2 text-xs text-[#8E2525]">
                Chưa tính lương cho đến khi xác nhận
              </div>
            )}
          </div>
        </section>
      )}

      {/* Navigation Tabs + Period Filters */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SegmentedTabs
          layoutId="staff-owner-tabs"
          ariaLabel="Chuyển mục quản lý nhân sự"
          value={tab}
          onChange={setTab}
          options={[
            {
              id: 'employees',
              label: `Hồ sơ & Tài khoản (${showLocked ? accounts.length : activeAccountsCount})`,
              mobileLabel: `Hồ sơ (${showLocked ? accounts.length : activeAccountsCount})`,
            },
            {
              id: 'attendance',
              label: overview?.needs_review_count
                ? `Chấm công (${reportData?.attendance_rows.length ?? 0} | ${overview.needs_review_count} lỗi)`
                : `Chấm công (${reportData?.attendance_rows.length ?? 0})`,
              mobileLabel: overview?.needs_review_count
                ? `Chấm công (${overview.needs_review_count} lỗi)`
                : `Chấm công (${reportData?.attendance_rows.length ?? 0})`,
            },
            { id: 'payroll', label: `Bảng lương (${payrollRows.length})` },
          ]}
        />

        {tab === 'employees' ? (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full lg:w-auto">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A847E]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm tên, mã NV, SĐT..."
                className="w-full rounded-xl border border-[#DCE0DB] bg-white pl-9 pr-3 py-2 text-sm text-[#1E2521] placeholder:text-[#8E9691] focus:border-[#315C48] focus:outline-none"
              />
            </div>
            {lockedCount > 0 && (
              <label className="inline-flex items-center gap-2 rounded-xl border border-[#DCE0DB] bg-white px-3 py-2 text-xs font-medium text-[#1E2521] cursor-pointer select-none whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={showLocked}
                  onChange={(e) => setShowLocked(e.target.checked)}
                  className="accent-[#315C48]"
                />
                Hiện đã khóa ({lockedCount})
              </label>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2">
            <VietnameseMonthPicker
              value={periodMonth}
              onChange={setPeriodMonth}
              ariaLabelPrefix="Kỳ chấm công và bảng lương"
              className="w-full sm:w-auto"
            />
            <select
              value={employeeFilter}
              onChange={(e) => setEmployeeFilter(e.target.value)}
              className="w-full sm:w-auto rounded-xl border border-[#DCE0DB] bg-white px-3 py-2 text-sm text-[#1E2521] focus:border-[#315C48] focus:outline-none"
            >
              <option value="all">Tất cả nhân viên</option>
              {accounts
                .filter((a) => a.role === 'staff')
                .map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.employee_code} - {emp.full_name}
                  </option>
                ))}
            </select>
            {tab === 'attendance' && (
              <label className="inline-flex items-center gap-2 rounded-xl border border-[#DCE0DB] bg-white px-3 py-2 text-xs font-medium text-[#1E2521] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyIssues}
                  onChange={(e) => setOnlyIssues(e.target.checked)}
                  className="accent-[#315C48]"
                />
                Chỉ ca cần kiểm tra
              </label>
            )}
          </div>
        )}
      </div>

      {/* TAB 1: EMPLOYEES & ACCOUNTS */}
      {tab === 'employees' && (
        <section className="rounded-2xl border border-[#DCE0DB] bg-white overflow-hidden">
          {/* Mobile & Tablet Employee Cards */}
          <div className="lg:hidden divide-y divide-[#ECEEEB]">
            {filteredAccounts.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#4A544E]">
                Không tìm thấy nhân viên phù hợp.
              </div>
            ) : (
              filteredAccounts.map((acc) => (
                <div key={acc.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-[15px] text-[#1E2521]">
                          {acc.full_name}
                        </span>
                        {acc.role === 'owner' ? (
                          <span className="inline-flex rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37]">
                            Chủ quán
                          </span>
                        ) : acc.warehouse_role === 'stocktake' ? (
                          <span className="inline-flex rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#8E4906] whitespace-nowrap">
                            NV kiểm kê
                          </span>
                        ) : (
                          <span className="inline-flex rounded-md bg-[#F2F4F2] px-2 py-0.5 text-xs font-medium text-[#4A534E] whitespace-nowrap">
                            NV nhập/xuất
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs text-[#4A544E] tabular-nums">
                        {acc.employee_code}
                      </div>
                    </div>
                    <div className="shrink-0">
                      {acc.account_status === 'locked' ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#C93636]" />
                          Đã khóa
                        </span>
                      ) : acc.employment_status === 'inactive' ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#ECECE6] px-2 py-0.5 text-xs font-medium text-[#5B645F] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#949B96]" />
                          Đã nghỉ việc
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" />
                          Hoạt động
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] p-2.5 text-xs tabular-nums">
                    <div>
                      <span className="block text-[#5A645E]">Điện thoại</span>
                      <strong className="text-[#1E2521]">{acc.phone}</strong>
                    </div>
                    <div>
                      <span className="block text-[#5A645E]">Vào làm</span>
                      <strong className="text-[#1E2521]">{formatDateHCM(acc.start_date)}</strong>
                    </div>
                    <div>
                      <span className="block text-[#5A645E]">Lương/giờ</span>
                      <strong className="text-[#244736]">
                        {acc.role === 'owner' ? '-' : formatVND(acc.hourly_rate_vnd)}
                      </strong>
                    </div>
                  </div>

                  <div className={`grid gap-2 ${acc.id !== user.id ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingEmp(acc);
                        setEmpModalOpen(true);
                      }}
                      className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DCE0DB] bg-white px-3 text-[13px] font-medium text-[#1E2521] whitespace-nowrap active:bg-[#F3F5F3] cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0" />
                      Sửa thông tin
                    </button>
                    {acc.id !== user.id && (
                      <button
                        type="button"
                        onClick={() => {
                          if (acc.account_status === 'active') {
                            setConfirmLockTarget(acc);
                          } else {
                            handleToggleLock(acc);
                          }
                        }}
                        className={
                          acc.account_status === 'active'
                            ? 'h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#EBC7C7] bg-[#FDF5F5] px-3 text-[13px] font-medium text-[#A82A2A] whitespace-nowrap active:bg-[#FCE8E8] cursor-pointer'
                            : 'h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#C6DBC9] bg-[#EEF5F0] px-3 text-[13px] font-medium text-[#244736] whitespace-nowrap active:bg-[#E1EFE5] cursor-pointer'
                        }
                      >
                        {acc.account_status === 'active' ? (
                          <>
                            <Lock className="h-3.5 w-3.5 shrink-0" />
                            Khóa
                          </>
                        ) : (
                          <>
                            <Unlock className="h-3.5 w-3.5 shrink-0" />
                            Mở khóa
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop Table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#F6F6F2] text-xs text-[#5A645E] border-b border-[#E5E8E5]">
                <tr>
                  <th className="px-4 py-3 font-medium">Mã NV</th>
                  <th className="px-4 py-3 font-medium">Họ tên</th>
                  <th className="px-4 py-3 font-medium">Số điện thoại</th>
                  <th className="px-4 py-3 font-medium">Vai trò</th>
                  <th className="px-4 py-3 font-medium">Ngày vào làm</th>
                  <th className="px-4 py-3 font-medium text-right">Lương/giờ</th>
                  <th className="px-4 py-3 font-medium">Trạng thái</th>
                  <th className="px-4 py-3 font-medium text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECEEEB]">
                {filteredAccounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-[#FAF9F6]">
                    <td className="px-4 py-3 font-medium text-[#244736] tabular-nums whitespace-nowrap">
                      {acc.employee_code}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-[#1E2521]">{acc.full_name}</div>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-[#1E2521]">
                      {acc.phone}
                    </td>
                    <td className="px-4 py-3">
                      {acc.role === 'owner' ? (
                        <span className="inline-flex rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37]">
                          Chủ quán
                        </span>
                      ) : acc.warehouse_role === 'stocktake' ? (
                        <span className="inline-flex rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#8E4906] whitespace-nowrap">
                          NV kiểm kê
                        </span>
                      ) : (
                        <span className="inline-flex rounded-md bg-[#F2F4F2] px-2 py-0.5 text-xs font-medium text-[#4A534E] whitespace-nowrap">
                          NV nhập/xuất
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-[#5A645E]">
                      {formatDateHCM(acc.start_date)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums text-[#1E2521]">
                      {acc.role === 'owner' ? '-' : formatVND(acc.hourly_rate_vnd)}
                    </td>
                    <td className="px-4 py-3">
                      {acc.account_status === 'locked' ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#C93636]" />
                          Đã khóa
                        </span>
                      ) : acc.employment_status === 'inactive' ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#ECECE6] px-2 py-0.5 text-xs font-medium text-[#5B645F] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#949B96]" />
                          Đã nghỉ việc
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" />
                          Hoạt động
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEmp(acc);
                            setEmpModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#DCE0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1E2521] hover:bg-[#F3F5F3] cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Sửa
                        </button>
                        {acc.id !== user.id && (
                          <button
                            type="button"
                            onClick={() => {
                              if (acc.account_status === 'active') {
                                setConfirmLockTarget(acc);
                              } else {
                                handleToggleLock(acc);
                              }
                            }}
                            className={
                              acc.account_status === 'active'
                                ? 'inline-flex items-center gap-1 rounded-lg border border-[#EBC7C7] bg-[#FDF5F5] px-2.5 py-1.5 text-[13px] font-medium text-[#A82A2A] hover:bg-[#FCE8E8] cursor-pointer'
                                : 'inline-flex items-center gap-1 rounded-lg border border-[#C6DBC9] bg-[#EEF5F0] px-2.5 py-1.5 text-[13px] font-medium text-[#244736] hover:bg-[#E1EFE5] cursor-pointer'
                            }
                          >
                            {acc.account_status === 'active' ? (
                              <>
                                <Lock className="h-3.5 w-3.5" />
                                Khóa
                              </>
                            ) : (
                              <>
                                <Unlock className="h-3.5 w-3.5" />
                                Mở khóa
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: ATTENDANCE DETAILS */}
      {tab === 'attendance' && (
        <section className="rounded-2xl border border-[#DCE0DB] bg-white overflow-hidden">
          {attendanceRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#4A544E]">
              Không có dữ liệu chấm công phù hợp với bộ lọc {formatMonthVN(periodMonth).toLowerCase()}.
            </div>
          ) : (
            <>
              {/* Mobile & Tablet Attendance Cards */}
              <div className="lg:hidden divide-y divide-[#ECEEEB]">
                {attendanceRows.map((row) => (
                  <div key={row.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[15px] text-[#1E2521]">
                          {row.employee_name}
                        </div>
                        <div className="text-xs text-[#4A544E] tabular-nums">
                          {row.employee_code} · Ngày {formatDateHCM(row.work_date)}
                        </div>
                      </div>
                      <div className="shrink-0">
                        <AttendanceStatusPill record={row} />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] p-2.5 text-xs tabular-nums">
                      <div>
                        <span className="block text-[#5A645E]">Vào ca</span>
                        <strong className="text-sm text-[#1E2521]">
                          {row.check_in_at ? formatTimeHCM(row.check_in_at) : '-'}
                        </strong>
                      </div>
                      <div>
                        <span className="block text-[#5A645E]">Ra ca</span>
                        <strong className="text-sm text-[#1E2521]">
                          {row.check_out_at ? formatTimeHCM(row.check_out_at) : '-'}
                        </strong>
                      </div>
                      <div>
                        <span className="block text-[#5A645E]">Giờ làm</span>
                        <strong className="text-sm text-[#244736]">
                          {formatMinutesLabel(row.actual_work_minutes)}
                        </strong>
                      </div>
                    </div>

                    {(row.note || row.resolved_by_name) && (
                      <div className="text-xs text-[#4A544E] space-y-0.5">
                        {row.note && <div>Ghi chú: {row.note}</div>}
                        {row.resolved_by_name && (
                          <div className="text-[#315C48] font-medium">
                            Đã duyệt bởi {row.resolved_by_name}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      {(row.check_in_photo_url || row.check_out_photo_url) && (
                        <button
                          type="button"
                          onClick={() => setViewingPhotoShift(row)}
                          className="flex-1 h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DCE0DB] bg-white px-3 text-[13px] font-medium text-[#1E2521] active:bg-[#F3F5F3] cursor-pointer"
                        >
                          <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Xem ảnh
                        </button>
                      )}
                      {(row.status === 'needs_review' || row.status === 'completed') && (
                        <button
                          type="button"
                          onClick={() => setResolvingShift(row)}
                          className={`flex-1 h-9 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium cursor-pointer ${
                            row.status === 'needs_review'
                              ? 'bg-[#244736] text-white active:bg-[#1D3A2C]'
                              : 'border border-[#DCE0DB] bg-white text-[#1E2521] active:bg-[#F3F5F3]'
                          }`}
                        >
                          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                          {row.status === 'needs_review' ? 'Xác nhận ca' : 'Sửa giờ'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden lg:block overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#F6F6F2] text-xs text-[#5A645E] border-b border-[#E5E8E5]">
                    <tr>
                      <th className="px-4 py-3 font-medium">Nhân viên</th>
                      <th className="px-4 py-3 font-medium">Ngày làm</th>
                      <th className="px-4 py-3 font-medium">Giờ vào ca</th>
                      <th className="px-4 py-3 font-medium">Giờ ra ca</th>
                      <th className="px-4 py-3 font-medium text-right">Giờ làm việc</th>
                      <th className="px-4 py-3 font-medium">Trạng thái</th>
                      <th className="px-4 py-3 font-medium">Ghi chú</th>
                      <th className="px-4 py-3 font-medium text-right">Xử lý</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEEEB]">
                    {attendanceRows.map((row) => (
                      <tr key={row.id} className="hover:bg-[#FAF9F6]">
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#1E2521]">{row.employee_name}</div>
                          <div className="text-xs text-[#4A544E] tabular-nums">
                            {row.employee_code}
                          </div>
                        </td>
                        <td className="px-4 py-3 tabular-nums whitespace-nowrap text-[#1E2521]">
                          {formatDateHCM(row.work_date)}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-[#1E2521]">
                          {row.check_in_at ? formatTimeHCM(row.check_in_at) : '-'}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-[#1E2521]">
                          {row.check_out_at ? formatTimeHCM(row.check_out_at) : '-'}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums text-[#244736]">
                          {formatMinutesLabel(row.actual_work_minutes)}
                        </td>
                        <td className="px-4 py-3">
                          <AttendanceStatusPill record={row} />
                        </td>
                        <td className="px-4 py-3 text-xs text-[#5A645E] max-w-[220px]">
                          <div>{row.note || '-'}</div>
                          {row.resolved_by_name && (
                            <div className="text-[11px] text-[#315C48] mt-0.5">
                              Đã duyệt bởi {row.resolved_by_name}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {(row.check_in_photo_url || row.check_out_photo_url) && (
                              <button
                                type="button"
                                onClick={() => setViewingPhotoShift(row)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#DCE0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1E2521] hover:bg-[#F3F5F3] cursor-pointer"
                              >
                                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                                Xem ảnh
                              </button>
                            )}
                            {row.status === 'needs_review' ? (
                              <button
                                type="button"
                                onClick={() => setResolvingShift(row)}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#244736] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#1D3A2C] cursor-pointer"
                              >
                                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                                Xác nhận ca
                              </button>
                            ) : row.status === 'completed' ? (
                              <button
                                type="button"
                                onClick={() => setResolvingShift(row)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#DCE0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1E2521] hover:bg-[#F3F5F3] cursor-pointer"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                Sửa giờ
                              </button>
                            ) : (
                              <span className="text-xs text-[#8E9691]">-</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* TAB 3: MONTHLY PAYROLL */}
      {tab === 'payroll' && (
        <section className="rounded-2xl border border-[#DCE0DB] bg-white overflow-hidden">
          {payrollRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#4A544E]">
              Không có dữ liệu bảng lương trong {formatMonthVN(periodMonth).toLowerCase()}.
            </div>
          ) : (
            <>
              {/* Mobile & Tablet Payroll Cards */}
              <div className="lg:hidden divide-y divide-[#ECEEEB]">
                {payrollRows.map((row) => (
                  <div key={row.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[15px] text-[#1E2521]">
                          {row.employee_name}
                        </div>
                        <div className="text-xs text-[#4A544E] tabular-nums">
                          {row.employee_code}
                          {row.needs_review_count > 0 && (
                            <span className="ml-1.5 font-medium text-[#B02A2A]">
                              · {row.needs_review_count} ca thiếu dữ liệu
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0">
                        <PayrollStatusPill status={row.status} />
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#EDF2EE] border border-[#D4E2D7] px-3.5 py-2.5 flex items-center justify-between tabular-nums">
                      <span className="text-xs font-medium text-[#244736]">Tổng tiền công</span>
                      <strong className="text-lg font-bold text-[#244736]">
                        {formatVND(row.total_pay_vnd)}
                      </strong>
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] p-2.5 text-xs tabular-nums">
                      <div>
                        <span className="block text-[#5A645E]">Số ca</span>
                        <strong className="text-sm text-[#1E2521]">{row.shift_count}</strong>
                      </div>
                      <div>
                        <span className="block text-[#5A645E]">Tổng giờ</span>
                        <strong className="text-sm text-[#1E2521]">
                          {row.total_work_hours.toLocaleString('vi-VN', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                          g
                        </strong>
                      </div>
                      <div>
                        <span className="block text-[#5A645E]">Lương/giờ</span>
                        <strong className="text-sm text-[#1E2521]">
                          {formatVND(row.hourly_rate_vnd)}
                        </strong>
                      </div>
                    </div>

                    {(row.paid_at || row.confirmed_at || row.history.length > 0) && (
                      <div className="text-xs text-[#5A645E] space-y-0.5 tabular-nums">
                        {row.paid_at && (
                          <div>Ngày thanh toán: {formatDateHCM(row.paid_at)}</div>
                        )}
                        {row.confirmed_at && !row.paid_at && (
                          <div>Chốt lúc: {formatDateTimeHCM(row.confirmed_at)}</div>
                        )}
                        {row.history.length > 0 && row.history[row.history.length - 1].note && (
                          <div>Ghi chú: {row.history[row.history.length - 1].note}</div>
                        )}
                      </div>
                    )}

                    {row.status === 'unconfirmed' && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setAdjustingPayroll(row)}
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DCE0DB] bg-white px-3 text-[13px] font-medium text-[#1E2521] active:bg-[#F3F5F3] cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Chỉnh giờ
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPayrollModalTarget({ record: row, mode: 'confirm' })
                          }
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#244736] px-3 text-[13px] font-medium text-white active:bg-[#1D3A2C] cursor-pointer"
                        >
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          Chốt lương
                        </button>
                      </div>
                    )}

                    {row.status === 'confirmed' && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setPayrollModalTarget({ record: row, mode: 'pay' })
                          }
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#315C48] px-3 text-[13px] font-medium text-white active:bg-[#244736] cursor-pointer"
                        >
                          Đánh dấu đã trả
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPayrollModalTarget({ record: row, mode: 'reopen' })
                          }
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DCE0DB] bg-white px-3 text-[13px] font-medium text-[#4A544E] active:bg-[#F3F5F3] cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Mở lại
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden lg:block overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#F6F6F2] text-xs text-[#5A645E] border-b border-[#E5E8E5]">
                    <tr>
                      <th className="px-4 py-3 font-medium">Nhân viên</th>
                      <th className="px-4 py-3 font-medium text-right">Số ca</th>
                      <th className="px-4 py-3 font-medium text-right">Tổng giờ làm</th>
                      <th className="px-4 py-3 font-medium text-right">Lương/giờ</th>
                      <th className="px-4 py-3 font-medium text-right">Tổng tiền công</th>
                      <th className="px-4 py-3 font-medium">Trạng thái</th>
                      <th className="px-4 py-3 font-medium">Ngày thanh toán</th>
                      <th className="px-4 py-3 font-medium text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEEEB]">
                    {payrollRows.map((row) => (
                      <tr key={row.id} className="hover:bg-[#FAF9F6]">
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#1E2521]">{row.employee_name}</div>
                          <div className="text-xs text-[#6B746F] tabular-nums">
                            {row.employee_code}
                            {row.needs_review_count > 0 && (
                              <span className="ml-2 text-[#B02A2A]">
                                ({row.needs_review_count} ca thiếu dữ liệu)
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-[#1E2521]">
                          {row.shift_count}
                        </td>
                        <td className="px-4 py-3 text-right font-medium tabular-nums text-[#1E2521]">
                          <div>
                            {row.total_work_hours.toLocaleString('vi-VN', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}{' '}
                            giờ
                          </div>
                          {Boolean(row.adjustment_minutes) && (
                            <div className="text-[11px] text-[#315C48]">
                              Đã chỉnh: {row.adjustment_minutes! > 0 ? '+' : ''}
                              {(row.adjustment_minutes! / 60).toLocaleString('vi-VN', {
                                minimumFractionDigits: 0,
                                maximumFractionDigits: 2,
                              })}h
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-[#5A645E]">
                          {formatVND(row.hourly_rate_vnd)}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums text-[#244736]">
                          {formatVND(row.total_pay_vnd)}
                        </td>
                        <td className="px-4 py-3">
                          <PayrollStatusPill status={row.status} />
                          {row.history.length > 0 && (
                            <div className="mt-1 text-[11px] text-[#6B746F]">
                              {row.history[row.history.length - 1].note}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-xs text-[#5A645E]">
                          {row.paid_at ? formatDateHCM(row.paid_at) : '-'}
                          {row.confirmed_at && !row.paid_at && (
                            <div className="text-[11px] text-[#7A847E]">
                              Chốt lúc {formatDateTimeHCM(row.confirmed_at)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {row.status === 'unconfirmed' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setAdjustingPayroll(row)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#DCE0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1E2521] hover:bg-[#F3F5F3] cursor-pointer"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                  Chỉnh giờ
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPayrollModalTarget({ record: row, mode: 'confirm' })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#244736] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#1D3A2C] cursor-pointer"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  Chốt lương
                                </button>
                              </>
                            )}
                            {row.status === 'confirmed' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPayrollModalTarget({ record: row, mode: 'pay' })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#315C48] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#244736] cursor-pointer"
                                >
                                  Đánh dấu đã trả
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPayrollModalTarget({ record: row, mode: 'reopen' })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#DCE0DB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#5A645E] hover:bg-[#F3F5F3] cursor-pointer"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  Mở lại
                                </button>
                              </>
                            )}
                            {row.status === 'paid' && (
                              <span className="text-xs font-medium text-[#224A37]">
                                Hoàn tất
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
        </>
      )}

      {/* Owner Modals */}
      <EmployeeFormModal
        open={empModalOpen}
        onClose={() => setEmpModalOpen(false)}
        actor={user}
        editing={editingEmp}
        onSaved={bump}
      />
      <ShopQrModal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        actor={user}
      />
      <ResolveAttendanceModal
        open={Boolean(resolvingShift)}
        onClose={() => setResolvingShift(null)}
        actor={user}
        record={resolvingShift}
        onResolved={bump}
      />
      <AttendancePhotoModal
        record={viewingPhotoShift}
        onClose={() => setViewingPhotoShift(null)}
      />
      <AdjustPayrollHoursModal
        record={adjustingPayroll}
        onClose={() => setAdjustingPayroll(null)}
        onSaved={() => {
          bump();
          showToast({ kind: 'success', title: 'Đã cập nhật điều chỉnh tổng giờ làm' });
        }}
        onSubmit={(input) => operationsRepository.adjustPayrollHours(input)}
      />
      <PayrollActionModal
        open={Boolean(payrollModalTarget)}
        onClose={() => setPayrollModalTarget(null)}
        actor={user}
        record={payrollModalTarget?.record ?? null}
        mode={payrollModalTarget?.mode ?? 'confirm'}
        onUpdated={bump}
      />
      <ExportStaffExcelModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        actor={user}
        employees={accounts}
        defaultPeriodMonth={periodMonth}
      />

      {/* Confirmation before locking an employee account (prevents misclicks) */}
      <Modal
        open={Boolean(confirmLockTarget)}
        onClose={() => setConfirmLockTarget(null)}
        title="Xác nhận khóa tài khoản"
        subtitle={
          confirmLockTarget
            ? `${confirmLockTarget.full_name} (${confirmLockTarget.employee_code}, tài khoản: ${confirmLockTarget.username})`
            : undefined
        }
        maxWidthClass="sm:max-w-md"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setConfirmLockTarget(null)}
              className="w-full sm:w-auto"
            >
              Quay lại
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (confirmLockTarget) {
                  handleToggleLock(confirmLockTarget);
                  setConfirmLockTarget(null);
                }
              }}
              className="w-full sm:w-auto"
            >
              Xác nhận khóa
            </Button>
          </>
        }
      >
        <p className="text-sm text-[#4A544E] leading-relaxed">
          Sau khi khóa, nhân viên này sẽ không thể đăng nhập vào hệ thống nữa. Toàn bộ lịch sử chấm công, bảng lương và phiếu kho cũ vẫn được giữ nguyên. Bạn có thể bấm <strong>Mở khóa</strong> lại bất cứ lúc nào.
        </p>
      </Modal>
    </div>
  );
}
