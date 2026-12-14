import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readVerifiedCookiePayload, requireOwner } from '@/lib/auth/serverAuth';
import { extractClientIp } from '@/lib/auth/loginRateLimit';
import {
  formatResetLockoutMessage,
  isValidSha256Hex,
  RESET_CONFIRMATION_PHRASE,
  verifyResetChallengeToken,
} from '@/lib/auth/resetSecurity';
import { getSupabaseAdmin } from '@/lib/supabase/server';
import { jsonError } from '@/lib/supabase/apiHelpers';

const executeResetSchema = z.object({
  acknowledged_warning: z
    .boolean()
    .refine((v) => v === true, 'Bạn phải xác nhận đã đọc kỹ cảnh báo ở Bước 1.'),
  challenge_token: z
    .string()
    .min(20, 'Thiếu mã xác thực Bước 2. Không thể bỏ qua bước xác thực Reset Key.'),
  reset_key: z.string().min(1, 'Vui lòng nhập Reset Key.'),
  confirmation_phrase: z.string().min(1, 'Vui lòng nhập cụm từ xác nhận.'),
  idempotency_key: z.string().uuid('Mã chống gửi trùng lặp (idempotency_key) không hợp lệ.'),
});

export async function POST(request: Request) {
  const auth = await requireOwner();
  if (auth.error) return auth.error;

  const cookiePayload = await readVerifiedCookiePayload();
  if (!cookiePayload) {
    return NextResponse.json(
      { error: 'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.' },
      { status: 401 }
    );
  }

  try {
    const raw = await request.json();
    const parsed = executeResetSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Yêu cầu Reset không hợp lệ.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const input = parsed.data;

    // 1. Không cho phép gọi trực tiếp API bỏ qua Bước 2 (Challenge token ràng buộc uid + session_version)
    const challengeCheck = verifyResetChallengeToken(input.challenge_token, {
      userId: auth.user.id,
      sessionVersion: cookiePayload.sv,
    });
    if (!challengeCheck.valid) {
      return NextResponse.json(
        { error: challengeCheck.reason },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 2. Xác minh chính xác cụm từ Bước 3 (phân biệt chữ hoa/thường, không khoảng trắng thừa)
    if (input.confirmation_phrase !== RESET_CONFIRMATION_PHRASE) {
      return NextResponse.json(
        {
          error: `Cụm từ xác nhận chưa chính xác. Vui lòng nhập đúng "${RESET_CONFIRMATION_PHRASE}".`,
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const clientIp = extractClientIp(request);
    const supabase = getSupabaseAdmin();

    // 3. Chặn nhanh yêu cầu trùng lặp trước khi tạo backup dư thừa
    const { data: dupLog } = await supabase
      .from('system_reset_audit_logs')
      .select('id, backup_code')
      .eq('action', 'reset_executed')
      .eq('status', 'success')
      .eq('idempotency_key', input.idempotency_key)
      .maybeSingle();

    if (dupLog) {
      return NextResponse.json(
        {
          error: 'Yêu cầu Reset này đã được thực hiện trước đó. Không thể thực hiện trùng lặp.',
          backup_code: dupLog.backup_code ?? null,
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 4. Xác thực lại Reset Key + rate limit trực tiếp tại Backend DB
    const { data: keyCheckData, error: keyCheckErr } = await supabase.rpc(
      'verify_system_reset_key',
      {
        p_actor_id: auth.user.id,
        p_reset_key: input.reset_key,
        p_client_ip: clientIp,
      }
    );

    if (keyCheckErr) {
      return jsonError(keyCheckErr, 'Không thể xác thực Reset Key.', 500);
    }

    const keyCheck = keyCheckData as {
      ok?: boolean;
      status?: number;
      error?: string;
      retry_after_seconds?: number;
    } | null;

    if (keyCheck?.status === 429) {
      const retryAfter = Math.max(1, Math.ceil(Number(keyCheck.retry_after_seconds ?? 900)));
      return NextResponse.json(
        { error: formatResetLockoutMessage(retryAfter), retryAfterSeconds: retryAfter },
        {
          status: 429,
          headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' },
        }
      );
    }

    if (!keyCheck?.ok) {
      return NextResponse.json(
        { error: keyCheck?.error ?? 'Reset Key không đúng.' },
        { status: keyCheck?.status ?? 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 5. BẮT BUỘC tạo và xác minh Backup TRƯỚC KHI xóa bất kỳ dữ liệu nào
    const { data: backupData, error: backupErr } = await supabase.rpc(
      'create_verified_system_backup',
      {
        p_actor_id: auth.user.id,
        p_client_ip: clientIp,
      }
    );

    const backup = backupData as {
      ok?: boolean;
      status?: number;
      error?: string;
      backup_id?: string;
      backup_code?: string;
      checksum_sha256?: string;
      total_rows?: number;
      byte_size?: number;
      table_counts?: Record<string, number>;
    } | null;

    if (
      backupErr ||
      !backup?.ok ||
      !backup.backup_id ||
      !backup.backup_code ||
      !isValidSha256Hex(backup.checksum_sha256)
    ) {
      return NextResponse.json(
        {
          error:
            backup?.error ??
            'Tạo hoặc xác minh bản sao lưu thất bại. Hệ thống đã hủy Reset, toàn bộ dữ liệu vẫn an toàn.',
        },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 6. Thực hiện Reset nguyên tử có kiểm soát (chỉ chạy khi Backup đã verified = true)
    const { data: resetData, error: resetErr } = await supabase.rpc(
      'execute_verified_system_reset',
      {
        p_actor_id: auth.user.id,
        p_reset_key: input.reset_key,
        p_confirmation_phrase: input.confirmation_phrase,
        p_backup_id: backup.backup_id,
        p_idempotency_key: input.idempotency_key,
        p_client_ip: clientIp,
      }
    );

    if (resetErr) {
      return jsonError(
        resetErr,
        `Reset thất bại (dữ liệu đã được hoàn nguyên, bản sao lưu ${backup.backup_code} vẫn được giữ an toàn).`,
        500
      );
    }

    const result = resetData as {
      ok?: boolean;
      status?: number;
      error?: string;
      backup_id?: string;
      backup_code?: string;
      executed_at?: string;
      deleted_counts?: Record<string, number>;
    } | null;

    if (!result?.ok) {
      return NextResponse.json(
        { error: result?.error ?? 'Không thể hoàn tất Reset dữ liệu.' },
        { status: result?.status ?? 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        backup_id: backup.backup_id,
        backup_code: backup.backup_code,
        backup_checksum_sha256: backup.checksum_sha256,
        backup_total_rows: backup.total_rows ?? 0,
        executed_at: result.executed_at ?? new Date().toISOString(),
        deleted_counts: result.deleted_counts ?? {},
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(err, 'Không thể thực hiện Reset dữ liệu.', 500);
  }
}
