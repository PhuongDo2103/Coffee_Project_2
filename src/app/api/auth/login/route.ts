import { NextResponse } from 'next/server';
import { z } from 'zod';
import { PublicUser } from '@/types/operations';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import {
  createAccountSessionToken,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/serverAuth';
import {
  extractClientIp,
  formatLoginLockoutMessage,
} from '@/lib/auth/loginRateLimit';

const loginBodySchema = z.object({
  username: z.string().trim().min(1, 'Vui lòng nhập tên đăng nhập.'),
  password: z.string().min(1, 'Vui lòng nhập mật khẩu.'),
});

interface LoginRpcResult {
  ok?: boolean;
  status?: number;
  error?: string;
  retry_after_seconds?: number;
  locked_until?: string;
  session_version?: number;
  user?: PublicUser;
}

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

    const clientIp = extractClientIp(request);
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('login_with_rate_limit', {
      p_username: parsed.data.username,
      p_password: parsed.data.password,
      p_client_ip: clientIp,
    });

    if (error) {
      return NextResponse.json(
        { error: 'Không thể kết nối máy chủ xác thực. Vui lòng thử lại.' },
        { status: 500 }
      );
    }

    const result = data as LoginRpcResult | null;

    if (result?.status === 429) {
      const retryAfter = Math.max(1, Math.ceil(Number(result.retry_after_seconds ?? 300)));
      return NextResponse.json(
        {
          error: formatLoginLockoutMessage(retryAfter),
          retryAfterSeconds: retryAfter,
          lockedUntil: result.locked_until ?? null,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(retryAfter),
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    if (!result?.ok || !result.user) {
      return NextResponse.json(
        { error: result?.error ?? 'Tên đăng nhập hoặc mật khẩu không đúng.' },
        {
          status: 401,
          headers: { 'Cache-Control': 'no-store' },
        }
      );
    }

    const { token, expiresAtMs } = createAccountSessionToken({
      userId: result.user.id,
      role: result.user.role,
      sessionVersion: Number(result.session_version ?? 1),
    });

    const response = NextResponse.json(
      {
        ok: true,
        user: result.user,
        expiresAtMs,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );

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
