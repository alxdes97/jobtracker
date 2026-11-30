'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, api, tokenStore } from '@/lib/api';
import type { User } from '@/lib/types';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const USER_KEY = 'job-tracker-user';

/** The last signed-in user, so the app can render before the session check returns. */
const userCache = {
  get(): User | null {
    try {
      const raw = window.localStorage.getItem(USER_KEY);
      return raw ? (JSON.parse(raw) as User) : null;
    } catch {
      return null;
    }
  },
  set(user: User) {
    try {
      window.localStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch {
      // The session still works without the cached copy.
    }
  },
  clear() {
    try {
      window.localStorage.removeItem(USER_KEY);
    } catch {
      // Nothing was cached.
    }
  },
};

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!tokenStore.get()) {
      userCache.clear();
      setLoading(false);
      return;
    }
    // Show the app straight away with the last known user so each page starts
    // loading its data while the session is checked in the background.
    const cached = userCache.get();
    if (cached) {
      setUser(cached);
      setLoading(false);
    }
    api
      .me()
      .then((response) => {
        userCache.set(response.user);
        setUser(response.user);
      })
      .catch((error) => {
        // Only a rejected session signs out; a network blip keeps the cached user.
        if (cached && !(error instanceof ApiError && error.status === 401)) return;
        tokenStore.clear();
        userCache.clear();
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const response = await api.login({ email, password });
      tokenStore.set(response.token);
      userCache.set(response.user);
      setUser(response.user);
      router.push('/jobs');
    },
    [router],
  );

  const register = useCallback(
    async (name: string, email: string, password: string) => {
      const response = await api.register({ name, email, password });
      tokenStore.set(response.token);
      userCache.set(response.user);
      setUser(response.user);
      router.push('/jobs');
    },
    [router],
  );

  const logout = useCallback(() => {
    tokenStore.clear();
    userCache.clear();
    setUser(null);
    router.push('/login');
  }, [router]);

  const value = useMemo(
    () => ({ user, loading, login, register, logout }),
    [user, loading, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
