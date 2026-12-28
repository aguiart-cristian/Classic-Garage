/**
 * Vercel Serverless Function — POST /api/generate-action-plan
 *
 * Generates a prioritized, scheduled Action Plan in Brazilian Portuguese (pt-BR)
 * with optional monthly budget, tasks/month, and target end date constraints.
 * Returns the unified JSON contract extended with `scheduledMonth` and `targetDate`.
 */

declare const process: { env: Record<string, string | undefined> };

interface IncomingRequest {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  [Symbol.asyncIterator]?: () => AsyncIterator<string | Uint8Array>;
}

interface OutgoingResponse {
  status(code: number): OutgoingResponse;
  setHeader(name: string, value: string): void;
  json(payload: unknown): void;
  end?: () => void;
}

const DEFAULT_MODEL = 'gemini-2.5-flash';
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 8;

const rateLimitByIp = new Map<string, number[]>();

export function resetActionPlanRateLimit(): void {
  rateLimitByIp.clear();
}

function getClientIp(req: IncomingRequest): string {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  if (Array.isArray(fwd) && fwd[0]) return fwd[0].split(',')[0].trim();
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(ip: string, now = Date.now()): boolean {
  const recent = (rateLimitByIp.get(ip) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateLimitByIp.set(ip, recent);
    return true;
  }
  recent.push(now);
  rateLimitByIp.set(ip, recent);
  return false;
}

function decodeChunk(chunk: string | Uint8Array): string {
  return typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
}

async function readRequestBody(req: IncomingRequest): Promise<Record<string, unknown>> {
  const raw = req.body;
  if (raw !== undefined && raw !== null) {
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    }
    if (raw instanceof Uint8Array) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(raw));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    }
    if (typeof raw === 'object') return raw as Record<string, unknown>;
    return {};
  }

  if (typeof req[Symbol.asyncIterator] === 'function') {
    try {
      let text = '';
      for await (const chunk of req as AsyncIterable<string | Uint8Array>) {
        text += decodeChunk(chunk);
        if (text.length > 65_536) break;
      }
      if (text.trim()) {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      }
    } catch {
      return {};
    }
  }
  return {};
}

function sanitizeErrorMessage(msg: string, secret: string): string {
  const safe = secret ? msg.split(secret).join('[REDACTED]') : msg;
  return safe.replace(/\s+/g, ' ').trim().slice(0, 180);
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

function sanitizePlanContract(raw: Record<string, unknown>) {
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
      const rawDate = typeof r.targetDate === 'string' ? r.targetDate.trim() : '';
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : undefined;
      const rawMonth = typeof r.scheduledMonth === 'string' ? r.scheduledMonth.trim() : '';
      const scheduledMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth)
        ? rawMonth
        : targetDate
          ? targetDate.slice(0, 7)
          : undefined;

      return {
        title,
        category,
        priority: normalizePriority(r.priority),
        linkedInspectionItemIds,
        diagnosis,
        ...(legalNote ? { legalNote } : {}),
        estimatedPartsCost: toReaisNumber(r.estimatedPartsCost),
        estimatedLaborCost: toReaisNumber(r.estimatedLaborCost),
        ...(scheduledMonth ? { scheduledMonth } : {}),
        ...(targetDate ? { targetDate } : {}),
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
      reason: 'Método não suportado (HTTP 405). Use POST /api/generate-action-plan.',
    });
    return;
  }

  const body = await readRequestBody(req);
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';

  if (prompt.length < 30 || prompt.length > 35_000) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'O contexto enviado para gerar o plano está vazio ou fora do tamanho permitido.',
    });
    return;
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({
      ok: false,
      httpStatus: 429,
      reason:
        'Limite temporário de gerações atingido (HTTP 429 — máximo 8 por minuto). Você pode usar o Modo Manual (copiar prompt e colar JSON).',
    });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(200).json({
      ok: false,
      reason:
        'Variável GEMINI_API_KEY não configurada no servidor da Vercel. Use o Modo Manual (copiar prompt e colar JSON) logo abaixo.',
    });
    return;
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const systemInstruction =
    'Você é um planejador de manutenção automotiva especialista no mercado brasileiro. Responda EXCLUSIVAMENTE em português do Brasil (pt-BR), com custos em Reais (R$), notas de CTB/CONTRAN quando aplicável, e cronograma mensal (scheduledMonth no formato AAAA-MM). Retorne APENAS JSON válido com "summary" e "recommendations".';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 28_000);

  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!upstream.ok) {
      let detail = '';
      try {
        const errPayload = (await upstream.json()) as { error?: { message?: string } };
        if (errPayload?.error?.message) {
          detail = ` (${sanitizeErrorMessage(errPayload.error.message, apiKey)})`;
        }
      } catch {
        /* ignore */
      }

      const reason =
        upstream.status === 429
          ? 'Cota temporária da API Gemini atingida (HTTP 429). Use o Modo Manual ou tente novamente em instantes.'
          : upstream.status === 401 || upstream.status === 403
            ? `Chave GEMINI_API_KEY recusada pelo Google (HTTP ${upstream.status})${detail}. Use o Modo Manual ou revise a chave na Vercel.`
            : upstream.status === 404
              ? `Modelo "${model}" não encontrado na API Gemini (HTTP 404)${detail}.`
              : `A API Gemini retornou HTTP ${upstream.status}${detail}. Use o Modo Manual logo abaixo.`;

      res.status(200).json({ ok: false, httpStatus: upstream.status, reason });
      return;
    }

    const payload = (await upstream.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text =
      payload.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('\n')
        .trim() || '';

    const parsed = extractJsonObject(text);
    const sanitized = parsed ? sanitizePlanContract(parsed) : null;

    if (!sanitized) {
      res.status(200).json({
        ok: false,
        reason:
          'A IA retornou uma resposta fora do contrato JSON esperado. Tente novamente ou importe via Modo Manual.',
      });
      return;
    }

    res.status(200).json({ ok: true, data: sanitized });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    res.status(200).json({
      ok: false,
      reason: isAbort
        ? 'A geração automática excedeu o tempo limite (28s). Tente novamente ou utilize o Modo Manual.'
        : 'Falha de rede ao consultar a rota /api/generate-action-plan. O Modo Manual segue disponível normalmente.',
    });
  } finally {
    clearTimeout(timeout);
  }
}
