import { NextResponse } from 'next/server';
import { requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const MIN_MICAS = 1;
const MAX_MICAS = 100;

export async function GET() {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const supabase = getSupabaseAdmin();
    const [activeRes, busyRes] = await Promise.all([
      supabase
        .from('micas')
        .select('id, code')
        .eq('active', true)
        .order('id', { ascending: true }),
      supabase
        .from('sessions')
        .select('mica_id, mica_code')
        .eq('status', 'active'),
    ]);

    if (activeRes.error) {
      return jsonError(activeRes.error, 'Không thể tải cấu hình số lượng thẻ.', 500);
    }
    if (busyRes.error) {
      return jsonError(busyRes.error, 'Không thể kiểm tra thẻ đang sử dụng.', 500);
    }

    const activeRows = activeRes.data ?? [];
    const busyRows = busyRes.data ?? [];
    const maxBusyId = busyRows.reduce(
      (max, row) => Math.max(max, Number(row.mica_id) || 0),
      0
    );

    return NextResponse.json(
      {
        active_count: activeRows.length,
        min_count: MIN_MICAS,
        max_count: MAX_MICAS,
        in_use_max_id: maxBusyId,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải cấu hình số lượng thẻ.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = (await request.json().catch(() => null)) as { count?: unknown } | null;
    const rawCount = Number(body?.count);

    if (
      !Number.isInteger(rawCount) ||
      rawCount < MIN_MICAS ||
      rawCount > MAX_MICAS
    ) {
      return NextResponse.json(
        {
          error: `Số lượng thẻ phải là số nguyên từ ${MIN_MICAS} đến ${MAX_MICAS}.`,
          code: 'INVALID_MICA_COUNT',
        },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();

    // Prevent hiding any card that currently has an active customer session
    const { data: busyAbove, error: busyErr } = await supabase
      .from('sessions')
      .select('mica_id, mica_code')
      .eq('status', 'active')
      .gt('mica_id', rawCount)
      .order('mica_id', { ascending: true });

    if (busyErr) {
      return jsonError(busyErr, 'Không thể kiểm tra trạng thái thẻ đang sử dụng.', 500);
    }

    if (busyAbove && busyAbove.length > 0) {
      const codes = Array.from(
        new Set(
          busyAbove.map((r) => `Thẻ ${r.mica_code ?? String(r.mica_id).padStart(2, '0')}`)
        )
      ).join(', ');
      return NextResponse.json(
        {
          error: `${codes} đang có khách sử dụng. Vui lòng kết thúc lượt trước khi giảm xuống ${rawCount} thẻ.`,
          code: 'MICA_IN_USE',
        },
        { status: 409 }
      );
    }

    // 1. Upsert cards 1..count as active = true
    const upsertRows = Array.from({ length: rawCount }, (_, idx) => {
      const id = idx + 1;
      return {
        id,
        code: String(id).padStart(2, '0'),
        active: true,
      };
    });

    const { error: upsertErr } = await supabase
      .from('micas')
      .upsert(upsertRows, { onConflict: 'id' });

    if (upsertErr) {
      return jsonError(upsertErr, 'Không thể cập nhật danh sách thẻ.', 500);
    }

    // 2. Soft-deactivate any existing cards above rawCount (never hard-delete to preserve history)
    const { error: deactivateErr } = await supabase
      .from('micas')
      .update({ active: false })
      .gt('id', rawCount);

    if (deactivateErr) {
      return jsonError(deactivateErr, 'Không thể ẩn các thẻ dư thừa.', 500);
    }

    return NextResponse.json(
      {
        active_count: rawCount,
        min_count: MIN_MICAS,
        max_count: MAX_MICAS,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật số lượng thẻ.', 500);
  }
}
