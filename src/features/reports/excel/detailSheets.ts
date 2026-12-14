import type ExcelJS from 'exceljs';
import { ReportDataset } from '../reportCalculations';
import { formatExcelDateTimeHCM } from '@/lib/time';
import { PAYMENT_METHOD_LABELS } from '@/lib/schemas';
import {
  applyKpiBox,
  applyReportBanner,
  EXCEL_COLORS,
  FONT_FAMILY,
  formulaVal,
  NUM_FMT,
  styleDataRow,
  styleTableHeader,
} from './excelStyles';

/**
 * Sheet 2: Transactions (12 exact columns per Spec Section 4).
 * - Uniform Sage Green header, AutoFilter, Freeze Panes at header row
 * - Alternating white / very light gray rows, zero merged cells in data region
 * - Codes left-aligned (@), VND right-aligned, consistent dd/MM/yyyy HH:mm timestamps
 * - Prominent Total Row with cached SUM formula
 */
export function buildTransactionsSheet(
  workbook: ExcelJS.Workbook,
  dataset: ReportDataset
) {
  const ws = workbook.addWorksheet('ChiTietGiaoDich');
  const totalCols = 12;

  applyReportBanner(ws, {
    totalCols,
    reportTitle: 'CHI TIẾT GIAO DỊCH THANH TOÁN',
    periodText: dataset.periodDisplayWithStatus,
    generatedText: formatExcelDateTimeHCM(dataset.generatedAtIso),
    isIncompletePeriod: dataset.isIncompletePeriod,
  });

  const headers = [
    'STT',
    'Mã giao dịch',
    'Mã lượt',
    'Mã thẻ',
    'Loại giao dịch',
    'Gói dịch vụ',
    'Thời điểm thanh toán',
    'Phương thức',
    'Số tiền',
    'Bắt đầu áp dụng',
    'Kết thúc áp dụng',
    'Trạng thái',
  ];

  const alignments: Array<'left' | 'right' | 'center'> = [
    'center',
    'left',
    'left',
    'center',
    'left',
    'left',
    'center',
    'left',
    'right',
    'center',
    'center',
    'center',
  ];

  const headerRow = 4;
  styleTableHeader(ws, headerRow, 1, headers, alignments);

  const dataStartRow = 5;
  let lastRowForPrint = dataStartRow;

  if (dataset.transactions.length === 0) {
    ws.mergeCells(dataStartRow, 1, dataStartRow, totalCols);
    const emptyCell = ws.getCell(dataStartRow, 1);
    emptyCell.value = 'Không có dữ liệu giao dịch thanh toán trong kỳ báo cáo.';
    emptyCell.font = {
      name: FONT_FAMILY,
      size: 10,
      italic: true,
      color: { argb: EXCEL_COLORS.TEXT_SECONDARY },
    };
    emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(dataStartRow).height = 24;
  } else {
    dataset.transactions.forEach((tx, idx) => {
      const rowIdx = dataStartRow + idx;
      styleDataRow(
        ws,
        rowIdx,
        1,
        [
          idx + 1,
          tx.tx_code,
          tx.session_code,
          `Mica ${tx.mica_code}`,
          tx.type === 'initial' ? 'Mua gói ban đầu' : 'Gia hạn',
          tx.package_name,
          formatExcelDateTimeHCM(tx.paid_at),
          PAYMENT_METHOD_LABELS[tx.payment_method],
          tx.amount_vnd,
          formatExcelDateTimeHCM(tx.period_start),
          formatExcelDateTimeHCM(tx.period_end),
          tx.status === 'completed' ? 'Thành công' : tx.status,
        ],
        {
          alignments,
          numFmts: [
            NUM_FMT.INT,
            NUM_FMT.TEXT,
            NUM_FMT.TEXT,
            NUM_FMT.TEXT,
            undefined,
            undefined,
            NUM_FMT.TEXT,
            undefined,
            NUM_FMT.VND,
            NUM_FMT.TEXT,
            NUM_FMT.TEXT,
            undefined,
          ],
          striped: idx % 2 === 1,
          rowHeight: 20,
        }
      );
    });

    const lastDataRow = dataStartRow + dataset.transactions.length - 1;
    const totalRow = lastDataRow + 1;
    lastRowForPrint = totalRow;

    styleDataRow(
      ws,
      totalRow,
      1,
      [
        '',
        'TỔNG CỘNG',
        `${dataset.transactions.length} giao dịch`,
        '',
        '',
        '',
        '',
        '',
        formulaVal(
          `SUM(I${dataStartRow}:I${lastDataRow})`,
          dataset.summary.total_collected_vnd
        ),
        '',
        '',
        '',
      ],
      {
        alignments,
        numFmts: [
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          NUM_FMT.VND,
          undefined,
          undefined,
          undefined,
        ],
        isTotal: true,
        rowHeight: 24,
      }
    );
  }

  // Exact comfortable column widths so no cell truncates or shows ###
  const widths = [6, 20, 20, 11, 17, 13, 18, 15, 15, 18, 18, 13];
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  // Enable AutoFilter & Freeze Panes on header row
  ws.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: headerRow, column: totalCols },
  };
  ws.views = [{ state: 'frozen', ySplit: headerRow, showGridLines: false }];

  ws.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    printTitlesRow: `1:${headerRow}`,
    printArea: `A1:L${lastRowForPrint}`,
    margins: {
      left: 0.3,
      right: 0.3,
      top: 0.35,
      bottom: 0.35,
      header: 0.2,
      footer: 0.2,
    },
  };
}

/**
 * Sheet 3: Refunds (8 exact columns per Spec Section 5).
 * - Own header + 2-KPI summary bar (Tổng số lượt hoàn & Tổng tiền hoàn)
 * - AutoFilter & Freeze Panes at header row
 * - Wide wrap-text Lý do / Ghi chú column with dynamic row height so notes are never clipped
 * - Prominent Total Row with cached SUM formula
 */
export function buildRefundsSheet(
  workbook: ExcelJS.Workbook,
  dataset: ReportDataset
) {
  const ws = workbook.addWorksheet('ChiTietHoanTien');
  const totalCols = 8;
  const s = dataset.summary;

  applyReportBanner(ws, {
    totalCols,
    reportTitle: 'CHI TIẾT HOÀN TIỀN',
    periodText: dataset.periodDisplayWithStatus,
    generatedText: formatExcelDateTimeHCM(dataset.generatedAtIso),
    isIncompletePeriod: dataset.isIncompletePeriod,
  });

  // KPI strip: Tổng số lượt hoàn & Tổng tiền hoàn (Rows 4..5)
  applyKpiBox(ws, {
    startRow: 4,
    startCol: 1,
    endCol: 4,
    label: 'TỔNG SỐ LƯỢT HOÀN TIỀN',
    value: s.refund_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws, {
    startRow: 4,
    startCol: 5,
    endCol: 8,
    label: 'TỔNG TIỀN HOÀN TRONG KỲ',
    value: s.total_refunded_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: s.total_refunded_vnd > 0 ? 'danger' : 'neutral',
  });
  ws.getRow(6).height = 8;

  const headers = [
    'STT',
    'Mã hoàn tiền',
    'Mã giao dịch gốc',
    'Mã lượt',
    'Mã thẻ',
    'Số tiền hoàn',
    'Thời điểm hoàn',
    'Lý do / Ghi chú',
  ];

  const alignments: Array<'left' | 'right' | 'center'> = [
    'center',
    'left',
    'left',
    'left',
    'center',
    'right',
    'center',
    'left',
  ];

  const headerRow = 7;
  styleTableHeader(ws, headerRow, 1, headers, alignments);

  const dataStartRow = 8;
  let lastRowForPrint = dataStartRow;

  if (dataset.refunds.length === 0) {
    ws.mergeCells(dataStartRow, 1, dataStartRow, totalCols);
    const emptyCell = ws.getCell(dataStartRow, 1);
    emptyCell.value = 'Không có dữ liệu hoàn tiền phát sinh trong kỳ báo cáo.';
    emptyCell.font = {
      name: FONT_FAMILY,
      size: 10,
      italic: true,
      color: { argb: EXCEL_COLORS.TEXT_SECONDARY },
    };
    emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(dataStartRow).height = 24;
  } else {
    dataset.refunds.forEach((ref, idx) => {
      const rowIdx = dataStartRow + idx;
      const reasonDetail = [ref.cancel_reason, ref.note]
        .filter(Boolean)
        .join(': ');
      const text = reasonDetail || '-';
      const estimatedLines = Math.max(1, Math.ceil(text.length / 44));
      const rowHeight = Math.max(21, estimatedLines * 15 + 6);

      styleDataRow(
        ws,
        rowIdx,
        1,
        [
          idx + 1,
          ref.refund_code,
          ref.tx_code,
          ref.session_code,
          `Mica ${ref.mica_code}`,
          ref.amount_vnd,
          formatExcelDateTimeHCM(ref.refunded_at),
          text,
        ],
        {
          alignments,
          numFmts: [
            NUM_FMT.INT,
            NUM_FMT.TEXT,
            NUM_FMT.TEXT,
            NUM_FMT.TEXT,
            NUM_FMT.TEXT,
            NUM_FMT.VND,
            NUM_FMT.TEXT,
            undefined,
          ],
          striped: idx % 2 === 1,
          wrapCols: [7],
          rowHeight,
        }
      );
    });

    const lastDataRow = dataStartRow + dataset.refunds.length - 1;
    const totalRow = lastDataRow + 1;
    lastRowForPrint = totalRow;

    styleDataRow(
      ws,
      totalRow,
      1,
      [
        '',
        'TỔNG TIỀN HOÀN',
        `${dataset.refunds.length} lượt hoàn`,
        '',
        '',
        formulaVal(
          `SUM(F${dataStartRow}:F${lastDataRow})`,
          dataset.summary.total_refunded_vnd
        ),
        '',
        '',
      ],
      {
        alignments,
        numFmts: [
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          NUM_FMT.VND,
          undefined,
          undefined,
        ],
        isTotal: true,
        rowHeight: 24,
      }
    );
  }

  const widths = [6, 20, 20, 20, 11, 16, 18, 48];
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  ws.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: headerRow, column: totalCols },
  };
  ws.views = [{ state: 'frozen', ySplit: headerRow, showGridLines: false }];

  ws.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    printTitlesRow: `1:${headerRow}`,
    printArea: `A1:H${lastRowForPrint}`,
    margins: {
      left: 0.3,
      right: 0.3,
      top: 0.35,
      bottom: 0.35,
      header: 0.2,
      footer: 0.2,
    },
  };
}
