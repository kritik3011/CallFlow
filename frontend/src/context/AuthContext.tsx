import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, clearStoredTokens, getStoredTokens, setStoredTokens } from '../api/client';
import { useTheme } from './ThemeContext';

export type UserRoleType = 'CEO' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE' | 'SALESPERSON';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRoleType;
  phone?: string | null;
  canViewAllLeads: boolean;
  isSuperAdmin?: boolean;
  managerId?: string | null;
  dailyCallTarget?: number;
  monthlyConversionTarget?: number;
  darkMode: boolean;
  permissions?: string[];
  dashboardRoute?: string;
}

export function isEmployeeUserRole(role?: string | null): boolean {
  return role === 'EMPLOYEE' || role === 'SALESPERSON';
}

export function getRoleDashboardPath(user?: Pick<AuthUser, 'role' | 'dashboardRoute'> | null): string {
  if (!user) return '/login';
  if (user.dashboardRoute) return user.dashboardRoute;
  switch (user.role) {
    case 'CEO':
      return '/ceo/dashboard';
    case 'ADMIN':
      return '/admin/dashboard';
    case 'MANAGER':
      return '/manager/dashboard';
    case 'EMPLOYEE':
    case 'SALESPERSON':
    default:
      return '/employee/dashboard';
  }
}

export function userHasPermission(user: AuthUser | null | undefined, key: string): boolean {
  if (!user) return false;
  if (user.isSuperAdmin) return true;
  return Array.isArray(user.permissions) && user.permissions.includes(key);
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  login: async () => {},
  logout: async () => {},
  refreshUser: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const { setDarkMode } = useTheme();

  const refreshUser = useCallback(async () => {
    const { accessToken, refreshToken } = getStoredTokens();
    if (!accessToken && !refreshToken) {
      setUser(null);
      setLoading(false);
      return;
    }

    try {
      const res = await api.get('/auth/me');
      const u = res.data.data as AuthUser;
      setUser(u);
      if (typeof u.darkMode === 'boolean') {
        setDarkMode(u.darkMode);
      }
    } catch {
      clearStoredTokens();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [setDarkMode]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const login = async (email: string, password: string) => {
    const res = await api.post('/auth/login', { email, password });
    const data = res.data.data as {
      user: AuthUser;
      accessToken: string;
      refreshToken: string;
    };
    setStoredTokens(data.accessToken, data.refreshToken);
    setUser(data.user);
    if (typeof data.user.darkMode === 'boolean') {
      setDarkMode(data.user.darkMode);
    }
  };

  const logout = async () => {
    const { refreshToken } = getStoredTokens();
    try {
      await api.post('/auth/logout', { refreshToken });
    } catch {
      // ignore
    } finally {
      clearStoredTokens();
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
