'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PublicUser } from '@/types/operations';
import { AUTH_EXPIRED_EVENT } from '@/lib/data/operationsRepository';
import { fetchWithTimeout, normalizeClientError } from '@/lib/net/fetchClient';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { StaffLoginScreen } from './StaffLoginScreen';

interface AuthContextValue {
  user: PublicUser;
  isOwner: boolean;
  isOffline: boolean;
  connectionDegraded: boolean;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside StaffAuthGate');
  }
  return ctx;
}

export function StaffAuthGate({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<'checking' | 'locked' | 'authenticated' | 'init_error'>(
    'checking'
  );
  const [user, setUser] = useState<PublicUser | null>(null);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const [initErrorMsg, setInitErrorMsg] = useState<string | null>(null);
  const [retryingInit, setRetryingInit] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [connectionDegraded, setConnectionDegraded] = useState(false);

  const statusRef = useRef(status);
  statusRef.current = status;

  const checkSession = useCallback(async (notifyIfExpired: boolean) => {
    try {
      const res = await fetchWithTimeout(
        '/api/auth/session',
        {
          credentials: 'same-origin',
          cache: 'no-store',
        },
        12_000
      );

      const body = (await res.json().catch(() => ({}))) as {
        authenticated?: boolean;
        user?: PublicUser | null;
      };

      // Server confirmed authenticated session
      if (res.ok && body.authenticated && body.user) {
        setUser(body.user);
        setStatus('authenticated');
        setExpiredNotice(false);
        setConnectionDegraded(false);
        setInitErrorMsg(null);
        return;
      }

      // Backend explicitly confirmed session expired / unauthenticated / locked
      if (res.status === 401 || (res.ok && body.authenticated === false)) {
        setUser(null);
        setConnectionDegraded(false);
        setInitErrorMsg(null);
        setStatus((prev) => {
          if (notifyIfExpired && prev === 'authenticated') {
            setExpiredNotice(true);
          }
          return 'locked';
        });
        return;
      }

      // Transient server failure (500 / 502 / 503 / 504):
      // NEVER log out an already-authenticated user!
      if (statusRef.current === 'authenticated') {
        setConnectionDegraded(true);
        return;
      }

      setInitErrorMsg(
        'Máy chủ đang tạm bận hoặc bảo trì. Vui lòng chờ vài giây rồi bấm Thử lại.'
      );
      setStatus('init_error');
    } catch (err) {
      // Network loss or timeout: NEVER kick an already-authenticated user to Login!
      if (statusRef.current === 'authenticated') {
        setConnectionDegraded(true);
        return;
      }

      setInitErrorMsg(
        normalizeClientError(
          err,
          'Không thể kết nối máy chủ để kiểm tra đăng nhập. Vui lòng kiểm tra mạng và thử lại.'
        )
      );
      setStatus('init_error');
    }
  }, []);

  useEffect(() => {
    if (typeof navigator !== 'undefined') {
      setIsOffline(navigator.onLine === false);
    }

    void checkSession(false);

    const onExpired = () => {
      setUser(null);
      setExpiredNotice(true);
      setConnectionDegraded(false);
      setStatus('locked');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);

    const onOffline = () => {
      setIsOffline(true);
      setConnectionDegraded(true);
    };
    const onOnline = () => {
      setIsOffline(false);
      void checkSession(true).then(() => {
        // Safe read-only refetch when connectivity returns (never retries mutations)
        void queryClient.invalidateQueries();
      });
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);

    const intervalId = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void checkSession(true);
    }, 30_000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        void checkSession(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [checkSession, queryClient]);

  if (status === 'checking') {
    return (
      <div className="min-h-screen bg-[#ECEAE2] flex items-center justify-center p-4">
        <div className="text-sm text-[#5A645E]">Đang kiểm tra đăng nhập…</div>
      </div>
    );
  }

  if (status === 'init_error') {
    return (
      <div className="min-h-screen bg-[#ECEAE2] flex items-center justify-center p-4">
        <div className="w-full max-w-md">
          <ErrorStateCard
            title="Không thể kiểm tra trạng thái đăng nhập"
            message={initErrorMsg ?? undefined}
            retrying={retryingInit}
            onRetry={() => {
              setRetryingInit(true);
              void checkSession(false).finally(() => setRetryingInit(false));
            }}
          />
        </div>
      </div>
    );
  }

  if (status === 'locked' || !user) {
    return (
      <StaffLoginScreen
        expiredNotice={expiredNotice}
        onAuthenticated={(loggedInUser) => {
          setUser(loggedInUser);
          setExpiredNotice(false);
          setConnectionDegraded(false);
          setStatus('authenticated');
        }}
      />
    );
  }

  const logout = async () => {
    try {
      await fetchWithTimeout(
        '/api/auth/logout',
        {
          method: 'POST',
          credentials: 'same-origin',
        },
        8_000
      );
    } catch {
      // Proceed with local lock even if offline
    }
    setUser(null);
    setExpiredNotice(false);
    setConnectionDegraded(false);
    setStatus('locked');
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isOwner: user.role === 'owner',
        isOffline,
        connectionDegraded,
        logout,
        refreshSession: () => checkSession(false),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
