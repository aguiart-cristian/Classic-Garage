/**
 * Vercel Serverless Function — POST /api/electrical-lookup
 *
 * Generates an equipment-filtered initial fuse/relay table (`cofre` and `cabine`)
 * and grounded online manual/schematic references for the specified vehicle.
 *
 * Security & reliability guarantees:
 * - Protected by `requireApiAuth` (stateless HMAC-SHA256 HttpOnly cookie).
 * - Uses Google Search Grounding (`enableGoogleSearch: true`) to return real references only.
 * - Strictly forbids inventing wire colors, pinouts, or fabricated URLs.
 * - Forces every generated item to `status: 'pendente_conferencia'` until confirmed on the real cover.
 * - Never forwards upstream Gemini 401/403 status codes (maps them to HTTP 502).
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

const MAX_PAYLOAD_BYTES = 16_384; // 16 KB
const RATE_LIMIT_CONFIG = {
  bucket: 'electrical-lookup',
  maxPerMinute: 6,
  maxPerHour: 25,
};

export interface ElectricalLookupItemDto {
  box: 'cofre' | 'cabine';
  position: string;
  amperage: string;
  circuit: string;
  kind: 'fusivel' | 'rele';
  status: 'pendente_conferencia';
  notes: string;
}

export interface ElectricalReferenceDto {
  title: string;
  url: string;
  source: string;
  snippet: string;
}

export function resetElectricalLookupRateLimit(): void {
  resetApiRateLimitBucket('electrical-lookup');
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

function sanitizeText(raw: unknown, max = 160): string {
  return typeof raw === 'string'
    ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^https:\/\/[^\s]+$/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function sanitizeElectricalPayload(
  raw: Record<string, unknown>,
  groundingLinks: { title: string; url: string }[] = [],
): {
  items: ElectricalLookupItemDto[];
  references: ElectricalReferenceDto[];
  safetyNote: string;
} {
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: ElectricalLookupItemDto[] = [];
  const seenKey = new Set<string>();

  for (const entry of rawItems.slice(0, 80)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const boxRaw = sanitizeText(obj.box, 20).toLowerCase();
    const box: 'cofre' | 'cabine' =
      boxRaw.includes('cofre') || boxRaw.includes('motor') || boxRaw.includes('engine')
        ? 'cofre'
        : 'cabine';
    const kindRaw = sanitizeText(obj.kind, 20).toLowerCase();
    const kind: 'fusivel' | 'rele' =
      kindRaw.includes('rele') || kindRaw.includes('relé') || kindRaw.includes('relay')
        ? 'rele'
        : 'fusivel';
    const position = sanitizeText(obj.position, 24);
    const amperage = sanitizeText(obj.amperage, 20);
    const circuit = sanitizeText(obj.circuit, 140);
    const notes = sanitizeText(obj.notes, 200);
    if (!position || !circuit) continue;

    const dedupe = `${box}|${position.toLowerCase()}|${circuit.toLowerCase()}`;
    if (seenKey.has(dedupe)) continue;
    seenKey.add(dedupe);

    items.push({
      box,
      position,
      amperage: amperage || (kind === 'rele' ? 'Relé' : 'A confirmar'),
      circuit,
      kind,
      // Mandatory safety lock: every AI-generated item starts pending manual confirmation
      status: 'pendente_conferencia',
      notes,
    });
  }

  const refSeen = new Set<string>();
  const references: ElectricalReferenceDto[] = [];

  // Prioritize real Google Search Grounding URLs
  for (const g of groundingLinks.slice(0, 12)) {
    const valid = safeHttpsUrl(g.url);
    if (!valid || refSeen.has(valid)) continue;
    refSeen.add(valid);
    let host = 'Fonte verificada';
    try {
      host = new URL(valid).hostname.replace(/^www\./, '');
    } catch {
      /* ignore */
    }
    references.push({
      title: sanitizeText(g.title, 140) || host,
      url: valid,
      source: host,
      snippet: 'Referência encontrada na busca online para conferência.',
    });
  }

  // Only accept JSON-listed references that match a real https URL (and never duplicate)
  const rawRefs = Array.isArray(raw.references) ? raw.references : [];
  const groundingUrlSet = new Set(groundingLinks.map((l) => safeHttpsUrl(l.url)).filter(Boolean));
  for (const entry of rawRefs.slice(0, 12)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const valid = safeHttpsUrl(obj.url);
    if (!valid || refSeen.has(valid)) continue;
    // When grounding returned real URLs, only keep URLs corroborated by grounding
    if (groundingUrlSet.size > 0 && !groundingUrlSet.has(valid)) continue;
    refSeen.add(valid);
    let host = 'Referência';
    try {
      host = new URL(valid).hostname.replace(/^www\./, '');
    } catch {
      /* ignore */
    }
    references.push({
      title: sanitizeText(obj.title, 140) || host,
      url: valid,
      source: sanitizeText(obj.source, 60) || host,
      snippet: sanitizeText(obj.snippet, 220),
    });
  }

  const safetyNote =
    sanitizeText(raw.safetyNote, 320) ||
    'Todos os itens gerados pela IA iniciam como "Pendente de conferência". Antes de substituir qualquer fusível ou relé, confirme posição e amperagem diretamente na tampa da caixa real e no manual do proprietário. Nunca instale fusível de amperagem superior.';

  return { items, references, safetyNote };
}

function buildEquipmentListText(rawEq: unknown): string {
  if (!rawEq || typeof rawEq !== 'object' || Array.isArray(rawEq)) return 'Equipamentos não especificados.';
  const eq = rawEq as Record<string, unknown>;
  const labels: [string, string][] = [
    ['hasAC', 'Ar-condicionado'],
    ['hasFrontPowerWindows', 'Vidros elétricos dianteiros'],
    ['hasRearPowerWindows', 'Vidros elétricos traseiros'],
    ['hasPowerLocks', 'Travas elétricas'],
    ['hasRemoteControl', 'Controle remoto / telecomando'],
    ['hasAlarm', 'Alarme'],
    ['hasABS', 'Freio ABS'],
    ['hasUsbCharger', 'Tomada/carregador USB'],
  ];
  const present: string[] = [];
  const absent: string[] = [];
  for (const [k, label] of labels) {
    if (eq[k] === true) present.push(label);
    else if (eq[k] === false) absent.push(label);
  }
  return `Equipamentos confirmados: ${present.length ? present.join(', ') : 'nenhum informado'}. Ausentes (NÃO incluir circuitos exclusivos deles): ${absent.length ? absent.join(', ') : 'nenhum'}.`;
}

export interface ElectricalLookupDeps {
  apiKey?: string;
  sessionSecret?: string;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export async function handleElectricalLookup(
  req: IncomingRequest,
  res: OutgoingResponse,
  deps: ElectricalLookupDeps = {},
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
      reason: 'Método não permitido (HTTP 405). Use POST /api/electrical-lookup.',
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
      reason: bodyResult.reason,
    });
    return;
  }

  const body = bodyResult.body;
  const veh = (body.vehicle && typeof body.vehicle === 'object' ? body.vehicle : {}) as Record<string, unknown>;
  const make = sanitizeText(veh.make, 50);
  const model = sanitizeText(veh.model, 60);
  const version = sanitizeText(veh.version, 60);
  const year = sanitizeText(String(veh.year ?? ''), 10);
  const engine = sanitizeText(veh.engine, 60);
  const fuel = sanitizeText(veh.fuel, 30);

  if (!make || !model) {
    res.status(400).json({
      ok: false,
      httpStatus: 400,
      reason: 'Informe ao menos marca e modelo do veículo para pesquisar a elétrica.',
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

  const apiKey = (deps.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      reason: 'A consulta elétrica automática não está disponível no servidor agora. Você pode cadastrar posições manualmente.',
    });
    return;
  }

  const equipmentText = buildEquipmentListText(body.equipment);
  const prompt = `Pesquise na web o diagrama/tabela real das caixas de fusíveis e relés (cofre do motor e cabine/painel) para o veículo vendido no Brasil:
- Veículo: ${make} ${model} ${version} ${year}
- Motorização: ${engine || 'não informada'} | Combustível: ${fuel || 'não informado'}
- ${equipmentText}

REGRAS ESTRITAS DE SEGURANÇA:
1. Responda EXCLUSIVAMENTE em português do Brasil (pt-BR).
2. Retorne APENAS um objeto JSON válido (sem texto antes ou depois, sem comentários) com a estrutura:
{
  "safetyNote": "Aviso curto em pt-BR reforçando conferência obrigatória na tampa real e manual do proprietário.",
  "items": [
    {
      "box": "cofre" ou "cabine",
      "position": "Ex.: F1, F12, R3, K1",
      "amperage": "Ex.: 10A, 15A, 20A, 30A, Relé 40A",
      "circuit": "Função/circuito do fusível ou relé",
      "kind": "fusivel" ou "rele",
      "notes": "Observação curta se variar por versão/ano ou string vazia"
    }
  ],
  "references": [
    {
      "title": "Título real do manual ou guia encontrado na busca",
      "url": "https://...",
      "source": "Nome do site",
      "snippet": "O que o material cobre"
    }
  ]
}
3. NUNCA invente cores de fios, pinagens de conectores ou esquemas elétricos de memória.
4. NUNCA invente URLs ou links que não foram retornados pela busca. Se não encontrar link confiável, deixe "references": [].
5. Filtre os itens pelos equipamentos informados (não inclua circuito exclusivo de ABS, ar-condicionado ou vidro traseiro se marcado como ausente).
6. Se alguma posição ou amperagem puder variar conforme o ano/lote, avise no campo "notes" para confirmar na tampa real.`;

  const systemInstruction =
    'Você é um técnico automotivo brasileiro rigoroso. Nunca invente cores de fios, pinagens, números de fusível ou URLs falsas. Baseie-se em resultados reais da busca web e responda exclusivamente em JSON válido em português do Brasil.';

  const gemini = await callGeminiJsonWithFallback({
    apiKey,
    prompt,
    systemInstruction,
    temperature: 0.15,
    enableGoogleSearch: true,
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
        'Não foi possível consultar a tabela elétrica agora. Você pode cadastrar posições manualmente ou tentar novamente mais tarde.',
    });
    return;
  }

  const parsed = extractJsonObject(gemini.text);
  const sanitized = parsed
    ? sanitizeElectricalPayload(parsed, gemini.groundingLinks ?? [])
    : null;

  if (!sanitized || (sanitized.items.length === 0 && sanitized.references.length === 0)) {
    res.status(502).json({
      ok: false,
      httpStatus: 502,
      reason:
        'A consulta não retornou dados elétricos suficientes. Cadastre as posições manualmente a partir da tampa do seu carro.',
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
  return handleElectricalLookup(req, res);
}
