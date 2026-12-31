/**
 * Cliente de pesquisa de ficha técnica com cache local (localStorage + memória).
 * Chama POST /api/car-lookup (Vercel Function) e faz fallback seguro para preenchimento manual
 * quando offline, sem chave configurada ou fora da Vercel.
 * Nunca armazena erros ou respostas `fallbackManual: true` no cache.
 */
import type { CarLookupResponse, CarLookupResult, VehicleEquipmentFlags } from '../types';
import { postProtectedAiJson } from './apiClient';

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

function isValidCarLookupResult(data: unknown): data is CarLookupResult {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<CarLookupResult>;
  return Boolean(
    typeof d.brand === 'string' &&
      d.brand.trim() &&
      typeof d.model === 'string' &&
      d.model.trim() &&
      d.equipment &&
      typeof d.equipment === 'object',
  );
}

function normalizeEquipmentFlags(raw: Partial<VehicleEquipmentFlags>): VehicleEquipmentFlags {
  return {
    hasAC: Boolean(raw.hasAC),
    hasFrontPowerWindows: Boolean(raw.hasFrontPowerWindows),
    hasRearPowerWindows: Boolean(raw.hasRearPowerWindows),
    hasPowerLocks: Boolean(raw.hasPowerLocks),
    hasRemoteControl: Boolean(raw.hasRemoteControl),
    hasAlarm: Boolean(raw.hasAlarm),
    hasABS: Boolean(raw.hasABS),
    hasUsbCharger: Boolean(raw.hasUsbCharger),
    hasFoldingRearSeat: Boolean(raw.hasFoldingRearSeat),
    hasHubcaps: Boolean(raw.hasHubcaps),
    hasSparkPlugWires: raw.hasSparkPlugWires !== undefined ? Boolean(raw.hasSparkPlugWires) : true,
  };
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
    if (now - mem.savedAt <= CACHE_TTL_MS && isValidCarLookupResult(mem.data)) return mem.data;
    memoryCache.delete(key);
  }

  const stored = readLocalStorageMap();
  const entry = stored[key];
  if (!entry) return null;
  if (now - entry.savedAt > CACHE_TTL_MS || !isValidCarLookupResult(entry.data)) {
    delete stored[key];
    writeLocalStorageMap(stored);
    return null;
  }
  memoryCache.set(key, entry);
  return entry.data;
}

export function setCachedCarLookup(query: string, data: CarLookupResult, now = Date.now()): void {
  const key = normalizeCarQuery(query);
  if (!key || !isValidCarLookupResult(data)) return;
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
 * 1) Reaproveita cache local se já consultado com sucesso.
 * 2) Consulta `POST /api/car-lookup` (Vercel).
 * 3) Em qualquer indisponibilidade, devolve `{ fallbackManual: true, reason, httpStatus }`
 *    sem lançar exceção e sem gravar no cache.
 */
export const CAR_LOOKUP_TIMEOUT_MS = 28_000;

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

  const apiRes = await postProtectedAiJson<
    Partial<CarLookupResult> & {
      fallbackManual?: boolean;
      reason?: string;
      cached?: boolean;
      httpStatus?: number;
    }
  >(
    '/api/car-lookup',
    { query: query.trim() },
    { timeoutMs: CAR_LOOKUP_TIMEOUT_MS, fetchImpl: opts.fetchImpl },
  );

  if (!apiRes.ok) {
    return {
      fallbackManual: true,
      source: 'manual',
      httpStatus: apiRes.status || undefined,
      reason: apiRes.reason,
    };
  }

  const body = apiRes.data;
  if (body.fallbackManual || !body.brand || !body.model || !body.equipment) {
    return {
      fallbackManual: true,
      source: 'manual',
      httpStatus: body.httpStatus,
      reason:
        body.reason ||
        'Não foi possível completar a pesquisa automática agora. Preencha os dados manualmente.',
    };
  }

  const yearParsed =
    typeof body.year === 'number'
      ? body.year
      : typeof body.year === 'string' && String(body.year).trim()
        ? Number.parseInt(String(body.year).trim(), 10)
        : null;

  const result: CarLookupResult = {
    brand: body.brand.trim(),
    model: body.model.trim(),
    version: (body.version || '').trim(),
    year: yearParsed !== null && Number.isInteger(yearParsed) ? yearParsed : null,
    engine: (body.engine || '').trim(),
    fuel: (body.fuel || '').trim(),
    transmission: body.transmission === 'automatic' ? 'automatic' : 'manual',
    timingSystem: body.timingSystem === 'chain' ? 'chain' : 'belt',
    equipment: normalizeEquipmentFlags(body.equipment),
    summary: (body.summary || '').trim(),
  };

  setCachedCarLookup(normalized, result);
  return {
    fallbackManual: false,
    cached: Boolean(body.cached),
    source: body.cached ? 'server-cache' : 'api',
    data: result,
  };
}
