/**
 * Vercel Serverless Function — POST /api/auth/login
 *
 * Validates the owner's single access password against `APP_ACCESS_PASSWORD_HASH`
 * (scrypt + timingSafeEqual) and issues an HttpOnly, SameSite=Strict HMAC-SHA256
 * session cookie valid for 30 days on the current browser/device.
 */

import {
  buildSessionCookie,
  createSessionToken,
  getConfiguredPasswordHash,
  getConfiguredSessionSecret,
  validateJsonContentType,
  validateSameOrigin,
  verifyAccessPassword,
} from '../_utils/auth.js';
import {
  checkApiRateLimit,
  readBoundedJsonBody,
  resetApiRateLimitBucket,
  type IncomingRequest,
  type OutgoingResponse,
} from '../_utils/requestGuard.js';

const MAX_BODY_BYTES = 2_048;

const LOGIN_RATE_LIMIT = {
  bucket: 'auth-login',
  globalScope: 'auth-login',
  maxPerMinute: 5,
  maxPer15Min: 5,
  maxPerHour: 15,
};

export function resetAuthLoginRateLimit(): void {
  resetApiRateLimitBucket('auth-login');
}

export interface AuthLoginDeps {
  passwordHash?: string;
  sessionSecret?: string;
  nowMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  allowedOrigins?: string[];
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function handleAuthLogin(
  req: IncomingRequest,
  res: OutgoingResponse,
  deps: AuthLoginDeps = {},
): Promise<void> {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204);
    if (res.end) res.end();
    else res.json({});
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({
      ok: false,
      httpStatus: 405,
      reason: 'Método não permitido.',
    });
    return;
  }

  const originCheck = validateSameOrigin(req, deps.allowedOrigins);
  if (!originCheck.ok) {
    res.status(403).json({
      ok: false,
      httpStatus: 403,
      reason: originCheck.reason,
    });
    return;
  }

  const ctCheck = validateJsonContentType(req);
  if (!ctCheck.ok) {
    res.status(415).json({
      ok: false,
      httpStatus: 415,
      reason: ctCheck.reason,
    });
    return;
  }

  const rateDecision = checkApiRateLimit(req, res, LOGIN_RATE_LIMIT, deps.nowMs);
  if (!rateDecision.allowed) {
    res.status(429).json({
      ok: false,
      httpStatus: 429,
      retryAfterSeconds: rateDecision.retryAfterSeconds,
      reason: rateDecision.reason,
    });
    return;
  }

  const passwordHash = getConfiguredPasswordHash(deps.passwordHash);
  const sessionSecret = getConfiguredSessionSecret(deps.sessionSecret);
  if (!passwordHash || !sessionSecret) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      code: 'auth_not_configured',
      reason:
        'A autenticação do servidor ainda não foi configurada. Você pode continuar usando todas as funções locais do Classic Garage.',
    });
    return;
  }

  const bodyResult = await readBoundedJsonBody(req, MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    res.status(bodyResult.status).json({
      ok: false,
      httpStatus: bodyResult.status,
      reason: bodyResult.status === 413 ? 'Dados enviados em excesso.' : 'Requisição inválida.',
    });
    return;
  }

  const password = typeof bodyResult.body.password === 'string' ? bodyResult.body.password : '';
  if (!password || password.length > 256) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'Informe a senha de acesso.',
    });
    return;
  }

  const valid = verifyAccessPassword(password, passwordHash);
  if (!valid) {
    const sleep = deps.sleepImpl ?? defaultSleep;
    await sleep(250);
    res.status(401).json({
      ok: false,
      httpStatus: 401,
      code: 'invalid_password',
      reason: 'Senha incorreta. Tente novamente.',
    });
    return;
  }

  const session = createSessionToken(sessionSecret, deps.nowMs);
  res.setHeader('Set-Cookie', buildSessionCookie(session.token, req));
  res.status(200).json({
    ok: true,
    authenticated: true,
    expiresAt: session.expiresAt,
  });
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
  return handleAuthLogin(req, res);
}
