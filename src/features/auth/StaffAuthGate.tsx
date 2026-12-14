'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { PublicUser } from '@/types/operations';
import { AUTH_EXPIRED_EVENT } from '@/lib/data/operationsRepository';
import { StaffLoginScreen } from './StaffLoginScreen';

interface AuthContextValue {
  user: PublicUser;
  isOwner: boolean;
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
  const [status, setStatus] = useState<'checking' | 'locked' | 'authenticated'>('checking');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [expiredNotice, setExpiredNotice] = useState(false);

  const checkSession = useCallback(async (notifyIfExpired: boolean) => {
    try {
      const res = await fetch('/api/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const body = (await res.json().catch(() => ({}))) as {
        authenticated?: boolean;
        user?: PublicUser | null;
      };
      if (res.ok && body.authenticated && body.user) {
        setUser(body.user);
        setStatus('authenticated');
        setExpiredNotice(false);
        return;
      }
    } catch {
      // Fall through to locked state if session check fails
    }

    setUser(null);
    setStatus((prev) => {
      if (notifyIfExpired && prev === 'authenticated') {
        setExpiredNotice(true);
      }
      return 'locked';
    });
  }, []);

  useEffect(() => {
    void checkSession(false);

    const onExpired = () => {
      setUser(null);
      setExpiredNotice(true);
      setStatus('locked');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);

    const intervalId = window.setInterval(() => {
      void checkSession(true);
    }, 30_000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkSession(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [checkSession]);

  if (status === 'checking') {
    return (
      <div className="min-h-screen bg-[#ECEAE2] flex items-center justify-center p-4">
        <div className="text-sm text-[#5A645E]">Đang kiểm tra đăng nhập…</div>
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
          setStatus('authenticated');
        }}
      />
    );
  }

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      // Proceed with local lock even if offline
    }
    setUser(null);
    setExpiredNotice(false);
    setStatus('locked');
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isOwner: user.role === 'owner',
        logout,
        refreshSession: () => checkSession(false),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
