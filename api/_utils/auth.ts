/**
 * Single-password owner authentication & stateless HMAC-SHA256 device sessions
 * for Classic Garage Vercel Serverless API routes.
 *
 * Uses only Node.js built-in `node:crypto` (zero external dependencies, zero external DB):
 * - Passwords are verified against `APP_ACCESS_PASSWORD_HASH` (`scrypt:<saltHex>:<hashHex>`)
 *   using `scryptSync` + `timingSafeEqual`.
 * - Sessions are stored exclusively in an `HttpOnly; SameSite=Strict; Path=/api` cookie
 *   (`Secure` in HTTPS/production), valid for 30 days per device/browser.
 * - Rotating `SESSION_SECRET` immediately invalidates every active session across all devices.
 */

declare const process: { env: Record<string, string | undefined> };

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingRequest, OutgoingResponse } from './requestGuard.js';

export const SESSION_COOKIE_NAME = 'cg_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const MIN_SESSION_SECRET_BYTES = 32;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const SCRYPT_KEY_LENGTH = 64;
const PASSWORD_SALT_HEX_RE = /^[0-9a-f]{32}$/i; // 16 bytes = 32 hex chars
const PASSWORD_HASH_HEX_RE = /^[0-9a-f]{128}$/i; // 64 bytes = 128 hex chars

export function isValidScryptHashFormat(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const parts = raw.trim().split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  return PASSWORD_SALT_HEX_RE.test(parts[1]) && PASSWORD_HASH_HEX_RE.test(parts[2]);
}

function getHeader(req: IncomingRequest, name: string): string | undefined {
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

export function hashAccessPassword(password: string, saltHex?: string): string {
  const saltBytes = saltHex ? Buffer.from(saltHex, 'hex') : randomBytes(16);
  const derived = scryptSync(password, saltBytes, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS);
  const finalSaltHex = saltHex ? saltHex.toLowerCase() : saltBytes.toString('hex');
  return `scrypt:${finalSaltHex}:${derived.toString('hex')}`;
}

export function verifyAccessPassword(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || password.length === 0 || password.length > 256) {
    return false;
  }
  if (!isValidScryptHashFormat(storedHash)) return false;
  const [, saltHex, hashHex] = storedHash.trim().split(':');
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.byteLength, SCRYPT_PARAMS);
    if (actual.byteLength !== expected.byteLength) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function getConfiguredSessionSecret(override?: string): string | null {
  const raw = (override ?? process.env.SESSION_SECRET ?? '').trim();
  if (!raw || Buffer.byteLength(raw, 'utf8') < MIN_SESSION_SECRET_BYTES) return null;
  return raw;
}

export function getConfiguredPasswordHash(override?: string): string | null {
  const raw = (override ?? process.env.APP_ACCESS_PASSWORD_HASH ?? '').trim();
  if (!isValidScryptHashFormat(raw)) return null;
  return raw;
}

export interface SessionTokenPayload {
  token: string;
  sessionId: string;
  expiresAt: number; // unix epoch seconds
}

function signPayload(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createSessionToken(
  secret: string,
  nowMs = Date.now(),
  ttlSeconds = SESSION_TTL_SECONDS,
): SessionTokenPayload {
  const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds;
  const sessionId = randomBytes(16).toString('hex');
  const payload = `v1.${expiresAt}.${sessionId}`;
  const sig = signPayload(payload, secret);
  return {
    token: `${payload}.${sig}`,
    sessionId,
    expiresAt,
  };
}

export type VerifiedSession =
  | { valid: true; sessionId: string; expiresAt: number }
  | { valid: false; reason: 'missing' | 'malformed' | 'bad_signature' | 'expired' };

export function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowMs = Date.now(),
): VerifiedSession {
  if (!token || typeof token !== 'string') return { valid: false, reason: 'missing' };
  const parts = token.trim().split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return { valid: false, reason: 'malformed' };

  const [, expStr, sessionId, providedSig] = parts;
  if (!/^\d+$/.test(expStr) || !/^[0-9a-f]{32}$/i.test(sessionId) || !/^[A-Za-z0-9_-]{32,}$/.test(providedSig)) {
    return { valid: false, reason: 'malformed' };
  }

  const expiresAt = Number(expStr);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    return { valid: false, reason: 'malformed' };
  }

  const payload = `v1.${expStr}.${sessionId}`;
  const expectedSig = signPayload(payload, secret);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.byteLength !== b.byteLength || !timingSafeEqual(a, b)) {
    return { valid: false, reason: 'bad_signature' };
  }

  if (expiresAt * 1000 <= nowMs) {
    return { valid: false, reason: 'expired' };
  }

  return { valid: true, sessionId, expiresAt };
}

export function parseCookies(req: IncomingRequest): Record<string, string> {
  const header = getHeader(req, 'cookie');
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function isSecureContext(req: IncomingRequest): boolean {
  const proto = getHeader(req, 'x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  if (process.env.VERCEL === '1') return true;
  if (process.env.NODE_ENV === 'production' && proto !== 'http') return true;
  return false;
}

export function buildSessionCookie(
  token: string,
  req: IncomingRequest,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/api',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureContext(req)) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(req: IncomingRequest): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/api',
    'Max-Age=0',
  ];
  if (isSecureContext(req)) parts.push('Secure');
  return parts.join('; ');
}

export function validateSameOrigin(
  req: IncomingRequest,
  allowedOriginsOverride?: string[],
): { ok: true } | { ok: false; reason: string } {
  const secFetchSite = getHeader(req, 'sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return { ok: false, reason: 'Requisição bloqueada por proteção contra origem externa.' };
  }

  const origin = getHeader(req, 'origin')?.trim();
  if (!origin) return { ok: true };

  let originHost = '';
  let originNormalized = '';
  try {
    const parsed = new URL(origin);
    originHost = parsed.host.toLowerCase();
    originNormalized = parsed.origin.toLowerCase();
  } catch {
    return { ok: false, reason: 'Origem da requisição inválida.' };
  }

  const allowedEnv = (allowedOriginsOverride ??
    (process.env.APP_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean));
  if (allowedEnv.includes(originNormalized) || allowedEnv.includes(originHost)) {
    return { ok: true };
  }

  const hostHeader = (
    getHeader(req, 'x-forwarded-host')?.split(',')[0] ??
    getHeader(req, 'host') ??
    ''
  )
    .trim()
    .toLowerCase();

  if (hostHeader && originHost !== hostHeader) {
    return { ok: false, reason: 'Origem da requisição não autorizada.' };
  }

  return { ok: true };
}

export function validateJsonContentType(
  req: IncomingRequest,
): { ok: true } | { ok: false; reason: string } {
  if ((req.method || '').toUpperCase() !== 'POST') return { ok: true };
  const ct = getHeader(req, 'content-type');
  if (!ct || !ct.trim()) {
    return {
      ok: false,
      reason: 'Formato de requisição inválido. Use Content-Type: application/json.',
    };
  }
  const normalized = ct.split(';')[0].trim().toLowerCase();
  if (normalized !== 'application/json') {
    return {
      ok: false,
      reason: 'Formato de requisição inválido. Use Content-Type: application/json.',
    };
  }
  return { ok: true };
}

export type AuthGuardResult =
  | { ok: true; sessionId: string; expiresAt: number }
  | { ok: false };

/**
 * Enforces CSRF origin checks, JSON Content-Type validation, and valid HMAC-SHA256
 * session cookie verification BEFORE reading large bodies or calling Gemini.
 * Never fails open when `SESSION_SECRET` is missing.
 */
export function requireApiAuth(
  req: IncomingRequest,
  res: OutgoingResponse,
  opts?: { sessionSecret?: string; nowMs?: number; allowedOrigins?: string[] },
): AuthGuardResult {
  const originCheck = validateSameOrigin(req, opts?.allowedOrigins);
  if (!originCheck.ok) {
    res.status(403).json({
      ok: false,
      httpStatus: 403,
      reason: originCheck.reason,
    });
    return { ok: false };
  }

  const ctCheck = validateJsonContentType(req);
  if (!ctCheck.ok) {
    res.status(415).json({
      ok: false,
      httpStatus: 415,
      reason: ctCheck.reason,
    });
    return { ok: false };
  }

  const secret = getConfiguredSessionSecret(opts?.sessionSecret);
  if (!secret) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      code: 'auth_not_configured',
      reason:
        'A autenticação de IA ainda não foi configurada no servidor. Continue utilizando o aplicativo normalmente no Modo Manual.',
    });
    return { ok: false };
  }

  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME];
  const verified = verifySessionToken(token, secret, opts?.nowMs);

  if (!verified.valid) {
    const reason =
      verified.reason === 'expired'
        ? 'Sua sessão expirou. Informe a senha novamente para continuar usando a IA.'
        : 'Informe a senha de acesso para utilizar os recursos de IA.';
    res.status(401).json({
      ok: false,
      httpStatus: 401,
      code: 'auth_required',
      reason,
    });
    return { ok: false };
  }

  return {
    ok: true,
    sessionId: verified.sessionId,
    expiresAt: verified.expiresAt,
  };
}
