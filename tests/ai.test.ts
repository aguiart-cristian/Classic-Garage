import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne, putOne } from '../src/db/idb';
import { createVehicle, getSettings, saveSettings } from '../src/db/repo';
import {
  DEFAULT_AI_CONTEXT_SCOPE,
  buildAIContext,
} from '../src/lib/ai-context';
import {
  applyApprovedSuggestion,
  findDuplicateForSuggestion,
  parseAISuggestions,
} from '../src/lib/ai-suggestions';
import {
  AIProviderError,
  redactApiKey,
  sendAIProxyRequest,
} from '../src/services/ai';
import { __resetAiAuthStateForTests } from '../src/services/auth';
import { exportBackup } from '../src/services/backup';
import type {
  AppSettings,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  ProjectItem,
  Purchase,
  Reminder,
} from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  __resetAiAuthStateForTests();
  await closeDB();
  await deleteDatabase();
});

describe('API key scrubbing (no personal keys persisted)', () => {
  it('never persists API keys or rememberKey=true in IndexedDB or backups', async () => {
    await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    await saveSettings({
      ai: {
        provider: 'gemini',
        apiKey: 'AIzaSyTESTE1234567890SEGREDOPRIVADO',
        rememberKey: true,
        model: 'gemini-2.5-flash',
        baseUrl: '',
        maxImages: 4,
        framesPerVideo: 4,
        imageMaxSide: 1280,
        temperature: 0.3,
        acceptedTerms: true,
      },
    });

    const raw = await getOne<AppSettings>('settings', 'app');
    expect(raw?.ai.apiKey).toBe('');
    expect(raw?.ai.rememberKey).toBe(false);

    const exp = await exportBackup();
    const zipText = new TextDecoder('latin1').decode(new Uint8Array(await exp.blob.arrayBuffer()));
    expect(zipText).not.toContain('AIzaSyTESTE1234567890SEGREDOPRIVADO');

    const loaded = await getSettings();
    expect(loaded.ai.apiKey).toBe('');
    expect(loaded.ai.rememberKey).toBe(false);
  });

  it('scrubs legacy plaintext API keys found in IndexedDB and strips them on backup export', async () => {
    await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const base = await getSettings();
    await putOne('settings', {
      ...base,
      ai: { ...base.ai, apiKey: 'sk-legado-exposto-123456', rememberKey: true },
    });

    const exp = await exportBackup();
    expect(exp.manifest.strippedSecrets).toContain('ai.apiKey');
    const zipText = new TextDecoder('latin1').decode(new Uint8Array(await exp.blob.arrayBuffer()));
    expect(zipText).not.toContain('sk-legado-exposto-123456');

    const loaded = await getSettings();
    expect(loaded.ai.apiKey).toBe('');
    expect(loaded.ai.rememberKey).toBe(false);
    const cleanedRaw = await getOne<AppSettings>('settings', 'app');
    expect(cleanedRaw?.ai.apiKey).toBe('');
    expect(cleanedRaw?.ai.rememberKey).toBe(false);
  });
});

describe('Centralized server proxy client', () => {
  it('calls /api/ai-assistant with credentials same-origin, zero personal key, no systemPrompt, and forwards images/audio', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          text: 'Observação visual: desgaste superficial.',
          model: 'gemini-2.5-flash',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await sendAIProxyRequest(
      {
        contextText: 'Chevrolet Classic LS 2013',
        history: [{ role: 'user', content: 'Histórico anterior' }],
        prompt: 'Analise esta foto e áudio',
        images: [{ id: '1', label: 'pneu.jpg', mimeType: 'image/jpeg', base64: 'AAAA' }],
        audio: { id: 'a1', label: 'ruido.m4a', mimeType: 'audio/mp4', base64: 'BBBB' },
        mode: 'diagnostics',
      },
      { online: true, fetchImpl: mockFetch as unknown as typeof fetch },
    );

    expect(res.text).toContain('Observação visual');
    expect(res.provider).toBe('server');

    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ai-assistant');
    expect(init.credentials).toBe('same-origin');

    const parsedBody = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
    expect(parsedBody).not.toHaveProperty('systemPrompt');
    expect(parsedBody).not.toHaveProperty('apiKey');
    expect(parsedBody.mode).toBe('diagnostics');
    expect(parsedBody.images).toEqual([{ mimeType: 'image/jpeg', base64: 'AAAA' }]);
    expect(parsedBody.audio).toEqual({ mimeType: 'audio/mp4', base64: 'BBBB' });
  });

  it('handles offline state, server errors, and redacts any leaked key patterns', async () => {
    await expect(
      sendAIProxyRequest(
        { contextText: '', history: [], prompt: 'oi' },
        { online: false },
      ),
    ).rejects.toMatchObject({ code: 'offline' });

    const serverLeak = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: false, reason: 'Erro com AIzaSyVAZADA123456789' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    try {
      await sendAIProxyRequest(
        { contextText: '', history: [], prompt: 'oi' },
        { online: true, fetchImpl: serverLeak as unknown as typeof fetch },
      );
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AIProviderError);
      expect((e as Error).message).not.toContain('AIzaSyVAZADA123456789');
      expect((e as Error).message).toContain('[CHAVE OMITIDA]');
    }

    expect(redactApiKey('erro com sk-abc1234567890', 'sk-abc1234567890')).not.toContain(
      'sk-abc1234567890',
    );
  });
});

describe('Controlled vehicle context builder', () => {
  it('excludes sensitive IDs by default and explicitly lists missing local data', async () => {
    const v = await createVehicle({
      make: 'Chevrolet',
      model: 'Classic',
      year: 2013,
      plate: 'ABC1D23',
      vin: '9BG12345678901234',
      renavam: '99887766554',
      version: '',
      engine: '',
      mileage: null,
    });
    const settings = await getSettings();

    const ctx = buildAIContext(
      {
        vehicle: v,
        settings,
        categories: [],
        inspectionItems: [],
        projectItems: [],
        maintenance: [],
        reminders: [],
        expenses: [],
        financeAccounts: [],
        products: [],
        today: '2026-12-21',
      },
      DEFAULT_AI_CONTEXT_SCOPE,
    );

    expect(ctx.includesSensitiveIds).toBe(false);
    expect(ctx.text).not.toContain('ABC1D23');
    expect(ctx.text).not.toContain('9BG12345678901234');
    expect(ctx.text).not.toContain('99887766554');
    expect(ctx.missingInfo.some((m) => m.includes('Versão'))).toBe(true);
    expect(ctx.missingInfo.some((m) => m.includes('Motorização'))).toBe(true);
    expect(ctx.missingInfo.some((m) => m.includes('Quilometragem'))).toBe(true);
    expect(ctx.missingInfo.some((m) => m.includes('manutenção'))).toBe(true);

    const withSensitive = buildAIContext(
      {
        vehicle: v,
        settings,
        categories: [],
        inspectionItems: [],
        projectItems: [],
        maintenance: [],
        reminders: [],
        expenses: [],
        financeAccounts: [],
        products: [],
        today: '2026-12-21',
      },
      { ...DEFAULT_AI_CONTEXT_SCOPE, includeSensitiveVehicleIds: true },
    );
    expect(withSensitive.includesSensitiveIds).toBe(true);
    expect(withSensitive.text).toContain('ABC1D23');
  });
});

describe('Suggestions parsing, approval workflow & duplicate prevention', () => {
  it('parses suggestions safely, ignores malformed blocks, and requires explicit approval', async () => {
    const raw = `Recomendo conferir os pneus.
\`\`\`classic-garage-suggestions
[
  { "kind": "lembrete", "title": "Calibrar pneus", "description": "Conferir pressão", "priority": "media" },
  { "kind": "produto", "title": "Calibrador digital", "description": "Opcional", "priority": "baixa" },
  { "kind": "manutencao", "title": "Revisão de freios", "description": "Avaliar pastilhas", "priority": "alta" },
  { "kind": "lembrete", "title": "Calibrar pneus", "description": "Duplicada", "priority": "media" }
]
\`\`\`
\`\`\`classic-garage-suggestions
{ quebrado
\`\`\``;

    const { cleanText, suggestions } = parseAISuggestions(raw);
    expect(cleanText).toBe('Recomendo conferir os pneus.');
    expect(suggestions.length).toBe(3);
    expect(suggestions.every((s) => s.decision === 'pendente')).toBe(true);

    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const cats = await getAll<InspectionCategory>('inspectionCategories');
    const items = await getAll<InspectionItem>('inspectionItems');

    await applyApprovedSuggestion(suggestions[1], v.id, {
      categories: cats,
      inspectionItems: items,
      reminders: [],
      projectItems: [],
      maintenance: [],
      products: [],
    });
    const savedProds = await getAll<Purchase>('purchases');
    expect(savedProds.length).toBe(1);
    expect(savedProds[0].compatibility).toBe('verificar');

    expect(
      findDuplicateForSuggestion(suggestions[1], {
        reminders: [],
        projectItems: [],
        maintenance: [],
        products: savedProds,
        inspectionItems: items,
      }),
    ).toContain('Já existe');

    await applyApprovedSuggestion(suggestions[2], v.id, {
      categories: cats,
      inspectionItems: items,
      reminders: [],
      projectItems: [],
      maintenance: [],
      products: savedProds,
    });
    const savedMaint = await getAll<MaintenanceRecord>('maintenance');
    expect(savedMaint.length).toBe(1);
    expect(savedMaint[0].status).toBe('planejada');

    await applyApprovedSuggestion(suggestions[0], v.id, {
      categories: cats,
      inspectionItems: items,
      reminders: [],
      projectItems: [] as ProjectItem[],
      maintenance: savedMaint,
      products: savedProds,
    });
    const savedReminders = await getAll<Reminder>('reminders');
    expect(savedReminders.length).toBe(1);
    await expect(
      applyApprovedSuggestion(suggestions[0], v.id, {
        categories: cats,
        inspectionItems: items,
        reminders: savedReminders,
        projectItems: [],
        maintenance: savedMaint,
        products: savedProds,
      }),
    ).rejects.toThrow(/Já existe/);
  });
});
