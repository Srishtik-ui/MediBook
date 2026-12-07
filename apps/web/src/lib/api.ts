export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface RefreshedSession<U = unknown> {
  accessToken: string;
  user: U;
}

let inMemoryAccessToken: string | null = null;
let refreshPromise: Promise<RefreshedSession | null> | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

/**
 * Deduplicates concurrent /auth/refresh calls (including React StrictMode double-mounts)
 * so refresh token rotation never triggers false reuse revocation.
 */
export async function refreshSession<U = unknown>(): Promise<RefreshedSession<U> | null> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'include',
        });
        if (!res.ok) {
          inMemoryAccessToken = null;
          return null;
        }
        const data = (await res.json()) as RefreshedSession;
        inMemoryAccessToken = data.accessToken;
        return data;
      } catch {
        inMemoryAccessToken = null;
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise as Promise<RefreshedSession<U> | null>;
}

async function refreshAccessToken(): Promise<string | null> {
  const refreshed = await refreshSession();
  return refreshed?.accessToken ?? null;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuthRefresh?: boolean } = {},
): Promise<T> {
  const { skipAuthRefresh, headers: customHeaders, ...rest } = options;

  const buildHeaders = (token: string | null): Headers => {
    const h = new Headers(customHeaders);
    if (!h.has('Content-Type') && rest.body !== undefined) {
      h.set('Content-Type', 'application/json');
    }
    if (token) {
      h.set('Authorization', `Bearer ${token}`);
    }
    return h;
  };

  let res = await fetch(`/api/v1${path}`, {
    ...rest,
    credentials: 'include',
    headers: buildHeaders(inMemoryAccessToken),
  });

  if (res.status === 401 && !skipAuthRefresh) {
    const nextToken = await refreshAccessToken();
    if (nextToken) {
      res = await fetch(`/api/v1${path}`, {
        ...rest,
        credentials: 'include',
        headers: buildHeaders(nextToken),
      });
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const errObj = data?.error;
    throw new ApiError(
      res.status,
      errObj?.code ?? 'REQUEST_FAILED',
      errObj?.message ?? 'Request failed',
      errObj?.details,
    );
  }

  return data as T;
}
