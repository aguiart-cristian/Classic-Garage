import { afterEach, describe, expect, it, vi } from 'vitest';
import swTemplate from '../src/sw/sw-template.js?raw';
import viteConfig from '../vite.config.ts?raw';
import { isChunkLoadError, safeReloadOnceForChunkError } from '../src/lib/chunk-recovery';
import { highlightElementBySearchId } from '../src/lib/scroll-highlight';
import { compressCanvasToBudget } from '../src/services/media';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Production hardening — chunk recovery & PWA precache', () => {
  it('detects dynamic import failures across Chromium, Safari, Firefox, and offline SW errors', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/Foo.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    const chunkErr = new Error('Loading chunk 42 failed.');
    chunkErr.name = 'ChunkLoadError';
    expect(isChunkLoadError(chunkErr)).toBe(true);
    expect(isChunkLoadError(new Error('Recurso indisponível offline.'))).toBe(true);
    expect(isChunkLoadError(new Error('Erro comum de validação'))).toBe(false);
  });

  it('reloads at most once within cooldown when online and never reloads offline', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const reload = vi.fn();

    // Offline -> never reloads
    expect(safeReloadOnceForChunkError({ storage, now: 1_000, online: false, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();

    // Online -> reloads once and records timestamp
    expect(safeReloadOnceForChunkError({ storage, now: 20_000, online: true, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Repeat within 15s cooldown -> blocked (no reload loop)
    expect(safeReloadOnceForChunkError({ storage, now: 25_000, online: true, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires -> allowed once again
    expect(safeReloadOnceForChunkError({ storage, now: 40_000, online: true, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('keeps SW security exclusions and precaches all Vite bundle files with bounded concurrency', () => {
    expect(viteConfig).toContain('Object.keys(bundle)');
    expect(viteConfig).toContain('__PRECACHE_LIST__');
    expect(swTemplate).toContain("url.pathname.startsWith('/api/')");
    expect(swTemplate).toContain("url.pathname === '/sw.js'");
    expect(swTemplate).toContain('CONCURRENCY = 6');
    expect(swTemplate).toContain('maxAttempts = isAsset ? 2 : 1');
  });
});

describe('Production hardening — Safari WebP -> PNG silent fallback in Visual Scanner compression', () => {
  it('immediately disables WebP when encoder silently returns PNG and converges below 400 KB with JPEG', async () => {
    const calls: { side: number; mime: string; q: number }[] = [];
    const encoder = vi.fn(async (side: number, mime: 'image/webp' | 'image/jpeg', q: number) => {
      calls.push({ side, mime, q });
      if (mime === 'image/webp') {
        // Simulate Safari returning an oversized PNG blob when asked for image/webp
        return new Blob([new Uint8Array(950_000)], { type: 'image/png' });
      }
      // Realistic JPEG shrinks with dimension & quality
      const bytes = Math.round((side * side * (q + 0.15)) / 1.35);
      return new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
    });

    const out = await compressCanvasToBudget(encoder, 400 * 1024);

    // WebP was probed ONLY ONCE (zero repeated wasted PNG encodes)
    expect(calls.filter((c) => c.mime === 'image/webp').length).toBe(1);
    expect(out.mime).toBe('image/jpeg');
    expect(out.blob.type).toBe('image/jpeg');
    expect(out.blob.size).toBeLessThanOrEqual(400 * 1024);
  });

  it('picks smaller JPEG when valid WebP exceeds maxBytes', async () => {
    const encoder = vi.fn(async (_side: number, mime: 'image/webp' | 'image/jpeg', _q: number) => {
      if (mime === 'image/webp') {
        return new Blob([new Uint8Array(480_000)], { type: 'image/webp' });
      }
      return new Blob([new Uint8Array(280_000)], { type: 'image/jpeg' });
    });

    const out = await compressCanvasToBudget(encoder, 400 * 1024);
    expect(out.mime).toBe('image/jpeg');
    expect(out.blob.size).toBe(280_000);
  });
});

describe('Production hardening — Global Search highlight inside virtualized lists', () => {
  it('waits for delayed DOM mount, avoids smooth scroll inside .virtual-scroll-container, and pulses element', () => {
    vi.useFakeTimers();

    const classSet = new Set<string>();
    const scrollerScroll = vi.fn();
    const elScroll = vi.fn();
    const scroller = { scrollIntoView: scrollerScroll };
    const el = {
      offsetWidth: 100,
      scrollIntoView: elScroll,
      closest: (sel: string) => (sel === '.virtual-scroll-container' ? scroller : null),
      classList: {
        add: (c: string) => classSet.add(c),
        remove: (c: string) => classSet.delete(c),
      },
    };

    let mounted = false;
    vi.stubGlobal('document', {
      querySelector: (sel: string) => (mounted && sel === '[data-search-id="item-180"]' ? el : null),
    });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal('location', { hash: '#/inspecao/cat/c1?highlight=item-180' });
    vi.stubGlobal('history', { replaceState: vi.fn() });
    vi.stubGlobal('HashChangeEvent', class {});

    const cleanup = highlightElementBySearchId('item-180');

    // First 3 retries happen before lazy/IDB finishes loading
    vi.advanceTimersByTime(400);
    expect(classSet.has('search-highlight-pulse')).toBe(false);

    // Mount item 180 inside VirtualList container
    mounted = true;
    vi.advanceTimersByTime(200);

    expect(scrollerScroll).toHaveBeenCalledWith({ behavior: 'auto', block: 'nearest' });
    expect(elScroll).toHaveBeenCalledWith({ behavior: 'auto', block: 'nearest' });
    expect(classSet.has('search-highlight-pulse')).toBe(true);

    // Pulse clears cleanly after 2000ms
    vi.advanceTimersByTime(2000);
    expect(classSet.has('search-highlight-pulse')).toBe(false);
    cleanup();
  });
});
