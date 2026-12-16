'use client';

import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Download, Eye, EyeOff, FileSpreadsheet, RefreshCw } from 'lucide-react';
import {
  AttendanceRecord,
  EmploymentStatus,
  PayrollRecord,
  PublicUser,
  ShopQrToken,
  UserRole,
} from '@/types/operations';
import { operationsRepository } from '@/lib/data/operationsRepository';
import {
  exportStaffReportToExcel,
  getStaffReportFileName,
} from './staffExcelExporter';
import { formatVND } from '@/lib/money';
import {
  formatDateHCM,
  formatDateTimeHCM,
  formatTimeHCM,
  getHCMDateKey,
  serverClock,
} from '@/lib/time';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { VietnameseMonthPicker } from '@/components/ui/VietnameseMonthPicker';
import { useToast } from '@/components/ui/ToastProvider';
import { normalizeClientError } from '@/lib/net/fetchClient';

function extractError(err: unknown): string {
  if (err && typeof err === 'object' && 'issues' in err) {
    const issues = (err as { issues?: Array<{ message?: string }> }).issues;
    if (issues && issues[0]?.message) return issues[0].message;
  }
  return normalizeClientError(err, 'Đã xảy ra lỗi, vui lòng thử lại.');
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  if (!y || !m) return ym;
  return `Tháng ${Number(m)}/${y}`;
}

const INPUT_CLASS =
  'w-full rounded-md border border-[#D4D9D3] bg-white px-3 py-2 text-sm text-[#1E2521] placeholder:text-[#8E9691] focus:border-[#315C48] focus:outline-none focus:ring-2 focus:ring-[#315C48]/15';

// =============================================================================
// 1. CREATE / EDIT EMPLOYEE ACCOUNT MODAL (Owner Only)
// =============================================================================

export function EmployeeFormModal({
  open,
  onClose,
  actor,
  editing,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  actor: PublicUser;
  editing: PublicUser | null;
  onSaved: () => void;
}) {
  const { showToast } = useToast();
  const todayKey = getHCMDateKey(serverClock.nowDate());

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>('staff');
  const [warehouseRole, setWarehouseRole] = useState<'in_out' | 'stocktake'>('in_out');
  const [startDate, setStartDate] = useState(todayKey);
  const [hourlyRate, setHourlyRate] = useState('25000');
  const [employmentStatus, setEmploymentStatus] =
    useState<EmploymentStatus>('active');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPassword('');
    setShowPassword(false);
    setSubmitting(false);
    if (editing) {
      setUsername(editing.username);
      setFullName(editing.full_name);
      setPhone(editing.phone);
      setRole(editing.role);
      setWarehouseRole(editing.warehouse_role === 'stocktake' ? 'stocktake' : 'in_out');
      setStartDate(editing.start_date);
      setHourlyRate(String(editing.hourly_rate_vnd));
      setEmploymentStatus(editing.employment_status);
    } else {
      setUsername('');
      setFullName('');
      setPhone('');
      setRole('staff');
      setWarehouseRole('in_out');
      setStartDate(todayKey);
      setHourlyRate('25000');
      setEmploymentStatus('active');
    }
  }, [open, editing, todayKey]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    void actor;
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const rateNum = Math.round(Number(hourlyRate) || 0);
      if (editing) {
        await operationsRepository.updateAccount({
          id: editing.id,
          full_name: fullName,
          phone,
          start_date: startDate,
          hourly_rate_vnd: rateNum,
          employment_status: employmentStatus,
          warehouse_role: role === 'staff' ? warehouseRole : undefined,
          new_password: password.trim() ? password : '',
        });
        showToast({
          kind: 'success',
          title: 'Đã cập nhật hồ sơ nhân viên',
          description: fullName.trim(),
        });
      } else {
        await operationsRepository.createAccount({
          username,
          password,
          full_name: fullName,
          phone,
          role,
          warehouse_role: role === 'staff' ? warehouseRole : 'in_out',
          start_date: startDate,
          hourly_rate_vnd: rateNum,
        });
        showToast({
          kind: 'success',
          title: 'Đã tạo tài khoản mới',
          description: `${fullName.trim()} (${username.trim().toLowerCase()})`,
        });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Chỉnh sửa hồ sơ nhân viên' : 'Tạo tài khoản nhân viên'}
      subtitle={
        editing
          ? `Mã ${editing.employee_code}, tên đăng nhập ${editing.username}.`
          : 'Mỗi nhân viên dùng một tài khoản riêng để chấm công và thao tác kho.'
      }
      maxWidthClass="max-w-lg"
      preventBackdropClose={submitting}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {!editing && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#4A534E] mb-1">
                Tên đăng nhập
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="VD: nhanvien4"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#4A534E] mb-1">
                Vai trò
              </label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className={INPUT_CLASS}
              >
                <option value="staff">Nhân viên</option>
                <option value="owner">Chủ quán</option>
              </select>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Họ và tên
            </label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="VD: Nguyễn Thu Hà"
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Số điện thoại
            </label>
            <input
              type="tel"
              required={role === 'staff'}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0901234567"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Ngày bắt đầu làm việc
            </label>
            <input
              type="date"
              required
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Mức lương theo giờ (VNĐ)
            </label>
            <input
              type="number"
              min="0"
              step="1000"
              required
              value={hourlyRate}
              onChange={(e) => setHourlyRate(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>

        {role === 'staff' && (
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Phân quyền thao tác kho
            </label>
            <select
              value={warehouseRole}
              onChange={(e) =>
                setWarehouseRole(e.target.value === 'stocktake' ? 'stocktake' : 'in_out')
              }
              className={INPUT_CLASS}
            >
              <option value="in_out">Nhân viên nhập/xuất (chỉ tạo phiếu nhập & xuất kho)</option>
              <option value="stocktake">Nhân viên kiểm kê (chỉ tạo phiếu kiểm kê)</option>
            </select>
          </div>
        )}

        {editing && (
          <div className="rounded-xl bg-[#F6F6F2] px-3.5 py-2.5 text-xs text-[#5A645E]">
            Khi thay đổi mức lương theo giờ, các kỳ lương cũ và bảng lương đã chốt vẫn giữ nguyên mức lương lịch sử.
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              {editing ? 'Mật khẩu mới' : 'Mật khẩu đăng nhập'}
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required={!editing}
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Tối thiểu 6 ký tự"
                className={`${INPUT_CLASS} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#5A645E] hover:text-[#1E2521] cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
            {role === 'staff' && (
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Phân quyền thao tác kho
            </label>
            <select
              value={warehouseRole}
              onChange={(e) =>
                setWarehouseRole(e.target.value === 'stocktake' ? 'stocktake' : 'in_out')
              }
              className={INPUT_CLASS}
            >
              <option value="in_out">Nhân viên nhập/xuất (chỉ tạo phiếu nhập & xuất kho)</option>
              <option value="stocktake">Nhân viên kiểm kê (chỉ tạo phiếu kiểm kê)</option>
            </select>
          </div>
        )}

        {editing && (
              <p className="mt-1 text-[11px] text-[#5A645E]">
                Bỏ trống nếu không muốn đổi mật khẩu.
              </p>
            )}
          </div>
          {role === 'staff' && (
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Phân quyền thao tác kho
            </label>
            <select
              value={warehouseRole}
              onChange={(e) =>
                setWarehouseRole(e.target.value === 'stocktake' ? 'stocktake' : 'in_out')
              }
              className={INPUT_CLASS}
            >
              <option value="in_out">Nhân viên nhập/xuất (chỉ tạo phiếu nhập & xuất kho)</option>
              <option value="stocktake">Nhân viên kiểm kê (chỉ tạo phiếu kiểm kê)</option>
            </select>
          </div>
        )}

        {editing && (
            <div>
              <label className="block text-xs font-medium text-[#4A534E] mb-1">
                Trạng thái làm việc
              </label>
              <select
                value={employmentStatus}
                onChange={(e) =>
                  setEmploymentStatus(e.target.value as EmploymentStatus)
                }
                className={INPUT_CLASS}
              >
                <option value="active">Đang làm việc</option>
                <option value="inactive">Đã nghỉ việc</option>
              </select>
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-xl border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Hủy
          </Button>
          <Button type="submit" loading={submitting}>
            {editing ? 'Lưu thay đổi' : 'Tạo tài khoản'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// =============================================================================
// 2. SHOP QR ATTENDANCE MODAL (Owner displays & rotates shop QR)
// =============================================================================

export function ShopQrModal({
  open,
  onClose,
  actor,
}: {
  open: boolean;
  onClose: () => void;
  actor: PublicUser;
}) {
  const { showToast } = useToast();
  const [qr, setQr] = useState<ShopQrToken | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [loadingQr, setLoadingQr] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadQr = async (forceRotate = false) => {
    void actor;
    setLoadError(null);
    if (forceRotate) setRotating(true);
    else setLoadingQr(true);
    try {
      const next = forceRotate
        ? await operationsRepository.rotateShopQr()
        : await operationsRepository.getShopQr();
      setQr(next);
      if (forceRotate) {
        showToast({
          kind: 'success',
          title: 'Đã tạo mã QR chấm công mới',
          description: 'Mã QR cũ đã hết hiệu lực.',
        });
      }
    } catch (err) {
      const msg = extractError(err);
      setLoadError(msg);
      // When modal has no QR yet, ErrorStateCard is already displayed inline inside the dialog —
      // avoid firing a duplicate top-right error Toast at the same time.
      if (forceRotate || qr) {
        showToast({
          kind: 'error',
          title: forceRotate ? 'Không thể tạo mã QR mới' : 'Không thể tải mã QR',
          description: msg,
        });
      }
    } finally {
      setLoadingQr(false);
      setRotating(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadQr(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!qr) return;
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://caphehocbai.local';
    const payload = `${origin}/staff?qr=${encodeURIComponent(qr.token)}`;
    QRCode.toDataURL(payload, {
      width: 240,
      margin: 2,
      color: { dark: '#1E2521', light: '#FFFFFF' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [qr]);

  const handleCopyToken = async () => {
    if (!qr) return;
    try {
      await navigator.clipboard.writeText(qr.token);
      showToast({
        kind: 'info',
        title: 'Đã sao chép mã QR',
        description: qr.token,
      });
    } catch {
      showToast({
        kind: 'error',
        title: 'Không thể sao chép tự động',
        description: `Vui lòng chép thủ công mã ${qr.token}`,
      });
    }
  };

  const handleDownloadPrintableQr = () => {
    if (!qr || !qrDataUrl) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const W = 720;
      const H = 920;
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Clean warm background
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, W, H);

      // Top Forest Green Brand Header
      ctx.fillStyle = '#244736';
      ctx.fillRect(0, 0, W, 170);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 36px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Cà Phê Học Bài', W / 2, 76);

      ctx.fillStyle = '#E5B863';
      ctx.font = '600 22px sans-serif';
      ctx.fillText('MÃ QR CHẤM CÔNG TẠI QUẦY', W / 2, 126);

      // QR Code Frame
      const qrSize = 460;
      const qrX = (W - qrSize) / 2;
      const qrY = 215;
      ctx.strokeStyle = '#DCE0DB';
      ctx.lineWidth = 3;
      ctx.strokeRect(qrX - 16, qrY - 16, qrSize + 32, qrSize + 32);
      ctx.drawImage(img, qrX, qrY, qrSize, qrSize);

      // Token & Instructions
      ctx.fillStyle = '#244736';
      ctx.font = 'bold 28px monospace';
      ctx.fillText(qr.token, W / 2, 745);

      ctx.fillStyle = '#4A534E';
      ctx.font = '20px sans-serif';
      ctx.fillText('Nhân viên mở mục Chấm công trên điện thoại để quét', W / 2, 800);

      ctx.fillStyle = '#6B746F';
      ctx.font = '18px sans-serif';
      ctx.fillText(`Hiệu lực đến: ${formatDateTimeHCM(qr.expires_at)}`, W / 2, 845);

      const fileName = `MaQR_ChamCong_CaPheHocBai_${qr.token}.png`;
      canvas.toBlob(async (blob) => {
        if (!blob) return;

        // Only use Web Share API on iOS (which has "Save Image"); Android Chrome downloads PNG directly
        const isIOS =
          typeof navigator !== 'undefined' &&
          /iPhone|iPad|iPod/i.test(navigator.userAgent);
        if (isIOS && typeof navigator.share === 'function' && typeof File !== 'undefined') {
          try {
            const file = new File([blob], fileName, { type: 'image/png' });
            if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
              await navigator.share({
                files: [file],
                title: 'Mã QR chấm công Cà Phê Học Bài',
              });
              return;
            }
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') return;
          }
        }

        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = fileName;
        link.href = blobUrl;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);

        const isInAppBrowser =
          typeof navigator !== 'undefined' &&
          /FBAN|FBAV|Messenger|Zalo|Line|Instagram/i.test(navigator.userAgent);

        showToast({
          kind: 'success',
          title: 'Đã tải ảnh mã QR để in',
          description: isInAppBrowser
            ? 'Nếu không thấy ảnh trong thư viện, hãy mở link này bằng Chrome hoặc Safari rồi tải lại.'
            : 'Bạn có thể in ảnh này dán tại quầy cho nhân viên quét.',
        });
      }, 'image/png');
    };
    img.src = qrDataUrl;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Mã QR chấm công tại quán"
      subtitle="Nhân viên đăng nhập tài khoản cá nhân và quét mã này để chấm công vào ca hoặc ra ca."
      maxWidthClass="max-w-md"
    >
      {loadingQr && !qr ? (
        <div className="py-12 text-center text-sm text-[#5A645E]">
          Đang tải mã QR chấm công…
        </div>
      ) : loadError && !qr ? (
        <div className="space-y-4">
          <ErrorStateCard
            compact
            title="Không thể tải mã QR chấm công"
            message={loadError}
            retrying={loadingQr}
            onRetry={() => void loadQr(false)}
          />
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>
      ) : qr ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center rounded-2xl border border-[#E5E8E5] bg-[#FAF9F6] p-5">
            {qrDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={qrDataUrl}
                alt="Mã QR chấm công Cà Phê Học Bài"
                className="h-52 w-52 rounded-xl border border-[#E5E8E5] bg-white p-2"
              />
            ) : (
              <div className="h-52 w-52 rounded-xl bg-white border border-[#E5E8E5] flex items-center justify-center text-xs text-[#6B746F]">
                Đang tạo mã QR...
              </div>
            )}
            <div className="mt-4 flex items-center gap-2">
              <code className="rounded-lg border border-[#DCE0DB] bg-white px-3 py-1.5 text-sm font-semibold tracking-wide text-[#244736] tabular-nums">
                {qr.token}
              </code>
              <button
                type="button"
                onClick={handleCopyToken}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DCE0DB] bg-white px-2.5 text-xs font-medium text-[#1E2521] hover:bg-[#F3F5F3] cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                Chép
              </button>
            </div>
            <p className="mt-2 text-xs text-[#5A645E] tabular-nums">
              Hiệu lực đến {formatDateTimeHCM(qr.expires_at)}
            </p>
          </div>

          <p className="text-xs text-[#5A645E] leading-relaxed">
            Chủ quán nên làm mới mã QR định kỳ để giảm rủi ro chấm công hộ. Mã cũ sẽ lập tức không còn hợp lệ khi tạo mã mới.
          </p>

          <div className="flex flex-wrap justify-between gap-2 pt-1">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={!qrDataUrl}
                onClick={handleDownloadPrintableQr}
              >
                <Download className="h-4 w-4" />
                Tải ảnh QR để in
              </Button>
              {actor.role === 'owner' && (
                <Button
                  type="button"
                  variant="secondary"
                  loading={rotating}
                  onClick={() => void loadQr(true)}
                >
                  <RefreshCw className="h-4 w-4" />
                  Tạo mã mới
                </Button>
              )}
            </div>
            <Button type="button" onClick={onClose} disabled={rotating}>
              Đóng
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

// =============================================================================
// 3. RESOLVE MISSING CHECK-IN / CHECK-OUT MODAL (Owner Only)
// =============================================================================

export function ResolveAttendanceModal({
  open,
  onClose,
  actor,
  record,
  onResolved,
}: {
  open: boolean;
  onClose: () => void;
  actor: PublicUser;
  record: AttendanceRecord | null;
  onResolved: () => void;
}) {
  const { showToast } = useToast();
  const [workDate, setWorkDate] = useState('');
  const [checkInTime, setCheckInTime] = useState('08:00');
  const [checkOutTime, setCheckOutTime] = useState('16:00');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !record) return;
    setError(null);
    setSubmitting(false);
    setWorkDate(record.work_date);
    setCheckInTime(record.check_in_at ? formatTimeHCM(record.check_in_at) : '08:00');
    setCheckOutTime(record.check_out_at ? formatTimeHCM(record.check_out_at) : '16:00');
    setNote(record.note ? `Đã kiểm tra: ${record.note}` : '');
  }, [open, record]);

  if (!record) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    void actor;
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const checkInIso = `${workDate}T${checkInTime}:00+07:00`;
      const checkOutIso = `${workDate}T${checkOutTime}:00+07:00`;
      await operationsRepository.resolveAttendanceIssue({
        record_id: record.id,
        check_in_at: checkInIso,
        check_out_at: checkOutIso,
        note,
      });
      showToast({
        kind: 'success',
        title: 'Đã xác nhận ca chấm công',
        description: `${record.employee_name} ngày ${formatDateHCM(workDate)}`,
      });
      onResolved();
      onClose();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Xác nhận ca thiếu dữ liệu"
      subtitle={`${record.employee_name} (${record.employee_code}), ngày ${formatDateHCM(record.work_date)}.`}
      maxWidthClass="max-w-md"
      preventBackdropClose={submitting}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-[#EBD5A7] bg-[#FFF9ED] px-3.5 py-2.5 text-xs text-[#7D4B0A] space-y-1">
          <div className="font-medium">
            {record.issue_type === 'missing_check_in'
              ? 'Trạng thái: Thiếu giờ vào ca'
              : record.issue_type === 'missing_check_out'
                ? 'Trạng thái: Thiếu giờ ra ca'
                : 'Trạng thái: Ca cần chủ quán kiểm tra'}
          </div>
          {record.note && <div>Ghi chú hiện tại: {record.note}</div>}
          <div>
            Giờ làm việc sẽ được tính bằng Giờ ra ca trừ Giờ vào ca sau khi Chủ quán xác nhận.
          </div>
          <div className="font-medium text-[#6B420D]">
            Chỉ chỉnh được giờ làm trong cùng một ngày.
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#4A534E] mb-1">
            Ngày làm việc
          </label>
          <input
            type="date"
            required
            value={workDate}
            onChange={(e) => setWorkDate(e.target.value)}
            className={`${INPUT_CLASS} tabular-nums`}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Giờ vào ca xác nhận
            </label>
            <input
              type="time"
              required
              value={checkInTime}
              onChange={(e) => setCheckInTime(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Giờ ra ca xác nhận
            </label>
            <input
              type="time"
              required
              value={checkOutTime}
              onChange={(e) => setCheckOutTime(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#4A534E] mb-1">
            Ghi chú xác nhận của Chủ quán
          </label>
          <textarea
            rows={2}
            required
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: Nhân viên quên quét mã lúc về 16:00."
            className={INPUT_CLASS}
          />
        </div>

        {error && (
          <div className="rounded-xl border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Hủy
          </Button>
          <Button type="submit" loading={submitting}>
            Xác nhận giờ công
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// =============================================================================
// 4. PAYROLL ACTION MODAL (Confirm / Mark Paid / Reopen)
// =============================================================================

export type PayrollModalMode = 'confirm' | 'pay' | 'reopen';

export function PayrollActionModal({
  open,
  onClose,
  actor,
  record,
  mode,
  onUpdated,
}: {
  open: boolean;
  onClose: () => void;
  actor: PublicUser;
  record: PayrollRecord | null;
  mode: PayrollModalMode;
  onUpdated: () => void;
}) {
  const { showToast } = useToast();
  const todayKey = getHCMDateKey(serverClock.nowDate());
  const [paidDate, setPaidDate] = useState(todayKey);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setNote('');
    setPaidDate(todayKey);
  }, [open, record, mode, todayKey]);

  if (!record) return null;

  const title =
    mode === 'confirm'
      ? 'Chốt bảng lương nhân viên'
      : mode === 'pay'
        ? 'Xác nhận đã thanh toán lương'
        : 'Mở lại bảng lương đã chốt';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    void actor;
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'confirm') {
        await operationsRepository.confirmPayroll(
          record.employee_id,
          record.period_month,
          note
        );
        showToast({
          kind: 'success',
          title: 'Đã chốt bảng lương',
          description: `${record.employee_name} — ${formatMonthLabel(record.period_month)}: ${formatVND(record.total_pay_vnd)}`,
        });
      } else if (mode === 'pay') {
        await operationsRepository.markPayrollPaid(
          record.employee_id,
          record.period_month,
          paidDate ? `${paidDate}T12:00:00+07:00` : undefined,
          note
        );
        showToast({
          kind: 'success',
          title: 'Đã cập nhật thanh toán lương',
          description: `${record.employee_name} ngày ${formatDateHCM(paidDate)}`,
        });
      } else {
        await operationsRepository.reopenPayroll(
          record.employee_id,
          record.period_month,
          note
        );
        showToast({
          kind: 'info',
          title: 'Đã mở lại bảng lương',
          description: `Lý do đã được lưu vào lịch sử điều chỉnh của ${record.employee_name}.`,
        });
      }
      onUpdated();
      onClose();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      subtitle={`${record.employee_name} (${record.employee_code}), ${formatMonthLabel(record.period_month)}.`}
      maxWidthClass="max-w-md"
      preventBackdropClose={submitting}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-[#E5E8E5] bg-[#FAF9F6] p-3.5 text-sm space-y-1.5">
          <div className="flex justify-between">
            <span className="text-[#5A645E]">Tổng giờ làm thực tế</span>
            <span className="font-semibold text-[#1E2521] tabular-nums">
              {record.total_work_hours} giờ ({record.shift_count} ca)
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#5A645E]">Mức lương theo giờ</span>
            <span className="font-medium text-[#1E2521] tabular-nums">
              {formatVND(record.hourly_rate_vnd)}/giờ
            </span>
          </div>
          <div className="flex justify-between border-t border-[#E5E8E5] pt-1.5">
            <span className="font-medium text-[#1E2521]">Tổng tiền công</span>
            <span className="font-semibold text-[#244736] tabular-nums">
              {formatVND(record.total_pay_vnd)}
            </span>
          </div>
        </div>

        {mode === 'confirm' && record.needs_review_count > 0 && (
          <div className="rounded-xl border border-[#EBD5A7] bg-[#FFF9ED] px-3.5 py-2.5 text-xs text-[#7D4B0A]">
            Nhân viên còn <strong>{record.needs_review_count} ca thiếu dữ liệu</strong> chưa được xác nhận. Các ca này chưa được tính vào tổng giờ công trên.
          </div>
        )}

        {mode === 'confirm' && (
          <p className="text-xs text-[#5A645E]">
            Sau khi chốt, bảng lương tháng này sẽ được khóa lại và không đổi kể cả khi sau này sửa mức lương.
          </p>
        )}

        {mode === 'pay' && (
          <div>
            <label className="block text-xs font-medium text-[#4A534E] mb-1">
              Ngày thanh toán
            </label>
            <input
              type="date"
              required
              value={paidDate}
              onChange={(e) => setPaidDate(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-[#4A534E] mb-1">
            {mode === 'reopen' ? 'Lý do mở lại bảng lương (bắt buộc)' : 'Ghi chú (không bắt buộc)'}
          </label>
          <textarea
            rows={2}
            required={mode === 'reopen'}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={
              mode === 'reopen'
                ? 'VD: Cần bổ sung xác nhận ca thiếu giờ ra ca ngày 10/12.'
                : mode === 'pay'
                  ? 'VD: Đã chuyển khoản ngân hàng.'
                  : 'VD: Đã kiểm tra đủ chấm công tháng.'
            }
            className={INPUT_CLASS}
          />
        </div>

        {error && (
          <div className="rounded-xl border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Hủy
          </Button>
          <Button type="submit" loading={submitting}>
            {mode === 'confirm'
              ? 'Chốt bảng lương'
              : mode === 'pay'
                ? 'Xác nhận đã thanh toán'
                : 'Mở lại bảng lương'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// =============================================================================
// 5. EXPORT STAFF & PAYROLL EXCEL MODAL (3 Sheets, Owner Only)
// =============================================================================

export function ExportStaffExcelModal({
  open,
  onClose,
  actor,
  employees,
  defaultPeriodMonth,
}: {
  open: boolean;
  onClose: () => void;
  actor: PublicUser;
  employees: PublicUser[];
  defaultPeriodMonth: string;
}) {
  const { showToast } = useToast();
  const [periodMonth, setPeriodMonth] = useState(defaultPeriodMonth);
  const [employeeId, setEmployeeId] = useState('all');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (open) {
      setPeriodMonth(defaultPeriodMonth);
      setEmployeeId('all');
    }
  }, [open, defaultPeriodMonth]);

  const fileName = getStaffReportFileName(periodMonth || defaultPeriodMonth);

  const handleExport = async () => {
    setExporting(true);
    try {
      void actor;
      const data = await operationsRepository.getStaffReportData(
        periodMonth,
        employeeId === 'all' ? undefined : employeeId
      );
      const res = await exportStaffReportToExcel(data);
      showToast({
        kind: 'success',
        title: 'Đã xuất báo cáo nhân sự Excel',
        description: res.fileName,
      });
      onClose();
    } catch (err) {
      showToast({
        kind: 'error',
        title: 'Không thể xuất tệp Excel',
        description: extractError(err),
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Xuất báo cáo nhân sự & lương Excel"
      subtitle="Tệp gồm 3 trang: Tổng hợp lương, Chi tiết chấm công và Chi tiết tính lương."
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-[#4A534E] mb-1">
            Tháng báo cáo
          </label>
          <VietnameseMonthPicker
            value={periodMonth}
            onChange={setPeriodMonth}
            ariaLabelPrefix="Tháng báo cáo"
            className="w-full"
            selectClassName="w-full rounded-md border-[#D4D9D3]"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[#4A534E] mb-1">
            Lọc theo nhân viên
          </label>
          <select
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value)}
            className={INPUT_CLASS}
          >
            <option value="all">Tất cả nhân viên</option>
            {employees
              .filter((e) => e.role === 'staff')
              .map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.employee_code} - {emp.full_name}
                </option>
              ))}
          </select>
        </div>

        <div className="rounded-xl border border-[#DCE0DB] bg-[#FAF9F6] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#5A645E]">Tên tệp dự kiến</span>
            <span className="font-semibold text-[#244736] tabular-nums truncate">
              {fileName}
            </span>
          </div>
          <div className="text-[#5A645E] leading-relaxed">
            Bao gồm tổng hợp giờ công & lương, chi tiết từng ca làm (kể cả ca thiếu dữ liệu cần kiểm tra) và công thức tính tiền công theo mức lương áp dụng trong kỳ.
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Hủy
          </Button>
          <Button
            type="button"
            disabled={exporting || !periodMonth}
            onClick={handleExport}
          >
            <FileSpreadsheet className="h-4 w-4" />
            {exporting ? 'Đang tạo tệp...' : 'Xuất Excel'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
