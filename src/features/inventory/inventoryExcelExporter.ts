import ExcelJS from 'exceljs';
import {
  InventoryReportData,
  StockAlertState,
  StocktakeStatus,
} from '@/types/operations';
import { formatExcelDateTimeHCM } from '@/lib/time';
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
  THIN_BORDER,
} from '@/features/reports/excel/excelStyles';

const QTY_FMT = '#,##0.###';

const ALERT_LABELS: Record<StockAlertState, string> = {
  normal: 'Bình thường',
  low_stock: 'Sắp hết',
  out_of_stock: 'Đã hết',
};

const STOCKTAKE_LABELS: Record<StocktakeStatus, string> = {
  draft: 'Nháp',
  pending: 'Chờ duyệt',
  approved: 'Đã duyệt',
  rejected: 'Bị từ chối',
};

export function getInventoryReportFileName(fromDate: string, toDate: string): string {
  // If range matches a full calendar month (YYYY-MM-01 to last day of same YYYY-MM), use YYYY-MM
  const sameMonth = fromDate.slice(0, 7) === toDate.slice(0, 7);
  if (sameMonth && fromDate.endsWith('-01')) {
    const [y, m] = fromDate.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    if (Number(toDate.slice(8, 10)) === lastDay) {
      return `CaPheHocBai_BaoCaoKho_${fromDate.slice(0, 7)}.xlsx`;
    }
  }
  return `CaPheHocBai_BaoCaoKho_${fromDate}_den_${toDate}.xlsx`;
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

export async function buildInventoryWorkbook(
  data: InventoryReportData
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Cà Phê Học Bài';
  wb.created = new Date(data.generatedAtIso);

  const periodText = `${data.filter.fromDate} đến ${data.filter.toDate}`;
  const generatedText = formatExcelDateTimeHCM(data.generatedAtIso);
  const ov = data.overview;

  // ===========================================================================
  // SHEET 1: Inventory_Overview
  // ===========================================================================
  const ws1 = wb.addWorksheet('TongQuanKho');
  ws1.columns = [
    { width: 7 },  // A: STT
    { width: 32 }, // B: Tên nguyên liệu
    { width: 18 }, // C: Nhóm
    { width: 12 }, // D: Đơn vị
    { width: 14 }, // E: Tồn hiện tại
    { width: 15 }, // F: Ngưỡng tối thiểu
    { width: 16 }, // G: Trạng thái
  ];

  applyReportBanner(ws1, {
    totalCols: 7,
    reportTitle: 'BÁO CÁO TỔNG QUAN KHO NGUYÊN LIỆU',
    periodText,
    generatedText,
  });

  // KPI Grid (10 KPIs cleanly arranged in 2 rows of 5 or 3 rows)
  // Row 4..5 (4 KPIs)
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 1,
    endCol: 2,
    label: 'Chi phí nhập kho trong kỳ',
    value: ov.total_stock_in_cost_vnd,
    numFmt: NUM_FMT.VND,
    emphasis: 'primary',
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 3,
    endCol: 4,
    label: 'Giá trị tồn ước tính (theo giá nhập gần nhất)',
    value: ov.estimated_inventory_value_vnd !== null ? ov.estimated_inventory_value_vnd : '-',
    numFmt: ov.estimated_inventory_value_vnd !== null ? NUM_FMT.VND : undefined,
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 5,
    endCol: 5,
    label: 'NL đang hoạt động',
    value: ov.active_ingredients_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 6,
    endCol: 6,
    label: 'Sắp hết',
    value: ov.low_stock_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 4,
    startCol: 7,
    endCol: 7,
    label: 'Đã hết',
    value: ov.out_of_stock_count,
    numFmt: NUM_FMT.INT,
    emphasis: ov.out_of_stock_count > 0 ? 'danger' : 'neutral',
  });

  ws1.getRow(6).height = 6;

  // Row 7..8 (5 operational KPIs)
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 1,
    endCol: 2,
    label: 'Nguyên liệu bình thường',
    value: ov.normal_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 3,
    endCol: 3,
    label: 'Phiếu nhập trong kỳ',
    value: ov.stock_in_voucher_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 4,
    endCol: 4,
    label: 'Phiếu xuất trong kỳ',
    value: ov.stock_out_voucher_count,
    numFmt: NUM_FMT.INT,
  });
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 5,
    endCol: 5,
    label: 'Kiểm kê chờ duyệt',
    value: ov.pending_stocktake_count,
    numFmt: NUM_FMT.INT,
    emphasis: ov.pending_stocktake_count > 0 ? 'danger' : 'neutral',
  });
  applyKpiBox(ws1, {
    startRow: 7,
    startCol: 6,
    endCol: 7,
    label: 'NL có chênh lệch kiểm kê (đã duyệt)',
    value: ov.discrepancy_ingredient_count,
    numFmt: NUM_FMT.INT,
  });

  ws1.getRow(9).height = 10;

  // Section C: Current Inventory Table (sorted Out of Stock -> Low Stock -> Normal)
  applySectionHeader(ws1, 10, 1, 7, 'TÌNH HÌNH TỒN KHO HIỆN TẠI (ƯU TIÊN ĐÃ HẾT & SẮP HẾT LÊN ĐẦU)');
  styleTableHeader(
    ws1,
    11,
    1,
    ['STT', 'Tên nguyên liệu', 'Nhóm nguyên liệu', 'Đơn vị tính', 'Tồn hiện tại', 'Ngưỡng tối thiểu', 'Trạng thái'],
    ['center', 'left', 'left', 'center', 'right', 'right', 'center']
  );

  let r1 = 12;
  if (data.current_inventory.length === 0) {
    ws1.mergeCells(r1, 1, r1, 7);
    ws1.getCell(r1, 1).value = 'Không có dữ liệu nguyên liệu phù hợp bộ lọc.';
    ws1.getCell(r1, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws1.getCell(r1, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws1.getRow(r1).height = 22;
    r1++;
  } else {
    data.current_inventory.forEach((ing, idx) => {
      styleDataRow(
        ws1,
        r1,
        1,
        [
          idx + 1,
          ing.name,
          ing.category,
          ing.unit,
          ing.current_stock,
          ing.min_stock,
          ALERT_LABELS[ing.alert_state],
        ],
        {
          alignments: ['center', 'left', 'left', 'center', 'right', 'right', 'center'],
          numFmts: [NUM_FMT.INT, undefined, undefined, undefined, QTY_FMT, QTY_FMT, undefined],
          striped: idx % 2 === 1,
        }
      );

      // Highlight status cell calmly
      const stCell = ws1.getCell(r1, 7);
      if (ing.alert_state === 'out_of_stock') {
        stCell.fill = fillSolid(EXCEL_COLORS.DANGER_LIGHT);
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.DANGER } };
      } else if (ing.alert_state === 'low_stock') {
        stCell.fill = fillSolid('FFFEF6E7');
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF9A4D05' } };
      } else {
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.PRIMARY } };
      }
      r1++;
    });
  }

  r1++;
  // Section D: Alerts & Issues (real data only!)
  applySectionHeader(ws1, r1, 1, 7, 'CẢNH BÁO VÀ VẤN ĐỀ CẦN CHÚ Ý');
  r1++;

  const alertLines: Array<{ type: string; detail: string; danger?: boolean }> = [];
  const outList = data.current_inventory.filter((i) => i.alert_state === 'out_of_stock');
  const lowList = data.current_inventory.filter((i) => i.alert_state === 'low_stock');
  const pendingList = data.stocktakes.filter((k) => k.status === 'pending');
  const approvedDiffEntries = data.stocktakes
    .filter((k) => k.status === 'approved')
    .flatMap((k) =>
      k.items
        .filter((it) => (it.applied_delta ?? it.difference) !== 0)
        .map((it) => ({ code: k.stocktake_code, item: it }))
    );

  if (outList.length > 0) {
    alertLines.push({
      type: `Nguyên liệu đã hết (${outList.length})`,
      detail: outList.map((i) => `${i.name} (0 ${i.unit})`).join(', '),
      danger: true,
    });
  }
  if (lowList.length > 0) {
    alertLines.push({
      type: `Nguyên liệu sắp hết (${lowList.length})`,
      detail: lowList
        .map((i) => `${i.name} (còn ${i.current_stock}/${i.min_stock} ${i.unit})`)
        .join(', '),
    });
  }
  if (pendingList.length > 0) {
    alertLines.push({
      type: `Phiếu kiểm kê chờ duyệt (${pendingList.length})`,
      detail: pendingList
        .map((k) => {
          const itemSummary = k.items
            .map(
              (it) =>
                `${it.ingredient_name} (${it.difference > 0 ? '+' : ''}${it.difference} ${it.unit})`
            )
            .join(', ');
          return `${k.stocktake_code}: ${itemSummary}`;
        })
        .join('; '),
    });
  }
  if (approvedDiffEntries.length > 0) {
    alertLines.push({
      type: `Chênh lệch kiểm kê đã duyệt trong kỳ (${approvedDiffEntries.length})`,
      detail: approvedDiffEntries
        .map(({ code, item }) => {
          const d = item.applied_delta ?? item.difference;
          return `${code}: ${item.ingredient_name} (${d > 0 ? '+' : ''}${d} ${item.unit})`;
        })
        .join('; '),
    });
  }

  if (alertLines.length === 0) {
    ws1.mergeCells(r1, 1, r1, 7);
    const cell = ws1.getCell(r1, 1);
    cell.value = 'Không có cảnh báo tồn kho hay phiếu kiểm kê chờ duyệt trong kỳ.';
    cell.font = { name: FONT_FAMILY, size: 10, color: { argb: EXCEL_COLORS.PRIMARY } };
    cell.fill = fillSolid(EXCEL_COLORS.GREEN_LIGHT);
    cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    ws1.getRow(r1).height = 22;
    r1++;
  } else {
    for (const al of alertLines) {
      ws1.mergeCells(r1, 1, r1, 2);
      ws1.mergeCells(r1, 3, r1, 7);
      const left = ws1.getCell(r1, 1);
      const right = ws1.getCell(r1, 3);
      left.value = al.type;
      right.value = al.detail;
      left.font = {
        name: FONT_FAMILY,
        size: 10,
        bold: true,
        color: { argb: al.danger ? EXCEL_COLORS.DANGER : 'FF9A4D05' },
      };
      right.font = { name: FONT_FAMILY, size: 10, color: { argb: EXCEL_COLORS.TEXT_PRIMARY } };
      left.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
      right.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      const bg = al.danger ? EXCEL_COLORS.DANGER_LIGHT : 'FFFEF9EE';
      for (let c = 1; c <= 7; c++) {
        ws1.getCell(r1, c).fill = fillSolid(bg);
        ws1.getCell(r1, c).border = THIN_BORDER;
      }
      ws1.getRow(r1).height = 26;
      r1++;
    }
  }

  setupSheetPrint(ws1, { lastColLetter: 'G', lastRow: r1 });

  // ===========================================================================
  // SHEET 2: Stock_In
  // ===========================================================================
  const ws2 = wb.addWorksheet('NhapKho');
  ws2.columns = [
    { width: 6 },  // A: STT
    { width: 18 }, // B: Mã phiếu nhập
    { width: 17 }, // C: Ngày nhập
    { width: 28 }, // D: Tên nguyên liệu
    { width: 16 }, // E: Nhóm
    { width: 11 }, // F: Số lượng
    { width: 10 }, // G: Đơn vị
    { width: 14 }, // H: Đơn giá
    { width: 16 }, // I: Thành tiền
    { width: 18 }, // J: Người thực hiện
    { width: 26 }, // K: Ghi chú
  ];

  applyReportBanner(ws2, {
    totalCols: 11,
    reportTitle: 'CHI TIẾT NHẬP KHO NGUYÊN LIỆU',
    periodText,
    generatedText,
  });

  styleTableHeader(
    ws2,
    4,
    1,
    [
      'STT',
      'Mã phiếu nhập',
      'Ngày nhập',
      'Tên nguyên liệu',
      'Nhóm nguyên liệu',
      'Số lượng',
      'Đơn vị tính',
      'Đơn giá',
      'Thành tiền',
      'Người thực hiện',
      'Ghi chú',
    ],
    ['center', 'left', 'center', 'left', 'left', 'right', 'center', 'right', 'right', 'left', 'left']
  );

  let r2 = 5;
  let sttIn = 1;
  for (const v of data.stock_in_vouchers) {
    for (const it of v.items) {
      styleDataRow(
        ws2,
        r2,
        1,
        [
          sttIn,
          v.voucher_code,
          formatExcelDateTimeHCM(v.occurred_at),
          it.ingredient_name,
          it.category,
          it.quantity,
          it.unit,
          it.unit_price_vnd,
          it.line_total_vnd,
          v.created_by_name,
          v.note ?? '-',
        ],
        {
          alignments: ['center', 'left', 'center', 'left', 'left', 'right', 'center', 'right', 'right', 'left', 'left'],
          numFmts: [NUM_FMT.INT, NUM_FMT.TEXT, undefined, undefined, undefined, QTY_FMT, undefined, NUM_FMT.VND, NUM_FMT.VND, undefined, undefined],
          striped: sttIn % 2 === 0,
          wrapCols: [10],
        }
      );
      sttIn++;
      r2++;
    }
  }

  if (sttIn === 1) {
    ws2.mergeCells(r2, 1, r2, 11);
    ws2.getCell(r2, 1).value = 'Không có giao dịch nhập kho nào trong khoảng thời gian đã chọn.';
    ws2.getCell(r2, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws2.getCell(r2, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws2.getRow(r2).height = 24;
    r2++;
  } else {
    const lastDataRow = r2 - 1;
    styleDataRow(
      ws2,
      r2,
      1,
      [
        '',
        `Tổng: ${data.stock_in_vouchers.length} phiếu nhập`,
        '',
        `${sttIn - 1} dòng nguyên liệu`,
        '',
        '',
        '',
        'Tổng chi phí:',
        formulaVal(`SUM(I5:I${lastDataRow})`, ov.total_stock_in_cost_vnd),
        '',
        '',
      ],
      {
        alignments: ['center', 'left', 'center', 'left', 'left', 'right', 'center', 'right', 'right', 'left', 'left'],
        numFmts: [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, NUM_FMT.VND, undefined, undefined],
        isTotal: true,
      }
    );
    ws2.autoFilter = { from: { row: 4, column: 1 }, to: { row: lastDataRow, column: 11 } };
    r2++;
  }

  setupSheetPrint(ws2, { lastColLetter: 'K', lastRow: r2, repeatHeaderRow: 4 });

  // ===========================================================================
  // SHEET 3: Stock_Out (No fabricated COGS!)
  // ===========================================================================
  const ws3 = wb.addWorksheet('XuatKho');
  ws3.columns = [
    { width: 6 },  // A: STT
    { width: 18 }, // B: Mã phiếu xuất
    { width: 17 }, // C: Ngày xuất
    { width: 28 }, // D: Tên nguyên liệu
    { width: 16 }, // E: Nhóm
    { width: 12 }, // F: Số lượng xuất
    { width: 10 }, // G: Đơn vị
    { width: 24 }, // H: Lý do xuất
    { width: 18 }, // I: Người thực hiện
    { width: 24 }, // J: Ghi chú
  ];

  applyReportBanner(ws3, {
    totalCols: 10,
    reportTitle: 'CHI TIẾT XUẤT KHO NGUYÊN LIỆU',
    periodText,
    generatedText,
  });

  styleTableHeader(
    ws3,
    4,
    1,
    [
      'STT',
      'Mã phiếu xuất',
      'Ngày xuất',
      'Tên nguyên liệu',
      'Nhóm nguyên liệu',
      'Số lượng xuất',
      'Đơn vị tính',
      'Lý do xuất',
      'Người thực hiện',
      'Ghi chú',
    ],
    ['center', 'left', 'center', 'left', 'left', 'right', 'center', 'left', 'left', 'left']
  );

  let r3 = 5;
  let sttOut = 1;
  for (const v of data.stock_out_vouchers) {
    for (const it of v.items) {
      styleDataRow(
        ws3,
        r3,
        1,
        [
          sttOut,
          v.voucher_code,
          formatExcelDateTimeHCM(v.occurred_at),
          it.ingredient_name,
          it.category,
          it.quantity,
          it.unit,
          v.reason,
          v.created_by_name,
          v.note ?? '-',
        ],
        {
          alignments: ['center', 'left', 'center', 'left', 'left', 'right', 'center', 'left', 'left', 'left'],
          numFmts: [NUM_FMT.INT, NUM_FMT.TEXT, undefined, undefined, undefined, QTY_FMT, undefined, undefined, undefined, undefined],
          striped: sttOut % 2 === 0,
          wrapCols: [7, 9],
        }
      );
      sttOut++;
      r3++;
    }
  }

  if (sttOut === 1) {
    ws3.mergeCells(r3, 1, r3, 10);
    ws3.getCell(r3, 1).value = 'Không có giao dịch xuất kho nào trong khoảng thời gian đã chọn.';
    ws3.getCell(r3, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws3.getCell(r3, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws3.getRow(r3).height = 24;
    r3++;
  } else {
    ws3.autoFilter = { from: { row: 4, column: 1 }, to: { row: r3 - 1, column: 10 } };
  }

  // Per-ingredient stock-out summary (respecting separate units!)
  if (data.stock_out_by_ingredient.length > 0) {
    r3 += 1;
    applySectionHeader(ws3, r3, 1, 7, 'TỔNG HỢP SỐ LƯỢNG XUẤT THEO TỪNG NGUYÊN LIỆU (KHÔNG CỘNG CHUNG KHÁC ĐƠN VỊ)');
    r3++;
    styleTableHeader(
      ws3,
      r3,
      1,
      ['STT', 'Tên nguyên liệu', 'Nhóm nguyên liệu', 'Tổng số lượng xuất', 'Đơn vị tính'],
      ['center', 'left', 'left', 'right', 'center']
    );
    r3++;
    data.stock_out_by_ingredient.forEach((row, idx) => {
      styleDataRow(
        ws3,
        r3,
        1,
        [idx + 1, row.ingredient_name, row.category, row.total_out, row.unit],
        {
          alignments: ['center', 'left', 'left', 'right', 'center'],
          numFmts: [NUM_FMT.INT, undefined, undefined, QTY_FMT, undefined],
          striped: idx % 2 === 1,
        }
      );
      r3++;
    });
  }

  setupSheetPrint(ws3, { lastColLetter: 'J', lastRow: r3, repeatHeaderRow: 4 });

  // ===========================================================================
  // SHEET 4: Stock_Summary (Opening + In - Out + Adj Inc - Adj Dec = Closing)
  // ===========================================================================
  const ws4 = wb.addWorksheet('NhapXuatTon');
  ws4.columns = [
    { width: 6 },  // A: STT
    { width: 32 }, // B: Tên nguyên liệu
    { width: 12 }, // C: Đơn vị tính
    { width: 13 }, // D: Tồn đầu kỳ
    { width: 13 }, // E: Tổng nhập
    { width: 13 }, // F: Tổng xuất
    { width: 14 }, // G: Điều chỉnh tăng
    { width: 14 }, // H: Điều chỉnh giảm
    { width: 14 }, // I: Tồn cuối kỳ
  ];

  applyReportBanner(ws4, {
    totalCols: 9,
    reportTitle: 'BÁO CÁO NHẬP - XUẤT - TỒN',
    periodText,
    generatedText,
  });

  styleTableHeader(
    ws4,
    4,
    1,
    [
      'STT',
      'Tên nguyên liệu',
      'Đơn vị tính',
      'Tồn đầu kỳ',
      'Tổng nhập trong kỳ',
      'Tổng xuất trong kỳ',
      'Điều chỉnh tăng',
      'Điều chỉnh giảm',
      'Tồn cuối kỳ',
    ],
    ['center', 'left', 'center', 'right', 'right', 'right', 'right', 'right', 'right']
  );

  let r4 = 5;
  if (data.stock_summary.length === 0) {
    ws4.mergeCells(r4, 1, r4, 9);
    ws4.getCell(r4, 1).value = 'Không có dữ liệu tổng hợp tồn kho trong kỳ.';
    ws4.getCell(r4, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws4.getCell(r4, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws4.getRow(r4).height = 24;
    r4++;
  } else {
    data.stock_summary.forEach((row, idx) => {
      const labelName =
        row.ingredient_status === 'inactive'
          ? `${row.ingredient_name} (Ngừng dùng)`
          : row.ingredient_name;

      styleDataRow(
        ws4,
        r4,
        1,
        [
          idx + 1,
          labelName,
          row.unit,
          row.opening_stock,
          row.total_in,
          row.total_out,
          row.adjust_increase,
          row.adjust_decrease,
          formulaVal(`D${r4}+E${r4}-F${r4}+G${r4}-H${r4}`, row.closing_stock),
        ],
        {
          alignments: ['center', 'left', 'center', 'right', 'right', 'right', 'right', 'right', 'right'],
          numFmts: [NUM_FMT.INT, undefined, undefined, QTY_FMT, QTY_FMT, QTY_FMT, QTY_FMT, QTY_FMT, QTY_FMT],
          striped: idx % 2 === 1,
        }
      );
      ws4.getCell(r4, 9).font = {
        name: FONT_FAMILY,
        size: 10,
        bold: true,
        color: { argb: EXCEL_COLORS.PRIMARY_DARK },
      };
      r4++;
    });
    ws4.autoFilter = { from: { row: 4, column: 1 }, to: { row: r4 - 1, column: 9 } };
  }

  r4++;
  ws4.mergeCells(r4, 1, r4, 9);
  ws4.getCell(r4, 1).value =
    'Ghi chú: Tồn cuối kỳ = Tồn đầu kỳ + Tổng nhập - Tổng xuất + Điều chỉnh tăng - Điều chỉnh giảm. Phiếu kiểm kê đang chờ duyệt hoặc bị từ chối KHÔNG được tính vào điều chỉnh. Không cộng gộp số lượng giữa các đơn vị tính khác nhau.';
  ws4.getCell(r4, 1).font = {
    name: FONT_FAMILY,
    size: 9,
    italic: true,
    color: { argb: EXCEL_COLORS.TEXT_SECONDARY },
  };
  ws4.getCell(r4, 1).alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  ws4.getRow(r4).height = 24;

  setupSheetPrint(ws4, { lastColLetter: 'I', lastRow: r4, repeatHeaderRow: 4 });

  // ===========================================================================
  // SHEET 5: Stocktake
  // ===========================================================================
  const ws5 = wb.addWorksheet('KiemKe');
  ws5.columns = [
    { width: 18 }, // A: Mã phiếu kiểm kê
    { width: 17 }, // B: Ngày kiểm kê
    { width: 26 }, // C: Tên nguyên liệu
    { width: 10 }, // D: Đơn vị
    { width: 12 }, // E: Tồn hệ thống
    { width: 12 }, // F: Tồn thực tế
    { width: 12 }, // G: Chênh lệch
    { width: 26 }, // H: Lý do
    { width: 16 }, // I: NV kiểm kê
    { width: 16 }, // J: Người duyệt
    { width: 13 }, // K: Trạng thái
    { width: 17 }, // L: Thời điểm duyệt
  ];

  applyReportBanner(ws5, {
    totalCols: 12,
    reportTitle: 'CHI TIẾT PHIẾU KIỂM KÊ KHO',
    periodText,
    generatedText,
  });

  styleTableHeader(
    ws5,
    4,
    1,
    [
      'Mã phiếu kiểm kê',
      'Ngày kiểm kê',
      'Tên nguyên liệu',
      'Đơn vị tính',
      'Tồn hệ thống',
      'Tồn thực tế',
      'Chênh lệch',
      'Lý do',
      'Nhân viên kiểm kê',
      'Người duyệt',
      'Trạng thái',
      'Thời điểm duyệt',
    ],
    ['left', 'center', 'left', 'center', 'right', 'right', 'right', 'left', 'left', 'left', 'center', 'center']
  );

  let r5 = 5;
  const flatStocktakeRows = data.stocktakes.flatMap((k) =>
    k.items.map((item) => ({ voucher: k, item }))
  );
  if (flatStocktakeRows.length === 0) {
    ws5.mergeCells(r5, 1, r5, 12);
    ws5.getCell(r5, 1).value = 'Không có phiếu kiểm kê nào trong khoảng thời gian đã chọn.';
    ws5.getCell(r5, 1).font = { name: FONT_FAMILY, size: 10, italic: true, color: { argb: EXCEL_COLORS.TEXT_SECONDARY } };
    ws5.getCell(r5, 1).alignment = { vertical: 'middle', horizontal: 'center' };
    ws5.getRow(r5).height = 24;
    r5++;
  } else {
    flatStocktakeRows.forEach(({ voucher: k, item }, idx) => {
      styleDataRow(
        ws5,
        r5,
        1,
        [
          k.stocktake_code,
          formatExcelDateTimeHCM(k.occurred_at),
          item.ingredient_name,
          item.unit,
          item.system_stock_at_count,
          item.actual_stock,
          item.difference,
          item.reason || '-',
          k.created_by_name,
          k.reviewed_by_name ?? '-',
          STOCKTAKE_LABELS[k.status],
          k.reviewed_at ? formatExcelDateTimeHCM(k.reviewed_at) : '-',
        ],
        {
          alignments: ['left', 'center', 'left', 'center', 'right', 'right', 'right', 'left', 'left', 'left', 'center', 'center'],
          numFmts: [NUM_FMT.TEXT, undefined, undefined, undefined, QTY_FMT, QTY_FMT, '+#,##0.###;-#,##0.###;0', undefined, undefined, undefined, undefined, undefined],
          striped: idx % 2 === 1,
          wrapCols: [7],
        }
      );

      const stCell = ws5.getCell(r5, 11);
      if (k.status === 'pending') {
        stCell.fill = fillSolid('FFFEF6E7');
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF9A4D05' } };
      } else if (k.status === 'approved') {
        stCell.fill = fillSolid(EXCEL_COLORS.GREEN_LIGHT);
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.PRIMARY } };
      } else if (k.status === 'rejected') {
        stCell.fill = fillSolid(EXCEL_COLORS.DANGER_LIGHT);
        stCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: EXCEL_COLORS.DANGER } };
      }
      r5++;
    });
    ws5.autoFilter = { from: { row: 4, column: 1 }, to: { row: r5 - 1, column: 12 } };
  }

  setupSheetPrint(ws5, { lastColLetter: 'L', lastRow: r5, repeatHeaderRow: 4 });

  return wb;
}

export async function exportInventoryReportToExcel(
  data: InventoryReportData
): Promise<{ fileName: string }> {
  const wb = await buildInventoryWorkbook(data);
  const fileName = getInventoryReportFileName(data.filter.fromDate, data.filter.toDate);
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
