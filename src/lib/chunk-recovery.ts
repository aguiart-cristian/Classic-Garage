/**
 * Helpers for resilient lazy chunk loading after new deployments or offline gaps.
 * Prevents white screens by attempting at most one safe reload (when online)
 * and surfacing a clear pt-BR fallback message when recovery is not possible.
 */
import type { ComponentType } from 'preact';
import { lazy } from 'preact/compat';

const CHUNK_RELOAD_STORAGE_KEY = 'cg_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_ERROR_PATTERNS = [
  /ChunkLoadError/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Loading chunk [\w-]+ failed/i,
  /Unable to preload CSS/i,
  /Recurso indisponível offline/i,
];

export function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const name = err instanceof Error ? err.name : '';
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : typeof (err as { message?: unknown }).message === 'string'
          ? String((err as { message: string }).message)
          : '';
  const combined = `${name} ${message}`.trim();
  if (!combined) return false;
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(combined));
}

export function safeReloadOnceForChunkError(opts?: {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: number;
  online?: boolean;
  reload?: () => void;
}): boolean {
  const online =
    opts?.online ?? (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  if (!online) return false;

  const now = opts?.now ?? Date.now();
  let storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = opts?.storage;
  if (storage === undefined) {
    try {
      storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    } catch {
      storage = null;
    }
  }

  if (storage) {
    try {
      const lastRaw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      const lastAt = lastRaw ? Number(lastRaw) : 0;
      if (Number.isFinite(lastAt) && lastAt > 0 && now - lastAt < CHUNK_RELOAD_COOLDOWN_MS) {
        return false;
      }
      storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
    } catch {
      // Storage unavailable (e.g., restricted private mode) — do not risk reload loops
      return false;
    }
  } else {
    return false;
  }

  const doReload =
    opts?.reload ?? (() => (typeof window !== 'undefined' ? window.location.reload() : undefined));
  doReload();
  return true;
}

export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      if (isChunkLoadError(err)) {
        if (safeReloadOnceForChunkError()) {
          // Keep the Suspense skeleton visible while the browser completes the reload
          return await new Promise<{ default: T }>(() => {});
        }
        const friendly = new Error(
          'Não foi possível carregar esta seção agora. Pode haver uma nova versão publicada ou o módulo ainda não está salvo para uso offline. Seus dados locais permanecem seguros.',
        );
        friendly.name = 'ChunkLoadError';
        throw friendly;
      }
      throw err;
    }
  });
}
