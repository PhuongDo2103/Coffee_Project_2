import crypto from 'crypto';

export const RESET_CONFIRMATION_PHRASE = 'RESET COFFEETIME';
export const RESET_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const RESET_MAX_FAILED_ATTEMPTS = 3;
export const RESET_LOCKOUT_SECONDS = [900, 1800, 3600] as const; // 15m -> 30m -> 60m

const CHALLENGE_DOMAIN_PREFIX = 'cphb-reset-challenge-v1:';

export interface ResetChallengePayload {
  uid: string;
  sv: number;
  nonce: string;
  exp: number;
}

function getResetSigningSecret(): string {
  const secret =
    process.env.AUTH_SESSION_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!secret) {
    throw new Error(
      'Thiếu khóa ký bảo mật (AUTH_SESSION_SECRET hoặc SUPABASE_SERVICE_ROLE_KEY).'
    );
  }
  return secret;
}

function signChallenge(encoded: string): string {
  return crypto
    .createHmac('sha256', getResetSigningSecret())
    .update(`${CHALLENGE_DOMAIN_PREFIX}${encoded}`)
    .digest('base64url');
}

/**
 * Issues a short-lived HMAC-signed challenge token after Step 2 (Reset Key verification)
 * succeeds, bound to the Owner's userId and live session_version.
 */
export function createResetChallengeToken(params: {
  userId: string;
  sessionVersion: number;
  nowMs?: number;
}): { token: string; expiresAtMs: number } {
  const nowMs = params.nowMs ?? Date.now();
  const expiresAtMs = nowMs + RESET_CHALLENGE_TTL_MS;
  const payload: ResetChallengePayload = {
    uid: params.userId,
    sv: params.sessionVersion,
    nonce: crypto.randomBytes(12).toString('hex'),
    exp: expiresAtMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signChallenge(encoded);
  return {
    token: `${encoded}.${sig}`,
    expiresAtMs,
  };
}

/**
 * Verifies the Step 2 challenge token using constant-time HMAC comparison,
 * expiry check, and strict Owner uid + session_version binding.
 */
export function verifyResetChallengeToken(
  token: string | undefined | null,
  expected: {
    userId: string;
    sessionVersion: number;
    nowMs?: number;
  }
): { valid: true; payload: ResetChallengePayload } | { valid: false; reason: string } {
  if (!token || !token.includes('.')) {
    return { valid: false, reason: 'Thiếu mã xác thực bước 2. Vui lòng xác thực lại Reset Key.' };
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'Mã xác thực bước 2 không hợp lệ.' };
  }

  const [encoded, providedSig] = parts;
  let expectedSig: string;
  try {
    expectedSig = signChallenge(encoded);
  } catch {
    return { valid: false, reason: 'Không thể xác minh chữ ký bảo mật.' };
  }

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'Mã xác thực bước 2 không hợp lệ.' };
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as ResetChallengePayload;

    const nowMs = expected.nowMs ?? Date.now();
    if (
      !parsed ||
      typeof parsed.uid !== 'string' ||
      typeof parsed.sv !== 'number' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return { valid: false, reason: 'Mã xác thực bước 2 không hợp lệ.' };
    }

    if (nowMs >= parsed.exp) {
      return {
        valid: false,
        reason: 'Phiên xác thực Reset Key đã hết hạn (quá 5 phút). Vui lòng xác thực lại.',
      };
    }

    if (parsed.uid !== expected.userId || parsed.sv !== expected.sessionVersion) {
      return {
        valid: false,
        reason: 'Mã xác thực không khớp với phiên đăng nhập Chủ quán hiện tại.',
      };
    }

    return { valid: true, payload: parsed };
  } catch {
    return { valid: false, reason: 'Mã xác thực bước 2 bị hỏng.' };
  }
}

export function formatResetLockoutMessage(retryAfterSeconds: number): string {
  const secs = Math.max(1, Math.ceil(retryAfterSeconds));
  if (secs < 60) {
    return `Bạn đã nhập sai Reset Key quá 3 lần. Vui lòng thử lại sau ${secs} giây.`;
  }
  const mins = Math.ceil(secs / 60);
  return `Bạn đã nhập sai Reset Key quá 3 lần. Vui lòng thử lại sau ${mins} phút.`;
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}
