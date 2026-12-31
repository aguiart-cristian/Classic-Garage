import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from '../api/_utils/auth';
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  STABLE_FALLBACK_MODELS,
  callGeminiJsonWithFallback,
  callGeminiTextWithFallback,
  extractGeminiText,
  normalizeModelId,
  resetGeminiModelHealthCache,
} from '../api/_utils/geminiWithFallback';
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
