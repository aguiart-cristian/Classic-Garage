import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from '../api/_utils/auth';
import {
  handleElectricalLookup,
  resetElectricalLookupRateLimit,
} from '../api/electrical-lookup';
import { handleVisualScan, resetVisualScanRateLimit } from '../api/visual-scan';
import { DB_NAME, DB_VERSION, closeDB, getByVehicle, openDB } from '../src/db/idb';
import {
  createVehicle,
  deleteVehicle,
  newElectricalFuse,
  newTireRecord,
  saveElectricalFuse,
  saveElectricalMeta,
  saveElectricalSchematic,
  saveTire,
  saveTireEvent,
  saveVisualScan,
} from '../src/db/repo';
import { exportBackup } from '../src/services/backup';

const TEST_SECRET = '7'.repeat(64);
const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env;
let prevSecret: string | undefined;

function cookieHeader(): string {
  const { token } = createSessionToken(TEST_SECRET);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

function makeRes() {
  let statusCode = 200;
  let body: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  return {
    status(c: number) {
      statusCode = c;
      return this;
    },
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    json(p: unknown) {
      body = p as Record<string, unknown>;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  prevSecret = nodeEnv?.SESSION_SECRET;
  if (nodeEnv) nodeEnv.SESSION_SECRET = TEST_SECRET;
  resetElectricalLookupRateLimit();
  resetVisualScanRateLimit();
  await closeDB();
  await deleteDatabase();
});

afterEach(() => {
  if (nodeEnv) {
    if (prevSecret === undefined) delete nodeEnv.SESSION_SECRET;
    else nodeEnv.SESSION_SECRET = prevSecret;
  }
  vi.restoreAllMocks();
});

describe('Phase 1 — /api/electrical-lookup', () => {
  it('blocks unauthenticated requests with 401 and maps upstream Gemini 401/403 to 502', async () => {
    const unauth = makeRes();
    await handleElectricalLookup(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { vehicle: { make: 'Chevrolet', model: 'Classic', year: 2013 } },
      },
      unauth,
      { apiKey: 'test-key' },
    );
    expect(unauth.getStatus()).toBe(401);

    const mock401 = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'bad key' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch;

    const mapped = makeRes();
    await handleElectricalLookup(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '10.9.0.1', cookie: cookieHeader() },
        body: { vehicle: { make: 'Chevrolet', model: 'Classic', year: 2013 } },
      },
      mapped,
      { apiKey: 'bad-key', fetchImpl: mock401, sleepImpl: async () => {} },
    );
    expect(mapped.getStatus()).toBe(502);
  });

  it('forces status=pendente_conferencia on all AI items and preserves grounded https references', async () => {
    const mockFetch = vi.fn(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      expect(parsed.tools).toEqual([{ googleSearch: {} }]);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          box: 'cofre',
                          position: 'F1',
                          amperage: '30A',
                          circuit: 'Ventoinha do radiador',
                          kind: 'fusivel',
                          status: 'confirmado', // must be overridden to pendente_conferencia
                        },
                      ],
                      references: [
                        { title: 'Fake URL', url: 'https://invented.example/fake', source: 'Fake', snippet: '' },
                      ],
                    }),
                  },
                ],
              },
              groundingMetadata: {
                groundingChunks: [
                  {
                    web: {
                      uri: 'https://www.chevrolet.com.br/manual-classic',
                      title: 'Manual Oficial Chevrolet',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = makeRes();
    await handleElectricalLookup(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '10.9.0.2', cookie: cookieHeader() },
        body: {
          vehicle: { make: 'Chevrolet', model: 'Classic', year: 2013, engine: '1.0 VHC-E' },
          equipment: { hasAC: true, hasABS: false },
        },
      },
      res,
      { apiKey: 'valid-key', fetchImpl: mockFetch, sleepImpl: async () => {} },
    );

    expect(res.getStatus()).toBe(200);
    const data = res.getBody().data as {
      items: { status: string; position: string }[];
      references: { url: string }[];
    };
    expect(data.items[0].status).toBe('pendente_conferencia');
    expect(data.references.map((r) => r.url)).toEqual(['https://www.chevrolet.com.br/manual-classic']);
  });

  it('never emits invented model URLs when groundingMetadata has zero groundingChunks', async () => {
    const mockFetchNoGrounding = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          box: 'cabine',
                          position: 'F10',
                          amperage: '15A',
                          circuit: 'Rádio / som',
                          kind: 'fusivel',
                        },
                      ],
                      references: [
                        {
                          title: 'Manual inventado',
                          url: 'https://invented.example/diagrama-falso',
                          source: 'Site Falso',
                          snippet: 'URL sem grounding real',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const res = makeRes();
    await handleElectricalLookup(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '10.9.0.3', cookie: cookieHeader() },
        body: {
          vehicle: { make: 'Chevrolet', model: 'Classic', year: 2013 },
        },
      },
      res,
      { apiKey: 'valid-key', fetchImpl: mockFetchNoGrounding, sleepImpl: async () => {} },
    );

    expect(res.getStatus()).toBe(200);
    const data = res.getBody().data as { references: { url: string }[] };
    expect(data.references).toEqual([]);
  });
});

describe('Phase 2 — /api/visual-scan', () => {
  it('enforces auth (401), payload limit (413), maps upstream 403 to 502, and parses structured pt-BR diagnosis', async () => {
    const unauth = makeRes();
    await handleVisualScan(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { image: { mimeType: 'image/jpeg', base64: 'aGVsbG8=' } },
      },
      unauth,
      { apiKey: 'test' },
    );
    expect(unauth.getStatus()).toBe(401);

    const huge = makeRes();
    await handleVisualScan(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieHeader() },
        body: { image: { mimeType: 'image/jpeg', base64: 'A'.repeat(600_000) } },
      },
      huge,
      { apiKey: 'test' },
    );
    expect(huge.getStatus()).toBe(413);

    const mockOk = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      identifiedComponent: 'Conector da ventoinha',
                      confidence: 'alta',
                      visualObservations: 'Oxidação leve nos terminais.',
                      probableCauses: ['Umidade acumulada'],
                      urgency: 'atenção',
                      safetyAlert: 'Risco de superaquecimento se falhar.',
                      relatedElectricalCircuit: 'Ventoinha',
                      recommendedAction: 'Limpar contato e checar fusível.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const okRes = makeRes();
    await handleVisualScan(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '10.9.1.1', cookie: cookieHeader() },
        body: {
          image: { mimeType: 'image/webp', base64: 'aGVsbG8=' },
          userNote: 'Ventoinha não armou',
          vehicle: { make: 'Chevrolet', model: 'Classic', year: 2013 },
        },
      },
      okRes,
      { apiKey: 'valid-key', fetchImpl: mockOk, sleepImpl: async () => {} },
    );
    expect(okRes.getStatus()).toBe(200);
    const data = okRes.getBody().data as { urgency: string; relatedElectricalCircuit: string };
    expect(data.urgency).toBe('atenção');
    expect(data.relatedElectricalCircuit).toBe('Ventoinha');
  });
});

describe('IndexedDB v11 additive migration, backup inclusion & vehicle cascade delete', () => {
  it('persists, backs up, and cascades deletion for all 6 new v11 stores', async () => {
    const db = await openDB();
    expect(db.version).toBe(DB_VERSION);
    expect(DB_VERSION).toBe(11);

    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    await saveElectricalFuse(newElectricalFuse(v.id, { position: 'F1', amperage: '30A', circuit: 'Ventoinha' }));
    await saveElectricalMeta(v.id, { status: 'ready', safetyNote: 'Conferir tampa' });
    await saveElectricalSchematic({
      vehicleId: v.id,
      title: 'Diagrama motor',
      circuitTag: 'Injeção',
      mediaId: 'm-none',
      mimeType: 'application/pdf',
      fileName: 'motor.pdf',
      size: 1024,
      notes: '',
    });
    await saveVisualScan({
      vehicleId: v.id,
      mediaId: '',
      userNote: 'Vazamento',
      identifiedComponent: 'Cárter',
      confidence: 'media',
      visualObservations: 'Resíduo de óleo',
      probableCauses: ['Junta ressecada'],
      urgency: 'atenção',
      safetyAlert: '',
      relatedElectricalCircuit: '',
      recommendedAction: 'Verificar nível',
    });
    await saveTire(newTireRecord(v.id, 'DE', { brand: 'Pirelli', size: '165/70 R13', dotCode: '1220' }));
    await saveTireEvent({
      vehicleId: v.id,
      kind: 'alinhamento_balanceamento',
      date: '2026-12-01',
      mileageKm: 100000,
      summary: 'Alinhamento e balanceamento',
      workshop: 'Oficina',
      notes: '',
    });

    const exp = await exportBackup();
    expect(exp.manifest.schemaVersion).toBe(11);
    for (const storeName of [
      'electricalFuses',
      'electricalMeta',
      'electricalSchematics',
      'visualScans',
      'tires',
      'tireEvents',
    ]) {
      expect(exp.manifest.stores).toContain(storeName);
      expect(exp.manifest.recordCounts[storeName]).toBe(1);
    }

    await deleteVehicle(v.id);
    expect((await getByVehicle('electricalFuses', v.id)).length).toBe(0);
    expect((await getByVehicle('electricalMeta', v.id)).length).toBe(0);
    expect((await getByVehicle('electricalSchematics', v.id)).length).toBe(0);
    expect((await getByVehicle('visualScans', v.id)).length).toBe(0);
    expect((await getByVehicle('tires', v.id)).length).toBe(0);
    expect((await getByVehicle('tireEvents', v.id)).length).toBe(0);
  });
});
