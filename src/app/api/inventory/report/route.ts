import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import {
  computeInventoryReport,
  mapIngredientRow,
} from '@/lib/supabase/operationsHelpers';
import {
  InventoryReportFilter,
  StockInItem,
  StockInVoucher,
  StockMovement,
  StockOutItem,
  StockOutVoucher,
  StocktakeItem,
  StocktakeStatus,
  StocktakeVoucher,
} from '@/types/operations';
import { getHCMDateKey } from '@/lib/time';

export async function GET(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const todayKey = getHCMDateKey(new Date());
    const fromDate = searchParams.get('fromDate') || `${todayKey.slice(0, 7)}-01`;
    const toDate = searchParams.get('toDate') || todayKey;
    const ingredientId = searchParams.get('ingredientId') || undefined;
    const category = searchParams.get('category') || undefined;
    const staffId = searchParams.get('staffId') || undefined;
    const stocktakeStatus = (searchParams.get('stocktakeStatus') || 'all') as
      | 'all'
      | StocktakeStatus;

    const filter: InventoryReportFilter = {
      fromDate,
      toDate,
      ingredientId,
      category,
      staffId,
      stocktakeStatus,
    };

    const supabase = getSupabaseAdmin();
    const [ingRes, inVRes, inIRes, outVRes, outIRes, stVRes, stIRes, mvRes, timeRes] =
      await Promise.all([
        supabase.from('ingredients').select('*'),
        supabase.from('stock_in_vouchers').select('*').order('occurred_at', { ascending: false }),
        supabase.from('stock_in_items').select('*').order('sort_order', { ascending: true }),
        supabase.from('stock_out_vouchers').select('*').order('occurred_at', { ascending: false }),
        supabase.from('stock_out_items').select('*').order('sort_order', { ascending: true }),
        supabase.from('stocktake_vouchers').select('*').order('occurred_at', { ascending: false }),
        supabase.from('stocktake_items').select('*').order('sort_order', { ascending: true }),
        supabase.from('stock_movements').select('*').order('occurred_at', { ascending: true }),
        supabase.rpc('get_server_time'),
      ]);

    const firstErr =
      ingRes.error ||
      inVRes.error ||
      inIRes.error ||
      outVRes.error ||
      outIRes.error ||
      stVRes.error ||
      stIRes.error ||
      mvRes.error;
    if (firstErr) {
      return jsonError(firstErr, 'Không thể tổng hợp báo cáo kho.', 500);
    }

    const inByV = new Map<string, StockInItem[]>();
    for (const r of inIRes.data ?? []) {
      const list = inByV.get(r.voucher_id) ?? [];
      list.push({
        ingredient_id: r.ingredient_id,
        ingredient_name: r.ingredient_name,
        category: r.category,
        unit: r.unit,
        quantity: Number(r.quantity),
        unit_price_vnd: Number(r.unit_price_vnd),
        line_total_vnd: Number(r.line_total_vnd),
      });
      inByV.set(r.voucher_id, list);
    }
    const stockInVouchers: StockInVoucher[] = (inVRes.data ?? []).map((v) => ({
      id: v.id,
      voucher_code: v.voucher_code,
      occurred_at: v.occurred_at,
      items: inByV.get(v.id) ?? [],
      total_cost_vnd: Number(v.total_cost_vnd),
      created_by_id: v.created_by_id,
      created_by_name: v.created_by_name,
      note: v.note ?? null,
      status: v.status === 'cancelled' ? 'cancelled' : 'confirmed',
      cancelled_at: v.cancelled_at ?? null,
      cancelled_by_id: v.cancelled_by_id ?? null,
      cancelled_by_name: v.cancelled_by_name ?? null,
      cancel_reason: v.cancel_reason ?? null,
    }));

    const outByV = new Map<string, StockOutItem[]>();
    for (const r of outIRes.data ?? []) {
      const list = outByV.get(r.voucher_id) ?? [];
      list.push({
        ingredient_id: r.ingredient_id,
        ingredient_name: r.ingredient_name,
        category: r.category,
        unit: r.unit,
        quantity: Number(r.quantity),
      });
      outByV.set(r.voucher_id, list);
    }
    const stockOutVouchers: StockOutVoucher[] = (outVRes.data ?? []).map((v) => ({
      id: v.id,
      voucher_code: v.voucher_code,
      occurred_at: v.occurred_at,
      items: outByV.get(v.id) ?? [],
      reason: v.reason,
      created_by_id: v.created_by_id,
      created_by_name: v.created_by_name,
      note: v.note ?? null,
      status: 'confirmed',
    }));

    const stByV = new Map<string, StocktakeItem[]>();
    for (const r of stIRes.data ?? []) {
      const list = stByV.get(r.voucher_id) ?? [];
      list.push({
        ingredient_id: r.ingredient_id,
        ingredient_name: r.ingredient_name,
        category: r.category,
        unit: r.unit,
        system_stock_at_count: Number(r.system_stock_at_count),
        actual_stock: Number(r.actual_stock),
        difference: Number(r.difference),
        reason: r.reason ?? '',
        applied_delta:
          r.applied_delta === null || r.applied_delta === undefined
            ? null
            : Number(r.applied_delta),
      });
      stByV.set(r.voucher_id, list);
    }
    const stocktakes: StocktakeVoucher[] = (stVRes.data ?? []).map((v) => ({
      id: v.id,
      stocktake_code: v.stocktake_code,
      occurred_at: v.occurred_at,
      items: stByV.get(v.id) ?? [],
      note: v.note ?? null,
      evidence_photo_url: v.evidence_photo_url ?? null,
      created_by_id: v.created_by_id,
      created_by_name: v.created_by_name,
      submitted_at: v.submitted_at ?? null,
      reviewed_by_id: v.reviewed_by_id ?? null,
      reviewed_by_name: v.reviewed_by_name ?? null,
      reviewed_at: v.reviewed_at ?? null,
      review_note: v.review_note ?? null,
      status: v.status,
    }));

    const movements: StockMovement[] = (mvRes.data ?? []).map((m) => ({
      id: m.id,
      ingredient_id: m.ingredient_id,
      ingredient_name: m.ingredient_name,
      category: m.category,
      unit: m.unit,
      movement_type: m.movement_type,
      quantity: Number(m.quantity),
      signed_delta: Number(m.signed_delta),
      unit_price_vnd:
        m.unit_price_vnd === null || m.unit_price_vnd === undefined
          ? null
          : Number(m.unit_price_vnd),
      total_cost_vnd:
        m.total_cost_vnd === null || m.total_cost_vnd === undefined
          ? null
          : Number(m.total_cost_vnd),
      reference_code: m.reference_code,
      reference_id: m.reference_id,
      actor_id: m.actor_id,
      actor_name: m.actor_name,
      reason: m.reason ?? null,
      note: m.note ?? null,
      occurred_at: m.occurred_at,
    }));

    const generatedAtIso =
      typeof timeRes.data === 'string' ? timeRes.data : new Date().toISOString();

    const report = computeInventoryReport({
      filter,
      generatedAtIso,
      ingredients: (ingRes.data ?? []).map((r) =>
        mapIngredientRow(r as Record<string, unknown>)
      ),
      stockInVouchers,
      stockOutVouchers,
      stocktakes,
      movements,
    });

    return NextResponse.json(
      { report },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tổng hợp báo cáo kho.', 500);
  }
}
