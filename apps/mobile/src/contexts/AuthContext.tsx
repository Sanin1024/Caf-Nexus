import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';

import { ApiError, apiRequest } from '@/lib/api';
import { getDevicePayload } from '@/lib/device';

import {
  clearPendingDeviceId,
  clearTokens,
  getAccessToken,
  getPendingDeviceId,
  getRefreshToken,
  savePendingDeviceId,
  saveTokens
} from '@/lib/secure-storage';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: string;
  branchId: string | null;
}

type AuthStatus =
  | 'loading'
  | 'setup'
  | 'signedOut'
  | 'pending'
  | 'signedIn'
  | 'unavailable';

interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user?: AuthUser;
  deviceId?: string;
}

interface MeResponse {
  user: AuthUser;
}

interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  pendingDeviceId: string | null;
  error: string | null;
  login: (email: string, password: string) => Promise<void>;
  bootstrap: (
    email: string,
    fullName: string,
    password: string,
    secret: string
  ) => Promise<void>;
  logout: () => Promise<void>;
  retry: () => Promise<void>;
  cancelPending: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function loadCurrentUser(accessToken: string): Promise<AuthUser> {
  const result = await apiRequest<MeResponse>('/auth/me', {
    token: accessToken
  });

  return result.user;
}

export function AuthProvider({ children }: React.PropsWithChildren) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [pendingDeviceId, setPendingDeviceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const initialize = useCallback(async () => {
    try {
      const setup = await apiRequest<{ setupRequired: boolean }>(
        '/auth/setup-status'
      );

      if (setup.setupRequired) {
        await clearTokens();
        setUser(null);
        setStatus('setup');
        return;
      }

      const pendingId = await getPendingDeviceId();

      if (pendingId) {
        setPendingDeviceId(pendingId);
        setStatus('pending');
        return;
      }

      const refreshToken = await getRefreshToken();
      let accessToken = await getAccessToken();

      if (accessToken) {
        try {
          const currentUser = await loadCurrentUser(accessToken);
          setUser(currentUser);
          setStatus('signedIn');
          return;
        } catch (requestError) {
          if (!(requestError instanceof ApiError) ||
              requestError.status !== 401) {
            throw requestError;
          }
        }
      }

      if (!refreshToken) {
        await clearTokens();
        setUser(null);
        setStatus('signedOut');
        return;
      }

      const refreshed = await apiRequest<TokenResponse>('/auth/refresh', {
        method: 'POST',
        body: { refreshToken }
      });

      await saveTokens(refreshed.accessToken, refreshed.refreshToken);

      accessToken = refreshed.accessToken;

      const currentUser = await loadCurrentUser(accessToken);

      setUser(currentUser);
      setStatus('signedIn');
    } catch (requestError) {
      if (
        requestError instanceof ApiError &&
        requestError.status === 401
      ) {
        await clearTokens();
        setUser(null);
        setStatus('signedOut');
        return;
      }

      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to initialize CaféNexus.'
      );

      setStatus('unavailable');
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => initialize());
  }, [initialize]);

  const login = useCallback(async (
    email: string,
    password: string
  ) => {
    setError(null);

    try {
      const device = await getDevicePayload();

      const result = await apiRequest<TokenResponse>('/auth/login', {
        method: 'POST',
        body: {
          email: email.trim().toLowerCase(),
          password,
          device
        }
      });

      await saveTokens(result.accessToken, result.refreshToken);
      await clearPendingDeviceId();

      const currentUser = await loadCurrentUser(result.accessToken);

      setPendingDeviceId(null);
      setUser(currentUser);
      setStatus('signedIn');
    } catch (requestError) {
      if (
        requestError instanceof ApiError &&
        requestError.code === 'DEVICE_PENDING_APPROVAL'
      ) {
        const deviceId = (
          requestError.details as { deviceId?: string } | undefined
        )?.deviceId;

        // The backend response carries deviceId at the top level.
        // Recover it from the structured API error when supplied.
        if (deviceId) {
          await savePendingDeviceId(deviceId);
          setPendingDeviceId(deviceId);
          setStatus('pending');
        }

        throw requestError;
      }

      throw requestError;
    }
  }, []);

  const bootstrap = useCallback(async (
    email: string,
    fullName: string,
    password: string,
    secret: string
  ) => {
    setError(null);

    const device = await getDevicePayload();

    const result = await apiRequest<TokenResponse>('/auth/bootstrap', {
      method: 'POST',
      headers: {
        'x-bootstrap-secret': secret
      },
      body: {
        email: email.trim().toLowerCase(),
        fullName: fullName.trim(),
        password,
        device
      }
    });

    await saveTokens(result.accessToken, result.refreshToken);
    await clearPendingDeviceId();

    const currentUser = result.user ??
      await loadCurrentUser(result.accessToken);

    setPendingDeviceId(null);
    setUser(currentUser);
    setStatus('signedIn');
  }, []);

  const logout = useCallback(async () => {
    const accessToken = await getAccessToken();

    try {
      if (accessToken) {
        await apiRequest<void>('/auth/logout', {
          method: 'POST',
          token: accessToken
        });
      }
    } finally {
      await clearTokens();
      await clearPendingDeviceId();

      setUser(null);
      setPendingDeviceId(null);
      setStatus('signedOut');
    }
  }, []);

  const cancelPending = useCallback(async () => {
    await clearPendingDeviceId();
    setPendingDeviceId(null);
    setStatus('signedOut');
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    user,
    pendingDeviceId,
    error,
    login,
    bootstrap,
    logout,
    retry: initialize,
    cancelPending
  }), [
    status,
    user,
    pendingDeviceId,
    error,
    login,
    bootstrap,
    logout,
    initialize,
    cancelPending
  ]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }

  return context;
}
