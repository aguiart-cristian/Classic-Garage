import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from '../api/_utils/auth';
import { handleAiAssistant, resetAssistantRateLimit } from '../api/ai-assistant';
import { newObdLog, newVehicle } from '../src/db/repo';
import { formatObdLogsForContext, normalizeDtcCode } from '../src/lib/obd';
import { buildAnalysisPrompt } from '../src/lib/workflow';

function createMockRes() {
  let statusCode = 200;
  let body: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  return {
    status(code: number) {
      statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    json(payload: unknown) {
      body = payload as Record<string, unknown>;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env;
const TEST_SESSION_SECRET = 'd'.repeat(64);
let prevSessionSecret: string | undefined;

function authCookieHeader(): string {
  const { token } = createSessionToken(TEST_SESSION_SECRET);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

beforeEach(() => {
  prevSessionSecret = nodeEnv?.SESSION_SECRET;
  if (nodeEnv) nodeEnv.SESSION_SECRET = TEST_SESSION_SECRET;
  resetAssistantRateLimit();
});

afterEach(() => {
  if (nodeEnv) {
    if (prevSessionSecret === undefined) delete nodeEnv.SESSION_SECRET;
    else nodeEnv.SESSION_SECRET = prevSessionSecret;
  }
});

describe('OBD-II journal & AI short audio endpoint', () => {
  it('normalizes DTC codes and feeds stored OBD-II logs into the Analysis Center prompt', () => {
    expect(normalizeDtcCode(' p0300 ')).toBe('P0300');
    const v = newVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const log = newObdLog(v.id, {
      dtcCode: 'P0171',
      title: 'Mistura pobre banco 1',
      date: '2026-12-20',
      mileageKm: 118500,
      condition: 'marcha-lenta-quente',
      status: 'ativo',
      notes: 'Luz de injeção acendeu em trânsito lento',
    });

    const formatted = formatObdLogsForContext([log]);
    expect(formatted).toContain('P0171');
    expect(formatted).toContain('ATIVO');
    expect(formatted).toContain('Marcha lenta quente');

    const prompt = buildAnalysisPrompt({
      vehicle: v,
      scope: 'mechanical',
      severityFilter: 'critical_and_attention',
      flaggedItems: [],
      includeObdData: true,
      obdNotes: formatted,
    });
    expect(prompt).toContain('P0171');
    expect(prompt).toContain('Mistura pobre banco 1');
  });

  it('rejects disallowed audio MIME types with HTTP 400 and pt-BR message', async () => {
    const res = createMockRes();
    await handleAiAssistant(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '192.168.1.10', 'content-type': 'application/json', cookie: authCookieHeader() },
        body: {
          prompt: 'Ouça este ruído',
          audio: { mimeType: 'application/octet-stream', base64: 'aGVsbG8=' },
        },
      },
      res,
      { apiKey: 'test-key' },
    );
    expect(res.getStatus()).toBe(400);
    expect(res.getBody().ok).toBe(false);
    expect(String(res.getBody().reason)).toMatch(/áudio/i);
  });

  it('rejects oversized audio clips with HTTP 413', async () => {
    const res = createMockRes();
    await handleAiAssistant(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '192.168.1.11', 'content-type': 'application/json', cookie: authCookieHeader() },
        body: {
          prompt: 'Ouça este ruído',
          audio: { mimeType: 'audio/mp4', base64: 'A'.repeat(1_300_000) },
        },
      },
      res,
      { apiKey: 'test-key' },
    );
    expect(res.getStatus()).toBe(413);
    expect(res.getBody().ok).toBe(false);
  });

  it('forwards valid short inline audio to Gemini with clean MIME stripping', async () => {
    const mockFetch = vi.fn(async (_url, init) => {
      const payload = JSON.parse(String(init?.body || '{}'));
      const parts = payload?.contents?.[0]?.parts || [];
      const audioPart = parts.find((p: { inlineData?: { mimeType?: string; data?: string } }) =>
        p.inlineData?.mimeType?.startsWith('audio/'),
      );
      expect(audioPart).toBeTruthy();
      expect(audioPart.inlineData.mimeType).toBe('audio/webm');
      expect(audioPart.inlineData.data).toBe('aGVsbG8=');
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: 'O áudio sugere checar correia de acessórios e tensor com o mecânico.' }],
              },
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;

    const res = createMockRes();
    await handleAiAssistant(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '192.168.1.12', 'content-type': 'application/json', cookie: authCookieHeader() },
        body: {
          prompt: 'Analise este barulho',
          audio: { mimeType: 'audio/webm;codecs=opus', base64: 'aGVsbG8=' },
        },
      },
      res,
      { apiKey: 'test-key', fetchImpl: mockFetch, sleepImpl: async () => {} },
    );
    expect(res.getStatus()).toBe(200);
    expect(res.getBody().ok).toBe(true);
  });
});
