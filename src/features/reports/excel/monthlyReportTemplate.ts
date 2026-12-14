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
import {
  renderBarChartPng,
  renderDonutChartPng,
} from './excelChartRenderer';
import { buildRefundsSheet, buildTransactionsSheet } from './detailSheets';

/**
 * Independent Template #2: Monthly Business Report
 * - Gridlines OFF across all sheets
 * - Incomplete period disclosure in banner
 * - Exact 2-Page Balanced Landscape A4 layout (11 columns A..K)
 * - Page 1: 6 Executive KPIs + Full-Month Daily Trend Chart + Payment Mix + Service Package Revenue & Extension Rate
 * - Page 2: Daily Breakdown Table (Days 01..lastDay) | Weekday Analysis (Thứ 2..Chủ nhật) + Refund Summary + Payment Donut
 */
export function buildMonthlyReportWorkbook(
  workbook: ExcelJS.Workbook,
  dataset: ReportDataset
) {
  const ws = workbook.addWorksheet('TongQuanThang');
  const totalCols = 11; // A..K
  const s = dataset.summary;
  const p = s.package_stats;

  // Left A..E (5 cols): Ngày | Tổng thu | Tiền hoàn | DT thực tế | Số GD
  // Gutter F (2.5)
  // Right G..K (5 cols): Loại gói | Mua ban đầu | Gia hạn | Tổng lượt | Doanh thu gói
  [11, 15, 13.5, 15, 9.5, 2.5, 14.5, 11, 10, 11, 15].forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  // ==================== PAGE 1 (Rows 1..28, ~498pt) ====================
  applyReportBanner(ws, {
    totalCols,
    reportTitle: 'BÁO CÁO DOANH THU THÁNG',
    periodText: dataset.periodDisplayWithStatus,
    generatedText: formatExcelDateTimeHCM(dataset.generatedAtIso),
    isIncompletePeriod: dataset.isIncompletePeriod,
  });
  ws.getRow(3).height = 6;

  // 2×3 Executive Summary KPIs
  applySectionHeader(
    ws,
    4,
    1,
    totalCols,
    `I. TỔNG QUAN DOANH THU THÁNG (${s.active_days_count} ngày có giao dịch)`
  );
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

  // Monthly Revenue Trend Chart (Rows 11..20 -> 9 chart rows × 18pt = 162pt)
  applySectionHeader(ws, 11, 1, totalCols, 'II. XU HƯỚNG DOANH THU THEO NGÀY TRONG THÁNG');
  for (let r = 12; r <= 20; r++) {
    ws.getRow(r).height = 18;
  }
  const trendChart = renderBarChartPng({
    title: `Doanh thu thực tế theo ngày (${dataset.periodDisplayWithStatus})`,
    subtitle: 'Đầy đủ các ngày trong tháng (ngày chưa phát sinh giao dịch = 0đ)',
    labels: dataset.daily_series.map((d) => d.label),
    values: dataset.daily_series.map((d) => Math.max(0, d.net_vnd)),
    width: 900,
    height: 170,
  });
  if (trendChart) {
    const imgId = workbook.addImage({ base64: trendChart, extension: 'png' });
    ws.addImage(imgId, { tl: { col: 0.05, row: 11.15 }, ext: { width: 900, height: 170 } });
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

  // Right (G..K, Rows 22..29): Package Revenue + Extension Rate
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

  // Explicit Page Break -> Page 2 starts cleanly at Row 30
  ws.getRow(29).addPageBreak();

  // ==================== PAGE 2 (Rows 30..64, ~510pt for 31-day months) ====================
  const p2Start = 30;
  const dayRowH = 14.2;

  applySectionHeader(ws, p2Start, 1, 5, 'V. BẢNG DOANH THU THEO NGÀY TRONG THÁNG');
  ws.getRow(p2Start).height = 20;
  styleTableHeader(
    ws,
    p2Start + 1,
    1,
    ['Ngày', 'Tổng tiền đã thu', 'Tiền hoàn', 'Doanh thu thực tế', 'Số GD'],
    ['center', 'right', 'right', 'right', 'right']
  );
  ws.getRow(p2Start + 1).height = 20;

  const dayStartRow = p2Start + 2; // Row 31
  dataset.daily_series.forEach((day, idx) => {
    const r = dayStartRow + idx;
    styleDataRow(
      ws,
      r,
      1,
      [`Ngày ${day.label}`, day.collected_vnd, day.refunded_vnd, day.net_vnd, day.tx_count],
      {
        alignments: ['center', 'right', 'right', 'right', 'right'],
        numFmts: [NUM_FMT.TEXT, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.INT],
        striped: idx % 2 === 1,
        rowHeight: dayRowH,
        fontSize: 9,
      }
    );
  });

  const lastDayRow = dayStartRow + dataset.daily_series.length - 1;
  const totalDayRow = lastDayRow + 1;
  styleDataRow(
    ws,
    totalDayRow,
    1,
    [
      'Tổng tháng',
      formulaVal(`SUM(B${dayStartRow}:B${lastDayRow})`, s.total_collected_vnd),
      formulaVal(`SUM(C${dayStartRow}:C${lastDayRow})`, s.total_refunded_vnd),
      formulaVal(`SUM(D${dayStartRow}:D${lastDayRow})`, s.net_revenue_vnd),
      formulaVal(`SUM(E${dayStartRow}:E${lastDayRow})`, s.total_transactions),
    ],
    {
      alignments: ['center', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.INT],
      isTotal: true,
      rowHeight: 19,
      fontSize: 9.5,
    }
  );

  // Right Side Page 2: Weekday Analysis (when >= 5 active days) + Refund Summary + Payment Donut
  // Keep explicit compact rowHeight so shared rows never inflate the 31-day table height!
  let rightCursor = p2Start;
  if (dataset.showWeekdayAnalysis) {
    applySectionHeader(ws, rightCursor, 7, 11, 'VI. PHÂN TÍCH THEO NGÀY TRONG TUẦN');
    ws.getRow(rightCursor).height = 20;
    styleTableHeader(
      ws,
      rightCursor + 1,
      7,
      ['Thứ', 'Số GD', 'Tổng thu', 'Tiền hoàn', 'Doanh thu thực'],
      ['left', 'right', 'right', 'right', 'right']
    );
    ws.getRow(rightCursor + 1).height = 20;
    dataset.weekday_series.forEach((wd, idx) => {
      styleDataRow(
        ws,
        rightCursor + 2 + idx,
        7,
        [wd.label, wd.tx_count, wd.collected_vnd, wd.refunded_vnd, wd.net_vnd],
        {
          alignments: ['left', 'right', 'right', 'right', 'right'],
          numFmts: [NUM_FMT.TEXT, NUM_FMT.INT, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND],
          striped: idx % 2 === 1,
          rowHeight: dayRowH,
          fontSize: 9,
        }
      );
    });
    const wdStart = rightCursor + 2;
    const wdEnd = wdStart + 6;
    styleDataRow(
      ws,
      wdEnd + 1,
      7,
      [
        'Tổng cộng',
        formulaVal(`SUM(H${wdStart}:H${wdEnd})`, s.total_transactions),
        formulaVal(`SUM(I${wdStart}:I${wdEnd})`, s.total_collected_vnd),
        formulaVal(`SUM(J${wdStart}:J${wdEnd})`, s.total_refunded_vnd),
        formulaVal(`SUM(K${wdStart}:K${wdEnd})`, s.net_revenue_vnd),
      ],
      {
        alignments: ['left', 'right', 'right', 'right', 'right'],
        numFmts: [undefined, NUM_FMT.INT, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND],
        isTotal: true,
        rowHeight: 15.5,
        fontSize: 9,
      }
    );
    rightCursor = wdEnd + 3; // Row 41
  }

  applySectionHeader(
    ws,
    rightCursor,
    7,
    11,
    dataset.showWeekdayAnalysis ? 'VII. TÌNH HÌNH HOÀN TIỀN' : 'VI. TÌNH HÌNH HOÀN TIỀN'
  );
  ws.getRow(rightCursor).height = 17;
  styleKeyValueRow(ws, {
    rowIdx: rightCursor + 1,
    labelStartCol: 7,
    labelEndCol: 9,
    valStartCol: 10,
    valEndCol: 11,
    label: 'Tổng số lượt hoàn',
    value: s.refund_count,
    numFmt: NUM_FMT.INT,
    rowHeight: dayRowH,
    fontSize: 9,
  });
  styleKeyValueRow(ws, {
    rowIdx: rightCursor + 2,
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
    fontSize: 9,
  });
  styleKeyValueRow(ws, {
    rowIdx: rightCursor + 3,
    labelStartCol: 7,
    labelEndCol: 9,
    valStartCol: 10,
    valEndCol: 11,
    label: 'Tỷ lệ hoàn / Tổng tiền đã thu',
    value: s.refund_rate !== null ? s.refund_rate : '-',
    numFmt: s.refund_rate !== null ? NUM_FMT.PCT : undefined,
    rowHeight: dayRowH,
    fontSize: 9,
  });

  const donutImg = renderDonutChartPng({
    title: `Cơ cấu thanh toán ${dataset.periodLabel}`,
    cashVnd: s.cash_vnd,
    transferVnd: s.transfer_vnd,
    width: 390,
    height: 170,
  });
  if (donutImg) {
    const id = workbook.addImage({ base64: donutImg, extension: 'png' });
    ws.addImage(id, {
      tl: { col: 6.05, row: rightCursor + 4.4 },
      ext: { width: 390, height: 170 },
    });
  }

  const footerRow = Math.max(totalDayRow, rightCursor + 13) + 1;
  applyFooterNote(
    ws,
    footerRow,
    totalCols,
    `Cà Phê Học Bài | Báo cáo doanh thu tháng (${dataset.periodDisplayWithStatus}). Đối chiếu khớp 100% với trang Chi tiết giao dịch & Chi tiết hoàn tiền.`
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
