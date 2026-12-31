/**
 * Shared scroll-and-highlight helper for Global Search (`?highlight=<id>`).
 * Respects `prefers-reduced-motion` and works cleanly with async/lazy/virtualized lists.
 */
import { useEffect } from 'preact/hooks';
import { setQueryParam } from '../state/hooks';

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function highlightElementBySearchId(
  id: string,
  onBeforeLocate?: (id: string) => void,
): () => void {
  let cancelled = false;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;

  onBeforeLocate?.(id);

  const tryFind = () => {
    if (cancelled) return;
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(id)
        : id.replace(/"/g, '\\"');
    const el = document.querySelector<HTMLElement>(`[data-search-id="${escaped}"]`);
    if (el) {
      const virtualScroller = el.closest<HTMLElement>('.virtual-scroll-container');
      if (virtualScroller) {
        // Avoid fighting TanStack Virtual with smooth scrollIntoView on Safari/iPadOS
        virtualScroller.scrollIntoView({ behavior: 'auto', block: 'nearest' });
        el.scrollIntoView({ behavior: 'auto', block: 'nearest' });
      } else {
        el.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'center',
        });
      }
      el.classList.remove('search-highlight-pulse');
      // Force reflow so repeat highlights re-trigger cleanly
      void el.offsetWidth;
      el.classList.add('search-highlight-pulse');
      pulseTimer = setTimeout(() => {
        el.classList.remove('search-highlight-pulse');
      }, 2000);
      setQueryParam('highlight', null);
      return;
    }
    attempts += 1;
    if (attempts < 25) {
      retryTimer = setTimeout(tryFind, 120);
    }
  };

  retryTimer = setTimeout(tryFind, 60);

  return () => {
    cancelled = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (pulseTimer) clearTimeout(pulseTimer);
  };
}

export function useSearchHighlight(
  query?: URLSearchParams,
  onBeforeLocate?: (id: string) => void,
  options?: { ready?: boolean },
): void {
  const targetId = query?.get('highlight') || '';
  const ready = options?.ready ?? true;
  useEffect(() => {
    if (!targetId || !ready) return;
    return highlightElementBySearchId(targetId, onBeforeLocate);
  }, [targetId, ready]);
}
