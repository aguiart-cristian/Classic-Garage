/* eslint-disable no-restricted-globals */
/**
 * Service Worker do Classic Garage (100% local-first, seguro e versionado).
 *
 * Estratégias:
 * - Precache: shell da aplicação, JS/CSS do build, manifesto e ícones.
 * - Navegação (request.mode === 'navigate'): Network-first com fallback para index.html em cache.
 * - Recursos estáticos da mesma origem: Cache-first (atualiza em cache somente respostas ok/basic).
 *
 * Exclusões de segurança (NUNCA cacheados):
 * - Requisições não-GET.
 * - Qualquer origem externa (incluindo APIs de IA, Google Gemini, OpenAI, sites externos).
 * - Requisições com cabeçalho Authorization ou x-goog-api-key.
 * - O próprio arquivo sw.js.
 * - Nunca toca no IndexedDB.
 *
 * Atualização segura:
 * - Nunca força skipWaiting automaticamente durante install quando já existe um controller ativo,
 *   evitando recarregar a aplicação enquanto o usuário edita registros.
 * - A troca ocorre apenas quando o usuário confirma (mensagem { type: 'SKIP_WAITING' }).
 * - Caches antigos são removidos SOMENTE durante activate (após o novo worker assumir).
 */

const CACHE_PREFIX = 'classic-garage-cache-';
const PRECACHE = __PRECACHE_LIST__;
const VERSION = __BUILD_VERSION__;
const CACHE_NAME = CACHE_PREFIX + VERSION;

function hasSensitiveHeaders(request) {
  try {
    return (
      request.headers.has('authorization') ||
      request.headers.has('x-goog-api-key') ||
      request.headers.has('x-api-key')
    );
  } catch {
    return false;
  }
}

function shouldHandleRequest(request, scopeOrigin) {
  if (!request || request.method !== 'GET') return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  // Nunca intercepta origens externas (ex.: APIs de IA)
  if (url.origin !== scopeOrigin) return false;
  // Nunca cacheia requisições com credenciais/chaves
  if (hasSensitiveHeaders(request)) return false;
  // Nunca cacheia o próprio service worker nem rotas serverless /api/*
  if (url.pathname.endsWith('/sw.js') || url.pathname === '/sw.js') return false;
  if (url.pathname.startsWith('/api/')) return false;
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const uniqueUrls = Array.from(new Set(PRECACHE));
      const CONCURRENCY = 6;
      let cursor = 0;

      const fetchAndCache = async (entry) => {
        const isAsset = /\.(js|css)$/i.test(entry);
        const maxAttempts = isAsset ? 2 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            const req = new Request(entry, { cache: 'reload' });
            const res = await fetch(req);
            if (res && res.ok) {
              await cache.put(entry, res);
              return;
            }
          } catch {
            // Retry once for JS/CSS chunks on unstable mobile/iPad connections
          }
        }
      };

      const workers = Array.from({ length: Math.min(CONCURRENCY, uniqueUrls.length) }, async () => {
        while (cursor < uniqueUrls.length) {
          const entry = uniqueUrls[cursor++];
          await fetchAndCache(entry);
        }
      });
      await Promise.all(workers);

      // Garante que o shell essencial foi salvo antes de concluir
      const hasShell = (await cache.match('index.html')) || (await cache.match('./'));
      if (!hasShell) {
        await cache.addAll(['./', 'index.html']).catch(() => {});
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!shouldHandleRequest(request, self.location.origin)) return;

  // Navegação: Network-first com fallback seguro para o shell em cache
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(request);
          if (networkRes && networkRes.ok && networkRes.type === 'basic') {
            const cache = await caches.open(CACHE_NAME);
            cache.put('index.html', networkRes.clone()).catch(() => {});
          }
          return networkRes;
        } catch {
          const cache = await caches.open(CACHE_NAME);
          return (
            (await cache.match('index.html')) ||
            (await cache.match('./')) ||
            (await caches.match('index.html')) ||
            new Response(
              '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Classic Garage — Offline</title><body style="background:#0e1116;color:#e6ebf2;font-family:system-ui;padding:24px"><h1>Classic Garage</h1><p>Você está offline e a página ainda não foi armazenada em cache. Reconecte-se uma vez para preparar o modo offline.</p></body></html>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
            )
          );
        }
      })(),
    );
    return;
  }

  // Ativos estáticos da mesma origem: Cache-first
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: false });
      if (cached) return cached;

      try {
        const networkRes = await fetch(request);
        if (networkRes && networkRes.ok && networkRes.type === 'basic') {
          cache.put(request, networkRes.clone()).catch(() => {});
        }
        return networkRes;
      } catch {
        const fallback = await cache.match(request, { ignoreSearch: true });
        if (fallback) return fallback;
        throw new Error('Recurso indisponível offline.');
      }
    })(),
  );
});
