import type ExcelJS from 'exceljs';
import { ReportDataset } from '../reportCalculations';
import { formatExcelDateTimeHCM } from '@/lib/time';
import {
  applyFooterNote,
  applyKpiBox,
  applyOverviewPrintSetup,
  applyReportBanner,
  applySectionHeader,
  EXCEL_COLORS,
  fillSolid,
  FONT_FAMILY,
  formulaVal,
  NUM_FMT,
  styleDataRow,
  styleKeyValueRow,
  styleTableHeader,
  THIN_BORDER,
} from './excelStyles';
import { renderBarChartPng, renderDonutChartPng } from './excelChartRenderer';
import { buildRefundsSheet, buildTransactionsSheet } from './detailSheets';

/**
 * Independent Template #4: Custom Date Range Report
 * - Gridlines OFF across all sheets
 * - Incomplete period disclosure when range extends past today
 * - Balanced Landscape A4 layout (11 columns A..K)
 */
export function buildCustomReportWorkbook(
  workbook: ExcelJS.Workbook,
  dataset: ReportDataset
) {
  const ws = workbook.addWorksheet('TongQuanTuyChon');
  const totalCols = 11; // A..K
  const s = dataset.summary;
  const p = s.package_stats;

  [12, 15, 13.5, 15, 9.5, 2.5, 14.5, 11, 10, 11, 15].forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  // ==================== PAGE 1 (Rows 1..28, ~498pt) ====================
  applyReportBanner(ws, {
    totalCols,
    reportTitle: 'BÁO CÁO DOANH THU THEO KỲ',
    periodText: `${dataset.periodDisplayWithStatus} (${dataset.daily_series.length} ngày)`,
    generatedText: formatExcelDateTimeHCM(dataset.generatedAtIso),
    isIncompletePeriod: dataset.isIncompletePeriod,
  });
  ws.getRow(3).height = 6;

  applySectionHeader(ws, 4, 1, totalCols, 'I. TỔNG QUAN DOANH THU THEO KHOẢNG THỜI GIAN');
  applyKpiBox(ws, {
    startRow: 5,
    startCol: 1,
    endCol: 3,
    label: 'DOANH THU THỰC TẾ',
    value: s.net_revenue_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: 'primary',
  });
  applyKpiBox(ws, {
    startRow: 5,
    startCol: 4,
    endCol: 7,
    label: 'TỔNG TIỀN ĐÃ THU',
    value: s.total_collected_vnd,
    numFmt: NUM_FMT.VND,
  });
  applyKpiBox(ws, {
    startRow: 5,
    startCol: 8,
    endCol: 11,
    label: 'TỔNG TIỀN HOÀN',
    value: s.total_refunded_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: s.total_refunded_vnd > 0 ? 'danger' : 'neutral',
  });

  ws.getRow(7).height = 5;

  applyKpiBox(ws, {
    startRow: 8,
    startCol: 1,
    endCol: 3,
    label: 'TỔNG SỐ GIAO DỊCH',
    value: s.total_transactions,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws, {
    startRow: 8,
    startCol: 4,
    endCol: 7,
    label: 'SỐ LƯỢT MUA BAN ĐẦU',
    value: s.initial_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws, {
    startRow: 8,
    startCol: 8,
    endCol: 11,
    label: 'SỐ LƯỢT GIA HẠN',
    value: s.extension_count,
    numFmt: NUM_FMT.INT,
  });

  ws.getRow(10).height = 6;

  applySectionHeader(ws, 11, 1, totalCols, 'II. BIỂU ĐỒ DOANH THU THEO NGÀY');
  for (let r = 12; r <= 20; r++) {
    ws.getRow(r).height = 18;
  }
  const barChart = renderBarChartPng({
    title: `Doanh thu thực tế (${dataset.periodDisplayWithStatus})`,
    subtitle: 'Tổng hợp theo từng ngày trong khoảng thời gian tùy chọn',
    labels: dataset.daily_series.map((d) => d.label),
    values: dataset.daily_series.map((d) => Math.max(0, d.net_vnd)),
    width: 900,
    height: 170,
  });
  if (barChart) {
    const id = workbook.addImage({ base64: barChart, extension: 'png' });
    ws.addImage(id, { tl: { col: 0.05, row: 11.15 }, ext: { width: 900, height: 170 } });
  }

  ws.getRow(21).height = 6;

  // Payment Mix (Left A..E) & Package Revenue + Extension Rate (Right G..K)
  applySectionHeader(ws, 22, 1, 5, 'III. CƠ CẤU TIỀN MẶT & CHUYỂN KHOẢN');
  const writePayRow = (
    rowIdx: number,
    method: string,
    count: number | ExcelJS.CellFormulaValue,
    share: number | string | ExcelJS.CellFormulaValue,
    vnd: number | ExcelJS.CellFormulaValue,
    opts?: { isHeader?: boolean; striped?: boolean; isTotal?: boolean }
  ) => {
    ws.mergeCells(rowIdx, 1, rowIdx, 2);
    ws.getRow(rowIdx).height = opts?.isHeader ? 22 : opts?.isTotal ? 21 : 19;
    const bg = opts?.isHeader
      ? EXCEL_COLORS.SAGE
      : opts?.isTotal
        ? EXCEL_COLORS.GREEN_LIGHT
        : opts?.striped
          ? EXCEL_COLORS.STRIPE_GRAY
          : EXCEL_COLORS.WHITE;

    ws.getCell(rowIdx, 1).value = method;
    ws.getCell(rowIdx, 3).value = count;
    ws.getCell(rowIdx, 4).value = share;
    ws.getCell(rowIdx, 5).value = vnd;

    ws.getCell(rowIdx, 1).alignment = { vertical: 'middle', horizontal: 'left' };
    ws.getCell(rowIdx, 3).alignment = { vertical: 'middle', horizontal: 'right' };
    ws.getCell(rowIdx, 4).alignment = { vertical: 'middle', horizontal: 'right' };
    ws.getCell(rowIdx, 5).alignment = { vertical: 'middle', horizontal: 'right' };

    if (!opts?.isHeader) {
      ws.getCell(rowIdx, 3).numFmt = NUM_FMT.INT;
      if (typeof share !== 'string') ws.getCell(rowIdx, 4).numFmt = NUM_FMT.PCT;
      ws.getCell(rowIdx, 5).numFmt = NUM_FMT.VND;
    }

    for (let c = 1; c <= 5; c++) {
      const cell = ws.getCell(rowIdx, c);
      cell.fill = fillSolid(bg);
      cell.font = {
        name: FONT_FAMILY,
        size: 10,
        bold: Boolean(opts?.isHeader || opts?.isTotal),
        color: { argb: EXCEL_COLORS.TEXT_PRIMARY },
      };
      cell.border = opts?.isTotal
        ? {
            top: { style: 'thin', color: { argb: EXCEL_COLORS.PRIMARY } },
            bottom: { style: 'double', color: { argb: EXCEL_COLORS.PRIMARY } },
            left: { style: 'thin', color: { argb: EXCEL_COLORS.BORDER } },
            right: { style: 'thin', color: { argb: EXCEL_COLORS.BORDER } },
          }
        : THIN_BORDER;
    }
  };

  writePayRow(23, 'Phương thức', 'Số GD' as unknown as number, 'Tỷ trọng', 'Tổng tiền' as unknown as number, {
    isHeader: true,
  });
  writePayRow(
    24,
    'Tiền mặt',
    s.cash_count,
    s.total_collected_vnd > 0 ? s.cash_vnd / s.total_collected_vnd : '-',
    s.cash_vnd
  );
  writePayRow(
    25,
    'Chuyển khoản',
    s.transfer_count,
    s.total_collected_vnd > 0 ? s.transfer_vnd / s.total_collected_vnd : '-',
    s.transfer_vnd,
    { striped: true }
  );
  writePayRow(
    26,
    'Tổng cộng',
    formulaVal('SUM(C24:C25)', s.total_transactions),
    s.total_collected_vnd > 0 ? formulaVal('SUM(D24:D25)', 1) : '-',
    formulaVal('SUM(E24:E25)', s.total_collected_vnd),
    { isTotal: true }
  );

  applySectionHeader(ws, 22, 7, 11, 'IV. HIỆU QUẢ CÁC GÓI DỊCH VỤ (1H · 2H · 3H)');
  styleTableHeader(
    ws,
    23,
    7,
    ['Loại gói', 'Mua ban đầu', 'Gia hạn', 'Tổng lượt', 'Doanh thu gói'],
    ['left', 'right', 'right', 'right', 'right']
  );

  const total1h = p.initial_1h + p.extension_1h;
  const total2h = p.initial_2h + p.extension_2h;
  const total3h = p.initial_3h + p.extension_3h;

  styleDataRow(
    ws,
    24,
    7,
    ['Gói 1 tiếng', p.initial_1h, p.extension_1h, formulaVal('SUM(H24:I24)', total1h), p.revenue_1h_vnd],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      rowHeight: 18,
    }
  );
  styleDataRow(
    ws,
    25,
    7,
    ['Gói 2 tiếng', p.initial_2h, p.extension_2h, formulaVal('SUM(H25:I25)', total2h), p.revenue_2h_vnd],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      striped: true,
      rowHeight: 18,
    }
  );
  styleDataRow(
    ws,
    26,
    7,
    ['Gói 3 tiếng', p.initial_3h, p.extension_3h, formulaVal('SUM(H26:I26)', total3h), p.revenue_3h_vnd],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      rowHeight: 18,
    }
  );
  styleDataRow(
    ws,
    27,
    7,
    [
      'Tổng cộng',
      formulaVal('SUM(H24:H26)', s.initial_count),
      formulaVal('SUM(I24:I26)', s.extension_count),
      formulaVal('SUM(J24:J26)', total1h + total2h + total3h),
      formulaVal('SUM(K24:K26)', s.total_collected_vnd),
    ],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      isTotal: true,
      rowHeight: 20,
    }
  );

  styleKeyValueRow(ws, {
    rowIdx: 28,
    labelStartCol: 7,
    labelEndCol: 9,
    valStartCol: 10,
    valEndCol: 11,
    label: 'Tỷ lệ gia hạn (Gia hạn / Mua ban đầu)',
    value: s.extension_rate !== null ? formulaVal('I27/H27', s.extension_rate) : '-',
    numFmt: s.extension_rate !== null ? NUM_FMT.PCT : undefined,
    rowHeight: 18,
  });
  ws.mergeCells(29, 7, 29, 11);
  ws.getRow(29).height = 14;
  const extNote = ws.getCell(29, 7);
  extNote.value = '* Tỷ lệ tính theo giao dịch, không phải tỷ lệ khách quay lại.';
  extNote.font = {
    name: FONT_FAMILY,
    size: 8.5,
    italic: true,
    color: { argb: EXCEL_COLORS.TEXT_SECONDARY },
  };
  extNote.alignment = { vertical: 'middle', horizontal: 'left' };

  ws.getRow(29).addPageBreak();

  // ==================== PAGE 2: DAILY BREAKDOWN + REFUND + DONUT ====================
  const p2Start = 30;
  const compact = dataset.daily_series.length > 22;
  const dayRowH = compact ? 14.2 : 17.5;
  const dayFontSize = compact ? 9 : 9.5;

  applySectionHeader(ws, p2Start, 1, 5, 'V. BẢNG TỔNG HỢP DOANH THU THEO NGÀY');
  ws.getRow(p2Start).height = 20;
  styleTableHeader(
    ws,
    p2Start + 1,
    1,
    ['Ngày', 'Tổng tiền đã thu', 'Tiền hoàn', 'Doanh thu thực tế', 'Số GD'],
    ['center', 'right', 'right', 'right', 'right']
  );
  ws.getRow(p2Start + 1).height = 20;

  const startRow = p2Start + 2;
  dataset.daily_series.forEach((day, idx) => {
    const r = startRow + idx;
    styleDataRow(
      ws,
      r,
      1,
      [day.key.split('-').reverse().join('/'), day.collected_vnd, day.refunded_vnd, day.net_vnd, day.tx_count],
      {
        alignments: ['center', 'right', 'right', 'right', 'right'],
        numFmts: [NUM_FMT.TEXT, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.INT],
        striped: idx % 2 === 1,
        rowHeight: dayRowH,
        fontSize: dayFontSize,
      }
    );
  });

  const lastRow = startRow + dataset.daily_series.length - 1;
  const totalRow = lastRow + 1;
  styleDataRow(
    ws,
    totalRow,
    1,
    [
      'Tổng cộng',
      formulaVal(`SUM(B${startRow}:B${lastRow})`, s.total_collected_vnd),
      formulaVal(`SUM(C${startRow}:C${lastRow})`, s.total_refunded_vnd),
      formulaVal(`SUM(D${startRow}:D${lastRow})`, s.net_revenue_vnd),
      formulaVal(`SUM(E${startRow}:E${lastRow})`, s.total_transactions),
    ],
    {
      alignments: ['center', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.INT],
      isTotal: true,
      rowHeight: 20,
      fontSize: 9.5,
    }
  );

  applySectionHeader(ws, p2Start, 7, 11, 'VI. TÌNH HÌNH HOÀN TIỀN');
  styleKeyValueRow(ws, {
    rowIdx: p2Start + 1,
    labelStartCol: 7,
    labelEndCol: 9,
    valStartCol: 10,
    valEndCol: 11,
    label: 'Số lượt hoàn tiền',
    value: s.refund_count,
    numFmt: NUM_FMT.INT,
    rowHeight: 20,
    fontSize: dayFontSize,
  });
  styleKeyValueRow(ws, {
    rowIdx: p2Start + 2,
    labelStartCol: 7,
    labelEndCol: 9,
    valStartCol: 10,
    valEndCol: 11,
    label: 'Tổng tiền hoàn',
    value: s.total_refunded_vnd,
    numFmt: NUM_FMT.VND,
    striped: true,
    valueDanger: s.total_refunded_vnd > 0,
    rowHeight: dayRowH,
    fontSize: dayFontSize,
  });
  styleKeyValueRow(ws, {
    rowIdx: p2Start + 3,
    labelStartCol: 7,
    labelEndCol: 9,
    valStartCol: 10,
    valEndCol: 11,
    label: 'Tỷ lệ hoàn / Tổng tiền đã thu',
    value: s.refund_rate !== null ? s.refund_rate : '-',
    numFmt: s.refund_rate !== null ? NUM_FMT.PCT : undefined,
    rowHeight: dayRowH,
    fontSize: dayFontSize,
  });

  const donutImg = renderDonutChartPng({
    title: 'Cơ cấu phương thức thanh toán',
    cashVnd: s.cash_vnd,
    transferVnd: s.transfer_vnd,
    width: 390,
    height: 175,
  });
  if (donutImg) {
    const id = workbook.addImage({ base64: donutImg, extension: 'png' });
    ws.addImage(id, { tl: { col: 6.05, row: p2Start + 5.2 }, ext: { width: 390, height: 175 } });
  }

  const footerRow = Math.max(totalRow, p2Start + 16) + 1;
  applyFooterNote(
    ws,
    footerRow,
    totalCols,
    `Cà Phê Học Bài | Báo cáo doanh thu theo kỳ (${dataset.periodDisplayWithStatus}). Đối chiếu khớp 100% với trang Chi tiết giao dịch & Chi tiết hoàn tiền.`
  );
  ws.getRow(footerRow).height = 16;

  applyOverviewPrintSetup(ws, {
    lastColLetter: 'K',
    lastRow: footerRow,
    orientation: 'landscape',
    fitToHeight: 0,
  });

  buildTransactionsSheet(workbook, dataset);
  buildRefundsSheet(workbook, dataset);
}
