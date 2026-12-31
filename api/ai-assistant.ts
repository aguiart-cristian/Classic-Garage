/**
 * Vercel Serverless Function — POST /api/ai-assistant
 *
 * Protected backend proxy for the Classic Garage AI Assistant so users do not
 * have to supply their own API key directly in the browser.
 * Enforces strict payload size limits and multi-window per-IP rate limiting.
 */

declare const process: { env: Record<string, string | undefined> };

import { callGeminiTextWithFallback } from './_utils/geminiWithFallback';
import {
  checkApiRateLimit,
  readBoundedJsonBody,
  resetApiRateLimitBucket,
  type IncomingRequest,
  type OutgoingResponse,
} from './_utils/requestGuard';

const MAX_PAYLOAD_BYTES = 1_572_864; // 1.5 MB (supports up to 4 resized JPEG attachments or 1 short audio clip)
const MAX_IMAGES = 4;
const MAX_HISTORY_TURNS = 8;
const MAX_AUDIO_BASE64_LENGTH = 1_200_000; // ~900 KB raw audio
const ALLOWED_AUDIO_MIME_RE = /^audio\/(mp4|webm|mpeg|ogg|wav|aac|x-m4a|m4a)(;.*)?$/i;

const RATE_LIMIT_CONFIG = {
  bucket: 'ai-assistant',
  maxPerMinute: 8,
  maxPerHour: 35,
};

export function resetAssistantRateLimit(): void {
  resetApiRateLimitBucket('ai-assistant');
}

function sanitizeHistory(raw: unknown): { role: 'user' | 'assistant'; content: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const entry of raw.slice(-MAX_HISTORY_TURNS)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as { role?: unknown; content?: unknown };
    const role = obj.role === 'assistant' ? 'assistant' : obj.role === 'user' ? 'user' : null;
    const content = typeof obj.content === 'string' ? obj.content.trim().slice(0, 8_000) : '';
    if (role && content) out.push({ role, content });
  }
  return out;
}

function sanitizeImages(raw: unknown): { mimeType: string; base64: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { mimeType: string; base64: string }[] = [];
  for (const entry of raw.slice(0, MAX_IMAGES)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as { mimeType?: unknown; base64?: unknown };
    const mimeType =
      typeof obj.mimeType === 'string' && /^image\/(jpeg|jpg|png|webp)$/i.test(obj.mimeType.trim())
        ? obj.mimeType.trim().toLowerCase()
        : 'image/jpeg';
    const base64 = typeof obj.base64 === 'string' ? obj.base64.trim() : '';
    if (base64 && /^[A-Za-z0-9+/=]+$/.test(base64)) {
      out.push({ mimeType, base64 });
    }
  }
  return out;
}

function sanitizeAudio(
  raw: unknown,
): { ok: true; audio?: { mimeType: string; base64: string } } | { ok: false; status: 400 | 413; reason: string } {
  if (raw === undefined || raw === null) return { ok: true };
  if (typeof raw !== 'object') {
    return { ok: false, status: 400, reason: 'Formato de áudio inválido. Grave o áudio novamente.' };
  }
  const obj = raw as { mimeType?: unknown; base64?: unknown };
  const rawMime = typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
  const base64 = typeof obj.base64 === 'string' ? obj.base64.trim() : '';

  if (!rawMime || !ALLOWED_AUDIO_MIME_RE.test(rawMime)) {
    return {
      ok: false,
      status: 400,
      reason: 'Formato de áudio não aceito. Grave um clipe curto pelo gravador do aplicativo.',
    };
  }
  if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
    return {
      ok: false,
      status: 400,
      reason: 'Não foi possível ler o áudio enviado. Grave novamente e tente enviar.',
    };
  }
  if (base64.length > MAX_AUDIO_BASE64_LENGTH) {
    return {
      ok: false,
      status: 413,
      reason: 'O áudio está muito grande. Grave um trecho mais curto (até 18 segundos).',
    };
  }

  // Strip codec suffix for Gemini inlineData compatibility
  const cleanMime = rawMime.split(';')[0].trim();
  return { ok: true, audio: { mimeType: cleanMime, base64 } };
}

export interface AssistantHandlerDeps {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export async function handleAiAssistant(
  req: IncomingRequest,
  res: OutgoingResponse,
  deps: AssistantHandlerDeps = {},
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
      reason: 'Método não permitido para esta consulta.',
    });
    return;
  }

  const bodyResult = await readBoundedJsonBody(req, MAX_PAYLOAD_BYTES);
  if (!bodyResult.ok) {
    res.status(bodyResult.status).json({
      ok: false,
      httpStatus: bodyResult.status,
      reason:
        bodyResult.status === 413
          ? 'As imagens ou o texto enviados estão grandes demais. Remova algum anexo e tente novamente.'
          : bodyResult.reason,
    });
    return;
  }

  const body = bodyResult.body;
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > 12_000) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'Escreva uma pergunta antes de enviar ao assistente.',
    });
    return;
  }

  const audioResult = sanitizeAudio(body.audio);
  if (!audioResult.ok) {
    res.status(audioResult.status).json({
      ok: false,
      httpStatus: audioResult.status,
      reason: audioResult.reason,
    });
    return;
  }

  const rateDecision = checkApiRateLimit(req, res, RATE_LIMIT_CONFIG);
  if (!rateDecision.allowed) {
    res.status(429).json({
      ok: false,
      httpStatus: 429,
      retryAfterSeconds: rateDecision.retryAfterSeconds,
      reason: `Muitas perguntas em pouco tempo. Aguarde ${rateDecision.retryAfterSeconds}s para enviar novamente.`,
    });
    return;
  }

  const apiKey = (deps.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    res.status(200).json({
      ok: false,
      code: 'missing_api_key',
      reason:
        'O assistente automático ainda não está ativado neste ambiente. Se preferir, abra "Configurações Avançadas" para informar sua própria chave de acesso.',
    });
    return;
  }

  const systemInstruction =
    typeof body.systemPrompt === 'string' && body.systemPrompt.trim()
      ? body.systemPrompt.trim().slice(0, 8_000)
      : 'Você é o assistente automotivo do Classic Garage. Responda sempre em português do Brasil natural, claro e objetivo.';

  const contextText =
    typeof body.contextText === 'string' ? body.contextText.trim().slice(0, 35_000) : '';
  const history = sanitizeHistory(body.history);
  const images = sanitizeImages(body.images);
  const temperature =
    typeof body.temperature === 'number' && Number.isFinite(body.temperature)
      ? Math.max(0, Math.min(1, body.temperature))
      : 0.3;

  const gemini = await callGeminiTextWithFallback({
    apiKey,
    prompt,
    contextText,
    systemInstruction,
    history,
    images,
    audio: audioResult.audio,
    temperature,
    fetchImpl: deps.fetchImpl,
    sleepImpl: deps.sleepImpl,
  });

  if (!gemini.ok) {
    const httpStatus = gemini.status === 503 ? 503 : 200;
    res.status(httpStatus).json({
      ok: false,
      httpStatus: gemini.upstreamStatus ?? gemini.status,
      reason: gemini.reason,
    });
    return;
  }

  res.status(200).json({
    ok: true,
    text: gemini.text,
    model: gemini.model,
    usedFallback: gemini.usedFallback,
  });
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
  return handleAiAssistant(req, res);
}
