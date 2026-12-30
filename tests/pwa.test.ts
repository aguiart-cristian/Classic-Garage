import { beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../public/manifest.webmanifest?raw';
import swTemplate from '../src/sw/sw-template.js?raw';
import {
  CACHE_PREFIX,
  detectPlatform,
  getInstallInstructions,
  getObsoleteCaches,
  isRunningStandalone,
  makeCacheName,
  shouldCacheRequest,
} from '../src/lib/pwa';
import {
  __resetPWAStateForTests,
  applyUpdate,
  dismissUpdateBanner,
  getPWAState,
  registerServiceWorker,
} from '../src/services/pwa';

beforeEach(() => {
  __resetPWAStateForTests();
  vi.unstubAllGlobals();
});

describe('manifest & icon configuration', () => {
  it('defines a valid Classic Garage web app manifest with required icons and shortcuts', () => {
    const parsed = JSON.parse(manifest);

    expect(parsed.name).toBe('Classic Garage');
    expect(parsed.short_name).toBe('Classic Garage');
    expect(parsed.display).toBe('standalone');
    expect(parsed.start_url).toBe('./');
    expect(parsed.lang).toBe('pt-BR');
    expect(parsed.background_color).toBe('#0e1116');
    expect(parsed.theme_color).toBe('#0e1116');
    expect(Array.isArray(parsed.icons)).toBe(true);
    expect(parsed.icons.length).toBeGreaterThanOrEqual(3);

    const icon192 = parsed.icons.find((i: { sizes: string; purpose: string }) => i.sizes === '192x192');
    const icon512 = parsed.icons.find((i: { sizes: string; purpose: string }) => i.sizes === '512x512' && i.purpose === 'any');
    const maskable = parsed.icons.find((i: { sizes: string; purpose: string }) => i.sizes === '512x512' && i.purpose === 'maskable');
    expect(icon192).toBeTruthy();
    expect(icon512).toBeTruthy();
    expect(maskable).toBeTruthy();
    expect(Array.isArray(parsed.shortcuts)).toBe(true);
    expect(parsed.shortcuts.length).toBe(3);
  });
});

describe('service worker template & caching policy', () => {
  it('uses versioned cache names, cleans obsolete caches, and respects SKIP_WAITING', () => {
    expect(swTemplate).toContain('__PRECACHE_LIST__');
    expect(swTemplate).toContain('__BUILD_VERSION__');
    expect(swTemplate).toContain(CACHE_PREFIX);
    expect(swTemplate).toContain("addEventListener('install'");
    expect(swTemplate).toContain("addEventListener('activate'");
    expect(swTemplate).toContain("addEventListener('fetch'");
    expect(swTemplate).toContain("type === 'SKIP_WAITING'");
    expect(swTemplate).toContain("request.mode === 'navigate'");
    expect(swTemplate).toContain('caches.delete(key)');

    expect(makeCacheName('1.0.0-abc')).toBe(`${CACHE_PREFIX}1.0.0-abc`);
    expect(
      getObsoleteCaches(
        [`${CACHE_PREFIX}old1`, `${CACHE_PREFIX}new`, 'other-app-cache'],
        'new',
      ),
    ).toEqual([`${CACHE_PREFIX}old1`]);
  });

  it('never caches external AI endpoints, auth headers, non-GET requests, or sw.js', () => {
    const origin = 'http://127.0.0.1:4173';
    expect(shouldCacheRequest({ url: `${origin}/assets/index.js`, method: 'GET', scopeOrigin: origin })).toBe(true);
    expect(shouldCacheRequest({ url: `${origin}/manifest.webmanifest`, method: 'GET', scopeOrigin: origin })).toBe(true);
    expect(shouldCacheRequest({ url: `${origin}/icons/icon-192.png`, method: 'GET', scopeOrigin: origin })).toBe(true);

    // Bloqueios de segurança
    expect(shouldCacheRequest({ url: `${origin}/sw.js`, method: 'GET', scopeOrigin: origin })).toBe(false);
    expect(shouldCacheRequest({ url: `${origin}/api/data`, method: 'POST', scopeOrigin: origin })).toBe(false);
    expect(
      shouldCacheRequest({
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent',
        method: 'GET',
        scopeOrigin: origin,
      }),
    ).toBe(false);
    expect(
      shouldCacheRequest({
        url: 'https://api.openai.com/v1/chat/completions',
        method: 'GET',
        scopeOrigin: origin,
      }),
    ).toBe(false);
    expect(
      shouldCacheRequest({
        url: `${origin}/assets/x.js`,
        method: 'GET',
        scopeOrigin: origin,
        headers: { Authorization: 'Bearer secret' },
      }),
    ).toBe(false);
    expect(
      shouldCacheRequest({
        url: `${origin}/assets/x.js`,
        method: 'GET',
        scopeOrigin: origin,
        headers: { 'x-goog-api-key': 'AIzaSecret' },
      }),
    ).toBe(false);
  });
});

describe('platform, install detection & graceful SW fallback', () => {
  it('detects platform, standalone mode, and provides tailored manual instructions', () => {
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android');
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('ios');
    // iPadOS Safari reports desktop MacIntel + touch points > 1
    expect(
      detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', {
        platform: 'MacIntel',
        maxTouchPoints: 5,
      }),
    ).toBe('ios');
    expect(
      detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', {
        platform: 'MacIntel',
        maxTouchPoints: 0,
      }),
    ).toBe('desktop');
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');

    expect(isRunningStandalone({ displayModeStandalone: true })).toBe(true);
    expect(isRunningStandalone({ navigatorStandalone: true })).toBe(true);
    expect(isRunningStandalone({ displayModeStandalone: false, navigatorStandalone: false })).toBe(false);

    expect(getInstallInstructions('android').steps.length).toBeGreaterThan(0);
    const iosGuide = getInstallInstructions('ios');
    expect(iosGuide.title).toContain('Safari');
    expect(iosGuide.steps.join(' ')).toContain('Compartilhar');
    expect(iosGuide.steps.join(' ')).toContain('Adicionar à Tela de Início');
    expect(getInstallInstructions('desktop').steps.length).toBeGreaterThan(0);
  });

  it('handles missing Service Worker API gracefully without throwing', async () => {
    vi.stubGlobal('navigator', { userAgent: 'TestBrowser' });
    const reg = await registerServiceWorker({ enabled: true });
    expect(reg).toBeNull();
    expect(getPWAState().swSupported).toBe(false);
    expect(getPWAState().swStatus).toBe('unsupported');
  });

  it('detects waiting update and sends SKIP_WAITING only when user explicitly applies', async () => {
    const postMessage = vi.fn();
    const fakeWaiting = { state: 'installed', postMessage, addEventListener: vi.fn() } as unknown as ServiceWorker;
    const fakeReg = {
      waiting: fakeWaiting,
      active: { state: 'activated' },
      installing: null,
      addEventListener: vi.fn(),
      update: vi.fn(async () => {}),
    } as unknown as ServiceWorkerRegistration;

    const swContainer = {
      controller: { state: 'activated' },
      register: vi.fn(async () => fakeReg),
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', serviceWorker: swContainer });

    const reg = await registerServiceWorker({ enabled: true });
    expect(reg).toBe(fakeReg);
    expect(getPWAState().updateReady).toBe(true);
    expect(getPWAState().swStatus).toBe('update-ready');
    // Não envia SKIP_WAITING automaticamente!
    expect(postMessage).not.toHaveBeenCalled();

    // Usuário clica em "Depois"
    dismissUpdateBanner();
    expect(getPWAState().updateDismissed).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();

    // Usuário confirma explicitamente "Atualizar agora"
    expect(applyUpdate()).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });
});
