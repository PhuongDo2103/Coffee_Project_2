import { NextResponse } from 'next/server';
import { z } from 'zod';
import { PublicUser } from '@/types/operations';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import {
  createAccountSessionToken,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/serverAuth';

const loginBodySchema = z.object({
  username: z.string().trim().min(1, 'Vui lòng nhập tên đăng nhập.'),
  password: z.string().min(1, 'Vui lòng nhập mật khẩu.'),
});

export async function POST(request: Request) {
  try {
    const raw = await request.json();
    const parsed = loginBodySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Vui lòng nhập đầy đủ thông tin.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('authenticate_employee', {
      p_username: parsed.data.username,
      p_password: parsed.data.password,
    });

    if (error) {
      return NextResponse.json(
        { error: error.message || 'Không thể kết nối máy chủ xác thực.' },
        { status: 500 }
      );
    }

    const result = data as {
      ok?: boolean;
      error?: string;
      session_version?: number;
      user?: PublicUser;
    } | null;

    if (!result?.ok || !result.user) {
      return NextResponse.json(
        { error: result?.error ?? 'Tên đăng nhập hoặc mật khẩu không đúng.' },
        { status: 401 }
      );
    }

    const { token, expiresAtMs } = createAccountSessionToken({
      userId: result.user.id,
      role: result.user.role,
      sessionVersion: Number(result.session_version ?? 1),
    });

    const response = NextResponse.json({
      ok: true,
      user: result.user,
      expiresAtMs,
    });

    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      expires: new Date(expiresAtMs),
    });

    return response;
  } catch (err) {
    const msg =
      err instanceof Error && err.message.includes('Thiếu cấu hình Supabase')
        ? err.message
        : 'Không thể xử lý đăng nhập. Vui lòng kiểm tra kết nối Supabase và thử lại.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
