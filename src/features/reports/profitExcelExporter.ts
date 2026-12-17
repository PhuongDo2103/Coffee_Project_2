import ExcelJS from 'exceljs';
import { formatDateHCM, formatExcelDateTimeHCM } from '@/lib/time';

export interface ProfitExportExpenseRow {
  id: string;
  category_name: string;
  amount_vnd: number;
  expense_date: string;
  note: string;
  created_by_name: string;
}

export interface ProfitExportInput {
  from: string;
  to: string;
  gross_revenue_vnd: number;
  refunds_vnd: number;
  net_revenue_vnd: number;
  ingredient_cost_vnd: number;
  payroll_cost_vnd: number;
  other_expenses_vnd: number;
  total_cost_vnd: number;
  estimated_profit_vnd: number;
  expense_breakdown: Array<{ category_name: string; total_vnd: number; count: number }>;
  expenses: ProfitExportExpenseRow[];
  generatedAtIso?: string;
}

const VND_FMT = '#,##0"đ"';

function safeDate(dateKey: string): string {
  if (!dateKey) return '-';
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(dateKey)
    ? `${dateKey}T00:00:00+07:00`
    : dateKey;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  return formatDateHCM(normalized);
}

export async function buildProfitWorkbook(input: ProfitExportInput): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Cà Phê Học Bài';
  wb.created = input.generatedAtIso ? new Date(input.generatedAtIso) : new Date();

  const rangeText = `${safeDate(input.from)} – ${safeDate(input.to)}`;
  const generatedText = formatExcelDateTimeHCM(
    input.generatedAtIso ?? new Date().toISOString()
  );

  // =========================================================================
  // SHEET 1: TỔNG HỢP LỢI NHUẬN
  // =========================================================================
  const ws1 = wb.addWorksheet('Tổng hợp Lợi nhuận');
  ws1.columns = [
    { width: 34 },
    { width: 22 },
    { width: 38 },
  ];

  ws1.mergeCells('A1:C1');
  const titleCell = ws1.getCell('A1');
  titleCell.value = 'CÀ PHÊ HỌC BÀI — BÁO CÁO CHI PHÍ & LỢI NHUẬN';
  titleCell.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF244736' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  ws1.getRow(1).height = 30;

  ws1.mergeCells('A2:C2');
  const metaCell = ws1.getCell('A2');
  metaCell.value = `Kỳ báo cáo: ${rangeText}  |  Xuất lúc: ${generatedText}`;
  metaCell.font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF4A544E' } };
  metaCell.alignment = { vertical: 'middle', horizontal: 'center' };
  ws1.getRow(2).height = 20;

  ws1.addRow([]);

  const h1 = ws1.addRow(['Chỉ tiêu', 'Số tiền (VNĐ)', 'Ghi chú']);
  h1.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF315C48' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  h1.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
  h1.height = 24;

  const summaryRows: Array<[string, number, string, boolean?]> = [
    ['Tổng doanh thu bán thẻ', input.gross_revenue_vnd, 'Tổng thu các giao dịch thanh toán'],
    ['Tổng hoàn tiền', input.refunds_vnd, 'Các lượt hủy / hoàn tiền trong kỳ'],
    ['Doanh thu thực thu', input.net_revenue_vnd, 'Tổng doanh thu − Hoàn tiền', true],
    ['Chi phí nguyên liệu', input.ingredient_cost_vnd, 'Tổng tiền các phiếu nhập kho trong kỳ'],
    ['Chi phí lương nhân viên', input.payroll_cost_vnd, 'Tổng tiền công các ca làm hoàn thành'],
    ['Chi phí vận hành khác', input.other_expenses_vnd, `${input.expenses.length} khoản chi đã ghi nhận`],
    ['Tổng chi phí', input.total_cost_vnd, 'Nguyên liệu + Lương + Chi phí khác', true],
    [
      'Lợi nhuận ước tính',
      input.estimated_profit_vnd,
      'Doanh thu thực thu − Tổng chi phí',
      true,
    ],
  ];

  for (const [label, amount, note, highlight] of summaryRows) {
    const r = ws1.addRow([label, amount, note]);
    r.height = 22;
    r.getCell(1).font = { name: 'Arial', size: 10, bold: Boolean(highlight) };
    r.getCell(2).numFmt = VND_FMT;
    r.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
    r.getCell(2).font = {
      name: 'Arial',
      size: 10,
      bold: Boolean(highlight),
      color:
        label === 'Lợi nhuận ước tính'
          ? { argb: amount >= 0 ? 'FF244736' : 'FFB02A2A' }
          : { argb: 'FF1E2521' },
    };
    r.getCell(3).font = { name: 'Arial', size: 10, color: { argb: 'FF4A544E' } };
    if (highlight) {
      r.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: label === 'Lợi nhuận ước tính' ? 'FFE9F0EA' : 'FFF7F7F4' },
        };
      });
    }
  }

  if (input.expense_breakdown.length > 0) {
    ws1.addRow([]);
    const bh = ws1.addRow(['Phân loại chi phí khác theo danh mục', 'Tổng tiền (VNĐ)', 'Số khoản chi']);
    bh.eachCell((cell) => {
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF315C48' } };
    });
    bh.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
    bh.getCell(3).alignment = { vertical: 'middle', horizontal: 'right' };
    bh.height = 24;

    for (const item of input.expense_breakdown) {
      const r = ws1.addRow([item.category_name, item.total_vnd, item.count]);
      r.height = 20;
      r.getCell(2).numFmt = VND_FMT;
      r.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
      r.getCell(3).alignment = { vertical: 'middle', horizontal: 'right' };
    }
  }

  // =========================================================================
  // SHEET 2: CHI TIẾT KHOẢN CHI PHÍ
  // =========================================================================
  const ws2 = wb.addWorksheet('Chi tiết chi phí');
  ws2.columns = [
    { width: 8 },
    { width: 15 },
    { width: 22 },
    { width: 18 },
    { width: 38 },
    { width: 20 },
  ];

  ws2.mergeCells('A1:F1');
  const t2 = ws2.getCell('A1');
  t2.value = `CHI TIẾT CÁC KHOẢN CHI PHÍ (${rangeText})`;
  t2.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  t2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF244736' } };
  t2.alignment = { vertical: 'middle', horizontal: 'center' };
  ws2.getRow(1).height = 28;

  ws2.addRow([]);

  const h2 = ws2.addRow(['STT', 'Ngày chi', 'Danh mục', 'Số tiền (VNĐ)', 'Ghi chú', 'Người ghi nhận']);
  h2.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF315C48' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  h2.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
  h2.getCell(4).alignment = { vertical: 'middle', horizontal: 'right' };
  h2.height = 24;

  input.expenses.forEach((exp, index) => {
    const r = ws2.addRow([
      index + 1,
      safeDate(exp.expense_date),
      exp.category_name,
      exp.amount_vnd,
      exp.note || '-',
      exp.created_by_name || 'Chủ quán',
    ]);
    r.height = 20;
    r.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    r.getCell(4).numFmt = VND_FMT;
    r.getCell(4).alignment = { vertical: 'middle', horizontal: 'right' };
  });

  const totalRow = ws2.addRow(['', '', 'TỔNG CỘNG', input.other_expenses_vnd, '', '']);
  totalRow.height = 24;
  totalRow.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 10, bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9F0EA' } };
  });
  totalRow.getCell(4).numFmt = VND_FMT;
  totalRow.getCell(4).alignment = { vertical: 'middle', horizontal: 'right' };

  return wb;
}

export async function exportProfitExcel(input: ProfitExportInput): Promise<void> {
  const wb = await buildProfitWorkbook(input);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `CaPheHocBai_LoiNhuan_${input.from}_den_${input.to}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
