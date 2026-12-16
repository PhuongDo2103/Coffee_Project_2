import crypto from 'crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { PublicUser, UserRole } from '@/types/operations';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { getNextHCMMidnightMs } from './sessionTime';

export const SESSION_COOKIE_NAME = 'cphb_session_token';

export interface SignedSessionPayload {
  uid: string;
  role: UserRole;
  sv: number;
  exp: number;
}

function getSigningSecret(): string {
  const secret =
    process.env.AUTH_SESSION_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!secret) {
    throw new Error(
      'Thiếu khóa ký phiên đăng nhập (AUTH_SESSION_SECRET hoặc SUPABASE_SERVICE_ROLE_KEY).'
    );
  }
  return secret;
}

function signPayload(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
}

export function createAccountSessionToken(params: {
  userId: string;
  role: UserRole;
  sessionVersion: number;
  nowMs?: number;
}): { token: string; expiresAtMs: number } {
  const nowMs = params.nowMs ?? Date.now();
  const expiresAtMs = getNextHCMMidnightMs(nowMs);
  const payload: SignedSessionPayload = {
    uid: params.userId,
    role: params.role,
    sv: params.sessionVersion,
    exp: expiresAtMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(encoded);
  return {
    token: `${encoded}.${signature}`,
    expiresAtMs,
  };
}

export function parseAndVerifySessionToken(
  token: string | undefined | null,
  nowMs: number = Date.now()
): SignedSessionPayload | null {
  if (!token || !token.includes('.')) return null;
  const [encoded, providedSig] = token.split('.');
  if (!encoded || !providedSig) return null;

  let expectedSig: string;
  try {
    expectedSig = signPayload(encoded);
  } catch {
    return null;
  }

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as SignedSessionPayload;
    if (
      !parsed ||
      typeof parsed.uid !== 'string' ||
      !parsed.uid ||
      typeof parsed.sv !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      nowMs >= parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function unauthorizedResponse(): NextResponse {
  return NextResponse.json(
    { error: 'Thời gian đăng nhập đã hết hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.' },
    { status: 401 }
  );
}

/**
 * Synchronously validates the HttpOnly cookie HMAC signature & expiry (0ms, no DB hit).
 */
export async function readVerifiedCookiePayload(): Promise<SignedSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return parseAndVerifySessionToken(token);
}

/**
 * Verifies live account_status & session_version in Supabase for a pre-verified cookie payload.
 */
export async function fetchVerifiedSessionUser(
  parsed: SignedSessionPayload
): Promise<PublicUser | null> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('employee_accounts')
      .select('*')
      .eq('id', parsed.uid)
      .maybeSingle();

    if (error || !data) return null;
    if (data.account_status !== 'active') return null;
    if (Number(data.session_version) !== parsed.sv) return null;

    return {
      id: data.id,
      employee_code: data.employee_code,
      username: data.username,
      full_name: data.full_name,
      phone: data.phone ?? '',
      role: data.role as UserRole,
      warehouse_role: data.warehouse_role === 'stocktake' ? 'stocktake' : 'in_out',
      start_date: String(data.start_date).slice(0, 10),
      hourly_rate_vnd: Number(data.hourly_rate_vnd) || 0,
      employment_status: data.employment_status,
      account_status: data.account_status,
      created_at: data.created_at,
      updated_at: data.updated_at,
    };
  } catch {
    return null;
  }
}

/**
 * Verifies the HttpOnly cookie signature + expiry AND re-checks live account_status & session_version
 * in Supabase so locking an account or resetting its password revokes all active sessions immediately.
 */
export async function getServerSessionUser(): Promise<PublicUser | null> {
  const parsed = await readVerifiedCookiePayload();
  if (!parsed) return null;
  return fetchVerifiedSessionUser(parsed);
}

export async function requireAuth(): Promise<
  { user: PublicUser; error?: never } | { user?: never; error: NextResponse }
> {
  const user = await getServerSessionUser();
  if (!user) {
    return { error: unauthorizedResponse() };
  }
  return { user };
}

export async function requireOwner(): Promise<
  { user: PublicUser; error?: never } | { user?: never; error: NextResponse }
> {
  const auth = await requireAuth();
  if (auth.error) return auth;
  if (auth.user.role !== 'owner') {
    return {
      error: NextResponse.json(
        { error: 'Chức năng này chỉ dành cho tài khoản Chủ quán.' },
        { status: 403 }
      ),
    };
  }
  return { user: auth.user };
}

export function requireWarehouseInOutError(user: PublicUser): NextResponse | null {
  if (user.role === 'owner') return null;
  if (user.warehouse_role === 'stocktake') {
    return NextResponse.json(
      { error: 'Tài khoản nhân viên kiểm kê không có quyền thao tác phiếu nhập hoặc xuất kho.' },
      { status: 403 }
    );
  }
  return null;
}

export function requireWarehouseStocktakeError(user: PublicUser): NextResponse | null {
  if (user.role === 'owner') return null;
  if (user.warehouse_role !== 'stocktake') {
    return NextResponse.json(
      { error: 'Tài khoản nhân viên nhập/xuất không có quyền thao tác phiếu kiểm kê.' },
      { status: 403 }
    );
  }
  return null;
}

/**
 * Convenience helper for Mica/Session routes that allow both Owner and Staff.
 */
export async function requireStaffAuthResponse(): Promise<NextResponse | null> {
  const auth = await requireAuth();
  return auth.error ?? null;
}
