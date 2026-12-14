import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { Receipt, Refund, Transaction } from '@/types/database';

/**
 * Fetches exact [fromIso, toExclusiveIso) transactions (by paid_at) & refunds (by refunded_at)
 * from Supabase PostgreSQL so Dashboard Reports & all 4 Excel templates reconcile 100%.
 * Strictly Owner-only (Staff cannot access financial revenue reports).
 */
export async function GET(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const fromIso = searchParams.get('fromIso');
    const toExclusiveIso = searchParams.get('toExclusiveIso');

    if (!fromIso || !toExclusiveIso) {
      return NextResponse.json(
        { error: 'Thiếu khoảng thời gian báo cáo (fromIso, toExclusiveIso).' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();

    const [{ data: rawTxs, error: txErr }, { data: rawRefunds, error: rfErr }] =
      await Promise.all([
        supabase
          .from('transactions')
          .select('*')
          .eq('status', 'completed')
          .gte('paid_at', fromIso)
          .lt('paid_at', toExclusiveIso)
          .order('paid_at', { ascending: false }),
        supabase
          .from('refunds')
          .select('*')
          .gte('refunded_at', fromIso)
          .lt('refunded_at', toExclusiveIso)
          .order('refunded_at', { ascending: false }),
      ]);

    if (txErr) return jsonError(txErr, 'Không thể truy vấn giao dịch báo cáo.', 500);
    if (rfErr) return jsonError(rfErr, 'Không thể truy vấn hoàn tiền báo cáo.', 500);

    const periodTxs = (rawTxs ?? []) as Transaction[];
    const periodRefunds = (rawRefunds ?? []) as Refund[];

    // Load receipts & all refunds linked to period transactions (for per-tx refunded_vnd display)
    const txIds = periodTxs.map((t) => t.id);
    const refundTxIds = Array.from(new Set(periodRefunds.map((r) => r.transaction_id)));
    const refundSessionIds = Array.from(
      new Set(periodRefunds.map((r) => r.session_id).filter(Boolean) as string[])
    );

    const [receiptsRes, txRefundsRes, origTxsRes, origSessionsRes] = await Promise.all([
      txIds.length > 0
        ? supabase.from('receipts').select('*').in('transaction_id', txIds)
        : Promise.resolve({ data: [], error: null }),
      txIds.length > 0
        ? supabase
            .from('refunds')
            .select('transaction_id, amount_vnd')
            .in('transaction_id', txIds)
        : Promise.resolve({ data: [], error: null }),
      refundTxIds.length > 0
        ? supabase
            .from('transactions')
            .select('id, tx_code, session_code, mica_code')
            .in('id', refundTxIds)
        : Promise.resolve({ data: [], error: null }),
      refundSessionIds.length > 0
        ? supabase
            .from('sessions')
            .select('id, session_code, mica_code, cancel_reason')
            .in('id', refundSessionIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (receiptsRes.error) return jsonError(receiptsRes.error, 'Lỗi tải phiếu.', 500);
    if (txRefundsRes.error) return jsonError(txRefundsRes.error, 'Lỗi tải hoàn tiền.', 500);
    if (origTxsRes.error) return jsonError(origTxsRes.error, 'Lỗi tải GD gốc.', 500);
    if (origSessionsRes.error) return jsonError(origSessionsRes.error, 'Không thể tải dữ liệu gốc.', 500);

    const receiptMap = new Map<string, Receipt>();
    for (const rc of (receiptsRes.data ?? []) as Receipt[]) {
      receiptMap.set(rc.transaction_id, rc);
    }

    const txRefundMap = new Map<string, number>();
    for (const rf of txRefundsRes.data ?? []) {
      txRefundMap.set(
        rf.transaction_id,
        (txRefundMap.get(rf.transaction_id) ?? 0) + (Number(rf.amount_vnd) || 0)
      );
    }

    const origTxMap = new Map<
      string,
      { id: string; tx_code: string; session_code: string | null; mica_code: string | null }
    >();
    for (const t of origTxsRes.data ?? []) {
      origTxMap.set(t.id, t);
    }

    const origSessionMap = new Map<
      string,
      { id: string; session_code: string; mica_code: string; cancel_reason: string | null }
    >();
    for (const s of origSessionsRes.data ?? []) {
      origSessionMap.set(s.id, s);
    }

    const transactions = periodTxs.map((tx) => ({
      ...tx,
      receipt: receiptMap.get(tx.id) ?? null,
      refunded_vnd: txRefundMap.get(tx.id) ?? 0,
    }));

    const refunds = periodRefunds.map((rf) => {
      const origTx = origTxMap.get(rf.transaction_id);
      const origSess = rf.session_id ? origSessionMap.get(rf.session_id) : undefined;
      return {
        ...rf,
        tx_code: origTx?.tx_code ?? '-',
        session_code: origSess?.session_code ?? origTx?.session_code ?? '-',
        mica_code: origSess?.mica_code ?? origTx?.mica_code ?? '-',
        cancel_reason: origSess?.cancel_reason ?? null,
      };
    });

    const { data: serverTimeData } = await supabase.rpc('get_server_time');
    const serverTime =
      typeof serverTimeData === 'string' ? serverTimeData : new Date().toISOString();

    return NextResponse.json(
      { transactions, refunds, serverTime },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải dữ liệu báo cáo.', 500);
  }
}
