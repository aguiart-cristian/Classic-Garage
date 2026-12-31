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

import { requireApiAuth } from './_utils/auth.js';
import { callGeminiJsonWithFallback } from './_utils/geminiWithFallback.js';
import {
  checkApiRateLimit,
  readBoundedJsonBody,
  resetApiRateLimitBucket,
  type IncomingRequest,
  type OutgoingResponse,
} from './_utils/requestGuard.js';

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

const CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24 horas
const MAX_CACHE_ENTRIES = 250;
const MAX_PAYLOAD_BYTES = 4_096; // 4 KB
const RATE_LIMIT_CONFIG = {
  bucket: 'car-lookup',
  maxPerMinute: 10,
  maxPerHour: 40,
};

interface CacheEntry {
  data: CarLookupData;
  expiresAt: number;
}

const lookupCache = new Map<string, CacheEntry>();

/** Limpa cache e contadores em memória (útil em testes). */
export function resetServerLookupState(): void {
  lookupCache.clear();
  resetApiRateLimitBucket('car-lookup');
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
  const safeQuery = query.replace(/[\r\n\t"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `Você é um especialista em fichas técnicas de automóveis vendidos no mercado brasileiro.
O usuário digitou o carro: "${safeQuery}".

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

  const auth = requireApiAuth(req, res);
  if (!auth.ok) return;

  const bodyResult = await readBoundedJsonBody(req, MAX_PAYLOAD_BYTES);
  if (!bodyResult.ok) {
    res.status(bodyResult.status).json({
      fallbackManual: true,
      httpStatus: bodyResult.status,
      reason: bodyResult.reason,
    });
    return;
  }

  const body = bodyResult.body;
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

  // 2. Rate limit por IP/sessão (10/min e 40/hora) + proteção global por instância
  const rateDecision = checkApiRateLimit(req, res, {
    ...RATE_LIMIT_CONFIG,
    sessionId: auth.sessionId,
  });
  if (!rateDecision.allowed) {
    res.status(429).json({
      fallbackManual: true,
      httpStatus: 429,
      retryAfterSeconds: rateDecision.retryAfterSeconds,
      reason: rateDecision.reason,
    });
    return;
  }

  // 3. Verifica configuração da chave central do Gemini no servidor
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({
      fallbackManual: true,
      httpStatus: 503,
      reason:
        'A busca automática não está disponível no servidor neste momento. Você pode preencher os dados do veículo manualmente.',
    });
    return;
  }

  const systemInstruction =
    'Você é um especialista em fichas técnicas de automóveis vendidos no Brasil. Responda EXCLUSIVAMENTE em português do Brasil (pt-BR) retornando APENAS um objeto JSON válido com brand, model, version, year, engine, fuel, transmission, timingSystem, equipment e summary.';

  const gemini = await callGeminiJsonWithFallback({
    apiKey,
    prompt: buildGeminiPrompt(rawQuery),
    systemInstruction,
    temperature: 0.2,
  });

  if (!gemini.ok) {
    // Nunca grava erro no cache; em falha transitória após retries/fallback devolve HTTP 503 limpo
    const httpStatus = gemini.status === 503 ? 503 : 200;
    res.status(httpStatus).json({
      fallbackManual: true,
      httpStatus: gemini.upstreamStatus ?? gemini.status,
      reason: gemini.reason,
    });
    return;
  }

  const parsed = parseJsonFromGemini(gemini.text);
  const sanitized = parsed ? sanitizeLookupPayload(parsed) : null;

  if (!sanitized) {
    // Nunca grava resposta inválida no cache
    res.status(503).json({
      fallbackManual: true,
      httpStatus: 503,
      reason:
        'A IA retornou uma ficha incompleta fora do formato JSON esperado. Utilize o "Modo Manual" para preencher os dados.',
    });
    return;
  }

  setCached(normalizedKey, sanitized);
  res.status(200).json({
    ...sanitized,
    cached: false,
    fallbackManual: false,
    model: gemini.model,
    usedFallback: gemini.usedFallback,
  });
}
