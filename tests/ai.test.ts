import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne, putOne } from '../src/db/idb';
import {
  clearSessionApiKey,
  createVehicle,
  getSessionApiKey,
  getSettings,
  saveSettings,
} from '../src/db/repo';
import {
  DEFAULT_AI_CONTEXT_SCOPE,
  buildAIContext,
} from '../src/lib/ai-context';
import {
  applyApprovedSuggestion,
  findDuplicateForSuggestion,
  parseAISuggestions,
} from '../src/lib/ai-suggestions';
import { exportBackup } from '../src/services/backup';
import {
  AIProviderError,
  getAIProvider,
  listAIProviders,
  redactApiKey,
  registerAIProvider,
  sendAIRequest,
} from '../src/services/ai';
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
  clearSessionApiKey();
  await closeDB();
  await deleteDatabase();
});

describe('API key security (memory-only)', () => {
  it('never persists API keys or rememberKey=true in IndexedDB or backups', async () => {
    await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    await saveSettings({
      ai: {
        provider: 'gemini',
        apiKey: 'AIzaSyTESTE1234567890SEGREDOPRIVADO',
        rememberKey: true, // deve ser forçado para false!
        model: 'gemini-3.8-flash',
        baseUrl: '',
        maxImages: 4,
        framesPerVideo: 4,
        imageMaxSide: 1280,
        temperature: 0.3,
        acceptedTerms: true,
      },
    });

    // Em memória, disponível durante a sessão
    expect(getSessionApiKey()).toBe('AIzaSyTESTE1234567890SEGREDOPRIVADO');

    // No IndexedDB, SEMPRE vazio e rememberKey=false
    const raw = await getOne<AppSettings>('settings', 'app');
    expect(raw?.ai.apiKey).toBe('');
    expect(raw?.ai.rememberKey).toBe(false);

    // Backup nunca contém a chave
    const exp = await exportBackup();
    const zipText = new TextDecoder('latin1').decode(new Uint8Array(await exp.blob.arrayBuffer()));
    expect(zipText).not.toContain('AIzaSyTESTE1234567890SEGREDOPRIVADO');

    // Ao limpar a sessão, some da memória
    clearSessionApiKey();
    expect(getSessionApiKey()).toBe('');
    const after = await getSettings();
    expect(after.ai.apiKey).toBe('');
  });

  it('scrubs legacy plaintext API keys found in IndexedDB and strips them on backup export', async () => {
    await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const base = await getSettings();
    await putOne('settings', {
      ...base,
      ai: { ...base.ai, apiKey: 'sk-legado-exposto-123456', rememberKey: true },
    });

    // Backup remove segredo legado mesmo se presente no store
    const exp = await exportBackup();
    expect(exp.manifest.strippedSecrets).toContain('ai.apiKey');
    const zipText = new TextDecoder('latin1').decode(new Uint8Array(await exp.blob.arrayBuffer()));
    expect(zipText).not.toContain('sk-legado-exposto-123456');

    // getSettings() remove chave legada do IndexedDB imediatamente
    const loaded = await getSettings();
    expect(loaded.ai.apiKey).toBe('');
    expect(loaded.ai.rememberKey).toBe(false);
    const cleanedRaw = await getOne<AppSettings>('settings', 'app');
    expect(cleanedRaw?.ai.apiKey).toBe('');
    expect(cleanedRaw?.ai.rememberKey).toBe(false);
  });
});

describe('Provider abstraction & error handling', () => {
  it('lists Gemini and OpenAI and supports registering extensible adapters', () => {
    const ids = listAIProviders().map((p) => p.id);
    expect(ids).toContain('gemini');
    expect(ids).toContain('openai');
    expect(getAIProvider('nenhum')).toBeNull();

    registerAIProvider({
      info: {
        id: 'compativel',
        name: 'Custom Test',
        defaultModel: 'm1',
        capabilities: { text: true, images: false, video: false, listModels: false },
        browserNote: '',
        privacyNote: '',
        keyPlaceholder: '',
      },
      generate: async () => ({ text: 'ok', provider: 'compativel', model: 'm1' }),
    });
    expect(getAIProvider('compativel')?.info.name).toBe('Custom Test');
  });

  it('sends Gemini key in x-goog-api-key header (never in URL) with images', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Observação visual: desgaste superficial.' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await sendAIRequest(
      'gemini',
      {
        apiKey: 'AIzaSyMOCKKEY1234567',
        model: 'gemini-3.8-flash',
        systemPrompt: 'sys',
        contextText: 'ctx',
        history: [],
        prompt: 'Analise esta foto',
        images: [{ id: '1', label: 'pneu.jpg', mimeType: 'image/jpeg', base64: 'AAAA' }],
      },
      { online: true, fetchImpl: mockFetch as unknown as typeof fetch },
    );

    expect(res.text).toContain('Observação visual');
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('AIzaSyMOCKKEY1234567');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaSyMOCKKEY1234567');
    expect(String(init.body)).toContain('inlineData');
  });

  it('sends OpenAI request with Bearer header and image_url payload', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Resposta OpenAI simulada.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await sendAIRequest(
      'openai',
      {
        apiKey: 'sk-mock-openai-999999',
        model: 'gpt-6.2-sol',
        systemPrompt: 'sys',
        contextText: 'ctx',
        history: [],
        prompt: 'Teste imagem',
        images: [{ id: '1', label: 'porta.jpg', mimeType: 'image/jpeg', base64: 'BBBB' }],
      },
      { online: true, fetchImpl: mockFetch as unknown as typeof fetch },
    );

    expect(res.text).toBe('Resposta OpenAI simulada.');
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-mock-openai-999999');
    expect(String(init.body)).toContain('image_url');
  });

  it('handles offline, missing key, HTTP errors, network failures, and redacts leaked keys', async () => {
    await expect(
      sendAIRequest('gemini', { apiKey: 'AIzaSy123456', model: 'm', systemPrompt: '', contextText: '', history: [], prompt: 'oi' }, { online: false }),
    ).rejects.toMatchObject({ code: 'offline' });

    await expect(
      sendAIRequest('gemini', { apiKey: '', model: 'm', systemPrompt: '', contextText: '', history: [], prompt: 'oi' }, { online: true }),
    ).rejects.toMatchObject({ code: 'missing-key' });

    const unauthorizedFetch = vi.fn(async () => new Response('{}', { status: 401 }));
    await expect(
      sendAIRequest('gemini', { apiKey: 'AIzaSyINVALID9999', model: 'm', systemPrompt: '', contextText: '', history: [], prompt: 'oi' }, { online: true, fetchImpl: unauthorizedFetch as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'invalid-key' });

    const rateLimitFetch = vi.fn(async () => new Response('{}', { status: 429 }));
    await expect(
      sendAIRequest('openai', { apiKey: 'sk-rate-123456', model: 'm', systemPrompt: '', contextText: '', history: [], prompt: 'oi' }, { online: true, fetchImpl: rateLimitFetch as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'rate-limit' });

    const badWithLeak = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Key inválida: AIzaSyVAZADA123456789' } }), { status: 400 }),
    );
    try {
      await sendAIRequest('gemini', { apiKey: 'AIzaSyVAZADA123456789', model: 'm', systemPrompt: '', contextText: '', history: [], prompt: 'oi' }, { online: true, fetchImpl: badWithLeak as unknown as typeof fetch });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AIProviderError);
      expect((e as Error).message).not.toContain('AIzaSyVAZADA123456789');
      expect((e as Error).message).toContain('[CHAVE OMITIDA]');
    }

    const netFail = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      sendAIRequest('openai', { apiKey: 'sk-net-123456', model: 'm', systemPrompt: '', contextText: '', history: [], prompt: 'oi' }, { online: true, fetchImpl: netFail as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'network-or-cors' });

    expect(redactApiKey('erro com sk-abc1234567890', 'sk-abc1234567890')).not.toContain('sk-abc1234567890');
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
        installmentPurchases: [],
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
        installmentPurchases: [],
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
    expect(suggestions.length).toBe(3); // deduplicou e descartou bloco inválido
    expect(suggestions.every((s) => s.decision === 'pendente')).toBe(true);

    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const cats = await getAll<InspectionCategory>('inspectionCategories');
    const items = await getAll<InspectionItem>('inspectionItems');

    // Aprova produto -> deve criar com compatibilidade "verificar" (nunca "confirmado")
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

    // Tentar aplicar de novo deve bloquear duplicata
    expect(
      findDuplicateForSuggestion(suggestions[1], {
        reminders: [],
        projectItems: [],
        maintenance: [],
        products: savedProds,
        inspectionItems: items,
      }),
    ).toContain('Já existe');

    // Aprova manutenção -> deve criar como "planejada" (nunca concluída)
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

    // Aprova lembrete -> deve criar e impedir duplicata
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
