/**
 * Client-side authentication state & single-flight login modal coordinator.
 *
 * Security guarantees:
 * - Zero tokens or secrets stored in IndexedDB, localStorage, or sessionStorage.
 * - Actual session state lives solely in the server-signed `HttpOnly; SameSite=Strict` cookie.
 * - Single-flight coordination prevents opening multiple login modals or duplicate retries
 *   when several AI requests return HTTP 401 simultaneously.
 */

export type AiAuthStatus = 'unknown' | 'authenticated' | 'unauthenticated';

export interface AiAuthState {
  status: AiAuthStatus;
  configured: boolean;
  expiresAt: number | null;
  modalOpen: boolean;
  promptReason: string | null;
}

const INITIAL_STATE: AiAuthState = {
  status: 'unknown',
  configured: true,
  expiresAt: null,
  modalOpen: false,
  promptReason: null,
};

let state: AiAuthState = { ...INITIAL_STATE };
const listeners = new Set<(next: AiAuthState) => void>();

// Single-flight promise shared across concurrent 401 callers
let pendingAuthPromise: Promise<boolean> | null = null;
let resolvePendingAuth: ((authenticated: boolean) => void) | null = null;

function notify(): void {
  const snapshot = { ...state };
  for (const fn of listeners) fn(snapshot);
}

function updateState(patch: Partial<AiAuthState>): void {
  state = { ...state, ...patch };
  notify();
}

export function getAiAuthState(): AiAuthState {
  return { ...state };
}

export function subscribeAiAuth(listener: (next: AiAuthState) => void): () => void {
  listeners.add(listener);
  listener({ ...state });
  return () => {
    listeners.delete(listener);
  };
}

export function markSessionUnauthenticated(reason?: string): void {
  updateState({
    status: 'unauthenticated',
    expiresAt: null,
    ...(reason ? { promptReason: reason } : {}),
  });
}

export async function checkAiSession(fetchImpl?: typeof fetch): Promise<AiAuthState> {
  const doFetch = fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return getAiAuthState();
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return getAiAuthState();
  }

  try {
    const res = await doFetch('/api/auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return getAiAuthState();
    const data = (await res.json()) as {
      ok?: boolean;
      configured?: boolean;
      authenticated?: boolean;
      expiresAt?: number;
    };
    updateState({
      configured: data.configured !== false,
      status: data.authenticated ? 'authenticated' : 'unauthenticated',
      expiresAt: data.authenticated && typeof data.expiresAt === 'number' ? data.expiresAt : null,
    });
  } catch {
    /* offline or transient failure — keep local app functional */
  }
  return getAiAuthState();
}

export type LoginAttemptResult =
  | { ok: true; expiresAt: number | null }
  | { ok: false; status: number; reason: string };

export async function loginAiSession(
  password: string,
  fetchImpl?: typeof fetch,
): Promise<LoginAttemptResult> {
  const doFetch = fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return {
      ok: false,
      status: 0,
      reason: 'Serviço de autenticação indisponível neste ambiente.',
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      status: 0,
      reason: 'Sem conexão com a internet. Os recursos locais continuam funcionando offline.',
    };
  }

  try {
    const res = await doFetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; authenticated?: boolean; expiresAt?: number; reason?: string }
      | null;

    if (!res.ok || !data?.ok || !data.authenticated) {
      return {
        ok: false,
        status: res.status,
        reason: data?.reason || 'Não foi possível autenticar agora. Tente novamente.',
      };
    }

    updateState({
      status: 'authenticated',
      configured: true,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : null,
      promptReason: null,
    });
    return {
      ok: true,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : null,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      reason: 'Não foi possível conectar ao servidor agora. Verifique sua internet e tente novamente.',
    };
  }
}

export type LogoutAttemptResult =
  | { ok: true }
  | { ok: false; offline: boolean; reason: string };

export async function logoutAiSession(fetchImpl?: typeof fetch): Promise<LogoutAttemptResult> {
  const doFetch = fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return {
      ok: false,
      offline: false,
      reason:
        'Não foi possível confirmar o encerramento da sessão no servidor. O cookie seguro pode continuar ativo neste navegador.',
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      offline: true,
      reason:
        'Sem conexão com a internet. Não foi possível confirmar o encerramento da sessão no servidor; o cookie seguro pode continuar ativo neste navegador até você sair online.',
    };
  }

  try {
    const res = await doFetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; reason?: string } | null;
    if (!res.ok || data?.ok === false) {
      return {
        ok: false,
        offline: false,
        reason:
          data?.reason ||
          'Não foi possível confirmar o encerramento da sessão no servidor. O cookie seguro pode continuar ativo neste navegador; tente novamente.',
      };
    }

    updateState({
      status: 'unauthenticated',
      expiresAt: null,
      modalOpen: false,
      promptReason: null,
    });
    return { ok: true };
  } catch {
    return {
      ok: false,
      offline: false,
      reason:
        'Não foi possível conectar ao servidor para encerrar a sessão. O cookie seguro pode continuar ativo neste navegador; tente novamente quando a conexão voltar.',
    };
  }
}

/**
 * Opens the shared authentication modal (single-flight).
 * Concurrent callers share the exact same promise so only one modal ever opens.
 */
export function requestAiAuthentication(reason?: string): Promise<boolean> {
  if (pendingAuthPromise) {
    return pendingAuthPromise;
  }

  pendingAuthPromise = new Promise<boolean>((resolve) => {
    resolvePendingAuth = resolve;
    updateState({
      modalOpen: true,
      promptReason: reason || 'Informe a senha de acesso para utilizar os recursos de IA.',
    });
  });

  return pendingAuthPromise;
}

/** Convenience alias for opening the modal manually from Settings. */
export function openAiAuthModal(reason?: string): Promise<boolean> {
  return requestAiAuthentication(reason);
}

/** Completes the active authentication prompt (called by `AiAuthModal`). */
export function completeAiAuthModal(authenticated: boolean): void {
  const resolver = resolvePendingAuth;
  resolvePendingAuth = null;
  pendingAuthPromise = null;
  updateState({
    modalOpen: false,
    promptReason: null,
    ...(authenticated ? { status: 'authenticated' } : {}),
  });
  if (resolver) resolver(authenticated);
}

/** Resets in-memory auth state between unit tests. */
export function __resetAiAuthStateForTests(): void {
  state = { ...INITIAL_STATE };
  pendingAuthPromise = null;
  resolvePendingAuth = null;
  listeners.clear();
}
