/**
 * Vercel Serverless Function — POST /api/analyze-vehicle
 *
 * Accepts vehicle specs, scope, filtered inspection defects (with exact IDs),
 * optional budget cap, and optional OBD-II notes. Calls Google Gemini using
 * GEMINI_API_KEY and GEMINI_MODEL (fallback: gemini-2.5-flash) and returns the
 * unified JSON contract strictly in Brazilian Portuguese (pt-BR).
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

const MAX_PAYLOAD_BYTES = 49_152; // 48 KB
const RATE_LIMIT_CONFIG = {
  bucket: 'analyze-vehicle',
  maxPerMinute: 6,
  maxPerHour: 25,
};

export function resetAnalyzeRateLimit(): void {
  resetApiRateLimitBucket('analyze-vehicle');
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

function normalizePriority(raw: unknown): 'safety' | 'mechanical' | 'preventive' | 'upgrade' {
  const val = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (val === 'safety' || val === 'seguranca' || val === 'critica' || val === 'critico') return 'safety';
  if (val === 'mechanical' || val === 'mecanica' || val === 'mecanico') return 'mechanical';
  if (val === 'upgrade' || val === 'melhoria' || val === 'estetica') return 'upgrade';
  return 'preventive';
}

function toReaisNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[R$\s]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const n = Number(cleaned);
    if (Number.isFinite(n) && n >= 0) return Math.round(n * 100) / 100;
  }
  return 0;
}

function sanitizeContract(raw: Record<string, unknown>) {
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const list = Array.isArray(raw.recommendations) ? raw.recommendations : [];
  const recommendations = list
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)))
    .map((r) => {
      const title = typeof r.title === 'string' ? r.title.trim() : '';
      const category = typeof r.category === 'string' ? r.category.trim() : 'Geral';
      const diagnosis = typeof r.diagnosis === 'string' ? r.diagnosis.trim() : '';
      const legalNote =
        typeof r.legalNote === 'string' && r.legalNote.trim() ? r.legalNote.trim() : undefined;
      const linkedInspectionItemIds = Array.isArray(r.linkedInspectionItemIds)
        ? Array.from(
            new Set(
              r.linkedInspectionItemIds
                .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                .map((id) => id.trim()),
            ),
          )
        : [];
      return {
        title,
        category,
        priority: normalizePriority(r.priority),
        linkedInspectionItemIds,
        diagnosis,
        ...(legalNote ? { legalNote } : {}),
        estimatedPartsCost: toReaisNumber(r.estimatedPartsCost),
        estimatedLaborCost: toReaisNumber(r.estimatedLaborCost),
      };
    })
    .filter((r) => r.title && r.diagnosis);

  if (!summary || recommendations.length === 0) return null;
  return { summary, recommendations };
}

export default async function handler(req: IncomingRequest, res: OutgoingResponse): Promise<void> {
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
      reason: 'Método não suportado (HTTP 405). Use POST /api/analyze-vehicle.',
    });
    return;
  }

  const auth = requireApiAuth(req, res);
  if (!auth.ok) return;

  const bodyResult = await readBoundedJsonBody(req, MAX_PAYLOAD_BYTES);
  if (!bodyResult.ok) {
    res.status(bodyResult.status).json({
      ok: false,
      httpStatus: bodyResult.status,
      reason: bodyResult.reason,
    });
    return;
  }

  const body = bodyResult.body;
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';

  if (prompt.length < 30 || prompt.length > 30_000) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'O contexto enviado para análise está vazio ou fora do tamanho permitido.',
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
      reason: rateDecision.reason,
    });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      reason:
        'A análise automática não está disponível no servidor neste momento. Use o Modo Manual logo abaixo para copiar a pergunta e colar a resposta.',
    });
    return;
  }

  const systemInstruction =
    'Você é um consultor automotivo especialista no mercado brasileiro. Responda EXCLUSIVAMENTE em português do Brasil (pt-BR), com valores realistas em Reais (R$) e observações de CTB/CONTRAN quando aplicável. Retorne APENAS um objeto JSON válido com "summary" e "recommendations".';

  const gemini = await callGeminiJsonWithFallback({
    apiKey,
    prompt,
    systemInstruction,
    temperature: 0.25,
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

  const parsed = extractJsonObject(gemini.text);
  const sanitized = parsed ? sanitizeContract(parsed) : null;

  if (!sanitized) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      reason:
        'A IA retornou uma resposta incompleta fora do contrato JSON esperado. Tente novamente ou utilize o "Modo Manual".',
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
