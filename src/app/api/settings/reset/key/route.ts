import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwner } from '@/lib/auth/serverAuth';
import { extractClientIp } from '@/lib/auth/loginRateLimit';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const setResetKeySchema = z
  .object({
    current_login_password: z.string().min(1, 'Vui lòng nhập mật khẩu đăng nhập hiện tại.'),
    new_reset_key: z
      .string()
      .min(10, 'Reset Key phải có ít nhất 10 ký tự.')
      .max(128, 'Reset Key tối đa 128 ký tự.')
      .refine((v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v), {
        message: 'Reset Key phải gồm cả chữ và số.',
      }),
    confirm_reset_key: z.string().min(1, 'Vui lòng nhập lại Reset Key mới.'),
    current_reset_key: z.string().optional(),
  })
  .refine((v) => v.new_reset_key === v.confirm_reset_key, {
    path: ['confirm_reset_key'],
    message: 'Reset Key xác nhận không khớp.',
  });

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  try {
    const raw = await request.json();
    const parsed = setResetKeySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Dữ liệu Reset Key không hợp lệ.' },
        { status: 400 }
      );
    }

    const clientIp = extractClientIp(request);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('set_system_reset_key', {
      p_actor_id: auth.user.id,
      p_current_login_password: parsed.data.current_login_password,
      p_new_reset_key: parsed.data.new_reset_key,
      p_current_reset_key: parsed.data.current_reset_key || null,
      p_client_ip: clientIp,
    });

    if (error) {
      return jsonError(error, 'Không thể lưu Reset Key. Vui lòng thử lại.', 500);
    }

    const res = data as {
      ok?: boolean;
      status?: number;
      error?: string;
      configured_at?: string;
      configured_by_name?: string;
    } | null;

    if (!res?.ok) {
      return NextResponse.json(
        { error: res?.error ?? 'Không thể lưu Reset Key.' },
        { status: res?.status ?? 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        configured_at: res.configured_at ?? null,
        configured_by_name: res.configured_by_name ?? auth.user.full_name,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể thiết lập Reset Key.', 500);
  }
}
