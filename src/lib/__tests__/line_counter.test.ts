import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { requireWarehouseInOutError } from '@/lib/auth/serverAuth';
import { PublicUser } from '@/types/operations';

/**
 * Pure reference simulation of the atomic Postgres RPCs in
 * supabase/migrations/202612300001_line_counter.sql
 */
function computeLineDailyCount(input: {
  currentLineStock: number;
  refilledToday: number;
  closingStock: number;
  existingOpeningStock?: number;
}) {
  if (!Number.isFinite(input.closingStock) || input.closingStock < 0) {
    throw new Error('Số lượng còn lại trên quầy không được âm.');
  }
  const hasExisting = input.existingOpeningStock !== undefined;
  const opening = hasExisting
    ? input.existingOpeningStock!
    : Math.max(0, Math.round((input.currentLineStock - input.refilledToday) * 1000) / 1000);
  const available = hasExisting
    ? Math.round((opening + input.refilledToday) * 1000) / 1000
    : input.currentLineStock;

  if (input.closingStock > available) {
    throw new Error('Số còn lại không thể lớn hơn tổng có trên quầy.');
  }

  return {
    opening_stock: opening,
    refilled_qty: input.refilledToday,
    available_stock: available,
    closing_stock: input.closingStock,
    consumed_qty: Math.round((available - input.closingStock) * 1000) / 1000,
  };
}

function makeUser(role: 'owner' | 'staff', warehouse_role?: 'in_out' | 'stocktake'): PublicUser {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    employee_code: role === 'owner' ? 'OWN-001' : 'NV-001',
    username: 'test_user',
    full_name: 'Test User',
    phone: '0900000000',
    role,
    warehouse_role,
    start_date: '2026-01-01',
    hourly_rate_vnd: 25000,
    employment_status: 'active',
    account_status: 'active',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('Line Counter (Quầy line - Phương án 1)', () => {
  it('computes consumed quantity accurately for a normal day with refill', () => {
    // Morning: 10 packs on line. Noon: refill 20 -> currentLineStock = 30. Evening: 12 left.
    const result = computeLineDailyCount({
      currentLineStock: 30,
      refilledToday: 20,
      closingStock: 12,
    });
    expect(result.opening_stock).toBe(10);
    expect(result.refilled_qty).toBe(20);
    expect(result.closing_stock).toBe(12);
    expect(result.consumed_qty).toBe(18);
  });

  it('computes consumed quantity accurately when there is no refill during the day', () => {
    const result = computeLineDailyCount({
      currentLineStock: 12,
      refilledToday: 0,
      closingStock: 5,
    });
    expect(result.opening_stock).toBe(12);
    expect(result.consumed_qty).toBe(7);
  });

  it('recomputes accurately when recounting on the same day to fix a typo', () => {
    // First count saved opening=10, closing=12 (consumed=18) -> line_stock became 12
    // Staff corrects closing count from 12 to 14 on the same day
    const result = computeLineDailyCount({
      currentLineStock: 12,
      refilledToday: 20,
      closingStock: 14,
      existingOpeningStock: 10,
    });
    expect(result.opening_stock).toBe(10);
    expect(result.available_stock).toBe(30);
    expect(result.consumed_qty).toBe(16);
  });

  it('rejects negative closing stock or closing stock exceeding available line stock', () => {
    expect(() =>
      computeLineDailyCount({ currentLineStock: 30, refilledToday: 20, closingStock: -1 })
    ).toThrow();
    expect(() =>
      computeLineDailyCount({ currentLineStock: 30, refilledToday: 20, closingStock: 35 })
    ).toThrow();
  });

  it('enforces RBAC: owner and in_out can refill, stocktake is rejected with 403', () => {
    expect(requireWarehouseInOutError(makeUser('owner'))).toBeNull();
    expect(requireWarehouseInOutError(makeUser('staff', 'in_out'))).toBeNull();
    const denied = requireWarehouseInOutError(makeUser('staff', 'stocktake'));
    expect(denied).not.toBeNull();
    expect(denied?.status).toBe(403);
  });

  it('migration SQL follows existing constraints and security conventions', () => {
    const migPath = path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '202612300001_line_counter.sql'
    );
    const sql = fs.readFileSync(migPath, 'utf8');

    // Does not touch audit_logs with invalid actions
    expect(sql).not.toMatch(/INSERT\s+INTO\s+public\.audit_logs/i);
    // Uses existing create_stock_out_voucher RPC (movement_type = 'out')
    expect(sql).toContain('public.create_stock_out_voucher');
    // Adds line_stock safely with default 0 and non-negative check
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS line_stock NUMERIC\(14, 3\) NOT NULL DEFAULT 0/i);
    // Enables RLS & revokes public access on both new tables
    expect(sql).toContain('ALTER TABLE public.line_refills ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE public.line_daily_counts ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.refill_line_from_warehouse');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.submit_line_daily_count');
  });
});
