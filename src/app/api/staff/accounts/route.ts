import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  fetchVerifiedSessionUser,
  readVerifiedCookiePayload,
  requireOwner,
  unauthorizedResponse,
} from '@/lib/auth/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';
import { mapPublicUserRow } from '@/lib/supabase/operationsHelpers';

const createAccountSchema = z.object({
  username: z.string().trim().min(3, 'Tên đăng nhập phải có ít nhất 3 ký tự.'),
  password: z.string().min(6, 'Mật khẩu phải có ít nhất 6 ký tự.'),
  full_name: z.string().trim().min(2, 'Vui lòng nhập họ tên nhân viên.'),
  phone: z.string().trim().max(30).default(''),
  role: z.enum(['owner', 'staff']).default('staff'),
  warehouse_role: z.enum(['in_out', 'stocktake']).default('in_out'),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày bắt đầu không hợp lệ.'),
  hourly_rate_vnd: z.number().int().min(0, 'Mức lương theo giờ không hợp lệ.'),
});

const patchAccountSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    id: z.string().uuid(),
    full_name: z.string().trim().min(2).optional(),
    phone: z.string().trim().max(30).optional(),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    hourly_rate_vnd: z.number().int().min(0).optional(),
    employment_status: z.enum(['active', 'inactive']).optional(),
    warehouse_role: z.enum(['in_out', 'stocktake']).optional(),
    new_password: z.string().optional(),
  }),
  z.object({
    action: z.literal('toggle_lock'),
    id: z.string().uuid(),
    lock: z.boolean(),
  }),
]);

export async function GET() {
  const parsed = await readVerifiedCookiePayload();
  if (!parsed) return unauthorizedResponse();

  try {
    // Staff: single DB lookup verifying session & returning strictly own profile (AUTH-025 / AUTH-030)
    if (parsed.role !== 'owner') {
      const user = await fetchVerifiedSessionUser(parsed);
      if (!user) return unauthorizedResponse();
      return NextResponse.json(
        { accounts: [user] },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Owner: single DB query verifies live account_status + session_version + role AND returns all profiles (DEF-002)
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('employee_accounts')
      .select('*')
      .order('employee_code', { ascending: true });

    if (error) return jsonError(error, 'Không thể tải danh sách nhân viên.', 500);

    const rows = (data ?? []) as Array<Record<string, unknown>>;
    const callerRow = rows.find((r) => String(r.id) === parsed.uid);
    if (
      !callerRow ||
      callerRow.account_status !== 'active' ||
      Number(callerRow.session_version) !== parsed.sv
    ) {
      return unauthorizedResponse();
    }

    if (callerRow.role !== 'owner') {
      return NextResponse.json(
        { accounts: [mapPublicUserRow(callerRow)] },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      { accounts: rows.map((r) => mapPublicUserRow(r)) },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể tải danh sách nhân viên.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = createAccountSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('create_employee_account', {
      p_username: body.username,
      p_password: body.password,
      p_full_name: body.full_name,
      p_phone: body.phone,
      p_role: body.role,
      p_start_date: body.start_date,
      p_hourly_rate_vnd: body.hourly_rate_vnd,
      p_actor_name: auth.user.full_name,
    });

    if (error) return jsonError(error, 'Không thể tạo tài khoản nhân viên.', 400);
    const created = data as Record<string, unknown> | null;
    if (created?.id && body.role === 'staff') {
      await supabase
        .from('employee_accounts')
        .update({ warehouse_role: body.warehouse_role })
        .eq('id', String(created.id));
    }
    return NextResponse.json({
      account: created ? { ...created, warehouse_role: body.warehouse_role } : data,
    });
  } catch (err) {
    return jsonError(err, 'Không thể tạo tài khoản nhân viên.', 400);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const body = patchAccountSchema.parse(await request.json());
    const supabase = getSupabaseAdmin();

    if (body.action === 'toggle_lock') {
      const { data, error } = await supabase.rpc('toggle_employee_lock', {
        p_employee_id: body.id,
        p_lock: body.lock,
        p_actor_id: auth.user.id,
      });
      if (error) return jsonError(error, 'Không thể cập nhật trạng thái tài khoản.', 400);
      return NextResponse.json({ account: data });
    }

    const { data, error } = await supabase.rpc('update_employee_account', {
      p_employee_id: body.id,
      p_full_name: body.full_name ?? null,
      p_phone: body.phone ?? null,
      p_start_date: body.start_date ?? null,
      p_hourly_rate_vnd: body.hourly_rate_vnd ?? null,
      p_employment_status: body.employment_status ?? null,
      p_new_password: body.new_password?.trim() || null,
      p_actor_name: auth.user.full_name,
    });

    if (error) return jsonError(error, 'Không thể cập nhật hồ sơ nhân viên.', 400);
    if (body.warehouse_role) {
      await supabase
        .from('employee_accounts')
        .update({ warehouse_role: body.warehouse_role })
        .eq('id', body.id);
    }
    const updated = data as Record<string, unknown> | null;
    return NextResponse.json({
      account:
        updated && body.warehouse_role
          ? { ...updated, warehouse_role: body.warehouse_role }
          : data,
    });
  } catch (err) {
    return jsonError(err, 'Không thể cập nhật hồ sơ nhân viên.', 400);
  }
}
