import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireOwner } from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { mapAttendanceRow } from '@/lib/supabase/operationsHelpers';
import { validateStocktakePhotoDataUrl } from '@/lib/validation/imageUpload';

const attendanceActionSchema = z.object({
  action: z.enum(['check_in', 'check_out']),
  photo_url: z.string().min(30, 'Vui lòng chụp ảnh trực tiếp tại quầy để chấm công.'),
  qr_token: z.string().trim().optional(),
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

    const imgCheck = validateStocktakePhotoDataUrl(body.photo_url);
    if (!imgCheck.ok) {
      return NextResponse.json({ error: imgCheck.error }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    // Always bind to verified auth.user.id — never trust client-provided userId (ATT-018)
    const rpcName =
      body.action === 'check_in' ? 'attendance_check_in' : 'attendance_check_out';
    const { data, error } = await supabase.rpc(rpcName, {
      p_employee_id: auth.user.id,
      p_qr_token: body.qr_token ?? null,
      p_photo_url: body.photo_url,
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

    // Prevent editing a shift if its monthly payroll is already confirmed/paid
    const { data: targetShift } = await supabase
      .from('attendance_records')
      .select('employee_id, work_date')
      .eq('id', body.record_id)
      .maybeSingle();

    if (targetShift?.employee_id && targetShift?.work_date) {
      const monthKey = String(targetShift.work_date).slice(0, 7);
      const { data: lockedPayroll } = await supabase
        .from('payroll_records')
        .select('status')
        .eq('employee_id', targetShift.employee_id)
        .eq('period_month', monthKey)
        .maybeSingle();

      if (lockedPayroll && (lockedPayroll.status === 'confirmed' || lockedPayroll.status === 'paid')) {
        return NextResponse.json(
          { error: 'Bảng lương tháng này đã chốt. Vui lòng mở lại bảng lương trước khi sửa giờ ca.' },
          { status: 409 }
        );
      }
    }

    const { data, error } = await supabase.rpc('resolve_attendance_issue', {
      p_actor_name: auth.user.full_name,
      p_record_id: body.record_id,
      p_check_in_at: body.check_in_at,
      p_check_out_at: body.check_out_at,
      p_note: body.note ?? null,
    });

    if (error) return jsonError(error, 'Không thể xác nhận giờ làm.', 400);
    return NextResponse.json({ record: data });
  } catch (err) {
    return jsonError(err, 'Không thể xác nhận giờ làm.', 400);
  }
}
