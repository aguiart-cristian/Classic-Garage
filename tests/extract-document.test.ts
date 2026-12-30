import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleExtractDocument,
  parseExtractedDocumentJson,
  resetExtractDocumentRateLimit,
} from '../api/extract-document';
import { mapHintToExpenseCategory, mapHintToProductCategory } from '../src/services/documentExtract';

function createMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = null;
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
      jsonBody = payload;
    },
    getStatus: () => statusCode,
    getBody: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers,
  };
}

const VALID_BASE64 = 'aGVsbG8=';

beforeEach(() => {
  resetExtractDocumentRateLimit();
});

describe('api/extract-document', () => {
  it('parses valid receipt/listing JSON including fenced blocks and Brazilian currency strings', () => {
    const parsed = parseExtractedDocumentJson(`
      \`\`\`json
      {
        "name": "Pastilha de freio Cobreq",
        "amount": "R$ 189,90",
        "store": "AutoZone",
        "date": "2026-12-18",
        "categoryHint": "freios"
      }
      \`\`\`
    `);

    expect(parsed).toEqual({
      name: 'Pastilha de freio Cobreq',
      amount: 189.9,
      store: 'AutoZone',
      date: '2026-12-18',
      categoryHint: 'freios',
    });

    expect(mapHintToExpenseCategory('freios')).toBe('manutencao');
    expect(mapHintToProductCategory('freios')).toBe('freios');
    expect(mapHintToExpenseCategory('mão de obra')).toBe('mao-de-obra');
    expect(mapHintToProductCategory('Central Multimídia')).toBe('multimidia');
  });

  it('rejects invalid image payloads with HTTP 400 and plain pt-BR message', async () => {
    const res = createMockRes();
    await handleExtractDocument(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.1' },
        body: { mode: 'receipt', image: { mimeType: 'text/plain', base64: 'abc' } },
      },
      res,
      { apiKey: 'test-key' },
    );

    expect(res.getStatus()).toBe(400);
    expect(res.getBody().ok).toBe(false);
    expect(String(res.getBody().reason)).toMatch(/imagem válida/i);
  });

  it('rejects oversized payloads with HTTP 413', async () => {
    const res = createMockRes();
    await handleExtractDocument(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.2' },
        body: {
          mode: 'product',
          image: { mimeType: 'image/webp', base64: 'A'.repeat(1_600_000) },
        },
      },
      res,
      { apiKey: 'test-key' },
    );

    expect(res.getStatus()).toBe(413);
    expect(res.getBody().ok).toBe(false);
  });

  it('enforces per-IP rate limiting with HTTP 429', async () => {
    const mockFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    name: 'Troca de óleo',
                    amount: 220,
                    store: 'Oficina Central',
                    date: '2026-12-20',
                    categoryHint: 'manutencao',
                  }),
                },
              ],
            },
          },
        ],
      }),
    })) as unknown as typeof fetch;

    for (let i = 0; i < 8; i++) {
      const okRes = createMockRes();
      await handleExtractDocument(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '10.0.0.99' },
          body: { mode: 'receipt', image: { mimeType: 'image/jpeg', base64: VALID_BASE64 } },
        },
        okRes,
        { apiKey: 'test-key', fetchImpl: mockFetch, sleepImpl: async () => {} },
      );
      expect(okRes.getStatus()).toBe(200);
    }

    const blockedRes = createMockRes();
    await handleExtractDocument(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.99' },
        body: { mode: 'receipt', image: { mimeType: 'image/jpeg', base64: VALID_BASE64 } },
      },
      blockedRes,
      { apiKey: 'test-key', fetchImpl: mockFetch, sleepImpl: async () => {} },
    );
    expect(blockedRes.getStatus()).toBe(429);
    expect(blockedRes.getBody().ok).toBe(false);
  });

  it('returns structured extracted data from mocked Gemini response without exposing jargon', async () => {
    const mockFetch = vi.fn(async (_url, init) => {
      const parsedBody = JSON.parse(String(init?.body || '{}'));
      const parts = parsedBody?.contents?.[0]?.parts || [];
      // Verify inline image was forwarded
      expect(parts.some((p: { inlineData?: { data?: string } }) => p.inlineData?.data === VALID_BASE64)).toBe(true);
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      name: 'Multimídia 7 polegadas',
                      amount: 459.5,
                      store: 'Mercado Livre',
                      date: '2026-12-28',
                      categoryHint: 'multimidia',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;

    const res = createMockRes();
    await handleExtractDocument(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.5' },
        body: { mode: 'product', image: { mimeType: 'image/webp', base64: VALID_BASE64 } },
      },
      res,
      { apiKey: 'test-key', fetchImpl: mockFetch, sleepImpl: async () => {} },
    );

    expect(res.getStatus()).toBe(200);
    expect(res.getBody().ok).toBe(true);
    expect(res.getBody().data).toEqual({
      name: 'Multimídia 7 polegadas',
      amount: 459.5,
      store: 'Mercado Livre',
      date: '2026-12-28',
      categoryHint: 'multimidia',
    });
  });
});
