'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, useAnimationControls } from 'motion/react';
import { Eye, EyeOff } from 'lucide-react';
import { PublicUser } from '@/types/operations';
import { Button } from '@/components/ui/Button';
import {
  fetchWithTimeout,
  getHttpErrorMessage,
  normalizeClientError,
  parseRetryAfterHeader,
} from '@/lib/net/fetchClient';
import { cn } from '@/lib/utils';

interface StaffLoginScreenProps {
  expiredNotice?: boolean;
  onAuthenticated: (user: PublicUser) => void;
}

export function StaffLoginScreen({
  expiredNotice = false,
  onAuthenticated,
}: StaffLoginScreenProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const usernameRef = useRef<HTMLInputElement | null>(null);
  const shakeControls = useAnimationControls();

  const triggerShake = () => {
    void shakeControls.start({
      x: [0, -7, 7, -5, 5, -2, 0],
      transition: { duration: 0.32, ease: 'easeInOut' },
    });
  };

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      usernameRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!username.trim() || !password) {
      setErrorMsg('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
      triggerShake();
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetchWithTimeout(
        '/api/auth/login',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username.trim(), password }),
        },
        15_000
      );

      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        user?: PublicUser;
        error?: string;
        retryAfterSeconds?: number;
      };

      if (!res.ok || !body.ok || !body.user) {
        setSubmitting(false);
        const retryAfter = body.retryAfterSeconds ?? parseRetryAfterHeader(res);
        setErrorMsg(
          getHttpErrorMessage(
            res.status,
            body.error ?? (res.status === 401 ? 'Tên đăng nhập hoặc mật khẩu không đúng.' : null),
            retryAfter
          )
        );
        triggerShake();
        return;
      }

      onAuthenticated(body.user);
    } catch (err) {
      setSubmitting(false);
      setErrorMsg(
        normalizeClientError(
          err,
          'Không thể kết nối máy chủ. Vui lòng kiểm tra mạng và thử lại.'
        )
      );
      triggerShake();
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#EEECE5] flex items-center justify-center p-4 sm:p-6 lg:p-10">
      {/* Desktop: Compact 50/50 Split Card | Mobile: Clean standalone login box (no photo panel) */}
      <div className="w-full max-w-[430px] lg:max-w-[960px] lg:min-h-[560px] rounded-2xl overflow-hidden bg-white shadow-[0_24px_60px_-24px_rgba(20,29,24,0.24)] grid grid-cols-1 lg:grid-cols-2">
        {/* LEFT 50% (Desktop only): Cafe Photo + Dark Scrim + Brand Top & Editorial Copy Bottom */}
        <div className="hidden lg:block relative bg-[#141D18] overflow-hidden min-h-full">
          <img
            src="/anhnen.jpg"
            alt="Không gian Cà Phê Học Bài"
            width={640}
            height={740}
            fetchPriority="high"
            className="absolute inset-0 h-full w-full object-cover object-[50%_54%]"
          />

          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#0A110D]/85 via-[#0A110D]/20 to-[#0A110D]/38"
          />

          <div className="relative z-10 h-full flex flex-col justify-between p-6 sm:p-8 lg:p-10 text-white">
            <div className="flex items-center gap-2.5">
              <span
                className="h-[2px] w-5 rounded-full bg-[#D99A42] shrink-0"
                aria-hidden="true"
              />
              <span className="font-display text-[19px] font-semibold tracking-[-0.01em] text-[#FAF9F5]">
                Cà Phê Học Bài
              </span>
            </div>

            <div className="ml-auto max-w-[480px] pt-10 lg:pt-0 space-y-2 text-right">
              <p className="font-display text-[22px] sm:text-[25px] font-medium tracking-[-0.015em] leading-[1.24] text-[#FAF9F5]">
                Không gian tập trung.
                <br />
                Vận hành gọn gàng.
              </p>
              <p className="text-xs text-white/80 leading-relaxed">
                Quản lý thẻ bàn, kho nguyên liệu, chấm công, báo cáo doanh thu
                <br />
                và lợi nhuận nội bộ.
              </p>
            </div>
          </div>
        </div>

        {/* RIGHT 50% (Full width on mobile): Clean Solid White Login Form */}
        <div className="bg-white px-5 py-7 sm:px-9 sm:py-9 lg:px-12 lg:py-11 flex flex-col justify-between">
          <div className="w-full max-w-[368px] mx-auto flex flex-col justify-between flex-1">
            {/* Mobile-only compact brand header */}
            <div className="flex lg:hidden items-center gap-2 pb-5 mb-5 border-b border-[#EFEFE9]">
              <span
                className="h-[2px] w-4 rounded-full bg-[#D99A42] shrink-0"
                aria-hidden="true"
              />
              <span className="font-display text-[17px] font-semibold tracking-[-0.01em] text-[#1E2521]">
                Cà Phê Học Bài
              </span>
            </div>

            <div className="my-2 lg:my-auto w-full">
              <h1 className="font-display text-[26px] sm:text-[30px] lg:text-[32px] font-semibold tracking-[-0.02em] text-[#1E2521] leading-tight">
                Đăng nhập hệ thống
              </h1>
              <p className="mt-1.5 text-sm text-[#5A645E]">
                Đăng nhập bằng tài khoản Chủ quán hoặc tài khoản nhân viên cá nhân.
              </p>

              {expiredNotice && (
                <div
                  role="status"
                  className="mt-4 rounded-lg bg-[#FEF5E2] border border-[#EED29E] px-3.5 py-2.5 text-xs text-[#8F4B06] leading-relaxed"
                >
                  Thời gian đăng nhập đã hết hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.
                </div>
              )}

              <motion.form
                animate={shakeControls}
                onSubmit={handleSubmit}
                className="mt-6 space-y-4"
              >
                <div>
                  <label
                    htmlFor="login-username"
                    className="block text-xs font-semibold text-[#1E2521] mb-1.5"
                  >
                    Tên đăng nhập
                  </label>
                  <input
                    id="login-username"
                    ref={usernameRef}
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setErrorMsg(null);
                    }}
                    placeholder="Nhập tên đăng nhập"
                    className={cn(
                      'w-full h-11 rounded-lg border px-3.5 text-[15px] text-[#1E2521] placeholder:text-[#8A948E] transition-colors focus-visible:outline-none focus-visible:ring-2',
                      errorMsg
                        ? 'border-[#C93B3B] bg-[#FFF7F7] focus-visible:border-[#B83232] focus-visible:ring-[#B83232]/20'
                        : 'border-[#CFD4CE] bg-[#FAF9F6] focus-visible:border-[#315C48] focus-visible:bg-white focus-visible:ring-[#315C48]/20'
                    )}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="login-password"
                      className="text-xs font-semibold text-[#1E2521]"
                    >
                      Mật khẩu
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#315C48] hover:text-[#274A39] cursor-pointer rounded"
                    >
                      {showPassword ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Ẩn</span>
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Hiện</span>
                        </>
                      )}
                    </button>
                  </div>
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setErrorMsg(null);
                    }}
                    placeholder="Nhập mật khẩu"
                    className={cn(
                      'w-full h-11 rounded-lg border px-3.5 text-[15px] text-[#1E2521] placeholder:text-[#8A948E] transition-colors focus-visible:outline-none focus-visible:ring-2',
                      errorMsg
                        ? 'border-[#C93B3B] bg-[#FFF7F7] focus-visible:border-[#B83232] focus-visible:ring-[#B83232]/20'
                        : 'border-[#CFD4CE] bg-[#FAF9F6] focus-visible:border-[#315C48] focus-visible:bg-white focus-visible:ring-[#315C48]/20'
                    )}
                  />
                </div>

                {errorMsg && (
                  <p role="alert" className="text-xs font-medium text-[#B83232]">
                    {errorMsg}
                  </p>
                )}

                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={submitting}
                  className="w-full h-11 rounded-lg text-sm font-semibold"
                >
                  Đăng nhập
                </Button>
              </motion.form>
            </div>

            <p className="mt-5 lg:mt-0 text-xs text-[#6C7670] text-center">
              Tự động đăng xuất lúc 00:00 mỗi ngày.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
