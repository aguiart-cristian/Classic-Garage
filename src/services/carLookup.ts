/**
 * Cliente de pesquisa de ficha técnica com cache local (localStorage + memória).
 * Chama POST /api/car-lookup (Vercel Function) e faz fallback seguro para preenchimento manual
 * quando offline, sem chave configurada ou fora da Vercel.
 */
import type { CarLookupResponse, CarLookupResult } from '../types';

const STORAGE_KEY = 'classic-garage:car-lookup-cache:v1';
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 dias
const MAX_LOCAL_ENTRIES = 60;

interface LocalCacheEntry {
  data: CarLookupResult;
  savedAt: number;
}

const memoryCache = new Map<string, LocalCacheEntry>();

/** Normaliza a consulta do usuário (minúsculas, sem acentos, espaços extras removidos). */
export function normalizeCarQuery(query: string): string {
  return String(query || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function readLocalStorageMap(): Record<string, LocalCacheEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LocalCacheEntry>) : {};
  } catch {
    return {};
  }
}

function writeLocalStorageMap(map: Record<string, LocalCacheEntry>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignora se quota cheia ou indisponível */
  }
}

export function getCachedCarLookup(query: string, now = Date.now()): CarLookupResult | null {
  const key = normalizeCarQuery(query);
  if (!key) return null;

  const mem = memoryCache.get(key);
  if (mem) {
    if (now - mem.savedAt <= CACHE_TTL_MS) return mem.data;
    memoryCache.delete(key);
  }

  const stored = readLocalStorageMap();
  const entry = stored[key];
  if (!entry) return null;
  if (now - entry.savedAt > CACHE_TTL_MS) {
    delete stored[key];
    writeLocalStorageMap(stored);
    return null;
  }
  memoryCache.set(key, entry);
  return entry.data;
}

export function setCachedCarLookup(query: string, data: CarLookupResult, now = Date.now()): void {
  const key = normalizeCarQuery(query);
  if (!key) return;
  const entry: LocalCacheEntry = { data, savedAt: now };
  memoryCache.set(key, entry);

  const stored = readLocalStorageMap();
  stored[key] = entry;
  const keys = Object.keys(stored);
  if (keys.length > MAX_LOCAL_ENTRIES) {
    keys
      .sort((a, b) => (stored[a].savedAt ?? 0) - (stored[b].savedAt ?? 0))
      .slice(0, keys.length - MAX_LOCAL_ENTRIES)
      .forEach((oldKey) => delete stored[oldKey]);
  }
  writeLocalStorageMap(stored);
}

export function clearCarLookupCache(): void {
  memoryCache.clear();
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignora */
  }
}

/**
 * Pesquisa a ficha técnica provável de um veículo.
 * 1) Reaproveita cache local se já consultado.
 * 2) Consulta `POST /api/car-lookup` (Vercel).
 * 3) Em qualquer indisponibilidade, devolve `{ fallbackManual: true, reason }` sem lançar exceção.
 */
export async function lookupCarSpec(
  query: string,
  opts: { fetchImpl?: typeof fetch; skipCache?: boolean } = {},
): Promise<CarLookupResponse> {
  const normalized = normalizeCarQuery(query);
  if (normalized.length < 2) {
    return {
      fallbackManual: true,
      source: 'manual',
      reason: 'Digite o nome e ano do carro (ex.: "Gol G5 1.6 Power 2011") ou preencha manualmente.',
    };
  }

  if (!opts.skipCache) {
    const localHit = getCachedCarLookup(normalized);
    if (localHit) {
      return {
        fallbackManual: false,
        cached: true,
        source: 'local-cache',
        data: localHit,
      };
    }
  }

  const doFetch = opts.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return {
      fallbackManual: true,
      source: 'manual',
      reason: 'Consulta de rede indisponível neste ambiente. Preencha os dados manualmente.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await doFetch('/api/car-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query.trim() }),
      signal: controller.signal,
    });

    const contentType = res.headers?.get?.('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        fallbackManual: true,
        source: 'manual',
        reason:
          'A rota /api/car-lookup não está ativa neste ambiente local (funciona no deploy da Vercel). Preencha manualmente ou teste com vercel dev.',
      };
    }

    const body = (await res.json()) as Partial<CarLookupResult> & {
      fallbackManual?: boolean;
      reason?: string;
      cached?: boolean;
    };

    if (body.fallbackManual || !body.brand || !body.model || !body.equipment) {
      return {
        fallbackManual: true,
        source: 'manual',
        reason:
          body.reason ||
          'Não foi possível completar a pesquisa automática agora. Você pode preencher os dados manualmente.',
      };
    }

    const result: CarLookupResult = {
      brand: body.brand,
      model: body.model,
      version: body.version || '',
      year: typeof body.year === 'number' ? body.year : null,
      engine: body.engine || '',
      fuel: body.fuel || '',
      transmission: body.transmission === 'automatic' ? 'automatic' : 'manual',
      timingSystem: body.timingSystem === 'chain' ? 'chain' : 'belt',
      equipment: body.equipment,
      summary: body.summary || '',
    };

    setCachedCarLookup(normalized, result);
    return {
      fallbackManual: false,
      cached: Boolean(body.cached),
      source: body.cached ? 'server-cache' : 'api',
      data: result,
    };
  } catch {
    return {
      fallbackManual: true,
      source: 'manual',
      reason:
        'Sem conexão com o serviço de pesquisa automática. Continue preenchendo os dados manualmente.',
    };
  } finally {
    clearTimeout(timer);
  }
}
