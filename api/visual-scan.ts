/**
 * Vercel Serverless Function — POST /api/visual-scan
 *
 * Multimodal visual inspection scanner for engine bay, garage floor leaks,
 * spark plugs, belts, connectors, and tires.
 *
 * Security & safety:
 * - Protected by `requireApiAuth` (HttpOnly HMAC-SHA256 cookie).
 * - Strict payload ceiling (700 KB) & image MIME/base64 allowlist (<= 560k base64 chars).
 * - Maps upstream Gemini 401/403 to HTTP 502 (never triggers login modal on server key errors).
 * - Responds strictly in pt-BR JSON with safety alerts and optional related electrical circuit.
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

const MAX_PAYLOAD_BYTES = 700_000; // ~700 KB JSON
const MAX_IMAGE_BASE64_LENGTH = 560_000; // ~410 KB raw binary
const ALLOWED_MIME_RE = /^image\/(jpeg|jpg|png|webp)$/i;

const RATE_LIMIT_CONFIG = {
  bucket: 'visual-scan',
  maxPerMinute: 6,
  maxPerHour: 25,
};

export interface VisualScanResultDto {
  identifiedComponent: string;
  confidence: 'alta' | 'media' | 'baixa';
  visualObservations: string;
  probableCauses: string[];
  urgency: 'baixo' | 'atenção' | 'crítico';
  safetyAlert: string;
  relatedElectricalCircuit: string;
  recommendedAction: string;
}

export function resetVisualScanRateLimit(): void {
  resetApiRateLimitBucket('visual-scan');
}

function sanitizeText(raw: unknown, max = 320): string {
  return typeof raw === 'string'
    ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  if (!text || typeof text !== 'string') return null;
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeUrgency(raw: unknown): 'baixo' | 'atenção' | 'crítico' {
  const v = sanitizeText(raw, 30)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (v.includes('crit')) return 'crítico';
  if (v.includes('atenc') || v.includes('medi') || v.includes('alta')) return 'atenção';
  return 'baixo';
}

function normalizeConfidence(raw: unknown): 'alta' | 'media' | 'baixa' {
  const v = sanitizeText(raw, 30)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (v.includes('alt')) return 'alta';
  if (v.includes('baix')) return 'baixa';
  return 'media';
}

function sanitizeVisualScanPayload(raw: Record<string, unknown>): VisualScanResultDto | null {
  const identifiedComponent = sanitizeText(raw.identifiedComponent, 140);
  const visualObservations = sanitizeText(raw.visualObservations, 500);
  if (!identifiedComponent) return null;

  const causesRaw = Array.isArray(raw.probableCauses) ? raw.probableCauses : [];
  const probableCauses = causesRaw
    .map((c) => sanitizeText(c, 220))
    .filter(Boolean)
    .slice(0, 6);

  return {
    identifiedComponent,
    confidence: normalizeConfidence(raw.confidence),
    visualObservations:
      visualObservations || 'Observação registrada a partir do que está visível na imagem.',
    probableCauses:
      probableCauses.length > 0
        ? probableCauses
        : ['Não foi possível isolar a causa apenas pela foto; recomenda-se conferência presencial.'],
    urgency: normalizeUrgency(raw.urgency),
    safetyAlert: sanitizeText(raw.safetyAlert, 320),
    relatedElectricalCircuit: sanitizeText(raw.relatedElectricalCircuit, 100),
    recommendedAction:
      sanitizeText(raw.recommendedAction, 320) ||
      'Anotar na inspeção e validar presencialmente com um profissional de confiança caso envolva segurança.',
  };
}

export interface VisualScanDeps {
  apiKey?: string;
  sessionSecret?: string;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export async function handleVisualScan(
  req: IncomingRequest,
  res: OutgoingResponse,
  deps: VisualScanDeps = {},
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
      reason: 'Método não permitido (HTTP 405). Use POST /api/visual-scan.',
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
          ? 'A imagem enviada é muito grande mesmo após compressão. Tente outra foto.'
          : bodyResult.reason,
    });
    return;
  }

  const body = bodyResult.body;
  const rawImage = body.image as { mimeType?: unknown; base64?: unknown } | undefined;
  const mimeType =
    rawImage && typeof rawImage.mimeType === 'string' ? rawImage.mimeType.trim().toLowerCase() : '';
  const base64 =
    rawImage && typeof rawImage.base64 === 'string' ? rawImage.base64.trim() : '';

  if (!base64 || !ALLOWED_MIME_RE.test(mimeType) || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'Envie uma foto válida (JPG, PNG ou WebP) para realizar a análise visual.',
    });
    return;
  }

  if (base64.length > MAX_IMAGE_BASE64_LENGTH) {
    res.status(413).json({
      ok: false,
      httpStatus: 413,
      reason: 'A imagem comprimida excedeu o limite de 400 KB. Tire uma foto mais próxima ou tente novamente.',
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
      reason: `Limite temporário de leituras visuais atingido. Aguarde ${rateDecision.retryAfterSeconds}s.`,
    });
    return;
  }

  const apiKey = (deps.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      reason: 'O Scanner Visual não está disponível no servidor agora. Tente novamente mais tarde.',
    });
    return;
  }

  const userNote = sanitizeText(body.userNote, 300);
  const veh = (body.vehicle && typeof body.vehicle === 'object' ? body.vehicle : {}) as Record<string, unknown>;
  const vehicleContext = [
    `${sanitizeText(veh.make, 40)} ${sanitizeText(veh.model, 50)} ${sanitizeText(String(veh.year ?? ''), 10)}`.trim(),
    veh.engine ? `Motor: ${sanitizeText(veh.engine, 50)}` : '',
    veh.fuel ? `Combustível: ${sanitizeText(veh.fuel, 30)}` : '',
    veh.mileage !== null && veh.mileage !== undefined ? `Km: ${sanitizeText(String(veh.mileage), 15)}` : '',
    Array.isArray(veh.equipment) && veh.equipment.length
      ? `Opcionais: ${veh.equipment.slice(0, 12).map((x) => sanitizeText(x, 40)).filter(Boolean).join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
  const prompt = `Analise a foto enviada do cofre do motor, garagem, peça, conector ou fluido deste veículo.
Veículo: ${vehicleContext || 'Não informado'}
Nota do dono: ${userNote || 'Sem observação adicional.'}

REGRAS OBRIGATÓRIAS:
1. Responda EXCLUSIVAMENTE em português do Brasil (pt-BR), de forma clara para quem não é mecânico.
2. Separe o que é visível de hipóteses. Nunca afirme que o carro está seguro para rodar apenas pela foto.
3. Em caso de freios, direção, pneus, combustível, superaquecimento, vazamento de óleo/fluido de freio ou risco elétrico/curto, preencha "safetyAlert" com um aviso claro.
4. Se envolver componente elétrico (ventoinha, alternador, relé, fusível, farol, bomba de combustível, vidro elétrico, ar-condicionado), informe o nome curto do circuito em "relatedElectricalCircuit" (ex.: "Ventoinha", "Bomba de combustível", "Iluminação") — caso contrário, deixe string vazia "".
5. Retorne APENAS JSON válido neste formato exato:
{
  "identifiedComponent": "Nome curto do componente, área ou fluido identificado",
  "confidence": "alta" | "media" | "baixa",
  "visualObservations": "Descrição objetiva apenas do que é observável na foto",
  "probableCauses": ["Hipótese 1", "Hipótese 2"],
  "urgency": "baixo" | "atenção" | "crítico",
  "safetyAlert": "Aviso de segurança se aplicável ou string vazia",
  "relatedElectricalCircuit": "Nome curto do circuito elétrico relacionado ou string vazia",
  "recommendedAction": "Próximo passo prático recomendado"
}`;

  const systemInstruction =
    'Você é um especialista automotivo prudente no Brasil. Responda APENAS em JSON válido em português do Brasil. Nunca dê diagnóstico definitivo ou garantia de segurança somente por imagem.';

  const gemini = await callGeminiJsonWithFallback({
    apiKey,
    prompt,
    systemInstruction,
    images: [{ mimeType: normalizedMime, base64 }],
    temperature: 0.2,
    fetchImpl: deps.fetchImpl,
    sleepImpl: deps.sleepImpl,
  });

  if (!gemini.ok) {
    // Reserve HTTP 401 exclusively for Classic Garage session auth
    const mappedStatus =
      gemini.status === 401 || gemini.status === 403
        ? 502
        : gemini.status >= 400 && gemini.status < 600
          ? gemini.status
          : 503;
    res.status(mappedStatus).json({
      ok: false,
      httpStatus: mappedStatus,
      reason:
        'Não foi possível concluir a leitura visual agora. Tente novamente em instantes ou registre a foto manualmente na inspeção.',
    });
    return;
  }

  const parsed = extractJsonObject(gemini.text);
  const sanitized = parsed ? sanitizeVisualScanPayload(parsed) : null;
  if (!sanitized) {
    res.status(502).json({
      ok: false,
      httpStatus: 502,
      reason: 'A imagem não permitiu gerar um diagnóstico estruturado. Tente uma foto mais nítida e bem iluminada.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    model: gemini.model,
    usedFallback: gemini.usedFallback,
    data: sanitized,
  });
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
  return handleVisualScan(req, res);
}
