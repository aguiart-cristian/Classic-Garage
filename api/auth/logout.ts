/**
 * Vercel Serverless Function — POST /api/auth/logout
 *
 * Clears the current device's `cg_session` cookie.
 */

import {
  buildClearSessionCookie,
  validateJsonContentType,
  validateSameOrigin,
} from '../_utils/auth.js';
import type { IncomingRequest, OutgoingResponse } from '../_utils/requestGuard.js';

export async function handleAuthLogout(
  req: IncomingRequest,
  res: OutgoingResponse,
  opts: { allowedOrigins?: string[] } = {},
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

  const originCheck = validateSameOrigin(req, opts.allowedOrigins);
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

  res.setHeader('Set-Cookie', buildClearSessionCookie(req));
  res.status(200).json({
    ok: true,
    authenticated: false,
  });
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
  return handleAuthLogout(req, res);
}
