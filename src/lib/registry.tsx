import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Bootstrap, User } from '../../shared/types';

type Session = { user?: User; demo: boolean; users: User[] };

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly path?: string[]) { super(message); }
}

interface RegistryContextValue {
  data?: Bootstrap;
  session?: Session;
  error: string;
  refresh: () => Promise<void>;
  switchSession: (userId: string) => Promise<void>;
  signOut: () => Promise<void>;
}
const RegistryContext = createContext<RegistryContextValue | undefined>(undefined);

export function RegistryProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<Bootstrap>();
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState('');
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const current = await api<Session>('/api/session', undefined, 'GET');
      const payload = current.user ? await api<Bootstrap>('/api/bootstrap', undefined, 'GET') : undefined;
      if (request !== generation.current) return;
      setSession(current);
      setData(payload);
      setError('');
    } catch (e) {
      if (request !== generation.current) return;
      if (e instanceof ApiError && e.status === 401) {
        setSession((current) => current && { ...current, user: undefined });
        setData(undefined);
      }
      setError((e as Error).message);
    }
  }, []);

  const switchSession = async (userId: string) => {
    generation.current++;
    if (!userId) return;
    try { await api('/api/session/switch', { userId }); await refresh(); }
    catch (e) { setError((e as Error).message); }
  };

  const signOut = async () => {
    generation.current++;
    try { await api('/api/session/logout', {}); await refresh(); }
    catch (e) { setError((e as Error).message); }
  };

  useEffect(() => { void refresh(); }, [refresh]);

  return <RegistryContext.Provider value={{ data, session, error, refresh, switchSession, signOut }}>{children}</RegistryContext.Provider>;
}

export function useRegistry() {
  const context = useContext(RegistryContext);
  if (!context) throw new Error('Registry provider is missing.');
  return context;
}

export async function api<T = unknown>(path: string, body?: unknown, method = 'POST', signal?: AbortSignal, requestId?: string): Promise<T> {
  const response = await fetch(path, {
    method, signal, credentials: 'same-origin',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(requestId ? { 'idempotency-key': requestId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(json.error ?? `Request failed (${response.status})`, response.status, json.path);
  return json as T;
}
