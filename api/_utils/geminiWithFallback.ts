/**
 * Shared Gemini REST API helper with automatic retry, exponential backoff,
 * and automatic fallback to a lighter secondary model on transient 503/429/timeout errors.
 *
 * Uses a 24s default total budget (within Vercel Fluid Compute limits and client timeouts)
 * while reserving time for the lighter fallback model so retries on the primary never starve it.
 */

declare const process: { env: Record<string, string | undefined> };

export const DEFAULT_PRIMARY_MODEL = 'gemini-3.8-flash';
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
/** Ordered list of confirmed active Gemini Flash models used when a configured model returns HTTP 404. */
export const STABLE_FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'] as const;

export const DEFAULT_PER_ATTEMPT_TIMEOUT_MS = 12_000;
export const DEFAULT_TOTAL_BUDGET_MS = 24_000;
export const MAX_TOTAL_BUDGET_MS = 35_000;
export const DEFAULT_FALLBACK_RESERVE_MS = 9_500;
export const DEFAULT_MIN_USEFUL_ATTEMPT_MS = 2_500;

export function normalizeModelId(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^models\//i, '')
    .trim();
}

export function getThinkingConfigForModel(
  model: string,
): { thinkingLevel: 'LOW' | 'MINIMAL' } | undefined {
  const normalized = normalizeModelId(model).toLowerCase();
  if (normalized === 'gemini-3.8-flash') {
    return { thinkingLevel: 'LOW' };
  }
  if (normalized === 'gemini-3.5-flash-lite') {
    return { thinkingLevel: 'MINIMAL' };
  }
  return undefined;
}

const UNUSABLE_MODEL_TTL_MS = 15 * 60_000; // 15 minutes
const unusableModelCache = new Map<string, number>();

export function resetGeminiModelHealthCache(): void {
  unusableModelCache.clear();
}

function isModelMarkedUnusable(model: string, now = Date.now()): boolean {
  const expiresAt = unusableModelCache.get(model);
  if (expiresAt === undefined) return false;
  if (expiresAt <= now) {
    unusableModelCache.delete(model);
    return false;
  }
  return true;
}

function markModelUnusable(model: string, now = Date.now()): void {
  unusableModelCache.set(model, now + UNUSABLE_MODEL_TTL_MS);
}

export interface GeminiJsonRequest {
  apiKey: string;
  prompt: string;
  systemInstruction?: string;
  temperature?: number;
  primaryModel?: string;
  fallbackModel?: string;
  /** Optional inline images for multimodal JSON extraction (e.g., receipts / listings). */
  images?: { mimeType: string; base64: string }[];
  /** Enable Google Search grounding for real manual/schematic links (omits responseMimeType). */
  enableGoogleSearch?: boolean;
  /** Backoff delays in ms: [before retry 2 on primary, before fallback model]. Default: [600, 1200]. */
  retryDelaysMs?: [number, number];
  /** Total wall-clock budget in ms (capped at MAX_TOTAL_BUDGET_MS). Default: 24_000. */
  totalBudgetMs?: number;
  /** Per-request timeout cap in ms. Default: 12_000. */
  perAttemptTimeoutMs?: number;
  /** Minimum budget reserved for the fallback model (clamped to <= 45% of totalBudgetMs). Default: 9_500. */
  fallbackReserveMs?: number;
  /** Minimum remaining time required to start any attempt. Default: 2_500. */
  minUsefulAttemptMs?: number;
  /** Optional DI hooks for deterministic unit tests. */
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => number;
}

export interface GeminiTextRequest extends GeminiJsonRequest {
  contextText?: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  images?: { mimeType: string; base64: string }[];
  /** Optional short inline audio clip (e.g., engine/suspension noise recording). */
  audio?: { mimeType: string; base64: string };
}

export type GeminiFallbackResult =
  | {
      ok: true;
      text: string;
      model: string;
      usedFallback: boolean;
      attempts: number;
      groundingLinks?: { title: string; url: string }[];
    }
  | {
      ok: false;
      /** HTTP status to report back to the caller (503 when all transient attempts fail). */
      status: number;
      upstreamStatus?: number;
      retryable: boolean;
      model: string;
      attempts: number;
      fallbackAttempted?: boolean;
      fallbackSkippedReason?: 'budget_exhausted' | 'no_candidates' | 'non_retryable';
      /** User-facing message strictly in Brazilian Portuguese (pt-BR). */
      reason: string;
    };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sanitizeSecretError(msg: string, secret: string): string {
  let safe = secret ? String(msg || '').split(secret).join('[REDACTED]') : String(msg || '');
  safe = safe
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[REDACTED]')
    .replace(/sk-[0-9A-Za-z\-_]{10,}/g, '[REDACTED]')
    .replace(/cg_session=[^;\s]+/gi, 'cg_session=[REDACTED]')
    .replace(/scrypt:[0-9a-f:]+/gi, 'scrypt:[REDACTED]');
  return safe.replace(/\s+/g, ' ').trim().slice(0, 180);
}

function logGeminiUpstreamFailure(info: {
  model: string;
  status: number | string;
  attempt: number;
  detail: string;
}): void {
  try {
    console.error(
      '[ClassicGarage:Gemini]',
      JSON.stringify({
        model: info.model,
        status: info.status,
        attempt: info.attempt,
        detail: info.detail || 'sem detalhe upstream',
      }),
    );
  } catch {
    /* never break request flow on logging errors */
  }
}

function logGeminiFallbackSkipped(info: {
  model: string;
  reason: 'budget_exhausted';
  remainingMs: number;
  minRequiredMs: number;
  attempts: number;
}): void {
  try {
    console.error(
      '[ClassicGarage:Gemini]',
      JSON.stringify({
        event: 'fallback_skipped',
        model: info.model,
        reason: info.reason,
        remainingMs: Math.max(0, Math.floor(info.remainingMs)),
        minRequiredMs: Math.max(0, Math.floor(info.minRequiredMs)),
        attempts: info.attempts,
      }),
    );
  } catch {
    /* never break request flow on logging errors */
  }
}

/** Never retry 400/401/403 client/auth errors; only retry 429, 503, and transient 5xx/network failures. */
function isRetryableHttpStatus(status: number): boolean {
  return status === 503 || status === 429 || status === 500 || status === 502 || status === 504;
}

function shouldTryFallbackModel(status?: number): boolean {
  // Fallback when primary is overloaded (503/429), has transient 5xx/network failure, or model name returned 404.
  return status === undefined || isRetryableHttpStatus(status) || status === 404;
}

export function extractGeminiText(payload: unknown): string {
  const data = payload as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  return (
    data?.candidates?.[0]?.content?.parts
      ?.filter((p) => p && p.thought !== true)
      .map((p) => p.text || '')
      .join('\n')
      .trim() || ''
  );
}

function extractGroundingLinks(payload: unknown): { title: string; url: string }[] {
  const data = payload as {
    candidates?: {
      groundingMetadata?: {
        groundingChunks?: { web?: { uri?: string; title?: string } }[];
      };
    }[];
  };
  const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const links: { title: string; url: string }[] = [];
  for (const ch of chunks) {
    const uri = typeof ch?.web?.uri === 'string' ? ch.web.uri.trim() : '';
    if (!uri || !/^https:\/\//i.test(uri) || seen.has(uri)) continue;
    seen.add(uri);
    const title = typeof ch?.web?.title === 'string' && ch.web.title.trim() ? ch.web.title.trim() : uri;
    links.push({ title, url: uri });
  }
  return links;
}

interface SingleAttemptResult {
  ok: boolean;
  text?: string;
  groundingLinks?: { title: string; url: string }[];
  upstreamStatus?: number;
  detail?: string;
  isAbort?: boolean;
  isNetworkError?: boolean;
}

async function runSingleGeminiAttempt(params: {
  endpoint: string;
  apiKey: string;
  bodyString: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<SingleAttemptResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, Math.floor(params.timeoutMs)));

  try {
    const res = await params.fetchImpl(params.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      signal: controller.signal,
      body: params.bodyString,
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errPayload = (await res.json()) as { error?: { message?: string } };
        if (errPayload?.error?.message) {
          detail = sanitizeSecretError(errPayload.error.message, params.apiKey);
        }
      } catch {
        /* ignore non-JSON upstream error bodies */
      }
      return { ok: false, upstreamStatus: res.status, detail };
    }

    const payload = await res.json();
    const text = extractGeminiText(payload);
    if (!text) {
      return { ok: false, upstreamStatus: 503, detail: 'Resposta vazia da API Gemini.' };
    }
    const groundingLinks = extractGroundingLinks(payload);
    return { ok: true, text, groundingLinks };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return { ok: false, isAbort, isNetworkError: !isAbort };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls Google Gemini JSON generation with:
 * 1. Primary model (`GEMINI_MODEL`, default `gemini-3.8-flash`) — up to 2 attempts on 503/429/transient errors.
 * 2. Automatic fallback to a lighter secondary model (`GEMINI_FALLBACK_MODEL`, default `gemini-3.5-flash-lite`)
 *    preserving the exact same systemInstruction, prompt, and JSON responseMimeType.
 * 3. Clean pt-BR error messaging differentiating HTTP 404 from transient unavailability.
 */
async function executeGeminiWithFallback(
  req: GeminiJsonRequest,
  requestBody: Record<string, unknown>,
): Promise<GeminiFallbackResult> {
  const fetchImpl = req.fetchImpl ?? fetch;
  const sleep = req.sleepImpl ?? defaultSleep;
  const now = req.nowImpl ?? Date.now;
  const primaryModel =
    normalizeModelId(req.primaryModel || process.env.GEMINI_MODEL || '') || DEFAULT_PRIMARY_MODEL;
  const fallbackModel =
    normalizeModelId(req.fallbackModel || process.env.GEMINI_FALLBACK_MODEL || '') ||
    DEFAULT_FALLBACK_MODEL;
  const [firstDelayMs, secondDelayMs] = req.retryDelaysMs ?? [600, 1200];
  const totalBudgetMs = Math.max(
    100,
    Math.min(req.totalBudgetMs ?? DEFAULT_TOTAL_BUDGET_MS, MAX_TOTAL_BUDGET_MS),
  );
  const perAttemptCapMs = Math.max(50, req.perAttemptTimeoutMs ?? DEFAULT_PER_ATTEMPT_TIMEOUT_MS);
  const minUsefulAttemptMs = Math.max(50, req.minUsefulAttemptMs ?? DEFAULT_MIN_USEFUL_ATTEMPT_MS);

  if (req.systemInstruction?.trim() && !requestBody.systemInstruction) {
    requestBody.systemInstruction = { parts: [{ text: req.systemInstruction.trim() }] };
  }

  const baseGenerationConfig: Record<string, unknown> =
    requestBody.generationConfig &&
    typeof requestBody.generationConfig === 'object' &&
    !Array.isArray(requestBody.generationConfig)
      ? { ...(requestBody.generationConfig as Record<string, unknown>) }
      : {};
  delete baseGenerationConfig.temperature;

  const buildBodyForModel = (model: string): string => {
    const thinkingConfig = getThinkingConfigForModel(model);
    const generationConfig: Record<string, unknown> = {
      ...baseGenerationConfig,
      ...(thinkingConfig ? { thinkingConfig } : {}),
    };
    const payload: Record<string, unknown> = { ...requestBody };
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    } else {
      delete payload.generationConfig;
    }
    return JSON.stringify(payload);
  };

  const startedAt = now();
  const remainingMs = () => totalBudgetMs - (now() - startedAt);
  const makeEndpoint = (model: string) =>
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(normalizeModelId(model))}:generateContent`;

  // Build deduplicated ordered candidate chain BEFORE Phase 1 so we know whether to reserve fallback budget
  const candidateFallbacks = Array.from(
    new Set(
      [fallbackModel, ...STABLE_FALLBACK_MODELS]
        .map((m) => normalizeModelId(m))
        .filter((m) => m && m !== primaryModel && !isModelMarkedUnusable(m, startedAt)),
    ),
  );

  const canReserveForFallback =
    candidateFallbacks.length === 0
      ? false
      : totalBudgetMs >= minUsefulAttemptMs * 2;
  const fallbackReserveMs = !canReserveForFallback
    ? 0
    : Math.min(
        req.fallbackReserveMs ?? DEFAULT_FALLBACK_RESERVE_MS,
        Math.max(minUsefulAttemptMs, Math.floor(totalBudgetMs * 0.45)),
        totalBudgetMs - minUsefulAttemptMs,
      );
  const fallbackDelayReserveMs =
    fallbackReserveMs > 0
      ? Math.min(secondDelayMs, Math.max(0, totalBudgetMs - minUsefulAttemptMs - fallbackReserveMs))
      : 0;
  const primaryProtectedReserveMs = fallbackReserveMs + fallbackDelayReserveMs;

  if (remainingMs() < minUsefulAttemptMs) {
    logGeminiFallbackSkipped({
      model: candidateFallbacks[0] ?? primaryModel,
      reason: 'budget_exhausted',
      remainingMs: remainingMs(),
      minRequiredMs: minUsefulAttemptMs,
      attempts: 0,
    });
    return {
      ok: false,
      status: 503,
      retryable: false,
      model: primaryModel,
      attempts: 0,
      fallbackAttempted: false,
      fallbackSkippedReason: 'budget_exhausted',
      reason:
        'Não foi possível iniciar a consulta porque o orçamento de tempo disponível é insuficiente para executar uma tentativa útil. Utilize o "Modo Manual" para continuar sem perder seus dados.',
    };
  }

  let attempts = 0;
  let lastAttempt: SingleAttemptResult = { ok: false };
  let lastModel = primaryModel;
  let primaryReturned404 = isModelMarkedUnusable(primaryModel, startedAt);
  let primaryTimedOut = false;
  let fallbackAttempted = false;
  let fallbackTimedOut = false;
  let fallbackSkippedReason: 'budget_exhausted' | 'no_candidates' | 'non_retryable' | undefined;

  // Phase 1: Primary model — up to 2 attempts on fast transient 503/429/network errors,
  // while strictly protecting the net fallback reserve (including secondDelayMs). Timeouts skip straight to Phase 2.
  const primaryRemainingMs = () => remainingMs() - primaryProtectedReserveMs;
  if (!primaryReturned404) {
    for (let i = 0; i < 2; i++) {
      let availForPrimary = primaryRemainingMs();

      if (i === 0) {
        if (availForPrimary < minUsefulAttemptMs) {
          if (candidateFallbacks.length === 0 && remainingMs() >= minUsefulAttemptMs) {
            availForPrimary = remainingMs();
          } else {
            break;
          }
        }
      } else {
        if (availForPrimary < firstDelayMs + minUsefulAttemptMs) {
          break;
        }
        if (firstDelayMs > 0) await sleep(firstDelayMs);
        availForPrimary = primaryRemainingMs();
        if (availForPrimary < minUsefulAttemptMs) {
          break;
        }
      }

      const attemptTimeout = Math.min(perAttemptCapMs, availForPrimary, remainingMs());
      if (attemptTimeout < minUsefulAttemptMs) break;

      attempts++;
      lastModel = primaryModel;
      const res = await runSingleGeminiAttempt({
        endpoint: makeEndpoint(primaryModel),
        apiKey: req.apiKey,
        bodyString: buildBodyForModel(primaryModel),
        timeoutMs: attemptTimeout,
        fetchImpl,
      });
      lastAttempt = res;

      if (res.ok && res.text) {
        return {
          ok: true,
          text: res.text,
          model: primaryModel,
          usedFallback: false,
          attempts,
          groundingLinks: res.groundingLinks,
        };
      }

      logGeminiUpstreamFailure({
        model: primaryModel,
        status: res.upstreamStatus ?? (res.isAbort ? 'timeout' : 'network_error'),
        attempt: attempts,
        detail: res.detail || '',
      });

      if (res.upstreamStatus === 404) {
        // Cache the 404 model temporarily and fail over immediately with zero retry delay
        markModelUnusable(primaryModel, now());
        primaryReturned404 = true;
        break;
      }

      // Never retry primary after timeout — advance immediately to the lighter fallback model
      if (res.isAbort) {
        primaryTimedOut = true;
        break;
      }

      // Never retry 400, 401, or 403 on the same model
      if (res.upstreamStatus !== undefined && !isRetryableHttpStatus(res.upstreamStatus)) {
        break;
      }
    }
  }

  // Non-retryable auth/client errors (400/401/403): return immediately without falling back
  if (
    lastAttempt.upstreamStatus === 400 ||
    lastAttempt.upstreamStatus === 401 ||
    lastAttempt.upstreamStatus === 403
  ) {
    const reason =
      lastAttempt.upstreamStatus === 400
        ? 'Não foi possível processar esta consulta agora. Utilize o "Modo Manual" para continuar.'
        : 'A chave de acesso configurada no servidor foi recusada. Revise a configuração ou utilize o "Modo Manual".';

    return {
      ok: false,
      status: lastAttempt.upstreamStatus,
      upstreamStatus: lastAttempt.upstreamStatus,
      retryable: false,
      model: lastModel,
      attempts,
      fallbackAttempted: false,
      fallbackSkippedReason: 'non_retryable',
      reason,
    };
  }

  // Phase 2: Automatic fallback to confirmed stable models (zero delay on 404 or primary timeout)
  if (primaryReturned404 || shouldTryFallbackModel(lastAttempt.upstreamStatus)) {
    if (candidateFallbacks.length === 0) {
      fallbackSkippedReason = 'no_candidates';
    } else {
      for (let idx = 0; idx < candidateFallbacks.length; idx++) {
        const candidateModel = candidateFallbacks[idx];
        const remBeforeWait = remainingMs();
        if (remBeforeWait < minUsefulAttemptMs) {
          if (!fallbackAttempted) {
            fallbackSkippedReason = 'budget_exhausted';
            logGeminiFallbackSkipped({
              model: candidateModel,
              reason: 'budget_exhausted',
              remainingMs: remBeforeWait,
              minRequiredMs: minUsefulAttemptMs,
              attempts,
            });
          }
          break;
        }

        const skipDelay = (primaryReturned404 || primaryTimedOut || attempts === 0) && idx === 0;
        if (!skipDelay) {
          const delay = Math.min(secondDelayMs, Math.max(0, remBeforeWait - minUsefulAttemptMs));
          if (delay > 0) await sleep(delay);
        }

        const remAfterWait = remainingMs();
        if (remAfterWait < minUsefulAttemptMs) {
          if (!fallbackAttempted) {
            fallbackSkippedReason = 'budget_exhausted';
            logGeminiFallbackSkipped({
              model: candidateModel,
              reason: 'budget_exhausted',
              remainingMs: remAfterWait,
              minRequiredMs: minUsefulAttemptMs,
              attempts,
            });
          }
          break;
        }

        const fallbackTimeout = Math.min(perAttemptCapMs, remAfterWait);

        fallbackAttempted = true;
        attempts++;
        lastModel = candidateModel;
        const fallbackRes = await runSingleGeminiAttempt({
          endpoint: makeEndpoint(candidateModel),
          apiKey: req.apiKey,
          bodyString: buildBodyForModel(candidateModel),
          timeoutMs: fallbackTimeout,
          fetchImpl,
        });
        lastAttempt = fallbackRes;

        if (fallbackRes.ok && fallbackRes.text) {
          return {
            ok: true,
            text: fallbackRes.text,
            model: candidateModel,
            usedFallback: true,
            attempts,
            groundingLinks: fallbackRes.groundingLinks,
          };
        }

        if (fallbackRes.isAbort) {
          fallbackTimedOut = true;
        }

        logGeminiUpstreamFailure({
          model: candidateModel,
          status: fallbackRes.upstreamStatus ?? (fallbackRes.isAbort ? 'timeout' : 'network_error'),
          attempt: attempts,
          detail: fallbackRes.detail || '',
        });

        if (fallbackRes.upstreamStatus === 404) {
          markModelUnusable(candidateModel, now());
          continue;
        }

        // If fallback itself returned 400/401/403, return clean pt-BR error without exposing upstream internals
        if (
          fallbackRes.upstreamStatus === 400 ||
          fallbackRes.upstreamStatus === 401 ||
          fallbackRes.upstreamStatus === 403
        ) {
          return {
            ok: false,
            status: fallbackRes.upstreamStatus,
            upstreamStatus: fallbackRes.upstreamStatus,
            retryable: false,
            model: candidateModel,
            attempts,
            fallbackAttempted: true,
            reason:
              fallbackRes.upstreamStatus === 400
                ? 'Não foi possível processar esta consulta agora. Utilize o "Modo Manual" para continuar.'
                : 'A chave de acesso configurada no servidor foi recusada. Revise a configuração ou utilize o "Modo Manual".',
          };
        }
        // On transient 503/429 we stop after exhausting the configured fallback unless 404 prompted another model
        if (idx === 0 && !primaryReturned404) {
          break;
        }
      }
    }
  }

  // Differentiate model-not-found (HTTP 404) accurately based on whether fallback actually ran
  if (lastAttempt.upstreamStatus === 404) {
    const reason = fallbackAttempted
      ? 'O modelo de IA configurado não está disponível ou não foi encontrado na API Gemini (HTTP 404), mesmo após tentar o modelo alternativo. Revise os modelos configurados no servidor ou utilize o "Modo Manual" para continuar sem perder seus dados.'
      : 'O modelo de IA configurado não está disponível ou não foi encontrado na API Gemini (HTTP 404), e não foi possível acionar o modelo alternativo nesta tentativa. Revise os modelos configurados no servidor ou utilize o "Modo Manual" para continuar sem perder seus dados.';
    return {
      ok: false,
      status: 503,
      upstreamStatus: 404,
      retryable: false,
      model: lastModel,
      attempts,
      fallbackAttempted,
      fallbackSkippedReason,
      reason,
    };
  }

  // Differentiate primary timeout, fallback timeout, and global budget exhaustion
  if (primaryTimedOut && fallbackTimedOut) {
    return {
      ok: false,
      status: 503,
      upstreamStatus: lastAttempt.upstreamStatus,
      retryable: true,
      model: lastModel,
      attempts,
      fallbackAttempted,
      fallbackSkippedReason,
      reason:
        'Não foi possível concluir automaticamente porque o modelo principal e o modelo alternativo excederam o tempo limite de resposta. Tente novamente em instantes ou utilize o "Modo Manual" para continuar sem perder seus dados.',
    };
  }

  if (!primaryTimedOut && fallbackTimedOut) {
    return {
      ok: false,
      status: 503,
      upstreamStatus: lastAttempt.upstreamStatus,
      retryable: true,
      model: lastModel,
      attempts,
      fallbackAttempted,
      fallbackSkippedReason,
      reason:
        'Não foi possível concluir automaticamente porque o modelo alternativo excedeu o tempo limite após falha no modelo principal. Tente novamente em instantes ou utilize o "Modo Manual" para continuar sem perder seus dados.',
    };
  }

  if (primaryTimedOut && !fallbackAttempted && fallbackSkippedReason === 'budget_exhausted') {
    return {
      ok: false,
      status: 503,
      upstreamStatus: lastAttempt.upstreamStatus,
      retryable: true,
      model: lastModel,
      attempts,
      fallbackAttempted,
      fallbackSkippedReason,
      reason:
        'Não foi possível concluir automaticamente porque o modelo principal excedeu o tempo limite e o orçamento total da requisição foi esgotado antes de acionar o modelo alternativo. Tente novamente ou utilize o "Modo Manual" para continuar sem perder seus dados.',
    };
  }

  if (!fallbackAttempted && fallbackSkippedReason === 'budget_exhausted') {
    const reason =
      attempts === 0
        ? 'Não foi possível iniciar a consulta porque o orçamento de tempo disponível é insuficiente para executar uma tentativa útil. Utilize o "Modo Manual" para continuar sem perder seus dados.'
        : 'Não foi possível concluir automaticamente porque o orçamento total de tempo da requisição foi esgotado após falha no modelo principal, sem tempo útil para tentar o modelo alternativo. Tente novamente ou utilize o "Modo Manual" para continuar sem perder seus dados.';
    return {
      ok: false,
      status: 503,
      upstreamStatus: lastAttempt.upstreamStatus,
      retryable: attempts > 0,
      model: lastModel,
      attempts,
      fallbackAttempted,
      fallbackSkippedReason,
      reason,
    };
  }

  if (primaryTimedOut && !fallbackAttempted) {
    return {
      ok: false,
      status: 503,
      upstreamStatus: lastAttempt.upstreamStatus,
      retryable: true,
      model: lastModel,
      attempts,
      fallbackAttempted,
      fallbackSkippedReason,
      reason:
        'Não foi possível concluir automaticamente porque o modelo principal excedeu o tempo limite de resposta. Tente novamente ou utilize o "Modo Manual" para continuar sem perder seus dados.',
    };
  }

  // All attempts exhausted on transient 503/429/network -> clean HTTP 503 with accurate attempt suffix
  const codeHint =
    lastAttempt.upstreamStatus === 429
      ? 'cota temporária atingida (HTTP 429)'
      : lastAttempt.upstreamStatus === 503
        ? 'alta demanda temporária nos servidores da IA (HTTP 503)'
        : lastAttempt.isAbort
          ? 'tempo limite excedido'
          : lastAttempt.upstreamStatus
            ? `indisponibilidade temporária (HTTP ${lastAttempt.upstreamStatus})`
            : 'falha temporária de conexão com a IA';

  const attemptSuffix =
    fallbackAttempted && attempts >= 3
      ? 'mesmo após nova tentativa e modelo alternativo'
      : fallbackAttempted
        ? 'mesmo após tentar o modelo alternativo'
        : attempts >= 2
          ? 'mesmo após nova tentativa no modelo principal'
          : 'no modelo principal';

  return {
    ok: false,
    status: 503,
    upstreamStatus: lastAttempt.upstreamStatus,
    retryable: true,
    model: lastModel,
    attempts,
    fallbackAttempted,
    fallbackSkippedReason,
    reason: `Não foi possível concluir automaticamente por ${codeHint}, ${attemptSuffix}. Utilize o "Modo Manual" para continuar imediatamente sem perder seus dados.`,
  };
}

/**
 * Calls Google Gemini JSON generation with retry/backoff and automatic stable model fallback.
 */
export async function callGeminiJsonWithFallback(
  req: GeminiJsonRequest,
): Promise<GeminiFallbackResult> {
  const parts: Record<string, unknown>[] = [{ text: req.prompt }];
  for (const img of req.images ?? []) {
    parts.push({
      inlineData: {
        mimeType: img.mimeType || 'image/jpeg',
        data: img.base64,
      },
    });
  }
  const requestBody: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      ...(req.enableGoogleSearch ? {} : { responseMimeType: 'application/json' }),
    },
    ...(req.enableGoogleSearch ? { tools: [{ googleSearch: {} }] } : {}),
  };
  return executeGeminiWithFallback(req, requestBody);
}

/**
 * Calls Google Gemini conversational text/multimodal generation through the same retry & 404 fallback chain.
 */
export async function callGeminiTextWithFallback(
  req: GeminiTextRequest,
): Promise<GeminiFallbackResult> {
  const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = [];
  for (const h of (req.history ?? []).slice(-8)) {
    contents.push({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    });
  }

  const userParts: Record<string, unknown>[] = [];
  if (req.contextText?.trim()) {
    userParts.push({ text: `[CONTEXTO LOCAL DO VEÍCULO]\n${req.contextText.trim()}` });
  }
  userParts.push({ text: req.prompt });
  for (const img of req.images ?? []) {
    userParts.push({
      inlineData: {
        mimeType: img.mimeType || 'image/jpeg',
        data: img.base64,
      },
    });
  }
  if (req.audio && req.audio.base64) {
    userParts.push({
      inlineData: {
        mimeType: req.audio.mimeType || 'audio/mp4',
        data: req.audio.base64,
      },
    });
  }
  contents.push({ role: 'user', parts: userParts });

  const requestBody: Record<string, unknown> = {
    contents,
    generationConfig: {},
  };
  return executeGeminiWithFallback(req, requestBody);
}
