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
  FONT_FAMILY,
  formulaVal,
  NUM_FMT,
  styleDataRow,
  styleKeyValueRow,
  styleTableHeader,
  THIN_BORDER,
  fillSolid,
} from './excelStyles';
import {
  renderBarChartPng,
  renderDonutChartPng,
} from './excelChartRenderer';
import { buildRefundsSheet, buildTransactionsSheet } from './detailSheets';

/**
 * Independent Template #3: Yearly Business Report
 * - Gridlines OFF across all sheets
 * - Incomplete period disclosure in banner (e.g., "Năm 2026 — Dữ liệu lũy kế đến ...")
 * - Exact 2-Page Balanced Landscape A4 layout (12 columns A..L, flush aligned margins)
 * - Includes: 6 KPIs, 12-Month Trend Chart, 12-Month Breakdown, Weekday Analysis (when >= 5 active days),
 *   Payment Method Mix, Service Package Revenue (2h & 4h), Extension Rate + disclaimer, Refund Analysis.
 */
export function buildYearlyReportWorkbook(
  workbook: ExcelJS.Workbook,
  dataset: ReportDataset
) {
  const ws = workbook.addWorksheet('TongQuanNam');
  const totalCols = 12; // A..L
  const s = dataset.summary;
  const p = s.package_stats;

  // Flush 12-column Landscape A4 grid (~139 chars)
  // Left A..F (6 cols): Tháng | Tổng thu | Tiền hoàn | DT thực tế | Số GD | Lượt hoàn
  // Gutter G (2.5)
  // Right H..L (5 cols): Loại gói | Mua ban đầu | Gia hạn | Tổng lượt | Doanh thu gói
  [12, 15, 13.5, 15, 9.5, 10, 2.5, 14.5, 11, 10, 11, 15].forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  // ==================== PAGE 1: EXECUTIVE SUMMARY & 12-MONTH TREND ====================
  applyReportBanner(ws, {
    totalCols,
    reportTitle: 'BÁO CÁO DOANH THU NĂM',
    periodText: dataset.periodDisplayWithStatus,
    generatedText: formatExcelDateTimeHCM(dataset.generatedAtIso),
    isIncompletePeriod: dataset.isIncompletePeriod,
  });

  // Symmetrical 2×3 Executive KPIs (each spans exactly 4 columns: A..D, E..H, I..L)
  applySectionHeader(ws, 4, 1, totalCols, 'I. TỔNG QUAN DOANH THU NĂM');

  applyKpiBox(ws, {
    startRow: 5,
    startCol: 1,
    endCol: 4,
    label: 'DOANH THU THỰC TẾ',
    value: s.net_revenue_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: 'primary',
  });
  applyKpiBox(ws, {
    startRow: 5,
    startCol: 5,
    endCol: 8,
    label: 'TỔNG TIỀN ĐÃ THU',
    value: s.total_collected_vnd,
    numFmt: NUM_FMT.VND,
  });
  applyKpiBox(ws, {
    startRow: 5,
    startCol: 9,
    endCol: 12,
    label: 'TỔNG TIỀN HOÀN',
    value: s.total_refunded_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: s.total_refunded_vnd > 0 ? 'danger' : 'neutral',
  });

  ws.getRow(7).height = 6;

  applyKpiBox(ws, {
    startRow: 8,
    startCol: 1,
    endCol: 4,
    label: 'TỔNG SỐ GIAO DỊCH',
    value: s.total_transactions,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws, {
    startRow: 8,
    startCol: 5,
    endCol: 8,
    label: 'SỐ LƯỢT MUA BAN ĐẦU',
    value: s.initial_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws, {
    startRow: 8,
    startCol: 9,
    endCol: 12,
    label: 'SỐ LƯỢT GIA HẠN',
    value: s.extension_count,
    numFmt: NUM_FMT.INT,
  });

  ws.getRow(10).height = 8;

  // Yearly 12-Month Combo Revenue Trend Chart (Rows 11..24)
  applySectionHeader(ws, 11, 1, totalCols, 'II. XU HƯỚNG DOANH THU 12 THÁNG');
  for (let r = 12; r <= 24; r++) {
    ws.getRow(r).height = 20;
  }

  const yearlyChart = renderBarChartPng({
    title: `Xu hướng doanh thu 12 tháng (${dataset.periodDisplayWithStatus})`,
    subtitle: 'Cột xanh: Tổng tiền đã thu · Đường vàng: Doanh thu thực tế sau hoàn tiền',
    labels: dataset.monthly_series.map((_, idx) => `T${idx + 1}`),
    values: dataset.monthly_series.map((m) => m.collected_vnd),
    lineValues: dataset.monthly_series.map((m) => Math.max(0, m.net_vnd)),
    barLabel: 'Tổng tiền đã thu',
    lineLabel: 'Doanh thu thực tế',
    width: 930,
    height: 265,
  });
  if (yearlyChart) {
    const imgId = workbook.addImage({ base64: yearlyChart, extension: 'png' });
    ws.addImage(imgId, {
      tl: { col: 0.05, row: 11.2 },
      ext: { width: 930, height: 265 },
    });
  }

  // Explicit Page Break -> Page 2 starts cleanly at Row 25
  ws.getRow(24).addPageBreak();

  // ==================== PAGE 2: MONTHLY BREAKDOWN, PACKAGES, PAYMENT, REFUND & WEEKDAY ====================
  // Left Top (A..F, Rows 25..39): 12-Month Revenue Breakdown
  applySectionHeader(ws, 25, 1, 6, 'III. BẢNG TỔNG HỢP DOANH THU 12 THÁNG');
  styleTableHeader(
    ws,
    26,
    1,
    ['Tháng', 'Tổng tiền đã thu', 'Tiền hoàn', 'Doanh thu thực tế', 'Số GD', 'Lượt hoàn'],
    ['left', 'right', 'right', 'right', 'right', 'right']
  );

  const monthStartRow = 27;
  dataset.monthly_series.forEach((m, idx) => {
    const r = monthStartRow + idx;
    styleDataRow(
      ws,
      r,
      1,
      [m.label, m.collected_vnd, m.refunded_vnd, m.net_vnd, m.tx_count, m.refund_count],
      {
        alignments: ['left', 'right', 'right', 'right', 'right', 'right'],
        numFmts: [
          NUM_FMT.TEXT,
          NUM_FMT.VND,
          NUM_FMT.VND,
          NUM_FMT.VND,
          NUM_FMT.INT,
          NUM_FMT.INT,
        ],
        striped: idx % 2 === 1,
        rowHeight: 19,
      }
    );
  });

  const lastMonthRow = monthStartRow + 11; // 38
  const totalMonthRow = lastMonthRow + 1; // 39
  styleDataRow(
    ws,
    totalMonthRow,
    1,
    [
      'Tổng năm',
      formulaVal(`SUM(B${monthStartRow}:B${lastMonthRow})`, s.total_collected_vnd),
      formulaVal(`SUM(C${monthStartRow}:C${lastMonthRow})`, s.total_refunded_vnd),
      formulaVal(`SUM(D${monthStartRow}:D${lastMonthRow})`, s.net_revenue_vnd),
      formulaVal(`SUM(E${monthStartRow}:E${lastMonthRow})`, s.total_transactions),
      formulaVal(`SUM(F${monthStartRow}:F${lastMonthRow})`, s.refund_count),
    ],
    {
      alignments: ['left', 'right', 'right', 'right', 'right', 'right'],
      numFmts: [
        undefined,
        NUM_FMT.VND,
        NUM_FMT.VND,
        NUM_FMT.VND,
        NUM_FMT.INT,
        NUM_FMT.INT,
      ],
      isTotal: true,
      rowHeight: 22,
    }
  );

  // Right Top (H..L, Rows 25..29): Payment Method Analysis (flush H..L, VND aligned in col L)
  applySectionHeader(ws, 25, 8, 12, 'IV. CƠ CẤU TIỀN MẶT & CHUYỂN KHOẢN');
  const writePaymentRow = (
    rowIdx: number,
    method: string,
    count: number | ExcelJS.CellFormulaValue,
    share: number | string | ExcelJS.CellFormulaValue,
    vnd: number | ExcelJS.CellFormulaValue,
    opts?: { isHeader?: boolean; striped?: boolean; isTotal?: boolean }
  ) => {
    ws.mergeCells(rowIdx, 8, rowIdx, 9);
    const row = ws.getRow(rowIdx);
    row.height = opts?.isHeader ? 23 : opts?.isTotal ? 22 : 19;
    const bg = opts?.isHeader
      ? EXCEL_COLORS.SAGE
      : opts?.isTotal
        ? EXCEL_COLORS.GREEN_LIGHT
        : opts?.striped
          ? EXCEL_COLORS.STRIPE_GRAY
          : EXCEL_COLORS.WHITE;

    const cH = ws.getCell(rowIdx, 8);
    const cJ = ws.getCell(rowIdx, 10);
    const cK = ws.getCell(rowIdx, 11);
    const cL = ws.getCell(rowIdx, 12);

    cH.value = method;
    cJ.value = count;
    cK.value = share;
    cL.value = vnd;

    cH.alignment = { vertical: 'middle', horizontal: 'left' };
    cJ.alignment = { vertical: 'middle', horizontal: 'right' };
    cK.alignment = { vertical: 'middle', horizontal: 'right' };
    cL.alignment = { vertical: 'middle', horizontal: 'right' };

    if (!opts?.isHeader) {
      cJ.numFmt = NUM_FMT.INT;
      if (typeof share !== 'string') cK.numFmt = NUM_FMT.PCT;
      cL.numFmt = NUM_FMT.VND;
    }

    for (let col = 8; col <= 12; col++) {
      const cell = ws.getCell(rowIdx, col);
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

  writePaymentRow(26, 'Phương thức', 'Số GD' as unknown as number, 'Tỷ trọng', 'Tổng tiền' as unknown as number, {
    isHeader: true,
  });
  const cashShare = s.total_collected_vnd > 0 ? s.cash_vnd / s.total_collected_vnd : '-';
  const transferShare =
    s.total_collected_vnd > 0 ? s.transfer_vnd / s.total_collected_vnd : '-';

  writePaymentRow(27, 'Tiền mặt', s.cash_count, cashShare, s.cash_vnd);
  writePaymentRow(28, 'Chuyển khoản', s.transfer_count, transferShare, s.transfer_vnd, {
    striped: true,
  });
  writePaymentRow(
    29,
    'Tổng cộng',
    formulaVal('SUM(J27:J28)', s.total_transactions),
    s.total_collected_vnd > 0 ? formulaVal('SUM(K27:K28)', 1) : '-',
    formulaVal('SUM(L27:L28)', s.total_collected_vnd),
    { isTotal: true }
  );

  // Right Middle (H..L, Rows 31..37): Service Package Revenue & Extension Rate (5 exact unmerged columns!)
  applySectionHeader(ws, 31, 8, 12, 'V. HIỆU QUẢ GÓI 2 TIẾNG & 4 TIẾNG');
  styleTableHeader(
    ws,
    32,
    8,
    ['Loại gói', 'Mua ban đầu', 'Gia hạn', 'Tổng lượt', 'Doanh thu gói'],
    ['left', 'right', 'right', 'right', 'right']
  );

  const total1h = p.initial_1h + p.extension_1h;
  const total2h = p.initial_2h + p.extension_2h;
  const total3h = p.initial_3h + p.extension_3h;

  styleDataRow(
    ws,
    33,
    8,
    ['Gói 1 tiếng', p.initial_1h, p.extension_1h, formulaVal('SUM(I33:J33)', total1h), p.revenue_1h_vnd],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      rowHeight: 18,
    }
  );
  styleDataRow(
    ws,
    34,
    8,
    ['Gói 2 tiếng', p.initial_2h, p.extension_2h, formulaVal('SUM(I34:J34)', total2h), p.revenue_2h_vnd],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      striped: true,
      rowHeight: 18,
    }
  );
  styleDataRow(
    ws,
    35,
    8,
    ['Gói 3 tiếng', p.initial_3h, p.extension_3h, formulaVal('SUM(I35:J35)', total3h), p.revenue_3h_vnd],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      rowHeight: 18,
    }
  );
  styleDataRow(
    ws,
    36,
    8,
    [
      'Tổng cộng',
      formulaVal('SUM(I33:I35)', s.initial_count),
      formulaVal('SUM(J33:J35)', s.extension_count),
      formulaVal('SUM(K33:K35)', total1h + total2h + total3h),
      formulaVal('SUM(L33:L35)', s.total_collected_vnd),
    ],
    {
      alignments: ['left', 'right', 'right', 'right', 'right'],
      numFmts: [undefined, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.INT, NUM_FMT.VND],
      isTotal: true,
      rowHeight: 20,
    }
  );

  // Extension Rate KPI row + explicit business disclaimer
  styleKeyValueRow(ws, {
    rowIdx: 37,
    labelStartCol: 8,
    labelEndCol: 10,
    valStartCol: 11,
    valEndCol: 12,
    label: 'Tỷ lệ gia hạn (Gia hạn / Mua ban đầu)',
    value:
      s.extension_rate !== null
        ? formulaVal('J36/I36', s.extension_rate)
        : '-',
    numFmt: s.extension_rate !== null ? NUM_FMT.PCT : undefined,
    valueBold: true,
  });
  ws.mergeCells(38, 8, 38, 12);
  ws.getRow(38).height = 15;
  const extNote = ws.getCell(38, 8);
  extNote.value = '* Lưu ý: Tỷ lệ tính theo số giao dịch, không phải tỷ lệ khách quay lại.';
  extNote.font = {
    name: FONT_FAMILY,
    size: 8.5,
    italic: true,
    color: { argb: EXCEL_COLORS.TEXT_SECONDARY },
  };
  extNote.alignment = { vertical: 'middle', horizontal: 'left' };

  // Right Bottom (H..L, Rows 40..44): Refund Analysis
  applySectionHeader(ws, 40, 8, 12, 'VI. TÌNH HÌNH HOÀN TIỀN');
  const peakRefundMonth = [...dataset.monthly_series].sort(
    (a, b) => b.refunded_vnd - a.refunded_vnd
  )[0];
  const peakRefundText =
    peakRefundMonth && peakRefundMonth.refunded_vnd > 0
      ? `${peakRefundMonth.label} (${new Intl.NumberFormat('vi-VN').format(peakRefundMonth.refunded_vnd)}đ)`
      : 'Không có dữ liệu';

  styleKeyValueRow(ws, {
    rowIdx: 41,
    labelStartCol: 8,
    labelEndCol: 10,
    valStartCol: 11,
    valEndCol: 12,
    label: 'Tổng số lượt hoàn',
    value: s.refund_count,
    numFmt: NUM_FMT.INT,
  });
  styleKeyValueRow(ws, {
    rowIdx: 42,
    labelStartCol: 8,
    labelEndCol: 10,
    valStartCol: 11,
    valEndCol: 12,
    label: 'Tổng tiền hoàn',
    value: s.total_refunded_vnd,
    numFmt: NUM_FMT.VND,
    striped: true,
    valueDanger: s.total_refunded_vnd > 0,
  });
  styleKeyValueRow(ws, {
    rowIdx: 43,
    labelStartCol: 8,
    labelEndCol: 10,
    valStartCol: 11,
    valEndCol: 12,
    label: 'Tỷ lệ hoàn / Tổng tiền đã thu',
    value: s.refund_rate !== null ? s.refund_rate : '-',
    numFmt: s.refund_rate !== null ? NUM_FMT.PCT : undefined,
  });
  styleKeyValueRow(ws, {
    rowIdx: 44,
    labelStartCol: 8,
    labelEndCol: 10,
    valStartCol: 11,
    valEndCol: 12,
    label: 'Tháng có tiền hoàn cao nhất',
    value: peakRefundText,
    striped: true,
    valueBold: Boolean(peakRefundMonth && peakRefundMonth.refunded_vnd > 0),
  });

  // Left Bottom (A..F, Rows 41..50): Weekday Analysis (when >= 5 active days)
  let lastContentRow = 45;
  if (dataset.showWeekdayAnalysis) {
    applySectionHeader(ws, 41, 1, 6, 'VII. PHÂN TÍCH THEO NGÀY TRONG TUẦN');
    styleTableHeader(
      ws,
      42,
      1,
      ['Thứ', 'Tổng tiền đã thu', 'Tiền hoàn', 'Doanh thu thực tế', 'Số GD', 'Lượt hoàn'],
      ['left', 'right', 'right', 'right', 'right', 'right']
    );
    dataset.weekday_series.forEach((wd, idx) => {
      const r = 43 + idx;
      styleDataRow(
        ws,
        r,
        1,
        [wd.label, wd.collected_vnd, wd.refunded_vnd, wd.net_vnd, wd.tx_count, wd.refund_count],
        {
          alignments: ['left', 'right', 'right', 'right', 'right', 'right'],
          numFmts: [
            NUM_FMT.TEXT,
            NUM_FMT.VND,
            NUM_FMT.VND,
            NUM_FMT.VND,
            NUM_FMT.INT,
            NUM_FMT.INT,
          ],
          striped: idx % 2 === 1,
          rowHeight: 18.5,
        }
      );
    });
    styleDataRow(
      ws,
      50,
      1,
      [
        'Tổng cộng',
        formulaVal('SUM(B43:B49)', s.total_collected_vnd),
        formulaVal('SUM(C43:C49)', s.total_refunded_vnd),
        formulaVal('SUM(D43:D49)', s.net_revenue_vnd),
        formulaVal('SUM(E43:E49)', s.total_transactions),
        formulaVal('SUM(F43:F49)', s.refund_count),
      ],
      {
        alignments: ['left', 'right', 'right', 'right', 'right', 'right'],
        numFmts: [undefined, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.VND, NUM_FMT.INT, NUM_FMT.INT],
        isTotal: true,
        rowHeight: 21,
      }
    );
    lastContentRow = 50;
  }

  // Compact Payment Donut Chart tucked cleanly under Refund Analysis (H45..L50)
  const donutImg = renderDonutChartPng({
    title: `Cơ cấu thanh toán ${dataset.periodLabel}`,
    cashVnd: s.cash_vnd,
    transferVnd: s.transfer_vnd,
    width: 390,
    height: 140,
  });
  if (donutImg) {
    if (lastContentRow < 50) {
      for (let r = 45; r <= 50; r++) ws.getRow(r).height = 19;
      lastContentRow = 50;
    }
    const id = workbook.addImage({ base64: donutImg, extension: 'png' });
    ws.addImage(id, { tl: { col: 7.05, row: 44.06 }, ext: { width: 390, height: 140 } });
  }

  const footerRow = lastContentRow + 1;
  applyFooterNote(
    ws,
    footerRow,
    totalCols,
    `Cà Phê Học Bài | Báo cáo doanh thu năm (${dataset.periodDisplayWithStatus}). Đối chiếu khớp 100% với trang Chi tiết giao dịch & Chi tiết hoàn tiền.`
  );

  applyOverviewPrintSetup(ws, {
    lastColLetter: 'L',
    lastRow: footerRow,
    orientation: 'landscape',
    fitToHeight: 0,
  });

  buildTransactionsSheet(workbook, dataset);
  buildRefundsSheet(workbook, dataset);
}
