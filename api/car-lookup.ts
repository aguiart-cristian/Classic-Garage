/**
 * Vercel Serverless Function — POST /api/car-lookup
 *
 * Recebe `{ query: string }` (ex.: "Classic LS 2013", "Gol G5 1.6 Power 2011"),
 * busca ficha técnica e equipamentos prováveis usando a API gratuita do Google Gemini,
 * com cache em memória no servidor e rate limit por IP (10 buscas/minuto).
 *
 * Em caso de chave ausente, limite atingido ou falha externa, devolve
 * `{ fallbackManual: true, reason: "..." }` sem estourar erro 500 e sem gravar no cache.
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

export interface CarLookupEquipment {
  hasAC: boolean;
  hasFrontPowerWindows: boolean;
  hasRearPowerWindows: boolean;
  hasPowerLocks: boolean;
  hasRemoteControl: boolean;
  hasAlarm: boolean;
  hasABS: boolean;
  hasUsbCharger: boolean;
  hasFoldingRearSeat: boolean;
  hasHubcaps: boolean;
  hasSparkPlugWires: boolean;
}

export interface CarLookupData {
  brand: string;
  model: string;
  version: string;
  year: number | null;
  engine: string;
  fuel: string;
  transmission: 'manual' | 'automatic';
  timingSystem: 'belt' | 'chain';
  equipment: CarLookupEquipment;
  summary: string;
}

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24 horas
const MAX_CACHE_ENTRIES = 250;
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minuto
const RATE_LIMIT_MAX_REQUESTS = 10;

interface CacheEntry {
  data: CarLookupData;
  expiresAt: number;
}

const lookupCache = new Map<string, CacheEntry>();
const rateLimitByIp = new Map<string, number[]>();

/** Limpa cache e contadores em memória (útil em testes). */
export function resetServerLookupState(): void {
  lookupCache.clear();
  rateLimitByIp.clear();
}

/** Normaliza o texto de busca (minúsculas, sem acentos, espaços extras removidos). */
export function normalizeLookupQuery(query: string): string {
  return String(query || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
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

function getCached(key: string, now = Date.now()): CarLookupData | null {
  const entry = lookupCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < now) {
    lookupCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCached(key: string, data: CarLookupData, now = Date.now()): void {
  // Segurança: nunca grava entradas incompletas ou inválidas
  if (!key || !data.brand || !data.model || !data.equipment) return;
  if (lookupCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = lookupCache.keys().next().value;
    if (oldestKey) lookupCache.delete(oldestKey);
  }
  lookupCache.set(key, { data, expiresAt: now + CACHE_TTL_MS });
}

function toBool(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const lower = v.trim().toLowerCase();
    if (lower === 'true' || lower === 'sim' || lower === '1') return true;
    if (lower === 'false' || lower === 'nao' || lower === 'não' || lower === '0') return false;
  }
  return fallback;
}

export function sanitizeLookupPayload(raw: Record<string, unknown>): CarLookupData | null {
  const brand = typeof raw.brand === 'string' ? raw.brand.trim() : '';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!brand || !model) return null;

  const yearRaw =
    typeof raw.year === 'number'
      ? raw.year
      : typeof raw.year === 'string' && raw.year.trim()
        ? Number.parseInt(raw.year.trim(), 10)
        : NaN;
  const maxYear = new Date().getFullYear() + 2;
  const year =
    Number.isInteger(yearRaw) && yearRaw >= 1950 && yearRaw <= maxYear ? yearRaw : null;

  const transmissionRaw = String(raw.transmission || '').toLowerCase();
  const transmission: 'manual' | 'automatic' =
    transmissionRaw === 'automatic' ||
    transmissionRaw.includes('autom') ||
    transmissionRaw.includes('cvt') ||
    transmissionRaw.includes('dsg')
      ? 'automatic'
      : 'manual';

  const timingRaw = String(raw.timingSystem || '').toLowerCase();
  const timingSystem: 'belt' | 'chain' =
    timingRaw === 'chain' || timingRaw.includes('corrente') ? 'chain' : 'belt';

  const eq = (raw.equipment && typeof raw.equipment === 'object'
    ? raw.equipment
    : {}) as Record<string, unknown>;

  return {
    brand,
    model,
    version: typeof raw.version === 'string' ? raw.version.trim() : '',
    year,
    engine: typeof raw.engine === 'string' ? raw.engine.trim() : '',
    fuel: typeof raw.fuel === 'string' ? raw.fuel.trim() : '',
    transmission,
    timingSystem,
    equipment: {
      hasAC: toBool(eq.hasAC, false),
      hasFrontPowerWindows: toBool(eq.hasFrontPowerWindows, false),
      hasRearPowerWindows: toBool(eq.hasRearPowerWindows, false),
      hasPowerLocks: toBool(eq.hasPowerLocks, false),
      hasRemoteControl: toBool(eq.hasRemoteControl, false),
      hasAlarm: toBool(eq.hasAlarm, false),
      hasABS: toBool(eq.hasABS, false),
      hasUsbCharger: toBool(eq.hasUsbCharger, false),
      hasFoldingRearSeat: toBool(eq.hasFoldingRearSeat, false),
      hasHubcaps: toBool(eq.hasHubcaps, false),
      hasSparkPlugWires: toBool(eq.hasSparkPlugWires, true),
    },
    summary:
      typeof raw.summary === 'string' && raw.summary.trim()
        ? raw.summary.trim()
        : 'Confira e ajuste os equipamentos reais do seu exemplar antes de iniciar a inspeção.',
  };
}

export function parseJsonFromGemini(text: string): Record<string, unknown> | null {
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

function buildGeminiPrompt(query: string): string {
  return `Você é um especialista em fichas técnicas de automóveis vendidos no mercado brasileiro.
O usuário digitou o carro: "${query}".

Retorne EXCLUSIVAMENTE um objeto JSON válido (sem markdown, sem crases, sem comentários) seguindo exatamente este formato:
{
  "brand": "Marca (ex.: Chevrolet, Volkswagen, Fiat, Honda, Toyota)",
  "model": "Modelo (ex.: Classic, Gol, Uno, Civic, Corolla)",
  "version": "Versão provável (ex.: LS, G5 1.6 Power, XEi) ou string vazia",
  "year": 2013,
  "engine": "Motorização provável (ex.: 1.0 VHC-E 8V, 1.6 VHT 8V)",
  "fuel": "Combustível (ex.: Flex, Gasolina, Diesel)",
  "transmission": "manual ou automatic",
  "timingSystem": "belt ou chain",
  "equipment": {
    "hasAC": true,
    "hasFrontPowerWindows": true,
    "hasRearPowerWindows": false,
    "hasPowerLocks": false,
    "hasRemoteControl": false,
    "hasAlarm": false,
    "hasABS": false,
    "hasUsbCharger": false,
    "hasFoldingRearSeat": false,
    "hasHubcaps": true,
    "hasSparkPlugWires": true
  },
  "summary": "Resumo curto em português do Brasil (1 a 2 frases) explicando o que costuma ser de série e o que varia como opcional nessa versão no Brasil."
}

Regras obrigatórias:
- Baseie-se na configuração real brasileira do ano/versão informado.
- Sempre preencha "brand" e "model".
- Em "transmission", use estritamente "manual" ou "automatic".
- Em "timingSystem", use "belt" (correia dentada) ou "chain" (corrente de comando).
- Em "hasSparkPlugWires", use true se o motor usa cabos de vela tradicionais e false se usa bobina individual direta (COP) ou diesel.
- Se algum opcional variar muito nessa versão, marque o valor mais provável e avise no campo "summary" para o dono confirmar.`;
}

function decodeTextChunk(chunk: string | Uint8Array): string {
  if (typeof chunk === 'string') return chunk;
  return new TextDecoder().decode(chunk);
}

async function readRequestBody(req: IncomingRequest): Promise<{ query?: unknown }> {
  const raw = req.body;
  if (raw !== undefined && raw !== null) {
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as { query?: unknown }) : {};
      } catch {
        return {};
      }
    }
    if (raw instanceof Uint8Array) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(raw));
        return parsed && typeof parsed === 'object' ? (parsed as { query?: unknown }) : {};
      } catch {
        return {};
      }
    }
    if (typeof raw === 'object') {
      return raw as { query?: unknown };
    }
    return {};
  }

  // Fallback para runtimes Node onde req.body não veio pré-parseado
  if (typeof req[Symbol.asyncIterator] === 'function') {
    try {
      let text = '';
      for await (const chunk of req as AsyncIterable<string | Uint8Array>) {
        text += decodeTextChunk(chunk);
        if (text.length > 16_384) break;
      }
      if (text.trim()) {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? (parsed as { query?: unknown }) : {};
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
      fallbackManual: true,
      httpStatus: 405,
      reason: 'Método não suportado (HTTP 405). Use POST /api/car-lookup.',
    });
    return;
  }

  const body = await readRequestBody(req);
  const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
  const normalizedKey = normalizeLookupQuery(rawQuery);

  if (normalizedKey.length < 2 || normalizedKey.length > 120) {
    res.status(400).json({
      fallbackManual: true,
      httpStatus: 400,
      reason: 'Informe o nome do carro (ex.: "Classic LS 2013" ou "Gol G5 1.6 Power 2011").',
    });
    return;
  }

  // 1. Verifica cache em memória antes do rate limit (consultas repetidas não consomem cota)
  const cached = getCached(normalizedKey);
  if (cached) {
    res.status(200).json({ ...cached, cached: true, fallbackManual: false });
    return;
  }

  // 2. Rate limit simples por IP (máx. 10 buscas por minuto)
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({
      fallbackManual: true,
      httpStatus: 429,
      reason: 'Limite temporário de buscas atingido (HTTP 429 — máximo 10 por minuto). Você pode preencher manualmente.',
    });
    return;
  }

  // 3. Verifica configuração da chave gratuita do Gemini
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(200).json({
      fallbackManual: true,
      reason:
        'Variável GEMINI_API_KEY não configurada no servidor da Vercel. Preencha os dados manualmente ou configure a chave nas Environment Variables.',
    });
    return;
  }

  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 14_000);

  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: buildGeminiPrompt(rawQuery) }] }],
        generationConfig: {
          temperature: 0.2,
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
        /* ignora se corpo não for JSON */
      }

      const reason =
        upstream.status === 429
          ? `Cota temporária da API Gemini atingida (HTTP 429). Preencha manualmente ou tente novamente em instantes.`
          : upstream.status === 401 || upstream.status === 403
            ? `Chave GEMINI_API_KEY recusada pelo Google (HTTP ${upstream.status})${detail}. Confira a chave na Vercel.`
            : upstream.status === 404
              ? `Modelo "${model}" não encontrado na API Gemini (HTTP 404)${detail}. Verifique GEMINI_MODEL.`
              : `A API Gemini retornou HTTP ${upstream.status}${detail}. Preencha os dados manualmente.`;

      // Nunca grava erro no cache
      res.status(200).json({
        fallbackManual: true,
        httpStatus: upstream.status,
        reason,
      });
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

    const parsed = parseJsonFromGemini(text);
    const sanitized = parsed ? sanitizeLookupPayload(parsed) : null;

    if (!sanitized) {
      // Nunca grava resposta inválida no cache
      res.status(200).json({
        fallbackManual: true,
        reason: 'A IA retornou uma resposta incompleta que não pôde ser interpretada em JSON. Preencha os dados manualmente.',
      });
      return;
    }

    setCached(normalizedKey, sanitized);
    res.status(200).json({ ...sanitized, cached: false, fallbackManual: false });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    res.status(200).json({
      fallbackManual: true,
      reason: isAbort
        ? 'A consulta à API Gemini excedeu o tempo limite (14s). Tente novamente ou preencha manualmente.'
        : 'Falha de rede ao consultar a API Gemini. Preencha os dados manualmente.',
    });
  } finally {
    clearTimeout(timeout);
  }
}
