import { useCallback, useEffect, useState } from 'react';

export interface User {
  id: number;
  name: string;
  role: 'fan' | 'admin';
  email?: string;
}

export interface Session {
  token: string;
  user: User;
}

export interface Answer<T> {
  ok: boolean;
  /** 0 when the server couldn't be reached. */
  status: number;
  body: Partial<T> & { error?: string; retryAfter?: number };
}

/** One request to our API. It never throws: a network failure comes back as status 0. */
export async function call<T>(path: string, { method = 'GET', body, token }: { method?: string; body?: unknown; token?: string } = {}): Promise<Answer<T>> {
  try {
    const response = await fetch(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await response.json().catch(() => ({}))) as Answer<T>['body'];
    return { ok: response.ok, status: response.status, body: data };
  } catch {
    const body = { error: "We can't reach the server. Check your connection and try again." };
    return { ok: false, status: 0, body: body as Answer<T>['body'] };
  }
}

const KEY = 'krikbuzz.session';

function saved(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null;
    return session?.token && session.user ? session : null;
  } catch {
    return null;
  }
}

/** Who is signed in. The token is kept in this browser until they log out or it expires. */
export function useSession() {
  const [session, setSession] = useState<Session | null>(saved);

  const change = useCallback((next: Session | null) => {
    // Where the browser blocks site storage, this throws. The session then lasts for this visit.
    try {
      if (next) localStorage.setItem(KEY, JSON.stringify(next));
      else localStorage.removeItem(KEY);
    } catch {
      // nothing to do
    }
    setSession(next);
  }, []);

  // A token that has expired, or was signed with an old secret, is forgotten.
  useEffect(() => {
    const token = saved()?.token;
    if (token) void call('/api/auth/me', { token }).then((answer) => answer.status === 401 && change(null));
  }, [change]);

  return { session, setSession: change };
}
