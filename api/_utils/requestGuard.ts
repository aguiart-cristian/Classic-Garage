/**
 * Shared request guard for Vercel Serverless API routes:
 * - Bounded JSON body reading with strict UTF-8 byte limits (returns HTTP 413 on overflow)
 * - Multi-window per-IP & optional per-session rate limiting (1-min, optional 15-min, 1-hour)
 * - Global cross-route per-minute ceiling per serverless instance
 * - Standard X-RateLimit-* and Retry-After response headers
 *
 * IMPORTANT LIMITATION: Because these `Map` counters live in process memory, they are
 * LOCAL to each serverless function instance and reset on cold starts. They are NOT a
 * globally synchronized rate limiter across concurrent Vercel instances.
 *
 * All user-facing error messages are strictly in Brazilian Portuguese (pt-BR).
 */

export interface IncomingRequest {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  [Symbol.asyncIterator]?: () => AsyncIterator<string | Uint8Array>;
}

export interface OutgoingResponse {
  status(code: number): OutgoingResponse;
  setHeader(name: string, value: string): void;
  json(payload: unknown): void;
  end?: () => void;
}

export interface RateLimitConfig {
  bucket: string;
  maxPerMinute: number;
  maxPerHour: number;
  maxPer15Min?: number;
  sessionId?: string;
  /** Isolates the per-instance global ceiling so public routes (e.g. login) cannot starve authenticated AI routes. */
  globalScope?: string;
  globalMaxPerMinute?: number;
}

export type RateLimitDecision =
  | { allowed: true; remaining: number; limit: number; resetEpochSec: number }
  | { allowed: false; retryAfterSeconds: number; reason: string };

export type BoundedBodyResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400 | 413; reason: string };

const MINUTE_MS = 60_000;
const FIFTEEN_MIN_MS = 15 * MINUTE_MS;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_TRACKED_IPS = 2_000;
const DEFAULT_GLOBAL_PER_MINUTE = 30;

const ipBuckets = new Map<string, Map<string, number[]>>();
const globalScopes = new Map<string, number[]>();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function resetApiRateLimitBucket(bucket?: string): void {
  if (!bucket) {
    ipBuckets.clear();
    globalScopes.clear();
    return;
  }
  ipBuckets.delete(bucket);
  globalScopes.delete(bucket === 'auth-login' ? 'auth-login' : 'ai');
}

export function resetAllApiRateLimits(): void {
  ipBuckets.clear();
  globalScopes.clear();
}

export function getClientIp(req: IncomingRequest): string {
  // Prefer Vercel edge-assigned IP headers before user-spoofable first X-Forwarded-For entry
  const vercelFwd = req.headers?.['x-vercel-forwarded-for'];
  if (typeof vercelFwd === 'string' && vercelFwd.trim()) return vercelFwd.split(',')[0].trim();
  if (Array.isArray(vercelFwd) && vercelFwd[0]) return vercelFwd[0].split(',')[0].trim();
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  if (Array.isArray(realIp) && realIp[0]) return realIp[0].trim();
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  if (Array.isArray(fwd) && fwd[0]) return fwd[0].split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function getHeaderString(req: IncomingRequest, name: string): string | undefined {
  const headers = req.headers;
  if (!headers) return undefined;
  const direct = headers[name];
  if (typeof direct === 'string') return direct;
  if (Array.isArray(direct) && direct[0]) return direct[0];
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (typeof v === 'string') return v;
      if (Array.isArray(v) && v[0]) return v[0];
    }
  }
  return undefined;
}

function getBucketMap(bucket: string): Map<string, number[]> {
  let map = ipBuckets.get(bucket);
  if (!map) {
    map = new Map<string, number[]>();
    ipBuckets.set(bucket, map);
  }
  return map;
}

function evictOldestIfNeeded(map: Map<string, number[]>): void {
  while (map.size >= MAX_TRACKED_IPS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

/**
 * Enforces per-IP short (1 min) and sustained (1 hour) sliding windows plus a global
 * per-minute ceiling to protect personal Gemini API quotas against unauthenticated abuse.
 */
export function checkApiRateLimit(
  req: IncomingRequest,
  res: OutgoingResponse,
  config: RateLimitConfig,
  now = Date.now(),
): RateLimitDecision {
  const globalLimit = config.globalMaxPerMinute ?? DEFAULT_GLOBAL_PER_MINUTE;
  const globalScope = config.globalScope ?? 'ai';
  const globalTimestamps = (globalScopes.get(globalScope) || []).filter((ts) => now - ts < MINUTE_MS);
  globalScopes.set(globalScope, globalTimestamps);

  const ip = getClientIp(req);
  // Enforce rate limits per client IP so rotating session cookies cannot bypass ceilings.
  const key = ip;
  const bucketMap = getBucketMap(config.bucket);
  const existing = (bucketMap.get(key) || []).filter((ts) => now - ts < HOUR_MS);
  const lastMinute = existing.filter((ts) => now - ts < MINUTE_MS);
  const last15Min = config.maxPer15Min ? existing.filter((ts) => now - ts < FIFTEEN_MIN_MS) : [];

  const minResetMs = lastMinute.length > 0 ? Math.max(1_000, MINUTE_MS - (now - lastMinute[0])) : MINUTE_MS;
  const resetEpochSec = Math.ceil((now + minResetMs) / 1000);

  if (lastMinute.length >= config.maxPerMinute) {
    const retryAfterSeconds = Math.max(1, Math.ceil(minResetMs / 1000));
    bucketMap.set(key, existing);
    res.setHeader('X-RateLimit-Limit', String(config.maxPerMinute));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', String(resetEpochSec));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Limite temporário atingido (HTTP 429 — máximo ${config.maxPerMinute} requisições por minuto). Aguarde ${retryAfterSeconds}s ou use o "Modo Manual".`,
    };
  }

  if (config.maxPer15Min && last15Min.length >= config.maxPer15Min) {
    const winResetMs = last15Min.length > 0 ? Math.max(1_000, FIFTEEN_MIN_MS - (now - last15Min[0])) : FIFTEEN_MIN_MS;
    const retryAfterSeconds = Math.max(1, Math.ceil(winResetMs / 1000));
    bucketMap.set(key, existing);
    res.setHeader('X-RateLimit-Limit', String(config.maxPer15Min));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((now + winResetMs) / 1000)));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Muitas tentativas em pouco tempo. Aguarde ${Math.ceil(retryAfterSeconds / 60)} min para tentar novamente.`,
    };
  }

  if (existing.length >= config.maxPerHour) {
    const hourResetMs = existing.length > 0 ? Math.max(1_000, HOUR_MS - (now - existing[0])) : HOUR_MS;
    const retryAfterSeconds = Math.max(1, Math.ceil(hourResetMs / 1000));
    bucketMap.set(key, existing);
    res.setHeader('X-RateLimit-Limit', String(config.maxPerHour));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((now + hourResetMs) / 1000)));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Limite por hora atingido (HTTP 429 — máximo ${config.maxPerHour} requisições por hora). Tente mais tarde ou utilize o "Modo Manual".`,
    };
  }

  if (globalTimestamps.length >= globalLimit) {
    const gResetMs = Math.max(1_000, MINUTE_MS - (now - globalTimestamps[0]));
    const retryAfterSeconds = Math.max(1, Math.ceil(gResetMs / 1000));
    res.setHeader('X-RateLimit-Limit', String(globalLimit));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((now + gResetMs) / 1000)));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Servidor ocupado protegendo a cota de IA (HTTP 429). Aguarde ${retryAfterSeconds}s ou utilize o "Modo Manual".`,
    };
  }

  if (!bucketMap.has(key)) evictOldestIfNeeded(bucketMap);
  existing.push(now);
  bucketMap.set(key, existing);
  globalTimestamps.push(now);
  globalScopes.set(globalScope, globalTimestamps);

  const remaining = Math.max(0, config.maxPerMinute - (lastMinute.length + 1));
  res.setHeader('X-RateLimit-Limit', String(config.maxPerMinute));
  res.setHeader('X-RateLimit-Remaining', String(remaining));
  res.setHeader('X-RateLimit-Reset', String(resetEpochSec));

  return { allowed: true, remaining, limit: config.maxPerMinute, resetEpochSec };
}

function tooLargeResponse(maxBytes: number): BoundedBodyResult {
  const maxKb = Math.max(1, Math.round(maxBytes / 1024));
  return {
    ok: false,
    status: 413,
    reason: `Carga enviada excede o limite permitido de ${maxKb} KB (HTTP 413). Reduza o texto enviado ou utilize o "Modo Manual".`,
  };
}

/**
 * Safely reads and validates a JSON object body enforcing a strict maximum UTF-8 byte size.
 */
export async function readBoundedJsonBody(
  req: IncomingRequest,
  maxBytes: number,
): Promise<BoundedBodyResult> {
  const contentLengthRaw = getHeaderString(req, 'content-length');
  if (contentLengthRaw) {
    const contentLength = Number.parseInt(contentLengthRaw.trim(), 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return tooLargeResponse(maxBytes);
    }
  }

  const raw = req.body;
  if (raw !== undefined && raw !== null) {
    if (typeof raw === 'string') {
      if (encoder.encode(raw).byteLength > maxBytes) return tooLargeResponse(maxBytes);
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, status: 400, reason: 'O corpo da requisição deve ser um objeto JSON válido.' };
        }
        return { ok: true, body: parsed as Record<string, unknown> };
      } catch {
        return { ok: false, status: 400, reason: 'JSON inválido no corpo da requisição.' };
      }
    }

    if (raw instanceof Uint8Array) {
      if (raw.byteLength > maxBytes) return tooLargeResponse(maxBytes);
      try {
        const parsed = JSON.parse(decoder.decode(raw));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, status: 400, reason: 'O corpo da requisição deve ser um objeto JSON válido.' };
        }
        return { ok: true, body: parsed as Record<string, unknown> };
      } catch {
        return { ok: false, status: 400, reason: 'JSON inválido no corpo da requisição.' };
      }
    }

    if (typeof raw === 'object' && !Array.isArray(raw)) {
      const serialized = JSON.stringify(raw);
      if (encoder.encode(serialized).byteLength > maxBytes) return tooLargeResponse(maxBytes);
      return { ok: true, body: raw as Record<string, unknown> };
    }

    return { ok: false, status: 400, reason: 'O corpo da requisição deve ser um objeto JSON válido.' };
  }

  if (typeof req[Symbol.asyncIterator] === 'function') {
    let totalBytes = 0;
    const chunks: string[] = [];
    try {
      for await (const chunk of req as AsyncIterable<string | Uint8Array>) {
        if (typeof chunk === 'string') {
          totalBytes += encoder.encode(chunk).byteLength;
          if (totalBytes > maxBytes) return tooLargeResponse(maxBytes);
          chunks.push(chunk);
        } else {
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) return tooLargeResponse(maxBytes);
          chunks.push(decoder.decode(chunk, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      const text = chunks.join('').trim();
      if (!text) return { ok: true, body: {} };
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, status: 400, reason: 'O corpo da requisição deve ser um objeto JSON válido.' };
      }
      return { ok: true, body: parsed as Record<string, unknown> };
    } catch {
      return { ok: false, status: 400, reason: 'JSON inválido no corpo da requisição.' };
    }
  }

  return { ok: true, body: {} };
}
