/**
 * Vercel Serverless Function — POST /api/extract-document
 *
 * Protected multimodal reader for receipts (notas fiscais / comprovantes) and
 * product listing screenshots. Returns structured fields for user review before saving.
 * Never persists images or extracted data on the server.
 */

declare const process: { env: Record<string, string | undefined> };

import { requireApiAuth } from './_utils/auth.js';
import { callGeminiJsonWithFallback } from './_utils/geminiWithFallback.js';
import {
  checkApiRateLimit,
  readBoundedJsonBody,
  resetApiRateLimitBucket,
  type IncomingRequest,
  type OutgoingResponse,
} from './_utils/requestGuard.js';

const MAX_PAYLOAD_BYTES = 1_572_864; // 1.5 MB
const ALLOWED_MIME_RE = /^image\/(jpeg|jpg|png|webp)$/i;
const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const RATE_LIMIT_CONFIG = {
  bucket: 'extract-document',
  maxPerMinute: 8,
  maxPerHour: 30,
};

export type ExtractMode = 'receipt' | 'product';

export interface ExtractedDocumentFields {
  name: string;
  amount: number | null;
  store: string;
  date: string;
  categoryHint: string;
}

export function resetExtractDocumentRateLimit(): void {
  resetApiRateLimitBucket('extract-document');
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function parseExtractedDocumentJson(raw: string): ExtractedDocumentFields | null {
  try {
    const cleaned = stripJsonFences(raw);
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const name = typeof parsed.name === 'string' ? parsed.name.trim().slice(0, 140) : '';
    const store = typeof parsed.store === 'string' ? parsed.store.trim().slice(0, 100) : '';
    const categoryHint =
      typeof parsed.categoryHint === 'string' ? parsed.categoryHint.trim().slice(0, 60) : '';

    let amount: number | null = null;
    if (typeof parsed.amount === 'number' && Number.isFinite(parsed.amount) && parsed.amount >= 0) {
      amount = Math.round(parsed.amount * 100) / 100;
    } else if (typeof parsed.amount === 'string') {
      const normalized = parsed.amount
        .replace(/R\$/gi, '')
        .replace(/\s+/g, '')
        .replace(/\.(?=\d{3}(?:[.,]|$))/g, '')
        .replace(',', '.');
      const n = Number(normalized);
      if (Number.isFinite(n) && n >= 0) amount = Math.round(n * 100) / 100;
    }

    const rawDate = typeof parsed.date === 'string' ? parsed.date.trim() : '';
    const date = VALID_DATE_RE.test(rawDate) ? rawDate : '';

    return { name, amount, store, date, categoryHint };
  } catch {
    return null;
  }
}

export interface ExtractHandlerDeps {
  apiKey?: string;
  sessionSecret?: string;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export async function handleExtractDocument(
  req: IncomingRequest,
  res: OutgoingResponse,
  deps: ExtractHandlerDeps = {},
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
      reason: 'Método não permitido para leitura de imagem.',
    });
    return;
  }

  const auth = requireApiAuth(req, res, {
    sessionSecret: deps.sessionSecret,
    allowedOrigins: deps.allowedOrigins,
  });
  if (!auth.ok) return;

  const bodyResult = await readBoundedJsonBody(req, MAX_PAYLOAD_BYTES);
  if (!bodyResult.ok) {
    res.status(bodyResult.status).json({
      ok: false,
      httpStatus: bodyResult.status,
      reason:
        bodyResult.status === 413
          ? 'A imagem enviada é muito grande. Tente enviar uma foto ou print mais leve.'
          : 'Não foi possível ler os dados enviados. Tente selecionar a imagem novamente.',
    });
    return;
  }

  const body = bodyResult.body;
  const mode: ExtractMode = body.mode === 'product' ? 'product' : 'receipt';
  const rawImage = body.image as { mimeType?: unknown; base64?: unknown } | undefined;

  const mimeType =
    rawImage && typeof rawImage.mimeType === 'string' ? rawImage.mimeType.trim().toLowerCase() : '';
  const base64 =
    rawImage && typeof rawImage.base64 === 'string' ? rawImage.base64.trim() : '';

  if (!base64 || !ALLOWED_MIME_RE.test(mimeType) || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'Envie uma imagem válida (JPG, PNG ou WebP) para realizar a leitura.',
    });
    return;
  }

  if (base64.length > 1_450_000) {
    res.status(413).json({
      ok: false,
      httpStatus: 413,
      reason: 'A imagem enviada é muito grande. Tente enviar uma foto ou print mais leve.',
    });
    return;
  }

  const rateDecision = checkApiRateLimit(req, res, {
    ...RATE_LIMIT_CONFIG,
    sessionId: auth.sessionId,
  });
  if (!rateDecision.allowed) {
    res.status(429).json({
      ok: false,
      httpStatus: 429,
      retryAfterSeconds: rateDecision.retryAfterSeconds,
      reason: `Muitas leituras em pouco tempo. Aguarde ${rateDecision.retryAfterSeconds}s e tente novamente.`,
    });
    return;
  }

  const apiKey = (deps.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      reason:
        'A leitura automática por imagem não está disponível no momento. Preencha os campos manualmente.',
    });
    return;
  }

  const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;

  const systemInstruction =
    mode === 'product'
      ? 'Você é um assistente do aplicativo Classic Garage que lê fotos ou prints de anúncios de peças e acessórios automotivos no Brasil. Responda APENAS com um objeto JSON válido contendo: name (nome curto do produto), amount (preço à vista em reais como número decimal com ponto, ou null se não aparecer), store (nome da loja ou vendedor, ou ""), date (data no formato YYYY-MM-DD se visível, senão ""), categoryHint (uma categoria simples em português como "multimidia", "som", "pneus", "rodas", "freios", "suspensao", "iluminacao", "motor", "ar-condicionado", "acessorios", "manutencao" ou ""). Não invente valores ilegíveis.'
      : 'Você é um assistente do aplicativo Classic Garage que lê fotos de comprovantes, recibos ou notas fiscais de gastos automotivos no Brasil. Responda APENAS com um objeto JSON válido contendo: name (descrição curta do gasto ou serviço principal), amount (valor total pago em reais como número decimal com ponto, ou null se ilegível), store (nome da oficina, loja ou posto, ou ""), date (data no formato YYYY-MM-DD se visível, senão ""), categoryHint (uma categoria simples em português: "pecas", "acessorios", "mao-de-obra", "reparos", "manutencao", "instalacao", "personalizacao", "limpeza", "ferramentas", "documentacao" ou "outros"). Não invente valores ilegíveis.';

  const prompt =
    mode === 'product'
      ? 'Extraia os principais dados deste anúncio de produto automotivo em JSON estrito: { "name", "amount", "store", "date", "categoryHint" }.'
      : 'Extraia os principais dados deste comprovante ou nota fiscal automotiva em JSON estrito: { "name", "amount", "store", "date", "categoryHint" }.';

  const result = await callGeminiJsonWithFallback({
    apiKey,
    systemInstruction,
    prompt,
    images: [{ mimeType: normalizedMime, base64 }],
    temperature: 0.1,
    fetchImpl: deps.fetchImpl,
    sleepImpl: deps.sleepImpl,
  });

  if (!result.ok) {
    // Reserve HTTP 401 exclusively for Classic Garage session authentication.
    // Never forward upstream Gemini 401/403 status codes, which would trigger the login modal.
    const mappedStatus =
      result.status === 401 || result.status === 403
        ? 502
        : result.status >= 400 && result.status < 600
          ? result.status
          : 503;
    res.status(mappedStatus).json({
      ok: false,
      httpStatus: mappedStatus,
      reason:
        'Não foi possível ler a imagem automaticamente agora. Preencha os campos manualmente e tente novamente mais tarde.',
    });
    return;
  }

  const extracted = parseExtractedDocumentJson(result.text);
  if (!extracted) {
    res.status(502).json({
      ok: false,
      httpStatus: 502,
      reason:
        'A imagem não ficou clara o suficiente para leitura automática. Preencha os campos manualmente.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    data: extracted,
    model: result.model,
    usedFallback: result.usedFallback,
  });
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
  return handleExtractDocument(req, res);
}
