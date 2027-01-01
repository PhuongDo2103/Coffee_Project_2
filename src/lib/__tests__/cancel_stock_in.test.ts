import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { computeInventoryReport } from '@/lib/supabase/operationsHelpers';
import { Ingredient, StockInVoucher, StockMovement } from '@/types/operations';

describe('Cancel Stock-In Voucher (Cách 1 - Chủ quán hủy phiếu nhập)', () => {
  it('excludes cancelled stock-in vouchers from report cost/count while keeping stock summary balanced', () => {
    const ing: Ingredient = {
      id: 'ing-1',
      code: 'NL-001',
      name: 'Trà túi lọc Phúc Long',
      category: 'Trà',
      unit: 'gói',
      current_stock: 50,
      min_stock: 10,
      status: 'active',
      last_unit_cost_vnd: 2500,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2027-01-01T08:00:00Z',
    };

    const vouchers: StockInVoucher[] = [
      {
        id: 'si-confirmed',
        voucher_code: 'PN-20270101-001',
        occurred_at: '2027-01-01T02:00:00Z',
        items: [
          {
            ingredient_id: 'ing-1',
            ingredient_name: 'Trà túi lọc Phúc Long',
            category: 'Trà',
            unit: 'gói',
            quantity: 50,
            unit_price_vnd: 2500,
            line_total_vnd: 125000,
          },
        ],
        total_cost_vnd: 125000,
        created_by_id: 'u-staff',
        created_by_name: 'NV Nhập Xuất',
        note: null,
        status: 'confirmed',
      },
      {
        id: 'si-cancelled',
        voucher_code: 'PN-20270101-002',
        occurred_at: '2027-01-01T03:00:00Z',
        items: [
          {
            ingredient_id: 'ing-1',
            ingredient_name: 'Trà túi lọc Phúc Long',
            category: 'Trà',
            unit: 'gói',
            quantity: 200,
            unit_price_vnd: 2500,
            line_total_vnd: 500000,
          },
        ],
        total_cost_vnd: 500000,
        created_by_id: 'u-staff',
        created_by_name: 'NV Nhập Xuất',
        note: null,
        status: 'cancelled',
        cancelled_at: '2027-01-01T04:00:00Z',
        cancelled_by_id: 'u-owner',
        cancelled_by_name: 'Chủ quán',
        cancel_reason: 'Nhập dư số lượng',
      },
    ];

    const movements: StockMovement[] = [
      {
        id: 'mv-1',
        ingredient_id: 'ing-1',
        ingredient_name: 'Trà túi lọc Phúc Long',
        category: 'Trà',
        unit: 'gói',
        movement_type: 'in',
        quantity: 50,
        signed_delta: 50,
        unit_price_vnd: 2500,
        total_cost_vnd: 125000,
        reference_code: 'PN-20270101-001',
        reference_id: 'si-confirmed',
        actor_id: 'u-staff',
        actor_name: 'NV Nhập Xuất',
        reason: 'Nhập kho',
        note: null,
        occurred_at: '2027-01-01T02:00:00Z',
      },
      {
        id: 'mv-2',
        ingredient_id: 'ing-1',
        ingredient_name: 'Trà túi lọc Phúc Long',
        category: 'Trà',
        unit: 'gói',
        movement_type: 'in',
        quantity: 200,
        signed_delta: 200,
        unit_price_vnd: 2500,
        total_cost_vnd: 500000,
        reference_code: 'PN-20270101-002',
        reference_id: 'si-cancelled',
        actor_id: 'u-staff',
        actor_name: 'NV Nhập Xuất',
        reason: 'Nhập kho',
        note: null,
        occurred_at: '2027-01-01T03:00:00Z',
      },
      {
        id: 'mv-3',
        ingredient_id: 'ing-1',
        ingredient_name: 'Trà túi lọc Phúc Long',
        category: 'Trà',
        unit: 'gói',
        movement_type: 'adjust_decrease',
        quantity: 200,
        signed_delta: -200,
        unit_price_vnd: 2500,
        total_cost_vnd: -500000,
        reference_code: 'HUY-PN-20270101-002',
        reference_id: 'si-cancelled',
        actor_id: 'u-owner',
        actor_name: 'Chủ quán',
        reason: 'Hủy phiếu nhập kho',
        note: 'Nhập dư số lượng',
        occurred_at: '2027-01-01T04:00:00Z',
      },
    ];

    const report = computeInventoryReport({
      ingredients: [ing],
      stockInVouchers: vouchers,
      stockOutVouchers: [],
      stocktakes: [],
      movements,
      filter: { fromDate: '2027-01-01', toDate: '2027-01-01' },
      generatedAtIso: '2027-01-01T05:00:00Z',
    });

    // Only confirmed voucher counts toward cost and voucher count
    expect(report.overview.stock_in_voucher_count).toBe(1);
    expect(report.overview.total_stock_in_cost_vnd).toBe(125000);
    expect(report.stock_in_vouchers).toHaveLength(1);
    expect(report.stock_in_vouchers[0].voucher_code).toBe('PN-20270101-001');

    // Ledger balances: 0 + (50 + 200) - 0 + 0 - 200 = 50
    const summary = report.stock_summary[0];
    expect(summary.total_in).toBe(250);
    expect(summary.adjust_decrease).toBe(200);
    expect(summary.closing_stock).toBe(50);
  });

  it('SQL migration and profit API follow all safety constraints', () => {
    const migPath = path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '202701010001_cancel_stock_in_voucher.sql'
    );
    const sql = fs.readFileSync(migPath, 'utf8');

    expect(sql).toContain("CHECK (status IN ('confirmed', 'cancelled'))");
    expect(sql).toContain("v_actor.role <> 'owner'");
    expect(sql).toContain("v_voucher.status = 'cancelled'");
    expect(sql).toContain('LEAST(v_ing.current_stock, v_rec.quantity)');
    expect(sql).toContain('GREATEST(0, round(current_stock - v_deduct, 3))');
    expect(sql).toContain("'adjust_decrease'");
    expect(sql).not.toMatch(/INSERT\s+INTO\s+public\.audit_logs/i);
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.cancel_stock_in_voucher');

    const profitApiPath = path.join(
      process.cwd(),
      'src',
      'app',
      'api',
      'reports',
      'profit',
      'route.ts'
    );
    const profitSrc = fs.readFileSync(profitApiPath, 'utf8');
    expect(profitSrc).toMatch(/from\('stock_in_vouchers'\)[\s\S]*?\.eq\('status',\s*'confirmed'\)/);
  });
});
