'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Check, FileSpreadsheet } from 'lucide-react';
import {
  getReportFileName,
  ReportPeriodSpec,
} from './reportCalculations';
import { exportReportToExcel } from './excel/excelExportService';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SuccessCheckAnimation } from '@/components/ui/SuccessCheckAnimation';
import { useToast } from '@/components/ui/ToastProvider';
import { cn } from '@/lib/utils';

interface ExportExcelModalProps {
  open: boolean;
  initialPeriod: ReportPeriodSpec;
  onClose: () => void;
}

type ExportType = ReportPeriodSpec['type'];

const TYPE_OPTIONS: Array<{ id: ExportType; label: string; short: string }> = [
  { id: 'daily', label: 'Báo cáo ngày', short: 'Phân tích theo 24 khung giờ' },
  { id: 'monthly', label: 'Báo cáo tháng', short: 'Đủ ngày & thứ trong tuần' },
  { id: 'yearly', label: 'Báo cáo năm', short: 'Tổng hợp 12 tháng & thứ' },
  { id: 'custom', label: 'Khoảng tùy chọn', short: 'Theo ngày bắt đầu – kết thúc' },
];

const TEMPLATE_CONTENTS: Record<ExportType, string[]> = {
  daily: [
    'Trang Tổng quan ngày: 6 chỉ số doanh thu ngày, cơ cấu thanh toán, doanh thu theo gói 1 tiếng/2 tiếng/3 tiếng, tỷ lệ gia hạn, hoàn tiền, biểu đồ & bảng 24 khung giờ (00:00–23:00)',
    'Trang Chi tiết giao dịch: Toàn bộ giao dịch thanh toán trong ngày',
    'Trang Chi tiết hoàn tiền: Các khoản hoàn tiền phát sinh trong ngày',
  ],
  monthly: [
    'Trang Tổng quan tháng: 6 chỉ số tháng, biểu đồ xu hướng theo ngày, cơ cấu thanh toán, doanh thu gói & tỷ lệ gia hạn, phân tích thứ trong tuần và bảng đủ các ngày trong tháng',
    'Trang Chi tiết giao dịch: Toàn bộ giao dịch trong tháng',
    'Trang Chi tiết hoàn tiền: Các khoản hoàn tiền phát sinh trong tháng',
  ],
  yearly: [
    'Trang Tổng quan năm: 6 chỉ số năm, biểu đồ cột + đường 12 tháng, bảng tổng hợp 12 tháng, phân tích thanh toán, doanh thu gói, hoàn tiền và thứ trong tuần',
    'Trang Chi tiết giao dịch: Toàn bộ giao dịch trong năm',
    'Trang Chi tiết hoàn tiền: Các khoản hoàn tiền phát sinh trong năm',
  ],
  custom: [
    'Trang Tổng quan theo kỳ: 6 chỉ số tổng quan, biểu đồ doanh thu theo ngày, cơ cấu thanh toán, doanh thu gói, tỷ lệ gia hạn và bảng tổng hợp theo ngày',
    'Trang Chi tiết giao dịch: Giao dịch trong khoảng thời gian đã chọn',
    'Trang Chi tiết hoàn tiền: Hoàn tiền trong khoảng thời gian đã chọn',
  ],
};

const YEAR_OPTIONS = [2025, 2026, 2027];
const MONTH_OPTIONS = Array.from({ length: 12 }, (_, i) => i + 1);

export function ExportExcelModal({
  open,
  initialPeriod,
  onClose,
}: ExportExcelModalProps) {
  const [type, setType] = useState<ExportType>(initialPeriod.type);
  const [date, setDate] = useState('2026-12-09');
  const [month, setMonth] = useState(12);
  const [year, setYear] = useState(2026);
  const [fromDate, setFromDate] = useState('2026-12-01');
  const [toDate, setToDate] = useState('2026-12-09');

  const [exporting, setExporting] = useState(false);
  const [exportedFile, setExportedFile] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setExportedFile(null);
    setType(initialPeriod.type);
    if (initialPeriod.type === 'daily') {
      setDate(initialPeriod.date);
    } else if (initialPeriod.type === 'monthly') {
      setMonth(initialPeriod.month);
      setYear(initialPeriod.year);
    } else if (initialPeriod.type === 'yearly') {
      setYear(initialPeriod.year);
    } else {
      setFromDate(initialPeriod.fromDate);
      setToDate(initialPeriod.toDate);
    }
  }, [open, initialPeriod]);

  const currentSpec = useMemo<ReportPeriodSpec>(() => {
    if (type === 'daily') return { type: 'daily', date };
    if (type === 'monthly') return { type: 'monthly', year, month };
    if (type === 'yearly') return { type: 'yearly', year };
    return { type: 'custom', fromDate, toDate };
  }, [type, date, year, month, fromDate, toDate]);

  const expectedFileName = useMemo(
    () => getReportFileName(currentSpec),
    [currentSpec]
  );

  const handleExport = async () => {
    setErrorMsg(null);
    if (type === 'daily' && !date) {
      setErrorMsg('Vui lòng chọn ngày báo cáo.');
      return;
    }
    if (type === 'custom' && (!fromDate || !toDate)) {
      setErrorMsg('Vui lòng chọn đầy đủ ngày bắt đầu và ngày kết thúc.');
      return;
    }

    setExporting(true);
    try {
      const { fileName } = await exportReportToExcel(currentSpec);
      setExportedFile(fileName);
      showToast({
        kind: 'success',
        title: 'Đã xuất tệp Excel thành công',
        description: fileName,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Không thể tạo tệp Excel. Vui lòng thử lại.'
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Xuất báo cáo Excel"
      subtitle="Mỗi loại báo cáo sử dụng mẫu trình bày, bố cục và biểu đồ thiết kế riêng."
      maxWidthClass={exportedFile ? 'sm:max-w-md' : 'sm:max-w-xl'}
      mobileCentered={Boolean(exportedFile)}
      preventBackdropClose={exporting}
      footer={
        exportedFile ? (
          <>
            <Button
              variant="secondary"
              onClick={() => setExportedFile(null)}
              className="w-full sm:w-auto"
            >
              Xuất kỳ khác
            </Button>
            <Button variant="primary" onClick={onClose} className="w-full sm:w-auto">
              Hoàn tất
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              onClick={onClose}
              disabled={exporting}
              className="w-full sm:w-auto"
            >
              Đóng
            </Button>
            <Button
              variant="primary"
              onClick={handleExport}
              loading={exporting}
              leftIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              className="w-full sm:w-auto"
            >
              {exporting ? 'Đang tạo tệp Excel…' : 'Xuất Excel'}
            </Button>
          </>
        )
      }
    >
      {exportedFile ? (
        <div className="py-8 px-4 flex flex-col items-center text-center">
          <SuccessCheckAnimation size="lg" />
          <h3 className="mt-4 text-lg font-bold text-[#1F2622]">
            Tạo tệp Excel thành công
          </h3>
          <p className="mt-1.5 text-sm text-[#5E6762]">
            Trình duyệt đã bắt đầu tải xuống báo cáo của bạn.
          </p>
          <div className="mt-4 rounded-xl bg-[#F4F3EE] border border-[#E2E4DE] px-4 py-2.5 font-mono text-xs sm:text-sm font-semibold text-[#315C48] break-all">
            {exportedFile}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
        {/* 1. Select Template Type */}
        <div>
          <label className="block text-sm font-medium text-[#252B28] mb-2">
            Loại báo cáo
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {TYPE_OPTIONS.map((opt) => {
              const selected = type === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setType(opt.id)}
                  className={cn(
                    'rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer flex items-center justify-between gap-2',
                    selected
                      ? 'border-[#315C48] bg-[#E9F0EA]/60'
                      : 'border-[#E6E9E6] bg-white hover:border-[#C2CEC5]'
                  )}
                >
                  <div>
                    <div className="text-sm font-semibold text-[#252B28]">
                      {opt.label}
                    </div>
                    <div className="text-[11px] text-[#626B66]">{opt.short}</div>
                  </div>
                  {selected && (
                    <span className="h-5 w-5 rounded-full bg-[#315C48] text-white inline-flex items-center justify-center shrink-0">
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Period Picker */}
        <div>
          <span className="block text-sm font-medium text-[#1E2521] mb-2">
            Kỳ báo cáo
          </span>
          {type === 'daily' && (
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-label="Chọn ngày xuất báo cáo"
              className="w-full h-10 rounded-lg border border-[#D7DBD4] bg-white px-3.5 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none tabular-nums"
            />
          )}

          {type === 'monthly' && (
            <div className="grid grid-cols-2 gap-3">
              <select
                value={month}
                onChange={(e) => setMonth(Number(e.target.value))}
                aria-label="Chọn tháng xuất báo cáo"
                className="h-10 rounded-lg border border-[#D7DBD4] bg-white px-3 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
              >
                {MONTH_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    Tháng {m}
                  </option>
                ))}
              </select>
              <select
                value={year}
                onChange={(e) => setYear(Number(e.target.value))}
                aria-label="Chọn năm xuất báo cáo"
                className="h-10 rounded-lg border border-[#D7DBD4] bg-white px-3 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
              >
                {YEAR_OPTIONS.map((y) => (
                  <option key={y} value={y}>
                    Năm {y}
                  </option>
                ))}
              </select>
            </div>
          )}

          {type === 'yearly' && (
            <select
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              aria-label="Chọn năm xuất báo cáo"
              className="w-full h-10 rounded-lg border border-[#D7DBD4] bg-white px-3 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
            >
              {YEAR_OPTIONS.map((y) => (
                <option key={y} value={y}>
                  Năm {y}
                </option>
              ))}
            </select>
          )}

          {type === 'custom' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="export-from-date"
                  className="block text-xs text-[#5A645E] mb-1"
                >
                  Từ ngày
                </label>
                <input
                  id="export-from-date"
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#D7DBD4] bg-white px-3 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none tabular-nums"
                />
              </div>
              <div>
                <label
                  htmlFor="export-to-date"
                  className="block text-xs text-[#5A645E] mb-1"
                >
                  Đến ngày
                </label>
                <input
                  id="export-to-date"
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[#D7DBD4] bg-white px-3 text-sm font-medium text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none tabular-nums"
                />
              </div>
            </div>
          )}
        </div>

        {/* 3. Expected Filename + Template Contents Preview */}
        <div className="rounded-xl bg-[#F7F7F4] border border-[#E6E9E6] p-4 space-y-3">
          <div>
            <span className="text-xs text-[#626B66]">Tên tệp dự kiến</span>
            <p className="mt-0.5 font-mono text-xs sm:text-sm font-semibold text-[#315C48] break-all">
              {expectedFileName}
            </p>
          </div>

          <div className="pt-2.5 border-t border-[#E6E9E6]">
            <span className="text-xs font-medium text-[#252B28]">
              Nội dung trong tệp Excel:
            </span>
            <ul className="mt-1.5 space-y-1 text-xs text-[#5A635E] list-disc pl-4 leading-relaxed">
              {TEMPLATE_CONTENTS[type].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
          >
            {errorMsg}
          </div>
        )}
      </div>
      )}
    </Modal>
  );
}
