import ExcelJS from 'exceljs';
import {
  AttendanceRecord,
  PayrollStatus,
  StaffReportData,
} from '@/types/operations';
import { formatDateHCM, formatExcelDateTimeHCM, formatTimeHCM } from '@/lib/time';
import { formatVND } from '@/lib/money';
import {
  applyKpiBox,
  applyReportBanner,
  applySectionHeader,
  EXCEL_COLORS,
  fillSolid,
  FONT_FAMILY,
  formulaVal,
  NUM_FMT,
  styleDataRow,
  styleTableHeader,
} from '@/features/reports/excel/excelStyles';

const HOURS_FMT = '#,##0.00" giờ"';

export function getStaffReportFileName(periodMonth: string): string {
  return `CaPheHocBai_BaoCaoNhanSu_${periodMonth}.xlsx`;
}

function payrollConfirmLabel(status: PayrollStatus): string {
  return status === 'unconfirmed' ? 'Chưa chốt' : 'Đã chốt';
}

function payrollPaymentLabel(status: PayrollStatus): string {
  return status === 'paid' ? 'Đã thanh toán' : 'Chưa thanh toán';
}

function attendanceStatusLabel(a: AttendanceRecord): string {
  if (a.status === 'completed') return 'Hoàn thành';
  if (a.status === 'working') return 'Đang làm việc';
  if (a.issue_type === 'missing_check_in') return 'Thiếu giờ vào ca (Cần kiểm tra)';
  if (a.issue_type === 'missing_check_out') return 'Thiếu giờ ra ca (Cần kiểm tra)';
  return 'Cần chủ quán xác nhận';
}

function setupSheetPrint(
  ws: ExcelJS.Worksheet,
  opts: { lastColLetter: string; lastRow: number; repeatHeaderRow?: number }
) {
  ws.views = [
    {
      state: opts.repeatHeaderRow ? 'frozen' : 'normal',
      ySplit: opts.repeatHeaderRow ?? 0,
      showGridLines: false,
    },
  ];
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: opts.repeatHeaderRow ? 0 : 1,
    margins: {
      left: 0.35,
      right: 0.35,
      top: 0.4,
      bottom: 0.4,
      header: 0.2,
      footer: 0.2,
    },
    printArea: `A1:${opts.lastColLetter}${opts.lastRow}`,
    printTitlesRow: opts.repeatHeaderRow ? `1:${opts.repeatHeaderRow}` : undefined,
  };
}

function safeFormatDate(value: string | null | undefined): string {
  if (!value) return '-';
  const trimmed = value.trim();
  if (!trimmed) return '-';
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T00:00:00+07:00`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return formatDateHCM(normalized);
}

export async function buildStaffWorkbook(data: StaffReportData): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Cà Phê Học Bài';
  wb.created = new Date(data.generatedAtIso);

  const [y, m] = data.period_month.split('-');
  const periodText = `Tháng ${Number(m)}/${y}`;
  const generatedText = formatExcelDateTimeHCM(data.generatedAtIso);
  const ov = data.overview;

  // ===========================================================================
  // SHEET 1: Payroll_Summary
  // ===========================================================================
  const ws1 = wb.addWorksheet('TongHopLuong');
  ws1.columns = [
    { width: 6 },  // A: STT
    { width: 13 }, // B: Mã NV
    { width: 24 }, // C: Họ tên
    { width: 12 }, // D: Số ca làm
    { width: 16 }, // E: Tổng giờ làm
    { width: 16 }, // F: Lương/giờ
    { width: 18 }, // G: Tổng tiền công
    { width: 14 }, // H: Chốt lương
    { width: 16 }, // I: Thanh toán
  ];

  applyReportBanner(ws1, {
    totalCols: 9,
    reportTitle: 'BÁO CÁO TỔNG HỢP NHÂN SỰ & BẢNG LƯƠNG',
    periodText,
    generatedText,
  });

  // Row 4..5: Primary KPIs
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 1,
    endCol: 3,
    label: 'Tổng tiền công phải trả',
    value: ov.total_pay_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: 'primary',
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 4,
    endCol: 5,
    label: 'Tổng giờ làm thực tế',
    value: ov.total_work_hours,
    numFmt: HOURS_FMT,
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 6,
    endCol: 7,
    label: 'Nhân viên đang hoạt động',
    value: ov.active_staff_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 8,
    endCol: 9,
    label: 'Ca chấm công cần kiểm tra',
    value: ov.needs_review_count,
    numFmt: NUM_FMT.INT,
    emphasis: ov.needs_review_count > 0 ? 'danger' : 'neutral',
  });

  ws1.getRow(6).height = 6;

  // Row 7..8: Payroll Status Breakdown KPIs
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 1,
    endCol: 3,
    label: 'NV chưa chốt lương',
    value: ov.unconfirmed_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 4,
    endCol: 6,
    label: 'NV đã chốt (chưa thanh toán)',
    value: ov.confirmed_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 7,
    endCol: 9,
    label: 'NV đã thanh toán lương',
    value: ov.paid_count,
    numFmt: NUM_FMT.INT,
  });

  ws1.getRow(9).height = 10;

  applySectionHeader(ws1, 10, 1, 9, `BẢNG TỔNG HỢP LƯƠNG NHÂN VIÊN — ${periodText.toUpperCase()}`);
  styleTableHeader(
    ws1,
    11,
    1,
    [
      'STT',
      'Mã nhân viên',
      'Họ tên',
      'Tổng số ca làm',
      'Tổng giờ làm thực tế',
      'Mức lương theo giờ',
      'Tổng tiền công',
      'Trạng thái chốt lương',
      'Trạng thái thanh toán',
    ],
    ['center', 'left', 'left', 'right', 'right', 'right', 'right', 'center', 'center']
  );

  let r1 = 12;
  if (data.payroll_rows.length === 0) {
    ws1.mergeCells(r1, 1, r1, 9);
    ws1.getCell(r1, 1).value = 'Không có dữ liệu bảng lương trong kỳ báo cáo này.';
    ws1.getCell(r1, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws1.getCell(r1, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws1.getRow(r1).height = 24;
    r1++;
  } else {
    data.payroll_rows.forEach((row, idx) => {
      styleDataRow(
        ws1,
        r1,
        1,
        [
          idx + 1,
          row.employee_code,
          row.employee_name,
          row.shift_count,
          row.total_work_hours,
          row.hourly_rate_vnd,
          row.total_pay_vnd,
          payrollConfirmLabel(row.status),
          payrollPaymentLabel(row.status),
        ],
        {
          alignments: ['center', 'left', 'left', 'right', 'right', 'right', 'right', 'center', 'center'],
          numFmts: [NUM_FMT.INT, NUM_FMT.TEXT, undefined, NUM_FMT.INT, HOURS_FMT, NUM_FMT.VND, NUM_FMT.VND, undefined, undefined],
          striped: idx % 2 === 1,
        }
      );

      if (row.status === 'paid') {
        ws1.getCell(r1, 9).fill = fillSolid(EXCEL_COLORS.GREEN_LIGHT);
        ws1.getCell(r1, 9).font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.PRIMARY } };
      } else if (row.status === 'confirmed') {
        ws1.getCell(r1, 8).fill = fillSolid(EXCEL_COLORS.GREEN_LIGHT);
        ws1.getCell(r1, 8).font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.PRIMARY } };
      }
      r1++;
    });

    const lastRow = r1 - 1;
    const totalShifts = data.payroll_rows.reduce((s, r) => s + r.shift_count, 0);
    styleDataRow(
      ws1,
      r1,
      1,
      [
        '',
        'TỔNG CỘNG',
        `${data.payroll_rows.length} nhân viên`,
        formulaVal(`SUM(D12:D${lastRow})`, totalShifts),
        formulaVal(`SUM(E12:E${lastRow})`, ov.total_work_hours),
        '',
        formulaVal(`SUM(G12:G${lastRow})`, ov.total_pay_vnd),
        '',
        '',
      ],
      {
        alignments: ['center', 'left', 'left', 'right', 'right', 'right', 'right', 'center', 'center'],
        numFmts: [undefined, undefined, undefined, NUM_FMT.INT, HOURS_FMT, undefined, NUM_FMT.VND, undefined, undefined],
        isTotal: true,
      }
    );
    ws1.autoFilter = { from: { row: 11, column: 1 }, to: { row: lastRow, column: 9 } };
    r1++;
  }

  setupSheetPrint(ws1, { lastColLetter: 'I', lastRow: r1 });

  // ===========================================================================
  // SHEET 2: Attendance_Details (9 columns — Giờ làm = Giờ ra ca - Giờ vào ca)
  // ===========================================================================
  const ws2 = wb.addWorksheet('ChiTietChamCong');
  ws2.columns = [
    { width: 6 },  // A: STT
    { width: 13 }, // B: Mã NV
    { width: 22 }, // C: Họ tên
    { width: 13 }, // D: Ngày làm
    { width: 12 }, // E: Giờ vào ca
    { width: 12 }, // F: Giờ ra ca
    { width: 16 }, // G: Giờ làm việc
    { width: 25 }, // H: Trạng thái chấm công
    { width: 32 }, // I: Ghi chú / lý do thiếu dữ liệu
  ];

  applyReportBanner(ws2, {
    totalCols: 9,
    reportTitle: 'CHI TIẾT CHẤM CÔNG THEO CA',
    periodText,
    generatedText,
  });

  styleTableHeader(
    ws2,
    4,
    1,
    [
      'STT',
      'Mã nhân viên',
      'Họ tên',
      'Ngày làm',
      'Giờ vào ca',
      'Giờ ra ca',
      'Tổng giờ làm việc',
      'Trạng thái chấm công',
      'Ghi chú / Lý do thiếu dữ liệu',
    ],
    ['center', 'left', 'left', 'center', 'center', 'center', 'right', 'left', 'left']
  );

  let r2 = 5;
  if (data.attendance_rows.length === 0) {
    ws2.mergeCells(r2, 1, r2, 9);
    ws2.getCell(r2, 1).value = 'Không có dữ liệu chấm công trong kỳ báo cáo này.';
    ws2.getCell(r2, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws2.getCell(r2, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws2.getRow(r2).height = 24;
    r2++;
  } else {
    data.attendance_rows.forEach((a, idx) => {
      const workHoursVal =
        a.actual_work_minutes !== null
          ? Math.round((a.actual_work_minutes / 60) * 100) / 100
          : '-';
      const noteParts = [
        a.note,
        a.resolved_by_name ? `Đã xác nhận bởi ${a.resolved_by_name}` : null,
      ].filter(Boolean);

      styleDataRow(
        ws2,
        r2,
        1,
        [
          idx + 1,
          a.employee_code,
          a.employee_name,
          safeFormatDate(a.work_date),
          a.check_in_at ? formatTimeHCM(a.check_in_at) : 'Thiếu',
          a.check_out_at ? formatTimeHCM(a.check_out_at) : a.status === 'working' ? 'Đang làm' : 'Thiếu',
          workHoursVal,
          attendanceStatusLabel(a),
          noteParts.join(' | ') || '-',
        ],
        {
          alignments: ['center', 'left', 'left', 'center', 'center', 'center', 'right', 'left', 'left'],
          numFmts: [
            NUM_FMT.INT,
            NUM_FMT.TEXT,
            undefined,
            undefined,
            undefined,
            undefined,
            typeof workHoursVal === 'number' ? HOURS_FMT : undefined,
            undefined,
            undefined,
          ],
          striped: idx % 2 === 1,
          wrapCols: [7, 8],
        }
      );

      if (a.status === 'needs_review') {
        const stCell = ws2.getCell(r2, 8);
        stCell.fill = fillSolid(EXCEL_COLORS.DANGER_LIGHT);
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.DANGER } };
      }
      r2++;
    });
    ws2.autoFilter = { from: { row: 4, column: 1 }, to: { row: r2 - 1, column: 9 } };
  }

  setupSheetPrint(ws2, { lastColLetter: 'I', lastRow: r2, repeatHeaderRow: 4 });

  // ===========================================================================
  // SHEET 3: Payroll_Details
  // ===========================================================================
  const ws3 = wb.addWorksheet('ChiTietTinhLuong');
  ws3.columns = [
    { width: 13 }, // A: Mã NV
    { width: 22 }, // B: Họ tên
    { width: 13 }, // C: Kỳ tính lương
    { width: 15 }, // D: Mức lương/giờ
    { width: 15 }, // E: Tổng giờ làm
    { width: 32 }, // F: Công thức tính tiền công
    { width: 17 }, // G: Tổng tiền công
    { width: 14 }, // H: Chốt lương
    { width: 16 }, // I: Thanh toán
    { width: 15 }, // J: Ngày thanh toán
  ];

  applyReportBanner(ws3, {
    totalCols: 10,
    reportTitle: 'CHI TIẾT TÍNH LƯƠNG NHÂN VIÊN',
    periodText,
    generatedText,
  });

  styleTableHeader(
    ws3,
    4,
    1,
    [
      'Mã nhân viên',
      'Họ tên',
      'Kỳ tính lương',
      'Mức lương theo giờ',
      'Tổng số giờ làm thực tế',
      'Công thức tính tiền công',
      'Tổng tiền công',
      'Trạng thái chốt lương',
      'Trạng thái thanh toán',
      'Ngày thanh toán',
    ],
    ['left', 'left', 'center', 'right', 'right', 'left', 'right', 'center', 'center', 'center']
  );

  let r3 = 5;
  if (data.payroll_rows.length === 0) {
    ws3.mergeCells(r3, 1, r3, 10);
    ws3.getCell(r3, 1).value = 'Không có dữ liệu chi tiết lương trong kỳ báo cáo này.';
    ws3.getCell(r3, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws3.getCell(r3, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws3.getRow(r3).height = 24;
    r3++;
  } else {
    data.payroll_rows.forEach((row, idx) => {
      const formulaText = `${row.total_work_hours} giờ × ${formatVND(row.hourly_rate_vnd)} = ${formatVND(row.total_pay_vnd)}`;
      styleDataRow(
        ws3,
        r3,
        1,
        [
          row.employee_code,
          row.employee_name,
          row.period_month,
          row.hourly_rate_vnd,
          row.total_work_hours,
          formulaText,
          formulaVal(`ROUND(D${r3}*E${r3},0)`, row.total_pay_vnd),
          payrollConfirmLabel(row.status),
          payrollPaymentLabel(row.status),
          safeFormatDate(row.paid_at),
        ],
        {
          alignments: ['left', 'left', 'center', 'right', 'right', 'left', 'right', 'center', 'center', 'center'],
          numFmts: [NUM_FMT.TEXT, undefined, NUM_FMT.TEXT, NUM_FMT.VND, HOURS_FMT, undefined, NUM_FMT.VND, undefined, undefined, undefined],
          striped: idx % 2 === 1,
        }
      );
      r3++;
    });

    const lastRow = r3 - 1;
    styleDataRow(
      ws3,
      r3,
      1,
      [
        'TỔNG CỘNG',
        `${data.payroll_rows.length} nhân viên`,
        data.period_month,
        '',
        formulaVal(`SUM(E5:E${lastRow})`, ov.total_work_hours),
        'Đối chiếu khớp 100% với trang Tổng hợp lương',
        formulaVal(`SUM(G5:G${lastRow})`, ov.total_pay_vnd),
        '',
        '',
        '',
      ],
      {
        alignments: ['left', 'left', 'center', 'right', 'right', 'left', 'right', 'center', 'center', 'center'],
        numFmts: [undefined, undefined, undefined, undefined, HOURS_FMT, undefined, NUM_FMT.VND, undefined, undefined, undefined],
        isTotal: true,
      }
    );
    ws3.autoFilter = { from: { row: 4, column: 1 }, to: { row: lastRow, column: 10 } };
    r3++;
  }

  setupSheetPrint(ws3, { lastColLetter: 'J', lastRow: r3, repeatHeaderRow: 4 });

  return wb;
}

export async function exportStaffReportToExcel(
  data: StaffReportData
): Promise<{ fileName: string }> {
  const wb = await buildStaffWorkbook(data);
  const fileName = getStaffReportFileName(data.period_month);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { fileName };
}
