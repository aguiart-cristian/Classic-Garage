/**
 * Vercel Serverless Function — POST /api/ai-assistant
 *
 * Protected backend proxy for the Classic Garage AI Assistant so users do not
 * have to supply their own API key directly in the browser.
 * Enforces strict payload size limits and multi-window per-IP rate limiting.
 */

declare const process: { env: Record<string, string | undefined> };

import { requireApiAuth } from './_utils/auth.js';
import { callGeminiTextWithFallback } from './_utils/geminiWithFallback.js';
import {
  checkApiRateLimit,
  readBoundedJsonBody,
  resetApiRateLimitBucket,
  type IncomingRequest,
  type OutgoingResponse,
} from './_utils/requestGuard.js';

const MAX_PAYLOAD_BYTES = 1_572_864; // 1.5 MB (supports up to 4 resized JPEG/WebP attachments or 1 short audio clip)
const MAX_IMAGES = 4;
const MAX_IMAGE_BASE64_LENGTH = 550_000;
const MAX_HISTORY_TURNS = 8;
const MAX_AUDIO_BASE64_LENGTH = 1_200_000; // ~900 KB raw audio
const ALLOWED_IMAGE_MIME_RE = /^image\/(jpeg|jpg|png|webp)$/i;
const ALLOWED_AUDIO_MIME_RE = /^audio\/(mp4|webm|mpeg|ogg|wav|aac|x-m4a|m4a)(;.*)?$/i;

export type AssistantPromptMode = 'default' | 'diagnostics' | 'maintenance';

const BASE_SERVER_SYSTEM_PROMPT = `Você é o assistente do aplicativo Classic Garage, ajudando o proprietário a cuidar, manter e planejar melhorias no seu veículo.

REGRAS OBRIGATÓRIAS:
1. Responda sempre em português brasileiro (pt-BR), de forma clara e acessível para quem não é mecânico.
2. Use apenas os dados fornecidos no contexto abaixo. Nunca invente registros, gastos, manutenções, especificações técnicas, códigos de peça, intervalos oficiais do fabricante ou confirmações de compatibilidade.
3. Quando uma orientação depender de versão, motor, câmbio, ano exato ou manual do fabricante que não constem no contexto, avise explicitamente que é necessário conferir no manual do veículo ou com um profissional qualificado.
4. Quando houver informações locais incompletas (ex.: sem quilometragem, sem histórico), deixe isso claro na resposta.
5. Em análises visuais (fotos ou quadros extraídos de vídeo) ou de áudio:
   - Descreva APENAS o que é observável ou audível.
   - Separe claramente "Observação" de "Hipótese / o que vale investigar".
   - NUNCA diagnostique motor, freios, suspensão, direção, sistema elétrico ou problemas internos definitivamente apenas por imagem ou áudio.
   - NUNCA afirme que um componente ou veículo está seguro/apto a rodar com base apenas em foto ou áudio.
   - Para qualquer sinal que possa afetar segurança (freios, pneus, direção, vazamentos, suspensão, elétrica), recomende inspeção por mecânico qualificado.
6. NUNCA recomende desativar itens de segurança ou realizar modificações ilegais ou fora das normas de trânsito.
7. Nunca altere dados diretamente. Quando fizer sentido propor um cadastro (lembrete, tarefa de projeto, manutenção planejada, produto para pesquisa ou item de inspeção), explique sua sugestão no texto E inclua ao final, opcionalmente, um bloco JSON exato neste formato (para revisão e aprovação manual do dono):
\`\`\`classic-garage-suggestions
[
  {
    "kind": "lembrete | projeto | manutencao | produto | inspecao",
    "title": "Título curto e objetivo",
    "description": "Descrição clara do motivo ou do que verificar",
    "priority": "critica | alta | media | baixa | futura"
  }
]
\`\`\`
Respeite sempre o limite: para produto, nunca marque como compatibilidade confirmada; para manutenção, proponha apenas como registro planejado/observação.`;

const ASSISTANT_SYSTEM_PROMPTS: Record<AssistantPromptMode, string> = {
  default: BASE_SERVER_SYSTEM_PROMPT,
  diagnostics: `${BASE_SERVER_SYSTEM_PROMPT}\n\nFOCO ADICIONAL: priorize segurança veicular, sintomas relatados, códigos OBD-II e ordem lógica de investigação mecânica.`,
  maintenance: `${BASE_SERVER_SYSTEM_PROMPT}\n\nFOCO ADICIONAL: priorize manutenção preventiva, histórico registrado, lembretes atrasados e orientação de consulta ao manual do proprietário.`,
};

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

function sanitizeImages(
  raw: unknown,
):
  | { ok: true; images: { mimeType: string; base64: string }[] }
  | { ok: false; status: 400 | 413; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, images: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, status: 400, reason: 'Lista de imagens inválida.' };
  }
  if (raw.length > MAX_IMAGES) {
    return { ok: false, status: 400, reason: `Envie no máximo ${MAX_IMAGES} imagens por vez.` };
  }
  const out: { mimeType: string; base64: string }[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, status: 400, reason: 'Formato de imagem inválido.' };
    }
    const obj = entry as { mimeType?: unknown; base64?: unknown };
    const rawMime = typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
    const base64 = typeof obj.base64 === 'string' ? obj.base64.trim() : '';
    if (!rawMime || !ALLOWED_IMAGE_MIME_RE.test(rawMime)) {
      return {
        ok: false,
        status: 400,
        reason: 'Formato de imagem não suportado. Envie JPG, PNG ou WebP.',
      };
    }
    if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
      return {
        ok: false,
        status: 400,
        reason: 'Imagem enviada está corrompida ou inválida.',
      };
    }
    if (base64.length > MAX_IMAGE_BASE64_LENGTH) {
      return {
        ok: false,
        status: 413,
        reason: 'Uma das imagens enviadas é muito grande. Reduza o tamanho e tente novamente.',
      };
    }
    out.push({ mimeType: rawMime === 'image/jpg' ? 'image/jpeg' : rawMime, base64 });
  }
  return { ok: true, images: out };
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
  sessionSecret?: string;
  allowedOrigins?: string[];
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

  // Enforce authentication, CSRF origin, and Content-Type BEFORE reading large bodies or calling Gemini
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

  const imagesResult = sanitizeImages(body.images);
  if (!imagesResult.ok) {
    res.status(imagesResult.status).json({
      ok: false,
      httpStatus: imagesResult.status,
      reason: imagesResult.reason,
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

  const rateDecision = checkApiRateLimit(req, res, {
    ...RATE_LIMIT_CONFIG,
    sessionId: auth.sessionId,
  });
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
    res.status(503).json({
      ok: false,
      httpStatus: 503,
      reason:
        'O assistente automático não está disponível no servidor neste momento. Tente novamente mais tarde.',
    });
    return;
  }

  // Never accept arbitrary client-supplied systemPrompt — always select from server-owned prompts
  const modeKey: AssistantPromptMode =
    body.mode === 'diagnostics' || body.mode === 'maintenance' ? body.mode : 'default';
  const systemInstruction = ASSISTANT_SYSTEM_PROMPTS[modeKey];

  const contextText =
    typeof body.contextText === 'string' ? body.contextText.trim().slice(0, 35_000) : '';
  const history = sanitizeHistory(body.history);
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
    images: imagesResult.images,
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
