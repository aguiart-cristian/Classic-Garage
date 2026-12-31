/**
 * Vercel Serverless Function — GET /api/auth/session
 *
 * Returns whether the server auth is configured and whether the current browser/device
 * holds a valid signed `cg_session` cookie. Never exposes secrets or password hashes.
 */

import {
  SESSION_COOKIE_NAME,
  getConfiguredPasswordHash,
  getConfiguredSessionSecret,
  parseCookies,
  verifySessionToken,
} from '../_utils/auth.js';
import type { IncomingRequest, OutgoingResponse } from '../_utils/requestGuard.js';

export interface AuthSessionDeps {
  passwordHash?: string;
  sessionSecret?: string;
  nowMs?: number;
}

export async function handleAuthSession(
  req: IncomingRequest,
  res: OutgoingResponse,
  deps: AuthSessionDeps = {},
): Promise<void> {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET') {
    res.status(405).json({
      ok: false,
      httpStatus: 405,
      reason: 'Método não permitido.',
    });
    return;
  }

  const passwordHash = getConfiguredPasswordHash(deps.passwordHash);
  const sessionSecret = getConfiguredSessionSecret(deps.sessionSecret);
  const configured = Boolean(passwordHash && sessionSecret);

  if (!configured || !sessionSecret) {
    res.status(200).json({
      ok: true,
      configured: false,
      authenticated: false,
    });
    return;
  }

  const cookies = parseCookies(req);
  const verified = verifySessionToken(cookies[SESSION_COOKIE_NAME], sessionSecret, deps.nowMs);

  if (!verified.valid) {
    res.status(200).json({
      ok: true,
      configured: true,
      authenticated: false,
    });
    return;
  }

  res.status(200).json({
    ok: true,
    configured: true,
    authenticated: true,
    expiresAt: verified.expiresAt,
  });
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
  return handleAuthSession(req, res);
}
