/**
 * Centralized HTTP client for all protected Classic Garage AI endpoints (`/api/*`).
 *
 * - Always sends same-origin cookies (`credentials: 'same-origin'`) and `Content-Type: application/json`.
 * - Enforces request timeout with `AbortController`.
 * - Intercepts HTTP `401` and triggers the single-flight login modal (`requestAiAuthentication`).
 * - After successful authentication, retries the original request AT MOST ONCE.
 */
import { markSessionUnauthenticated, requestAiAuthentication } from './auth';

export const DEFAULT_API_TIMEOUT_MS = 30_000;

export interface ProtectedApiOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  online?: boolean;
}

export type ProtectedApiResult<T = Record<string, unknown>> =
  | {
      ok: true;
      status: number;
      data: T;
    }
  | {
      ok: false;
      status: number;
      authCanceled?: boolean;
      aborted?: boolean;
      offline?: boolean;
      reason: string;
    };

async function performJsonPost(
  endpoint: string,
  body: Record<string, unknown>,
  opts: ProtectedApiOptions,
): Promise<
  | { kind: 'response'; res: Response }
  | { kind: 'error'; aborted: boolean; offline: boolean; reason: string }
> {
  const doFetch = opts.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return {
      kind: 'error',
      aborted: false,
      offline: false,
      reason: 'A conexão com o serviço de IA não está disponível neste ambiente.',
    };
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) {
      return { kind: 'error', aborted: true, offline: false, reason: 'Solicitação cancelada.' };
    }
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await doFetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { kind: 'response', res };
  } catch (err) {
    const isExternalAbort = Boolean(opts.signal?.aborted);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const isOffline = opts.online === false || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (isExternalAbort) {
      return { kind: 'error', aborted: true, offline: false, reason: 'Solicitação cancelada.' };
    }
    if (isOffline) {
      return {
        kind: 'error',
        aborted: false,
        offline: true,
        reason: 'Você está sem conexão com a internet. Os recursos locais e o Modo Manual continuam funcionando normalmente.',
      };
    }
    if (isAbort) {
      return {
        kind: 'error',
        aborted: true,
        offline: false,
        reason: 'A consulta demorou mais que o esperado. Tente novamente ou use o Modo Manual.',
      };
    }
    return {
      kind: 'error',
      aborted: false,
      offline: false,
      reason: 'Não foi possível conectar ao servidor agora. Tente novamente ou use o Modo Manual.',
    };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function postProtectedAiJson<T = Record<string, unknown>>(
  endpoint: string,
  body: Record<string, unknown>,
  opts: ProtectedApiOptions = {},
): Promise<ProtectedApiResult<T>> {
  const isOnline =
    opts.online ?? (typeof navigator === 'undefined' || navigator.onLine !== false);
  if (!isOnline) {
    return {
      ok: false,
      status: 0,
      offline: true,
      reason: 'Sem conexão com a internet. Os demais recursos do Classic Garage continuam funcionando normalmente offline.',
    };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const exec = await performJsonPost(endpoint, body, opts);
    if (exec.kind === 'error') {
      return {
        ok: false,
        status: 0,
        aborted: exec.aborted,
        offline: exec.offline,
        reason: exec.reason,
      };
    }

    const res = exec.res;
    const contentType = res.headers?.get?.('content-type') || '';
    const isJson = contentType.includes('application/json');
    const parsed = isJson ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;

    if (res.status === 401) {
      const serverReason =
        typeof parsed?.reason === 'string' && parsed.reason.trim()
          ? parsed.reason.trim()
          : 'Informe a senha de acesso para utilizar os recursos de IA.';
      markSessionUnauthenticated(serverReason);

      // Retry at most once after user unlocks the session
      if (attempt === 0) {
        const authenticated = await requestAiAuthentication(serverReason);
        if (authenticated) {
          continue;
        }
        return {
          ok: false,
          status: 401,
          authCanceled: true,
          reason: 'Acesso à IA cancelado. Você pode continuar usando o aplicativo normalmente no Modo Manual.',
        };
      }

      return {
        ok: false,
        status: 401,
        reason: serverReason,
      };
    }

    if (!isJson || !parsed) {
      return {
        ok: false,
        status: res.status,
        reason: 'O serviço automático está indisponível neste momento. Use o Modo Manual para continuar.',
      };
    }

    if (!res.ok) {
      const reason =
        typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason.trim()
          : 'Não foi possível concluir a solicitação agora. Tente novamente ou use o Modo Manual.';
      return {
        ok: false,
        status: res.status,
        reason,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed as T,
    };
  }

  return {
    ok: false,
    status: 401,
    reason: 'Não foi possível validar sua sessão. Tente novamente.',
  };
}
