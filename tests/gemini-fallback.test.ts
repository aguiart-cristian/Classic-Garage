import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from '../api/_utils/auth';
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_FALLBACK_RESERVE_MS,
  DEFAULT_MIN_USEFUL_ATTEMPT_MS,
  DEFAULT_PER_ATTEMPT_TIMEOUT_MS,
  DEFAULT_PRIMARY_MODEL,
  DEFAULT_TOTAL_BUDGET_MS,
  MAX_TOTAL_BUDGET_MS,
  STABLE_FALLBACK_MODELS,
  callGeminiJsonWithFallback,
  callGeminiTextWithFallback,
  extractGeminiText,
  normalizeModelId,
  resetGeminiModelHealthCache,
} from '../api/_utils/geminiWithFallback';
import { ACTION_PLAN_TIMEOUT_MS } from '../src/services/actionPlanAi';
import { AI_ASSISTANT_TIMEOUT_MS } from '../src/services/ai';
import { DEFAULT_API_TIMEOUT_MS } from '../src/services/apiClient';
import { CAR_LOOKUP_TIMEOUT_MS } from '../src/services/carLookup';
import { DOCUMENT_EXTRACT_TIMEOUT_MS } from '../src/services/documentExtract';
import { VEHICLE_ANALYSIS_TIMEOUT_MS } from '../src/services/vehicleAnalysis';
import { resetAllApiRateLimits } from '../api/_utils/requestGuard';
import analyzeHandler, { resetAnalyzeRateLimit } from '../api/analyze-vehicle';
import assistantHandler, { resetAssistantRateLimit } from '../api/ai-assistant';
import carLookupHandler, { resetServerLookupState } from '../api/car-lookup';
import planHandler, { resetActionPlanRateLimit } from '../api/generate-action-plan';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function geminiSuccessResponse(jsonPayload: unknown): Response {
  return jsonResponse({
    candidates: [
      {
        content: {
          parts: [{ text: JSON.stringify(jsonPayload) }],
        },
      },
    ],
  });
}

function makeMockRes() {
  let statusCode = 0;
  let payload: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    json(data: unknown) {
      payload = data as Record<string, unknown>;
    },
  };
  return { res, getResult: () => ({ statusCode, payload, headers }) };
}

const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env;

const TEST_SESSION_SECRET = 'f'.repeat(64);
let prevSessionSecret: string | undefined;

function authCookieHeader(): string {
  const { token } = createSessionToken(TEST_SESSION_SECRET);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

beforeEach(() => {
  prevSessionSecret = nodeEnv?.SESSION_SECRET;
  if (nodeEnv) nodeEnv.SESSION_SECRET = TEST_SESSION_SECRET;
  resetAnalyzeRateLimit();
  resetActionPlanRateLimit();
  resetAssistantRateLimit();
  resetServerLookupState();
  resetAllApiRateLimits();
  resetGeminiModelHealthCache();
});

afterEach(() => {
  if (nodeEnv) {
    if (prevSessionSecret === undefined) delete nodeEnv.SESSION_SECRET;
    else nodeEnv.SESSION_SECRET = prevSessionSecret;
  }
  vi.restoreAllMocks();
});

describe('callGeminiJsonWithFallback (retry, backoff, and secondary model fallback)', () => {
  it('retries the primary model once after 600ms on HTTP 503 and succeeds without falling back', async () => {
    const calls: string[] = [];
    const delays: number[] = [];

    const mockFetch: typeof fetch = (async (url) => {
      calls.push(String(url));
      if (calls.length === 1) {
        return jsonResponse({ error: { message: 'High demand' } }, 503);
      }
      return geminiSuccessResponse({ summary: 'OK', recommendations: [] });
    }) as typeof fetch;

    const result = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Analise',
      systemInstruction: 'Responda em pt-BR.',
      primaryModel: DEFAULT_PRIMARY_MODEL,
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model).toBe(DEFAULT_PRIMARY_MODEL);
      expect(result.usedFallback).toBe(false);
      expect(result.attempts).toBe(2);
    }
    expect(calls.length).toBe(2);
    expect(calls[0]).toContain(DEFAULT_PRIMARY_MODEL);
    expect(calls[1]).toContain(DEFAULT_PRIMARY_MODEL);
    expect(delays).toEqual([600]);
  });

  it('falls back to secondary model after 2 failed 503/429 attempts on primary, preserving systemInstruction and JSON contract', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const delays: number[] = [];

    const mockFetch: typeof fetch = (async (url, init) => {
      const parsedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      calls.push({ url: String(url), body: parsedBody });
      if (calls.length <= 2) {
        return jsonResponse({ error: { message: 'Overloaded' } }, calls.length === 1 ? 503 : 429);
      }
      return geminiSuccessResponse({ summary: 'Resposta do fallback', recommendations: [] });
    }) as typeof fetch;

    const result = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Analise o Classic 2013',
      systemInstruction: 'Responda EXCLUSIVAMENTE em pt-BR.',
      primaryModel: DEFAULT_PRIMARY_MODEL,
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model).toBe(DEFAULT_FALLBACK_MODEL);
      expect(result.usedFallback).toBe(true);
      expect(result.attempts).toBe(3);
    }
    expect(delays).toEqual([600, 1200]);
    expect(calls[2].url).toContain(DEFAULT_FALLBACK_MODEL);
    // Primary uses LOW thinkingLevel; fallback uses MINIMAL; both preserve systemInstruction, contents, and JSON mime type without temperature
    const primaryCfg = calls[0].body.generationConfig as Record<string, unknown>;
    const fallbackCfg = calls[2].body.generationConfig as Record<string, unknown>;
    expect(primaryCfg.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    expect(fallbackCfg.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });
    expect(primaryCfg.responseMimeType).toBe('application/json');
    expect(fallbackCfg.responseMimeType).toBe('application/json');
    expect(primaryCfg).not.toHaveProperty('temperature');
    expect(fallbackCfg).not.toHaveProperty('temperature');
    expect(calls[2].body.systemInstruction).toEqual(calls[0].body.systemInstruction);
    expect(calls[2].body.contents).toEqual(calls[0].body.contents);
  });

  it('never retries or falls back on HTTP 400 or 401 client/auth errors', async () => {
    const delays: number[] = [];
    let count = 0;

    const mockFetch: typeof fetch = (async () => {
      count++;
      return jsonResponse({ error: { message: 'API key invalid' } }, 401);
    }) as typeof fetch;

    const res401 = await callGeminiJsonWithFallback({
      apiKey: 'bad-key',
      prompt: 'Teste',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });

    expect(res401.ok).toBe(false);
    if (!res401.ok) {
      expect(res401.status).toBe(401);
      expect(res401.retryable).toBe(false);
      expect(res401.reason).toContain('Modo Manual');
    }
    expect(count).toBe(1);
    expect(delays).toEqual([]);

    count = 0;
    const res400 = await callGeminiJsonWithFallback({
      apiKey: 'key',
      prompt: 'Teste',
      fetchImpl: (async () => {
        count++;
        return jsonResponse({ error: { message: 'Invalid argument' } }, 400);
      }) as typeof fetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });
    expect(res400.ok).toBe(false);
    if (!res400.ok) expect(res400.status).toBe(400);
    expect(count).toBe(1);
  });

  it('returns clean 503 with pt-BR "Modo Manual" guidance when primary and fallback all return 503', async () => {
    const mockFetch: typeof fetch = (async () =>
      jsonResponse({ error: { message: 'Service Unavailable' } }, 503)) as typeof fetch;

    const result = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste',
      primaryModel: DEFAULT_PRIMARY_MODEL,
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(503);
      expect(result.attempts).toBe(3);
      expect(result.reason).toContain('Modo Manual');
      expect(result.reason).toContain('503');
    }
  });
});

describe('API routes return HTTP 503 JSON with pt-BR "Modo Manual" guidance on persistent 503', () => {
  it('handles persistent 503 cleanly across analyze-vehicle, generate-action-plan, and car-lookup', async () => {
    const prevKey = nodeEnv?.GEMINI_API_KEY;
    const prevModel = nodeEnv?.GEMINI_MODEL;
    const prevFallback = nodeEnv?.GEMINI_FALLBACK_MODEL;
    if (nodeEnv) {
      nodeEnv.GEMINI_API_KEY = 'fake-test-key';
      nodeEnv.GEMINI_MODEL = DEFAULT_PRIMARY_MODEL;
      nodeEnv.GEMINI_FALLBACK_MODEL = DEFAULT_FALLBACK_MODEL;
    }

    // Mock global fetch -> always 503; speed up timers by spying on setTimeout? Better: return 503 and verify <= 2s total
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: { message: 'Overloaded' } }, 503),
    );

    try {
      const rAnalyze = makeMockRes();
      await analyzeHandler(
        {
          method: 'POST',
          body: { prompt: 'Análise técnica completa do Chevrolet Classic LS 2013 com pastilhas gastas.' },
          headers: { 'x-real-ip': '10.0.0.1', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        rAnalyze.res,
      );
      expect(rAnalyze.getResult().statusCode).toBe(503);
      expect(rAnalyze.getResult().payload.ok).toBe(false);
      expect(String(rAnalyze.getResult().payload.reason)).toContain('Modo Manual');

      const rPlan = makeMockRes();
      await planHandler(
        {
          method: 'POST',
          body: { prompt: 'Gerar cronograma mensal priorizado do Chevrolet Classic LS 2013.' },
          headers: { 'x-real-ip': '10.0.0.2', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        rPlan.res,
      );
      expect(rPlan.getResult().statusCode).toBe(503);
      expect(rPlan.getResult().payload.ok).toBe(false);
      expect(String(rPlan.getResult().payload.reason)).toContain('Modo Manual');

      const rLookup = makeMockRes();
      await carLookupHandler(
        {
          method: 'POST',
          body: { query: 'Chevrolet Classic LS 2013' },
          headers: { 'x-real-ip': '10.0.0.3', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        rLookup.res,
      );
      expect(rLookup.getResult().statusCode).toBe(503);
      expect(rLookup.getResult().payload.fallbackManual).toBe(true);
      expect(String(rLookup.getResult().payload.reason)).toContain('Modo Manual');
    } finally {
      if (nodeEnv) {
        if (prevKey === undefined) delete nodeEnv.GEMINI_API_KEY;
        else nodeEnv.GEMINI_API_KEY = prevKey;
        if (prevModel === undefined) delete nodeEnv.GEMINI_MODEL;
        else nodeEnv.GEMINI_MODEL = prevModel;
        if (prevFallback === undefined) delete nodeEnv.GEMINI_FALLBACK_MODEL;
        else nodeEnv.GEMINI_FALLBACK_MODEL = prevFallback;
      }
    }
  }, 15_000);
});

describe('Model defaults, normalization, 404 distinction, and safe logging', () => {
  it('uses gemini-3.8-flash and gemini-3.5-flash-lite defaults with zero legacy 2.5 models in fallback chain', () => {
    expect(DEFAULT_PRIMARY_MODEL).toBe('gemini-3.8-flash');
    expect(DEFAULT_FALLBACK_MODEL).toBe('gemini-3.5-flash-lite');
    expect(STABLE_FALLBACK_MODELS).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    expect(STABLE_FALLBACK_MODELS.some((m) => m.includes('2.5'))).toBe(false);
    expect(normalizeModelId('models/gemini-3.8-flash')).toBe('gemini-3.8-flash');
    expect(normalizeModelId('  MODELS/gemini-3.5-flash-lite  ')).toBe('gemini-3.5-flash-lite');
  });

  it('immediately fails over with 0ms delay on HTTP 404, strips duplicate models/ prefix, and caches unusable model', async () => {
    const calls: string[] = [];
    const delays: number[] = [];

    const mockFetch: typeof fetch = (async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('gemini-2.5-flash')) {
        return jsonResponse({ error: { message: 'models/gemini-2.5-flash is no longer available' } }, 404);
      }
      return geminiSuccessResponse({ summary: 'Estável', recommendations: [] });
    }) as typeof fetch;

    const first = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste',
      primaryModel: 'models/gemini-2.5-flash',
      fallbackModel: 'models/gemini-3.5-flash-lite',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });

    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.model).toBe('gemini-3.5-flash-lite');
      expect(first.usedFallback).toBe(true);
      expect(first.attempts).toBe(2);
    }
    expect(delays).toEqual([]);
    expect(calls[0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(calls[1]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');

    // Second call skips cached 404 model completely
    calls.length = 0;
    const second = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste 2',
      primaryModel: 'gemini-2.5-flash',
      fallbackModel: 'gemini-3.5-flash-lite',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });
    expect(second.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain('gemini-3.5-flash-lite');
  });

  it('distinguishes HTTP 404 from transient unavailability when all models fail with 404 and logs safely without secrets', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secretKey = 'AIzaSySUPERSECRETKEY1234567890';
    const privatePrompt = 'Placa ABC1D23 e segredo pessoal do proprietário';

    const mockFetch: typeof fetch = (async () =>
      jsonResponse(
        {
          error: {
            message: `Model not found for key ${secretKey} cookie cg_session=v1.999.abc.sig scrypt:aaaa:bbbb`,
          },
        },
        404,
      )) as typeof fetch;

    const result = await callGeminiJsonWithFallback({
      apiKey: secretKey,
      prompt: privatePrompt,
      primaryModel: DEFAULT_PRIMARY_MODEL,
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(503);
      expect(result.upstreamStatus).toBe(404);
      expect(result.retryable).toBe(false);
      expect(result.reason).toContain('HTTP 404');
      expect(result.reason).toContain('não está disponível ou não foi encontrado');
      expect(result.reason).not.toContain('indisponibilidade temporária');
    }

    expect(errSpy).toHaveBeenCalled();
    const loggedText = errSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(loggedText).toContain('gemini-3.8-flash');
    expect(loggedText).toContain('gemini-3.5-flash-lite');
    expect(loggedText).toContain('404');
    // Zero secrets or private user prompts ever logged
    expect(loggedText).not.toContain(secretKey);
    expect(loggedText).not.toContain('ABC1D23');
    expect(loggedText).not.toContain(privatePrompt);
    expect(loggedText).not.toContain('v1.999.abc.sig');
    expect(loggedText).not.toContain('scrypt:aaaa:bbbb');
  });

  it('omits temperature, uses camelCase googleSearch only when enabled, filters thought parts, and preserves multimodal attachments', async () => {
    // 1. Thought filtering in extractGeminiText
    expect(
      extractGeminiText({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Raciocínio interno secreto...', thought: true },
                { text: 'Resposta final ao dono.' },
                { text: 'Complemento técnico.', thought: false },
              ],
            },
          },
        ],
      }),
    ).toBe('Resposta final ao dono.\nComplemento técnico.');

    expect(
      extractGeminiText({
        candidates: [{ content: { parts: [{ text: 'Apenas pensamento', thought: true }] } }],
      }),
    ).toBe('');

    // 2. JSON call WITH Google Search -> tools: [{ googleSearch: {} }], no temperature, LOW thinking on 3.8-flash
    const capturedBodies: Record<string, unknown>[] = [];
    const mockFetch: typeof fetch = (async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Pensando na tabela...', thought: true },
                { text: JSON.stringify({ ok: true }) },
              ],
            },
          },
        ],
      });
    }) as typeof fetch;

    const searchRes = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Pesquisar fusíveis',
      systemInstruction: 'Responda em pt-BR.',
      temperature: 0.2,
      enableGoogleSearch: true,
      fetchImpl: mockFetch,
    });
    expect(searchRes.ok).toBe(true);
    if (searchRes.ok) expect(searchRes.text).toBe('{"ok":true}');
    expect(capturedBodies[0].tools).toEqual([{ googleSearch: {} }]);
    expect(capturedBodies[0].generationConfig).toEqual({
      thinkingConfig: { thinkingLevel: 'LOW' },
    });
    expect(capturedBodies[0].generationConfig).not.toHaveProperty('temperature');

    // 3. JSON call WITHOUT Google Search -> no tools property, responseMimeType preserved, no temperature
    await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Análise simples',
      systemInstruction: 'Responda em pt-BR.',
      temperature: 0.25,
      fetchImpl: mockFetch,
    });
    expect(capturedBodies[1]).not.toHaveProperty('tools');
    expect(capturedBodies[1].generationConfig).toEqual({
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'LOW' },
    });

    // 4. Multimodal text call (image + audio + systemInstruction) -> no temperature, no tools, attachments preserved
    await callGeminiTextWithFallback({
      apiKey: 'test-key',
      prompt: 'Analise foto e áudio',
      contextText: 'Classic 2013',
      systemInstruction: 'Consultor pt-BR',
      temperature: 0.3,
      images: [{ mimeType: 'image/jpeg', base64: 'aGVsbG8=' }],
      audio: { mimeType: 'audio/mp4', base64: 'aGVsbG8=' },
      fetchImpl: mockFetch,
    });
    expect(capturedBodies[2]).not.toHaveProperty('tools');
    expect(capturedBodies[2].generationConfig).toEqual({
      thinkingConfig: { thinkingLevel: 'LOW' },
    });
    expect(capturedBodies[2].systemInstruction).toEqual({ parts: [{ text: 'Consultor pt-BR' }] });
    const serialized = JSON.stringify(capturedBodies[2].contents);
    expect(serialized).toContain('image/jpeg');
    expect(serialized).toContain('audio/mp4');
  });
});

describe('API route payload size limits (413) and per-IP rate limiting (429)', () => {
  it('rejects oversized payloads with HTTP 413 across all three routes', async () => {
    const rLookup = makeMockRes();
    await carLookupHandler(
      {
        method: 'POST',
        body: JSON.stringify({ query: 'a'.repeat(5_000) }),
        headers: { 'x-real-ip': '10.1.0.1', 'content-type': 'application/json', cookie: authCookieHeader() },
      },
      rLookup.res,
    );
    expect(rLookup.getResult().statusCode).toBe(413);
    expect(rLookup.getResult().payload.fallbackManual).toBe(true);

    const rAnalyze = makeMockRes();
    await analyzeHandler(
      {
        method: 'POST',
        body: { prompt: 'p'.repeat(52_000) },
        headers: { 'x-real-ip': '10.1.0.2', 'content-type': 'application/json', cookie: authCookieHeader() },
      },
      rAnalyze.res,
    );
    expect(rAnalyze.getResult().statusCode).toBe(413);
    expect(rAnalyze.getResult().payload.ok).toBe(false);

    const rPlan = makeMockRes();
    await planHandler(
      {
        method: 'POST',
        body: { prompt: 'x'.repeat(60_000) },
        headers: { 'x-real-ip': '10.1.0.3', 'content-type': 'application/json', cookie: authCookieHeader() },
      },
      rPlan.res,
    );
    expect(rPlan.getResult().statusCode).toBe(413);
    expect(rPlan.getResult().payload.ok).toBe(false);
  });

  it('enforces per-IP rate limits with X-RateLimit-* and Retry-After headers', async () => {
    const prevKey = nodeEnv?.GEMINI_API_KEY;
    if (nodeEnv) delete nodeEnv.GEMINI_API_KEY;

    try {
      // analyze-vehicle allows 6/min per IP
      for (let i = 0; i < 6; i++) {
        const r = makeMockRes();
        await analyzeHandler(
          {
            method: 'POST',
            body: { prompt: 'Contexto válido suficiente para passar na validação de tamanho mínimo.' },
            headers: { 'x-real-ip': '203.0.113.9', 'content-type': 'application/json', cookie: authCookieHeader() },
          },
          r.res,
        );
        expect(r.getResult().statusCode).toBe(503);
        expect(r.getResult().headers['x-ratelimit-limit']).toBe('6');
      }
      const blockedAnalyze = makeMockRes();
      await analyzeHandler(
        {
          method: 'POST',
          body: { prompt: 'Contexto válido suficiente para passar na validação de tamanho mínimo.' },
          headers: { 'x-real-ip': '203.0.113.9', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        blockedAnalyze.res,
      );
      expect(blockedAnalyze.getResult().statusCode).toBe(429);
      expect(blockedAnalyze.getResult().headers['retry-after']).toBeDefined();
      expect(blockedAnalyze.getResult().headers['x-ratelimit-remaining']).toBe('0');

      // generate-action-plan allows 6/min per IP
      for (let i = 0; i < 6; i++) {
        const r = makeMockRes();
        await planHandler(
          {
            method: 'POST',
            body: { prompt: 'Contexto válido suficiente para gerar o plano de ação mensal do veículo.' },
            headers: { 'x-real-ip': '203.0.113.10', 'content-type': 'application/json', cookie: authCookieHeader() },
          },
          r.res,
        );
        expect(r.getResult().statusCode).toBe(503);
      }
      const blockedPlan = makeMockRes();
      await planHandler(
        {
          method: 'POST',
          body: { prompt: 'Contexto válido suficiente para gerar o plano de ação mensal do veículo.' },
          headers: { 'x-real-ip': '203.0.113.10', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        blockedPlan.res,
      );
      expect(blockedPlan.getResult().statusCode).toBe(429);
      expect(blockedPlan.getResult().headers['retry-after']).toBeDefined();

      // car-lookup allows 10/min per IP
      for (let i = 0; i < 10; i++) {
        const r = makeMockRes();
        await carLookupHandler(
          {
            method: 'POST',
            body: { query: `Chevrolet Classic LS 201${i % 4} ${i}` },
            headers: { 'x-real-ip': '203.0.113.11', 'content-type': 'application/json', cookie: authCookieHeader() },
          },
          r.res,
        );
        expect(r.getResult().statusCode).toBe(503);
      }
      const blockedLookup = makeMockRes();
      await carLookupHandler(
        {
          method: 'POST',
          body: { query: 'Volkswagen Gol G5 1.6 2011' },
          headers: { 'x-real-ip': '203.0.113.11', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        blockedLookup.res,
      );
      expect(blockedLookup.getResult().statusCode).toBe(429);
      expect(blockedLookup.getResult().payload.fallbackManual).toBe(true);
      expect(blockedLookup.getResult().headers['retry-after']).toBeDefined();
    } finally {
      if (nodeEnv && prevKey !== undefined) {
        nodeEnv.GEMINI_API_KEY = prevKey;
      }
    }
  });
});

describe('POST /api/ai-assistant backend proxy', () => {
  it('returns clean pt-BR message without jargon when missing key, enforces 413 and 429, and proxies valid calls', async () => {
    const prevKey = nodeEnv?.GEMINI_API_KEY;
    if (nodeEnv) delete nodeEnv.GEMINI_API_KEY;

    try {
      const missingRes = makeMockRes();
      await assistantHandler(
        {
          method: 'POST',
          body: { prompt: 'Qual o intervalo de revisão do Classic 2013?' },
          headers: { 'x-real-ip': '203.0.113.50', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        missingRes.res,
      );
      expect(missingRes.getResult().statusCode).toBe(503);
      expect(missingRes.getResult().payload.ok).toBe(false);
      expect(missingRes.getResult().payload.code).toBeUndefined();
      expect(String(missingRes.getResult().payload.reason)).not.toContain('GEMINI_API_KEY');

      const hugeRes = makeMockRes();
      await assistantHandler(
        {
          method: 'POST',
          body: { prompt: 'x', contextText: 'a'.repeat(1_600_000) },
          headers: { 'x-real-ip': '203.0.113.51', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        hugeRes.res,
      );
      expect(hugeRes.getResult().statusCode).toBe(413);

      // Rate limit 8/min per IP (1 already used above on 203.0.113.50)
      for (let i = 0; i < 7; i++) {
        const r = makeMockRes();
        await assistantHandler(
          {
            method: 'POST',
            body: { prompt: `Pergunta ${i}` },
            headers: { 'x-real-ip': '203.0.113.50', 'content-type': 'application/json', cookie: authCookieHeader() },
          },
          r.res,
        );
        expect(r.getResult().statusCode).toBe(503);
      }
      const blocked = makeMockRes();
      await assistantHandler(
        {
          method: 'POST',
          body: { prompt: 'Pergunta bloqueada' },
          headers: { 'x-real-ip': '203.0.113.50', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        blocked.res,
      );
      expect(blocked.getResult().statusCode).toBe(429);

      // Valid proxied call with key set
      if (nodeEnv) nodeEnv.GEMINI_API_KEY = 'fake-proxy-key';
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jsonResponse({
          candidates: [{ content: { parts: [{ text: 'Verifique o manual do proprietário.' }] } }],
        }),
      );
      const okRes = makeMockRes();
      await assistantHandler(
        {
          method: 'POST',
          body: { prompt: 'Como checar o nível do líquido de arrefecimento?' },
          headers: { 'x-real-ip': '203.0.113.52', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        okRes.res,
      );
      expect(okRes.getResult().statusCode).toBe(200);
      expect(okRes.getResult().payload.ok).toBe(true);
      expect(okRes.getResult().payload.text).toBe('Verifique o manual do proprietário.');
    } finally {
      if (nodeEnv) {
        if (prevKey === undefined) delete nodeEnv.GEMINI_API_KEY;
        else nodeEnv.GEMINI_API_KEY = prevKey;
      }
    }
  });
});

describe('Timeout policy, fallback budget reservation, AbortController cleanup, and frontend alignment', () => {
  it('goes directly to fallback on primary timeout without retrying primary, preserving thinkingLevel and fallback reserve', async () => {
    let fakeNow = 100_000;
    const delays: number[] = [];
    const calls: { url: string; body: Record<string, unknown>; timeoutScheduledMs?: number }[] = [];
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    const mockFetch: typeof fetch = (async (url, init) => {
      const lastTimerCall = setTimeoutSpy.mock.calls[setTimeoutSpy.mock.calls.length - 1];
      const timeoutScheduledMs = typeof lastTimerCall?.[1] === 'number' ? lastTimerCall[1] : undefined;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      calls.push({ url: String(url), body, timeoutScheduledMs });

      if (calls.length === 1) {
        fakeNow += timeoutScheduledMs ?? 0;
        const abortErr = new Error('The operation was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      return geminiSuccessResponse({ ok: true, source: 'fallback' });
    }) as typeof fetch;

    const result = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Pergunta de diagnóstico',
      systemInstruction: 'Responda em pt-BR.',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
        fakeNow += ms;
      },
      nowImpl: () => fakeNow,
    });

    expect(DEFAULT_PER_ATTEMPT_TIMEOUT_MS).toBe(12_000);
    expect(DEFAULT_TOTAL_BUDGET_MS).toBe(24_000);
    expect(MAX_TOTAL_BUDGET_MS).toBeGreaterThanOrEqual(DEFAULT_TOTAL_BUDGET_MS);
    expect(DEFAULT_FALLBACK_RESERVE_MS).toBe(9_500);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model).toBe(DEFAULT_FALLBACK_MODEL);
      expect(result.usedFallback).toBe(true);
      expect(result.attempts).toBe(2);
    }
    // Primary was NOT retried and fallback had 0ms delay
    expect(calls.length).toBe(2);
    expect(calls[0].url).toContain(DEFAULT_PRIMARY_MODEL);
    expect(calls[1].url).toContain(DEFAULT_FALLBACK_MODEL);
    expect(delays).toEqual([]);
    // Primary timeout capped at perAttemptCap (12_000), leaving 12_000 (>= 9_500 reserve) for fallback
    expect(calls[0].timeoutScheduledMs).toBe(DEFAULT_PER_ATTEMPT_TIMEOUT_MS);
    expect(calls[1].timeoutScheduledMs).toBe(DEFAULT_PER_ATTEMPT_TIMEOUT_MS);
    expect((calls[1].timeoutScheduledMs ?? 0)).toBeGreaterThanOrEqual(DEFAULT_FALLBACK_RESERVE_MS);
    // Distinct thinkingConfig preserved
    expect((calls[0].body.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({
      thinkingLevel: 'LOW',
    });
    expect((calls[1].body.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({
      thinkingLevel: 'MINIMAL',
    });
  });

  it('skips primary retry 2 on slow 429/503 when remaining primary budget would eat into fallback reserve', async () => {
    let fakeNow = 200_000;
    const delays: number[] = [];
    const calls: { url: string; timeoutScheduledMs?: number }[] = [];
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    const mockFetch: typeof fetch = (async (url) => {
      const lastTimerCall = setTimeoutSpy.mock.calls[setTimeoutSpy.mock.calls.length - 1];
      const timeoutScheduledMs = typeof lastTimerCall?.[1] === 'number' ? lastTimerCall[1] : undefined;
      calls.push({ url: String(url), timeoutScheduledMs });

      if (calls.length === 1) {
        // Primary took 11.8s and returned 503 -> only 2.7s left before reserve (24s - 9.5s - 11.8s = 2.7s < 600 + 2500)
        fakeNow += 11_800;
        return jsonResponse({ error: { message: 'High demand' } }, 503);
      }
      return geminiSuccessResponse({ recovered: true });
    }) as typeof fetch;

    const res = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste reserva',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
        fakeNow += ms;
      },
      nowImpl: () => fakeNow,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.model).toBe(DEFAULT_FALLBACK_MODEL);
      expect(res.usedFallback).toBe(true);
      expect(res.attempts).toBe(2);
    }
    expect(calls.length).toBe(2);
    expect(calls[0].url).toContain(DEFAULT_PRIMARY_MODEL);
    expect(calls[1].url).toContain(DEFAULT_FALLBACK_MODEL);
    // Fallback waited secondDelayMs (1200ms) and still had 24_000 - 11_800 - 1_200 = 11_000ms (>= 9_500 reserve)
    expect(delays).toEqual([1200]);
    expect(calls[1].timeoutScheduledMs).toBe(11_000);
    expect(calls[1].timeoutScheduledMs).toBeGreaterThanOrEqual(DEFAULT_FALLBACK_RESERVE_MS);
  });

  it('caps primary retry 2 timeout on fast 429 so fallback reserve is never consumed', async () => {
    let fakeNow = 300_000;
    const calls: { url: string; timeoutScheduledMs?: number }[] = [];
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    const mockFetch: typeof fetch = (async (url) => {
      const lastTimerCall = setTimeoutSpy.mock.calls[setTimeoutSpy.mock.calls.length - 1];
      const timeoutScheduledMs = typeof lastTimerCall?.[1] === 'number' ? lastTimerCall[1] : undefined;
      calls.push({ url: String(url), timeoutScheduledMs });

      if (calls.length === 1) {
        fakeNow += 5_000;
        return jsonResponse({ error: { message: 'Rate limited' } }, 429);
      }
      if (calls.length === 2) {
        fakeNow += timeoutScheduledMs ?? 0;
        return jsonResponse({ error: { message: 'Still limited' } }, 429);
      }
      return geminiSuccessResponse({ ok: true });
    }) as typeof fetch;

    const res = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste 429',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      nowImpl: () => fakeNow,
    });

    expect(res.ok).toBe(true);
    expect(calls.length).toBe(3);
    // Primary 1 took 5_000, sleep took 600 -> primary 2 capped at 24_000 - (9_500 + 1_200) - 5_600 = 7_700ms
    expect(calls[1].timeoutScheduledMs).toBe(7_700);
    // After primary 2 finishes + 1_200ms sleep before fallback -> full 9_500ms net reserve preserved
    expect(calls[2].timeoutScheduledMs).toBe(DEFAULT_FALLBACK_RESERVE_MS);
    expect(5_000 + 600 + 7_700 + 1_200 + 9_500).toBe(DEFAULT_TOTAL_BUDGET_MS);
  });

  it('skips fallback when remaining time is below minimum useful threshold and logs sanitized fallback_skipped event', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fakeNow = 400_000;
    const secretKey = 'AIzaSyTESTSECRET99999999999';
    const privatePrompt = 'Placa XYZ9A88 segredo do dono';
    let calls = 0;

    const mockFetch: typeof fetch = (async () => {
      calls++;
      // Simulate clock drift consuming almost the entire budget during primary attempt
      fakeNow += 22_000;
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }) as typeof fetch;

    const res = await callGeminiJsonWithFallback({
      apiKey: secretKey,
      prompt: privatePrompt,
      totalBudgetMs: DEFAULT_TOTAL_BUDGET_MS,
      minUsefulAttemptMs: DEFAULT_MIN_USEFUL_ATTEMPT_MS,
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      nowImpl: () => fakeNow,
    });

    expect(calls).toBe(1);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(503);
      expect(res.attempts).toBe(1);
      expect(res.fallbackAttempted).toBe(false);
      expect(res.fallbackSkippedReason).toBe('budget_exhausted');
      expect(res.reason).toContain('orçamento total');
      expect(res.reason).toContain('antes de acionar o modelo alternativo');
      expect(res.reason).not.toContain('mesmo após nova tentativa e modelo alternativo');
    }

    const logged = errSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('"event":"fallback_skipped"');
    expect(logged).toContain('"reason":"budget_exhausted"');
    expect(logged).toContain(DEFAULT_FALLBACK_MODEL);
    expect(logged).not.toContain(secretKey);
    expect(logged).not.toContain('XYZ9A88');
    expect(logged).not.toContain(privatePrompt);
  });

  it('differentiates messages for both-models timeout vs fallback-only timeout vs exhausted budget', async () => {
    let fakeNow = 500_000;
    const makeAbort = () => {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      return err;
    };

    // Case A: Both primary and fallback time out
    const bothTimeout = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste',
      fetchImpl: (async () => {
        fakeNow += 12_000;
        throw makeAbort();
      }) as typeof fetch,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      nowImpl: () => fakeNow,
    });
    expect(bothTimeout.ok).toBe(false);
    if (!bothTimeout.ok) {
      expect(bothTimeout.fallbackAttempted).toBe(true);
      expect(bothTimeout.attempts).toBe(2);
      expect(bothTimeout.reason).toContain('modelo principal e o modelo alternativo excederam o tempo limite');
    }

    // Case B: Primary returns 503 quickly, fallback times out
    fakeNow = 600_000;
    let callIdx = 0;
    const fallbackOnlyTimeout = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste',
      fetchImpl: (async () => {
        callIdx++;
        if (callIdx <= 2) {
          fakeNow += 1_000;
          return jsonResponse({ error: { message: 'Overloaded' } }, 503);
        }
        fakeNow += 12_000;
        throw makeAbort();
      }) as typeof fetch,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      },
      nowImpl: () => fakeNow,
    });
    expect(fallbackOnlyTimeout.ok).toBe(false);
    if (!fallbackOnlyTimeout.ok) {
      expect(fallbackOnlyTimeout.fallbackAttempted).toBe(true);
      expect(fallbackOnlyTimeout.reason).toContain('o modelo alternativo excedeu o tempo limite após falha no modelo principal');
    }

    // Case C: Non-retryable 400 never says fallback was attempted
    const nonRetryable = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste',
      fetchImpl: (async () => jsonResponse({ error: { message: 'bad' } }, 400)) as typeof fetch,
      sleepImpl: async () => {},
    });
    expect(nonRetryable.ok).toBe(false);
    if (!nonRetryable.ok) {
      expect(nonRetryable.fallbackAttempted).toBe(false);
      expect(nonRetryable.fallbackSkippedReason).toBe('non_retryable');
    }
  });

  it('aborts hung requests with real AbortController and always clears timers on both timeout and success', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let observedSignalAborted = false;
    let attempt = 0;

    const mockFetch: typeof fetch = (async (_url, init) => {
      attempt++;
      const signal = init?.signal as AbortSignal | undefined;
      if (attempt === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            observedSignalAborted = true;
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }
      return geminiSuccessResponse({ ok: true });
    }) as typeof fetch;

    const res = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 'Teste abort real',
      totalBudgetMs: 600,
      perAttemptTimeoutMs: 80,
      fallbackReserveMs: 250,
      minUsefulAttemptMs: 50,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
    });

    expect(observedSignalAborted).toBe(true);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.usedFallback).toBe(true);
      expect(res.attempts).toBe(2);
    }
    // Both attempt 1 (timeout) and attempt 2 (success) cleared their timers
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps all frontend API timeouts strictly above the backend total budget', () => {
    expect(AI_ASSISTANT_TIMEOUT_MS).toBe(45_000);
    expect(DEFAULT_API_TIMEOUT_MS).toBeGreaterThanOrEqual(DEFAULT_TOTAL_BUDGET_MS + 4_000);
    expect(ACTION_PLAN_TIMEOUT_MS).toBeGreaterThan(DEFAULT_TOTAL_BUDGET_MS);
    expect(VEHICLE_ANALYSIS_TIMEOUT_MS).toBeGreaterThan(DEFAULT_TOTAL_BUDGET_MS);
    expect(DOCUMENT_EXTRACT_TIMEOUT_MS).toBeGreaterThan(DEFAULT_TOTAL_BUDGET_MS);
    expect(CAR_LOOKUP_TIMEOUT_MS).toBeGreaterThan(DEFAULT_TOTAL_BUDGET_MS);
  });

  it('handles small custom budgets (5000ms, 4000ms, 2000ms) and clamps budgets above MAX_TOTAL_BUDGET_MS (35000ms)', async () => {
    const makeAbort = () => {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      return err;
    };

    // Case 1: 5_000ms -> primary gets 2_500ms, timeout goes straight to fallback with 2_500ms (0ms delay)
    {
      let fakeNow = 700_000;
      const delays: number[] = [];
      const timeouts: number[] = [];
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      const res = await callGeminiJsonWithFallback({
        apiKey: 'test-key',
        prompt: '5s',
        totalBudgetMs: 5_000,
        fetchImpl: (async () => {
          const last = setTimeoutSpy.mock.calls[setTimeoutSpy.mock.calls.length - 1];
          const t = typeof last?.[1] === 'number' ? last[1] : 0;
          timeouts.push(t);
          if (timeouts.length === 1) {
            fakeNow += t;
            throw makeAbort();
          }
          return geminiSuccessResponse({ ok: true });
        }) as typeof fetch,
        sleepImpl: async (ms) => {
          delays.push(ms);
          fakeNow += ms;
        },
        nowImpl: () => fakeNow,
      });

      expect(res.ok).toBe(true);
      expect(delays).toEqual([]);
      expect(timeouts).toEqual([2_500, 2_500]);
      setTimeoutSpy.mockRestore();
    }

    // Case 2: 4_000ms -> primary runs (NOT skipped) with 4_000ms; on timeout fallback is skipped with 0ms delay
    {
      let fakeNow = 710_000;
      const delays: number[] = [];
      const timeouts: number[] = [];
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      const res = await callGeminiJsonWithFallback({
        apiKey: 'test-key',
        prompt: '4s',
        totalBudgetMs: 4_000,
        fetchImpl: (async () => {
          const last = setTimeoutSpy.mock.calls[setTimeoutSpy.mock.calls.length - 1];
          const t = typeof last?.[1] === 'number' ? last[1] : 0;
          timeouts.push(t);
          fakeNow += t;
          throw makeAbort();
        }) as typeof fetch,
        sleepImpl: async (ms) => {
          delays.push(ms);
          fakeNow += ms;
        },
        nowImpl: () => fakeNow,
      });

      expect(res.ok).toBe(false);
      expect(delays).toEqual([]);
      expect(timeouts).toEqual([4_000]);
      if (!res.ok) {
        expect(res.attempts).toBe(1);
        expect(res.fallbackAttempted).toBe(false);
        expect(res.fallbackSkippedReason).toBe('budget_exhausted');
      }
      setTimeoutSpy.mockRestore();
    }

    // Case 3: 2_000ms -> attempts === 0, no delay, message reports insufficient budget (never "após falha no modelo principal")
    {
      let fakeNow = 720_000;
      const delays: number[] = [];
      let fetchCount = 0;

      const res = await callGeminiJsonWithFallback({
        apiKey: 'test-key',
        prompt: '2s',
        totalBudgetMs: 2_000,
        fetchImpl: (async () => {
          fetchCount++;
          return geminiSuccessResponse({ ok: true });
        }) as typeof fetch,
        sleepImpl: async (ms) => {
          delays.push(ms);
          fakeNow += ms;
        },
        nowImpl: () => fakeNow,
      });

      expect(fetchCount).toBe(0);
      expect(delays).toEqual([]);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(503);
        expect(res.attempts).toBe(0);
        expect(res.retryable).toBe(false);
        expect(res.fallbackAttempted).toBe(false);
        expect(res.fallbackSkippedReason).toBe('budget_exhausted');
        expect(res.reason).toContain('orçamento de tempo disponível é insuficiente');
        expect(res.reason).not.toContain('após falha no modelo principal');
      }
    }

    // Case 4: 60_000ms clamped to MAX_TOTAL_BUDGET_MS (35_000ms) preserving 9_500ms net fallback reserve
    {
      let fakeNow = 730_000;
      const delays: number[] = [];
      const timeouts: number[] = [];
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      const res = await callGeminiJsonWithFallback({
        apiKey: 'test-key',
        prompt: '60s',
        totalBudgetMs: 60_000,
        fetchImpl: (async () => {
          const last = setTimeoutSpy.mock.calls[setTimeoutSpy.mock.calls.length - 1];
          const t = typeof last?.[1] === 'number' ? last[1] : 0;
          timeouts.push(t);
          if (timeouts.length <= 2) {
            fakeNow += t;
            return jsonResponse({ error: { message: 'Overloaded' } }, 503);
          }
          return geminiSuccessResponse({ ok: true });
        }) as typeof fetch,
        sleepImpl: async (ms) => {
          delays.push(ms);
          fakeNow += ms;
        },
        nowImpl: () => fakeNow,
      });

      expect(res.ok).toBe(true);
      expect(MAX_TOTAL_BUDGET_MS).toBe(35_000);
      expect(timeouts).toEqual([12_000, 11_700, 9_500]);
      expect(delays).toEqual([600, 1_200]);
      expect(12_000 + 600 + 11_700 + 1_200 + 9_500).toBe(MAX_TOTAL_BUDGET_MS);
      setTimeoutSpy.mockRestore();
    }
  });

  it('uses the injectable clock for the 404 unusable-model cache TTL', async () => {
    let fakeNow = 1_000_000_000;
    const calls: string[] = [];

    const mockFetch: typeof fetch = (async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('gemini-retired-test')) {
        return jsonResponse({ error: { message: 'not found' } }, 404);
      }
      return geminiSuccessResponse({ ok: true });
    }) as typeof fetch;

    // 1st call marks gemini-retired-test unusable at fakeNow
    const first = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 't1',
      primaryModel: 'gemini-retired-test',
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      nowImpl: () => fakeNow,
    });
    expect(first.ok).toBe(true);
    expect(calls.filter((u) => u.includes('gemini-retired-test')).length).toBe(1);

    // 2nd call 10 minutes later (within 15-min TTL) skips gemini-retired-test completely
    fakeNow += 10 * 60_000;
    calls.length = 0;
    const second = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 't2',
      primaryModel: 'gemini-retired-test',
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      nowImpl: () => fakeNow,
    });
    expect(second.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain(DEFAULT_FALLBACK_MODEL);

    // 3rd call 6 minutes later (16 min total > 15-min TTL) retries gemini-retired-test again
    fakeNow += 6 * 60_000;
    calls.length = 0;
    const third = await callGeminiJsonWithFallback({
      apiKey: 'test-key',
      prompt: 't3',
      primaryModel: 'gemini-retired-test',
      fallbackModel: DEFAULT_FALLBACK_MODEL,
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      nowImpl: () => fakeNow,
    });
    expect(third.ok).toBe(true);
    expect(calls.length).toBe(2);
    expect(calls[0]).toContain('gemini-retired-test');
    expect(calls[1]).toContain(DEFAULT_FALLBACK_MODEL);
  });
});
