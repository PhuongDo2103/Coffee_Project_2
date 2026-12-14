import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { mapAttendanceRow } from '@/lib/supabase/operationsHelpers';

const attendanceActionSchema = z.object({
  action: z.enum(['check_in', 'check_out']),
  qr_token: z.string().trim().min(1, 'Vui lòng quét hoặc nhập mã QR tại quán.'),
});

const resolveAttendanceSchema = z.object({
  record_id: z.string().uuid(),
  check_in_at: z.string().min(1, 'Thiếu giờ vào ca.'),
  check_out_at: z.string().min(1, 'Thiếu giờ ra ca.'),
  note: z.string().max(500).optional(),
});

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const periodMonth = searchParams.get('periodMonth');
    const requestedEmpId = searchParams.get('employeeId');

    const supabase = getSupabaseAdmin();
    let query = supabase
      .from('attendance_records')
      .select('*')
      .order('work_date', { ascending: false })
      .order('check_in_at', { ascending: false })
      .limit(500);

    // Enforce server-side privacy: Staff can ONLY view their own attendance (AUTH-030)
    if (auth.user.role !== 'owner') {
      query = query.eq('employee_id', auth.user.id);
    } else if (requestedEmpId && requestedEmpId !== 'all') {
      query = query.eq('employee_id', requestedEmpId);
    }

    if (periodMonth && /^\d{4}-\d{2}$/.test(periodMonth)) {
      const [y, m] = periodMonth.split('-').map(Number);
      const nextY = m === 12 ? y + 1 : y;
      const nextM = m === 12 ? 1 : m + 1;
      const startDate = `${periodMonth}-01`;
      const endDateExclusive = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
      query = query.gte('work_date', startDate).lt('work_date', endDateExclusive);
    }

    const { data, error } = await query;
    if (error) return jsonError(error, 'Không thể tải lịch sử chấm công.', 500);

    const records = (data ?? []).map((r) =>
      mapAttendanceRow(r as Record<string, unknown>)
    );

    // Also return live working shift for the authenticated user
    const { data: workingRow } = await supabase
      .from('attendance_records')
      .select('*')
      .eq('employee_id', auth.user.id)
      .eq('status', 'working')
      .maybeSingle();

    return NextResponse.json(
      {
        records,
        activeShift: workingRow
          ? mapAttendanceRow(workingRow as Record<string, unknown>)
          : null,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải lịch sử chấm công.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body = attendanceActionSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    // Always bind to verified auth.user.id — never trust client-provided userId (ATT-018)
    const rpcName =
      body.action === 'check_in' ? 'attendance_check_in' : 'attendance_check_out';
    const { data, error } = await supabase.rpc(rpcName, {
      p_employee_id: auth.user.id,
      p_qr_token: body.qr_token,
    });

    if (error) {
      return jsonError(
        error,
        body.action === 'check_in'
          ? 'Không thể chấm công vào ca.'
          : 'Không thể chấm công ra ca.',
        400
      );
    }

    return NextResponse.json({ record: data });
  } catch (err) {
    return jsonError(err, 'Không thể thực hiện chấm công.', 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = resolveAttendanceSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('resolve_attendance_issue', {
      p_actor_name: auth.user.full_name,
      p_record_id: body.record_id,
      p_check_in_at: body.check_in_at,
      p_check_out_at: body.check_out_at,
      p_note: body.note ?? null,
    });

    if (error) return jsonError(error, 'Không thể đối soát ca chấm công.', 400);
    return NextResponse.json({ record: data });
  } catch (err) {
    return jsonError(err, 'Không thể đối soát ca chấm công.', 400);
  }
}
