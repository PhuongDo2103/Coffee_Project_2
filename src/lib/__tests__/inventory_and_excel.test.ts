import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { computeInventoryReport } from '@/lib/supabase/operationsHelpers';
import { buildInventoryWorkbook } from '@/features/inventory/inventoryExcelExporter';
import {
  MAX_STOCKTAKE_IMAGE_BYTES,
  validateStocktakePhotoDataUrl,
} from '@/lib/validation/imageUpload';
import {
  Ingredient,
  StockInVoucher,
  StockMovement,
  StockOutVoucher,
  StocktakeVoucher,
} from '@/types/operations';

const PNG_1X1_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Evidence Image Security Validation (BUG-004)', () => {
  it('accepts valid PNG data URL', () => {
    expect(validateStocktakePhotoDataUrl(PNG_1X1_DATA_URL).ok).toBe(true);
  });

  it('rejects spoofed MIME / non-image payloads (e.g. HTML/JS disguised as PNG)', () => {
    const fakePng = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    expect(validateStocktakePhotoDataUrl(fakePng).ok).toBe(false);
    expect(validateStocktakePhotoDataUrl('data:image/svg+xml;base64,PHN2Zz4=').ok).toBe(false);
  });

  it('rejects images exceeding 2MB limit', () => {
    const hugeBytes = Buffer.alloc(MAX_STOCKTAKE_IMAGE_BYTES + 100);
    // Add valid PNG header so only size triggers rejection
    hugeBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const hugeUrl = `data:image/png;base64,${hugeBytes.toString('base64')}`;
    expect(validateStocktakePhotoDataUrl(hugeUrl).ok).toBe(false);
  });
});

describe('Inventory Report Computation & 5-Sheet Excel Export (Multi-Ingredient Stocktake)', () => {
  const ingredients: Ingredient[] = [
    {
      id: 'ing-1',
      code: 'NL-001',
      name: 'Cà phê hạt Robusta',
      category: 'Cà phê',
      unit: 'kg',
      current_stock: 11,
      min_stock: 3,
      status: 'active',
      last_unit_cost_vnd: 220000,
      created_at: '2026-11-01T00:00:00.000Z',
      updated_at: '2026-12-10T00:00:00.000Z',
    },
    {
      id: 'ing-2',
      code: 'NL-002',
      name: 'Si rô Đào',
      category: 'Si rô',
      unit: 'chai',
      current_stock: 0,
      min_stock: 2,
      status: 'active',
      last_unit_cost_vnd: 185000,
      created_at: '2026-11-01T00:00:00.000Z',
      updated_at: '2026-12-10T00:00:00.000Z',
    },
  ];

  const stockInVouchers: StockInVoucher[] = [
    {
      id: 'pn-1',
      voucher_code: 'PN-20261205-001',
      occurred_at: '2026-12-05T03:00:00.000Z',
      items: [
        {
          ingredient_id: 'ing-1',
          ingredient_name: 'Cà phê hạt Robusta',
          category: 'Cà phê',
          unit: 'kg',
          quantity: 10,
          unit_price_vnd: 220000,
          line_total_vnd: 2200000,
        },
      ],
      total_cost_vnd: 2200000,
      created_by_id: 'u-1',
      created_by_name: 'Chủ quán',
      note: null,
      status: 'confirmed',
    },
  ];

  const stockOutVouchers: StockOutVoucher[] = [
    {
      id: 'px-1',
      voucher_code: 'PX-20261206-001',
      occurred_at: '2026-12-06T03:00:00.000Z',
      items: [
        {
          ingredient_id: 'ing-1',
          ingredient_name: 'Cà phê hạt Robusta',
          category: 'Cà phê',
          unit: 'kg',
          quantity: 3,
        },
      ],
      reason: 'Pha chế trong ca',
      created_by_id: 'u-2',
      created_by_name: 'Nhân viên A',
      note: null,
      status: 'confirmed',
    },
  ];

  const stocktakes: StocktakeVoucher[] = [
    {
      id: 'kk-1',
      stocktake_code: 'KK-20261208-001',
      occurred_at: '2026-12-08T04:00:00.000Z',
      items: [
        {
          ingredient_id: 'ing-1',
          ingredient_name: 'Cà phê hạt Robusta',
          category: 'Cà phê',
          unit: 'kg',
          system_stock_at_count: 12,
          actual_stock: 11,
          difference: -1,
          reason: 'Hao hụt xay cà phê',
          applied_delta: -1,
        },
        {
          ingredient_id: 'ing-2',
          ingredient_name: 'Si rô Đào',
          category: 'Si rô',
          unit: 'chai',
          system_stock_at_count: 1,
          actual_stock: 0,
          difference: -1,
          reason: 'Hết chai',
          applied_delta: -1,
        },
      ],
      note: 'Kiểm kê định kỳ',
      evidence_photo_url: null,
      created_by_id: 'u-2',
      created_by_name: 'Nhân viên A',
      submitted_at: '2026-12-08T04:00:00.000Z',
      reviewed_by_id: 'u-1',
      reviewed_by_name: 'Chủ quán',
      reviewed_at: '2026-12-08T05:00:00.000Z',
      review_note: 'Đã duyệt',
      status: 'approved',
    },
  ];

  const movements: StockMovement[] = [
    {
      id: 'm-0',
      ingredient_id: 'ing-1',
      ingredient_name: 'Cà phê hạt Robusta',
      category: 'Cà phê',
      unit: 'kg',
      movement_type: 'in',
      quantity: 5,
      signed_delta: 5,
      unit_price_vnd: 220000,
      total_cost_vnd: 1100000,
      reference_code: 'PN-20261120-001',
      reference_id: 'pn-0',
      actor_id: 'u-1',
      actor_name: 'Chủ quán',
      reason: null,
      note: null,
      occurred_at: '2026-11-20T03:00:00.000Z', // Before Dec 1 -> opening = 5
    },
    {
      id: 'm-1',
      ingredient_id: 'ing-1',
      ingredient_name: 'Cà phê hạt Robusta',
      category: 'Cà phê',
      unit: 'kg',
      movement_type: 'in',
      quantity: 10,
      signed_delta: 10,
      unit_price_vnd: 220000,
      total_cost_vnd: 2200000,
      reference_code: 'PN-20261205-001',
      reference_id: 'pn-1',
      actor_id: 'u-1',
      actor_name: 'Chủ quán',
      reason: null,
      note: null,
      occurred_at: '2026-12-05T03:00:00.000Z',
    },
    {
      id: 'm-2',
      ingredient_id: 'ing-1',
      ingredient_name: 'Cà phê hạt Robusta',
      category: 'Cà phê',
      unit: 'kg',
      movement_type: 'out',
      quantity: 3,
      signed_delta: -3,
      unit_price_vnd: null,
      total_cost_vnd: null,
      reference_code: 'PX-20261206-001',
      reference_id: 'px-1',
      actor_id: 'u-2',
      actor_name: 'Nhân viên A',
      reason: 'Pha chế',
      note: null,
      occurred_at: '2026-12-06T03:00:00.000Z',
    },
    {
      id: 'm-3',
      ingredient_id: 'ing-1',
      ingredient_name: 'Cà phê hạt Robusta',
      category: 'Cà phê',
      unit: 'kg',
      movement_type: 'adjust_decrease',
      quantity: 1,
      signed_delta: -1,
      unit_price_vnd: null,
      total_cost_vnd: null,
      reference_code: 'KK-20261208-001',
      reference_id: 'kk-1',
      actor_id: 'u-1',
      actor_name: 'Chủ quán',
      reason: 'Hao hụt xay cà phê',
      note: null,
      occurred_at: '2026-12-08T05:00:00.000Z',
    },
  ];

  it('computes Opening + In - Out + Adj+ - Adj- = Closing and builds 5-sheet Excel', async () => {
    const report = computeInventoryReport({
      filter: { fromDate: '2026-12-01', toDate: '2026-12-31' },
      generatedAtIso: '2026-12-15T00:00:00.000Z',
      ingredients,
      stockInVouchers,
      stockOutVouchers,
      stocktakes,
      movements,
    });

    const coffee = report.stock_summary.find((r) => r.ingredient_id === 'ing-1')!;
    expect(coffee.opening_stock).toBe(5);
    expect(coffee.total_in).toBe(10);
    expect(coffee.total_out).toBe(3);
    expect(coffee.adjust_decrease).toBe(1);
    expect(coffee.closing_stock).toBe(11);
    expect(report.overview.out_of_stock_count).toBe(1);
    expect(report.overview.discrepancy_ingredient_count).toBe(2);

    const wb = await buildInventoryWorkbook(report);
    const buf = await wb.xlsx.writeBuffer();
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buf);

    expect(loaded.worksheets.map((w) => w.name)).toEqual([
      'TongQuanKho',
      'NhapKho',
      'XuatKho',
      'NhapXuatTon',
      'KiemKe',
    ]);
  });
});
