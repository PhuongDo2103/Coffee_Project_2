import { NextResponse } from 'next/server';
import { requireStaffAuthResponse } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { Session } from '@/types/database';

export async function GET(request: Request) {
  const authError = await requireStaffAuthResponse();
  if (authError) return authError;

  try {
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') ?? 'all';
    const fromIso = searchParams.get('fromIso');
    const toIso = searchParams.get('toIso');
    const search = (searchParams.get('search') ?? '').trim().toLowerCase();

    const supabase = getSupabaseAdmin();
    await supabase.rpc('run_auto_maintenance_tick');

    let query = supabase
      .from('sessions')
      .select('*')
      .order('started_at', { ascending: false })
      .limit(500);

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }
    if (fromIso) {
      query = query.gte('started_at', fromIso);
    }
    if (toIso) {
      query = query.lte('started_at', toIso);
    }

    const { data: rawSessions, error: sessionsErr } = await query;
    if (sessionsErr) return jsonError(sessionsErr, 'Không thể tải danh sách phiên.', 500);

    let sessions = (rawSessions ?? []) as Session[];
    if (search) {
      sessions = sessions.filter((s) =>
        `${s.session_code} mica ${s.mica_code} ${s.mica_code} ${s.customer_name ?? ''} ${s.cancel_reason ?? ''}`
          .toLowerCase()
          .includes(search)
      );
    }

    if (sessions.length === 0) {
      return NextResponse.json(
        { sessions: [] },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const sessionIds = sessions.map((s) => s.id);
    const [{ data: txs, error: txErr }, { data: rfs, error: rfErr }] = await Promise.all([
      supabase
        .from('transactions')
        .select('session_id, amount_vnd')
        .in('session_id', sessionIds),
      supabase
        .from('refunds')
        .select('session_id, amount_vnd')
        .in('session_id', sessionIds),
    ]);

    if (txErr) return jsonError(txErr, 'Không thể tải giao dịch của phiên.', 500);
    if (rfErr) return jsonError(rfErr, 'Không thể tải hoàn tiền của phiên.', 500);

    const paidMap = new Map<string, { total: number; count: number }>();
    for (const tx of txs ?? []) {
      if (!tx.session_id) continue;
      const prev = paidMap.get(tx.session_id) ?? { total: 0, count: 0 };
      prev.total += Number(tx.amount_vnd) || 0;
      prev.count += 1;
      paidMap.set(tx.session_id, prev);
    }

    const refundMap = new Map<string, number>();
    for (const rf of rfs ?? []) {
      if (!rf.session_id) continue;
      refundMap.set(
        rf.session_id,
        (refundMap.get(rf.session_id) ?? 0) + (Number(rf.amount_vnd) || 0)
      );
    }

    const enriched = sessions.map((s) => {
      const paid = paidMap.get(s.id) ?? { total: 0, count: 0 };
      return {
        ...s,
        total_paid_vnd: paid.total,
        tx_count: paid.count,
        total_refunded_vnd: refundMap.get(s.id) ?? 0,
      };
    });

    return NextResponse.json(
      { sessions: enriched },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách phiên.', 500);
  }
}
