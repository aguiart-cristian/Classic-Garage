import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  callGeminiJsonWithFallback,
} from '../api/_utils/geminiWithFallback';
import analyzeHandler, { resetAnalyzeRateLimit } from '../api/analyze-vehicle';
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
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader() {},
    json(data: unknown) {
      payload = data as Record<string, unknown>;
    },
  };
  return { res, getResult: () => ({ statusCode, payload }) };
}

const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env;

beforeEach(() => {
  resetAnalyzeRateLimit();
  resetActionPlanRateLimit();
  resetServerLookupState();
});

afterEach(() => {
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
      primaryModel: 'gemini-2.5-flash',
      fallbackModel: 'gemini-2.5-flash-lite',
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model).toBe('gemini-2.5-flash-lite');
      expect(result.usedFallback).toBe(true);
      expect(result.attempts).toBe(3);
    }
    expect(delays).toEqual([600, 1200]);
    expect(calls[2].url).toContain('gemini-2.5-flash-lite');
    // Fallback preserves exact same JSON contract & pt-BR systemInstruction
    expect(calls[2].body).toEqual(calls[0].body);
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
      primaryModel: 'gemini-2.5-flash',
      fallbackModel: 'gemini-2.5-flash-lite',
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
      nodeEnv.GEMINI_MODEL = 'gemini-2.5-flash';
      nodeEnv.GEMINI_FALLBACK_MODEL = 'gemini-2.5-flash-lite';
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
          headers: { 'x-real-ip': '10.0.0.1' },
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
          headers: { 'x-real-ip': '10.0.0.2' },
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
          headers: { 'x-real-ip': '10.0.0.3' },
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
