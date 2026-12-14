'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  ShieldAlert,
} from 'lucide-react';
import { generateUuid } from '@/lib/constants';
import {
  ExecuteResetResult,
  resetRepository,
} from '@/lib/data/resetRepository';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SuccessCheckAnimation } from '@/components/ui/SuccessCheckAnimation';
import { useToast } from '@/components/ui/ToastProvider';

const REQUIRED_PHRASE = 'RESET COFFEETIME';

const INPUT_CLASS =
  'w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] placeholder:text-[#8E9691] focus:border-[#315C48] focus:outline-none focus:ring-2 focus:ring-[#315C48]/15';

// =============================================================================
// 1. SETUP / ROTATE RESET KEY MODAL (Owner Only)
// =============================================================================

export function ResetKeySetupModal({
  open,
  configured,
  onClose,
  onSaved,
}: {
  open: boolean;
  configured: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { showToast } = useToast();
  const [loginPassword, setLoginPassword] = useState('');
  const [currentResetKey, setCurrentResetKey] = useState('');
  const [newResetKey, setNewResetKey] = useState('');
  const [confirmResetKey, setConfirmResetKey] = useState('');
  const [showSecrets, setShowSecrets] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoginPassword('');
    setCurrentResetKey('');
    setNewResetKey('');
    setConfirmResetKey('');
    setShowSecrets(false);
    setSubmitting(false);
    setErrorMsg(null);
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);

    if (newResetKey.length < 10) {
      setErrorMsg('Reset Key mới phải dài ít nhất 10 ký tự.');
      return;
    }
    if (!/[A-Za-z]/.test(newResetKey) || !/[0-9]/.test(newResetKey)) {
      setErrorMsg('Reset Key mới phải gồm cả chữ và số.');
      return;
    }
    if (newResetKey !== confirmResetKey) {
      setErrorMsg('Reset Key nhập lại chưa khớp.');
      return;
    }

    setSubmitting(true);
    try {
      await resetRepository.setResetKey({
        current_login_password: loginPassword,
        new_reset_key: newResetKey,
        confirm_reset_key: confirmResetKey,
        ...(configured ? { current_reset_key: currentResetKey } : {}),
      });
      showToast({
        kind: 'success',
        title: configured ? 'Đã đổi Reset Key bảo mật' : 'Đã thiết lập Reset Key bảo mật',
        description: 'Hãy ghi chú Reset Key ở nơi an toàn, không chia sẻ cho nhân viên.',
      });
      onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể lưu Reset Key.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={configured ? 'Đổi Reset Key bảo mật' : 'Thiết lập Reset Key lần đầu'}
      subtitle="Reset Key là mã bí mật riêng chỉ Chủ quán nắm giữ, khác với mật khẩu đăng nhập."
      maxWidthClass="max-w-md"
      preventBackdropClose={submitting}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setShowSecrets((prev) => !prev)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#315C48] hover:underline cursor-pointer"
          >
            {showSecrets ? (
              <>
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                Ẩn ký tự
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                Hiện ký tự để dễ kiểm tra
              </>
            )}
          </button>
        </div>

        <div>
          <label
            htmlFor="rk-login-pw"
            className="block text-xs font-medium text-[#4A534E] mb-1"
          >
            Mật khẩu đăng nhập hiện tại của Chủ quán
          </label>
          <input
            id="rk-login-pw"
            type={showSecrets ? 'text' : 'password'}
            required
            autoComplete="current-password"
            value={loginPassword}
            onChange={(e) => setLoginPassword(e.target.value)}
            placeholder="Nhập mật khẩu đăng nhập"
            className={INPUT_CLASS}
          />
        </div>

        {configured && (
          <div>
            <label
              htmlFor="rk-current"
              className="block text-xs font-medium text-[#4A534E] mb-1"
            >
              Reset Key hiện tại
            </label>
            <input
              id="rk-current"
              type={showSecrets ? 'text' : 'password'}
              required
              autoComplete="off"
              value={currentResetKey}
              onChange={(e) => setCurrentResetKey(e.target.value)}
              placeholder="Nhập Reset Key đang dùng"
              className={INPUT_CLASS}
            />
          </div>
        )}

        <div>
          <label
            htmlFor="rk-new"
            className="block text-xs font-medium text-[#4A534E] mb-1"
          >
            Reset Key mới
          </label>
          <input
            id="rk-new"
            type={showSecrets ? 'text' : 'password'}
            required
            minLength={10}
            maxLength={128}
            autoComplete="new-password"
            value={newResetKey}
            onChange={(e) => setNewResetKey(e.target.value)}
            placeholder="Tối thiểu 10 ký tự, gồm cả chữ và số"
            className={INPUT_CLASS}
          />
          <p className="mt-1 text-[11px] text-[#5A645E]">
            Bắt buộc khác mật khẩu đăng nhập. Hệ thống chỉ lưu dạng mã hóa một chiều.
          </p>
        </div>

        <div>
          <label
            htmlFor="rk-confirm"
            className="block text-xs font-medium text-[#4A534E] mb-1"
          >
            Nhập lại Reset Key mới
          </label>
          <input
            id="rk-confirm"
            type={showSecrets ? 'text' : 'password'}
            required
            autoComplete="new-password"
            value={confirmResetKey}
            onChange={(e) => setConfirmResetKey(e.target.value)}
            placeholder="Nhập lại giống hệt dòng trên"
            className={INPUT_CLASS}
          />
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]"
          >
            {errorMsg}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Hủy
          </Button>
          <Button type="submit" loading={submitting}>
            {configured ? 'Lưu Reset Key mới' : 'Lưu Reset Key'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// =============================================================================
// 2. SAFE 3-STEP SYSTEM RESET MODAL (Owner Only)
// =============================================================================

type ResetStep = 1 | 2 | 3 | 'done';

export function SystemResetModal({
  open,
  onClose,
  onResetCompleted,
}: {
  open: boolean;
  onClose: () => void;
  onResetCompleted: () => void;
}) {
  const { showToast } = useToast();
  const [step, setStep] = useState<ResetStep>(1);
  const [ackChecked, setAckChecked] = useState(false);
  const [resetKey, setResetKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ExecuteResetResult | null>(null);

  const idempotencyKeyRef = useRef<string>('');
  const execLockRef = useRef<boolean>(false);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setAckChecked(false);
    setResetKey('');
    setShowKey(false);
    setChallengeToken(null);
    setConfirmPhrase('');
    setSubmitting(false);
    setErrorMsg(null);
    setResult(null);
    idempotencyKeyRef.current = generateUuid();
    execLockRef.current = false;
  }, [open]);

  const handleVerifyKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    if (!resetKey) {
      setErrorMsg('Vui lòng nhập Reset Key.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await resetRepository.verifyResetKey(resetKey);
      setChallengeToken(res.challenge_token);
      setStep(3);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Xác thực Reset Key thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecuteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (execLockRef.current || submitting) return;
    setErrorMsg(null);

    if (!ackChecked || !challengeToken) {
      setErrorMsg('Thiếu xác nhận bước trước. Vui lòng thực hiện lại từ Bước 1.');
      return;
    }

    if (confirmPhrase !== REQUIRED_PHRASE) {
      setErrorMsg(`Vui lòng nhập chính xác cụm từ "${REQUIRED_PHRASE}".`);
      return;
    }

    execLockRef.current = true;
    setSubmitting(true);
    try {
      const execRes = await resetRepository.executeReset({
        acknowledged_warning: true,
        challenge_token: challengeToken,
        reset_key: resetKey,
        confirmation_phrase: confirmPhrase,
        idempotency_key: idempotencyKeyRef.current,
      });
      setResult(execRes);
      setStep('done');
      showToast({
        kind: 'success',
        title: 'Đã sao lưu và Reset dữ liệu thành công',
        description: `Mã bản sao lưu: ${execRes.backup_code}`,
      });
      onResetCompleted();
    } catch (err) {
      execLockRef.current = false;
      setErrorMsg(err instanceof Error ? err.message : 'Không thể thực hiện Reset dữ liệu.');
    } finally {
      setSubmitting(false);
    }
  };

  const stepTitle =
    step === 1
      ? 'Bước 1/3: Cảnh báo Reset dữ liệu'
      : step === 2
        ? 'Bước 2/3: Xác thực Reset Key'
        : step === 3
          ? 'Bước 3/3: Xác nhận xóa dữ liệu'
          : 'Đã hoàn tất sao lưu & Reset dữ liệu';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={stepTitle}
      maxWidthClass="sm:max-w-xl"
      preventBackdropClose={submitting}
    >
      {/* STEP 1: RED HIGH-VISIBILITY WARNING */}
      {step === 1 && (
        <div className="space-y-4">
          <div
            role="alert"
            className="rounded-xl border-2 border-[#D98282] bg-[#FDF1F1] p-4 text-[#7D1A1A] space-y-2"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="h-5 w-5 text-[#B82525] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-[#7D1A1A]">
                  Cảnh báo nghiêm trọng — Thao tác này không thể hoàn tác trực tiếp
                </p>
                <p className="text-xs leading-relaxed">
                  Reset dữ liệu sẽ xóa sạch dữ liệu kinh doanh hiện tại. Chỉ thực hiện khi bạn cần dọn sạch dữ liệu thử nghiệm hoặc bắt đầu lại từ đầu.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-[#ECCACA] bg-[#FFF8F8] p-3.5 space-y-1.5">
              <p className="font-semibold text-[#9B2020]">Dữ liệu sẽ bị xóa sạch</p>
              <ul className="list-disc pl-4 space-y-1 text-[#5E2A2A]">
                <li>Toàn bộ lượt ngồi thẻ, giao dịch, hoàn tiền, phiếu QR</li>
                <li>Danh mục nguyên liệu, phiếu nhập, xuất và kiểm kê kho</li>
                <li>Lịch sử chấm công, bảng lương và tài khoản nhân viên</li>
                <li>Bộ đếm mã phiếu trong ngày (đặt lại từ số 001)</li>
              </ul>
            </div>

            <div className="rounded-xl border border-[#CBE0D1] bg-[#F3F8F4] p-3.5 space-y-1.5">
              <p className="font-semibold text-[#1F4A35]">Dữ liệu được giữ nguyên</p>
              <ul className="list-disc pl-4 space-y-1 text-[#2E523F]">
                <li>Tài khoản Chủ quán hiện tại</li>
                <li>20 thẻ bàn (Thẻ 01 – Thẻ 20)</li>
                <li>Bảng giá 3 gói (1 tiếng, 2 tiếng, 3 tiếng)</li>
                <li>Thông tin quán và mã QR chấm công</li>
                <li>Reset Key, nhật ký bảo mật Reset và toàn bộ bản sao lưu</li>
              </ul>
            </div>
          </div>

          <div className="rounded-lg border border-[#E4E6E1] bg-[#F7F7F4] px-3.5 py-2.5 text-xs text-[#4A544E] leading-relaxed">
            <strong>Sao lưu bắt buộc:</strong> Hệ thống sẽ tự tạo và kiểm tra toàn vẹn bản sao lưu trước khi xóa. Nếu sao lưu bị lỗi, thao tác Reset sẽ tự hủy và dữ liệu vẫn còn nguyên.
          </div>

          <label className="flex items-start gap-2.5 rounded-lg border border-[#E4E6E1] bg-white px-3.5 py-3 text-xs text-[#1E2521] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={ackChecked}
              onChange={(e) => setAckChecked(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#B82525] shrink-0"
            />
            <span>
              Tôi đã đọc kỹ cảnh báo, hiểu rõ dữ liệu nào bị xóa và xác nhận muốn tiếp tục.
            </span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={!ackChecked}
              onClick={() => {
                setErrorMsg(null);
                setStep(2);
              }}
            >
              Tiếp tục bước 2
            </Button>
          </div>
        </div>
      )}

      {/* STEP 2: VERIFY RESET KEY */}
      {step === 2 && (
        <form onSubmit={handleVerifyKey} className="space-y-4">
          <div className="rounded-lg border border-[#E4E6E1] bg-[#F7F7F4] px-3.5 py-3 text-xs text-[#4A544E] flex items-start gap-2.5">
            <KeyRound className="h-4 w-4 text-[#315C48] shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Nhập <strong>Reset Key bí mật</strong> của Chủ quán (khác mật khẩu đăng nhập). Nhập sai 3 lần liên tiếp sẽ bị tạm khóa để chống dò mã.
            </span>
          </div>

          <div>
            <label
              htmlFor="verify-reset-key-input"
              className="block text-xs font-medium text-[#4A534E] mb-1"
            >
              Reset Key bí mật
            </label>
            <div className="relative">
              <input
                id="verify-reset-key-input"
                type={showKey ? 'text' : 'password'}
                required
                autoComplete="off"
                value={resetKey}
                onChange={(e) => setResetKey(e.target.value)}
                placeholder="Nhập Reset Key của Chủ quán"
                className={`${INPUT_CLASS} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                aria-label={showKey ? 'Ẩn Reset Key' : 'Hiện Reset Key'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#5A645E] hover:text-[#1E2521] cursor-pointer"
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]"
            >
              {errorMsg}
            </div>
          )}

          <div className="flex justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => {
                setErrorMsg(null);
                setStep(1);
              }}
            >
              Quay lại
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
                Hủy
              </Button>
              <Button type="submit" variant="danger" loading={submitting}>
                Xác thực Reset Key
              </Button>
            </div>
          </div>
        </form>
      )}

      {/* STEP 3: EXACT CONFIRMATION PHRASE + MANDATORY BACKUP & EXECUTE */}
      {step === 3 && (
        <form onSubmit={handleExecuteReset} className="space-y-4">
          <div className="rounded-lg border border-[#CBE0D1] bg-[#F3F8F4] px-3.5 py-2.5 text-xs text-[#1F4A35] flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-[#315C48] shrink-0" aria-hidden="true" />
            <span>Reset Key đã được xác thực hợp lệ (có hiệu lực trong 5 phút).</span>
          </div>

          <div className="rounded-lg border border-[#ECCACA] bg-[#FFF8F8] px-3.5 py-3 text-xs text-[#7D1A1A] space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-[#B82525] shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Để xác nhận lần cuối, vui lòng gõ <strong>chính xác</strong> cụm từ bên dưới (viết hoa toàn bộ):
              </span>
            </div>
            <div className="rounded-md bg-white border border-[#E8C5C5] px-3 py-2 text-center font-mono text-sm font-bold tracking-wider text-[#9B2020] select-all">
              {REQUIRED_PHRASE}
            </div>
          </div>

          <div>
            <label
              htmlFor="reset-confirm-phrase"
              className="block text-xs font-medium text-[#4A534E] mb-1"
            >
              Nhập cụm từ xác nhận
            </label>
            <input
              id="reset-confirm-phrase"
              type="text"
              required
              autoComplete="off"
              spellCheck={false}
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              placeholder={REQUIRED_PHRASE}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-[#E5B8B8] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#A82A2A]"
            >
              {errorMsg}
            </div>
          )}

          <div className="flex justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => {
                setErrorMsg(null);
                setStep(2);
              }}
            >
              Quay lại
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
                Hủy
              </Button>
              <Button
                type="submit"
                variant="danger"
                loading={submitting}
                disabled={confirmPhrase !== REQUIRED_PHRASE || submitting}
              >
                Sao lưu & Xóa dữ liệu
              </Button>
            </div>
          </div>
        </form>
      )}

      {/* DONE STATE */}
      {step === 'done' && result && (
        <div className="py-3 space-y-4">
          <div className="flex flex-col items-center text-center">
            <SuccessCheckAnimation size="md" />
            <h3 className="mt-3 text-base font-bold text-[#1E2521]">
              Đã Reset dữ liệu an toàn
            </h3>
            <p className="mt-1 text-xs text-[#5A645E] max-w-md leading-relaxed">
              Hệ thống đã tạo bản sao lưu đầy đủ trước khi xóa. Tài khoản Chủ quán, 20 thẻ, bảng giá 3 gói và thông tin quán vẫn được giữ nguyên.
            </p>
          </div>

          <div className="rounded-xl border border-[#DCE0DB] bg-[#F7F7F4] p-3.5 space-y-1.5 text-xs tabular-nums">
            <div className="flex justify-between gap-3">
              <span className="text-[#5A645E]">Mã bản sao lưu</span>
              <strong className="font-mono text-[#1E2521]">{result.backup_code}</strong>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[#5A645E]">Tổng số bản ghi đã sao lưu</span>
              <strong className="text-[#1E2521]">{result.backup_total_rows} bản ghi</strong>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[#5A645E]">Mã kiểm tra SHA-256</span>
              <span className="font-mono text-[#4A544E]">
                {result.backup_checksum_sha256.slice(0, 16)}…
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row justify-end gap-2 pt-1">
            <a
              href={resetRepository.getBackupDownloadUrl(result.backup_id)}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-[#DCE1DD] bg-white px-4 text-sm font-medium text-[#252B28] hover:bg-[#F5F6F3]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Tải bản sao lưu (.json)
            </a>
            <Button type="button" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
