import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { getHCMDateKey } from '@/lib/time';
import {
  LineCounterData,
  LineCurrentItem,
  LineDailyCountRecord,
  LineRefillRecord,
} from '@/types/operations';

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const url = new URL(request.url);
    const today = getHCMDateKey(new Date());
    const fromParam = url.searchParams.get('from') ?? `${today.slice(0, 7)}-01`;
    const toParam = url.searchParams.get('to') ?? today;

    if (!dateRegex.test(fromParam) || !dateRegex.test(toParam) || fromParam > toParam) {
      return NextResponse.json(
        { error: 'Khoảng ngày không hợp lệ.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();

    const [ingRes, refillsRes, countsRes] = await Promise.all([
      supabase
        .from('ingredients')
        .select('id, code, name, category, unit, current_stock, line_stock, is_line_item, status')
        .eq('status', 'active')
        .eq('is_line_item', true)
        .order('name', { ascending: true }),
      supabase
        .from('line_refills')
        .select('*')
        .gte('refill_date', fromParam)
        .lte('refill_date', toParam)
        .order('occurred_at', { ascending: false })
        .limit(500),
      supabase
        .from('line_daily_counts')
        .select('*')
        .gte('count_date', fromParam)
        .lte('count_date', toParam)
        .order('count_date', { ascending: false })
        .order('ingredient_name', { ascending: true })
        .limit(1000),
    ]);

    if (ingRes.error) {
      return jsonError(
        ingRes.error,
        'Chưa cập nhật cấu trúc dữ liệu Quầy line trên Supabase. Vui lòng chạy file SQL nâng cấp 202612300001.',
        500
      );
    }
    if (refillsRes.error) {
      return jsonError(
        refillsRes.error,
        'Không thể tải lịch sử châm quầy line.',
        500
      );
    }
    if (countsRes.error) {
      return jsonError(
        countsRes.error,
        'Không thể tải lịch sử chốt cuối ngày quầy line.',
        500
      );
    }

    const refills: LineRefillRecord[] = (refillsRes.data ?? []).map((r) => ({
      id: r.id,
      refill_date: r.refill_date,
      ingredient_id: r.ingredient_id,
      ingredient_name: r.ingredient_name,
      category: r.category,
      unit: r.unit,
      quantity: Number(r.quantity),
      stock_out_voucher_id: r.stock_out_voucher_id ?? null,
      stock_out_code: r.stock_out_code ?? null,
      actor_id: r.actor_id,
      actor_name: r.actor_name,
      note: r.note ?? null,
      occurred_at: r.occurred_at,
    }));

    const dailyCounts: LineDailyCountRecord[] = (countsRes.data ?? []).map((c) => ({
      id: c.id,
      count_date: c.count_date,
      ingredient_id: c.ingredient_id,
      ingredient_name: c.ingredient_name,
      category: c.category,
      unit: c.unit,
      opening_stock: Number(c.opening_stock),
      refilled_qty: Number(c.refilled_qty),
      closing_stock: Number(c.closing_stock),
      consumed_qty: Number(c.consumed_qty),
      counted_by_id: c.counted_by_id,
      counted_by_name: c.counted_by_name,
      note: c.note ?? null,
      counted_at: c.counted_at,
      updated_at: c.updated_at,
    }));

    const refilledTodayByIng = new Map<string, number>();
    for (const r of refills) {
      if (r.refill_date === today) {
        refilledTodayByIng.set(
          r.ingredient_id,
          Math.round(((refilledTodayByIng.get(r.ingredient_id) ?? 0) + r.quantity) * 1000) / 1000
        );
      }
    }

    const countTodayByIng = new Map<string, LineDailyCountRecord>();
    for (const c of dailyCounts) {
      if (c.count_date === today) {
        countTodayByIng.set(c.ingredient_id, c);
      }
    }

    const items: LineCurrentItem[] = (ingRes.data ?? []).map((ing) => {
      const lineStock = Number(ing.line_stock ?? 0);
      const refilledToday = refilledTodayByIng.get(ing.id) ?? 0;
      const todayCount = countTodayByIng.get(ing.id);
      const openingToday = todayCount
        ? todayCount.opening_stock
        : Math.max(0, Math.round((lineStock - refilledToday) * 1000) / 1000);

      return {
        ingredient_id: ing.id,
        code: ing.code,
        name: ing.name,
        category: ing.category,
        unit: ing.unit,
        warehouse_stock: Number(ing.current_stock ?? 0),
        line_stock: lineStock,
        opening_today: openingToday,
        refilled_today: refilledToday,
        consumed_today: todayCount ? todayCount.consumed_qty : null,
        counted_today: Boolean(todayCount),
        last_closing_today: todayCount ? todayCount.closing_stock : null,
      };
    });

    const payload: LineCounterData = {
      today,
      from: fromParam,
      to: toParam,
      items,
      refills,
      daily_counts: dailyCounts,
    };

    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return jsonError(err, 'Không thể tải dữ liệu Quầy line.', 500);
  }
}
