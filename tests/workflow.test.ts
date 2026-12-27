import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import analyzeHandler, { resetAnalyzeRateLimit } from '../api/analyze-vehicle';
import { DB_NAME, DB_VERSION, closeDB, getByVehicle, getOne, openDB, putOne } from '../src/db/idb';
import {
  completeActionItem,
  createActionFromReportItem,
  createVehicle,
  newActionItem,
  promoteAllRecommendationsToActions,
  promoteRecommendationToAction,
  saveActionItem,
  saveAnalysisSession,
  saveInspectionItem,
  saveInspectionSnapshot,
} from '../src/db/repo';
import {
  buildAnalysisPrompt,
  buildTriageSummary,
  classifyForTriage,
  computeActionPlanTotals,
  createInspectionSnapshotPayload,
  filterTriageItemsForAnalysis,
  parseAndValidateAnalysisJson,
  sortActionItems,
} from '../src/lib/workflow';
import type {
  ActionItem,
  AnalysisSession,
  InspectionCategory,
  InspectionItem,
  InspectionSnapshot,
  MaintenanceLogEntry,
  Vehicle,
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
  resetAnalyzeRateLimit();
  await closeDB();
  await deleteDatabase();
});

describe('Closed-loop workflow: Report -> Analysis Center -> Action Plan -> Maintenance History', () => {
  it('opens IndexedDB at v7 with all 4 additive workflow stores without breaking existing stores', async () => {
    const db = await openDB();
    expect(db.version).toBe(DB_VERSION);
    expect(DB_VERSION).toBe(7);
    expect(db.objectStoreNames.contains('inspectionSnapshots')).toBe(true);
    expect(db.objectStoreNames.contains('analysisSessions')).toBe(true);
    expect(db.objectStoreNames.contains('actionItems')).toBe(true);
    expect(db.objectStoreNames.contains('maintenanceLogs')).toBe(true);
  });

  it('maps legacy string statuses and multi-defect diagnostics into Critical, Attention, and Approved cleanly', async () => {
    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', version: 'LS', year: 2013, mileage: 110000 });
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);

    const brakeCat = cats.find((c) => c.key === 'freios')!;
    const brakePad = items.find((i) => i.categoryId === brakeCat.id)!;
    const bodyCat = cats.find((c) => c.key === 'carroceria')!;
    const bodyItem = items.find((i) => i.categoryId === bodyCat.id)!;
    const okItem = items.find((i) => i.id !== brakePad.id && i.id !== bodyItem.id)!;

    // Multi-defect critical safety item
    const updatedBrake = await saveInspectionItem({
      ...brakePad,
      status: 'substituir',
      priority: 'critica',
      diagnostics: ['pastilha no fim', 'disco riscado'],
      notes: 'Chiado ao frear',
    });

    // Moderate attention item (legacy status without diagnostics array)
    const updatedBody = await saveInspectionItem({
      ...bodyItem,
      status: 'limpeza',
      diagnostics: [],
      notes: 'Polimento leve',
    });

    // Approved item
    await saveInspectionItem({ ...okItem, status: 'bom', diagnostics: [] });

    expect(classifyForTriage(updatedBrake, brakeCat.key)).toBe('critical');
    expect(classifyForTriage(updatedBody, bodyCat.key)).toBe('attention');

    const latestItems = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const triage = buildTriageSummary(cats, latestItems);
    expect(triage.critical.map((x) => x.item.id)).toContain(brakePad.id);
    expect(triage.attention.map((x) => x.item.id)).toContain(bodyItem.id);
    expect(triage.approved.map((x) => x.item.id)).toContain(okItem.id);

    // Snapshot & plain-text dossier CG-YYYYMMDD-XXXX
    const snap = createInspectionSnapshotPayload(v, triage);
    expect(snap.dossierCode).toMatch(/^CG-\d{8}-[A-Z0-9]{4}$/);
    expect(snap.rawDossierText).toContain(brakePad.name);
    expect(snap.rawDossierText).toContain(brakePad.id);
    await saveInspectionSnapshot(snap);
    expect((await getOne<InspectionSnapshot>('inspectionSnapshots', snap.id))?.dossierCode).toBe(snap.dossierCode);
  });

  it('generates pt-BR prompt with item IDs and parses markdown/prose JSON while returning pt-BR errors on invalid input', async () => {
    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', version: 'LS', year: 2013, mileage: 95000 });
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const target = items[0];
    await saveInspectionItem({ ...target, status: 'substituir', priority: 'critica', notes: 'Desgaste severo' });

    const triage = buildTriageSummary(cats, await getByVehicle<InspectionItem>('inspectionItems', v.id));
    const filtered = filterTriageItemsForAnalysis(triage, 'complete', 'critical_and_attention');

    const prompt = buildAnalysisPrompt({
      vehicle: v,
      scope: 'complete',
      severityFilter: 'critical_and_attention',
      flaggedItems: filtered,
      budgetLimit: 120000,
      includeObdData: true,
      obdNotes: 'P0300 falha de ignição',
    });

    expect(prompt).toContain(`[ID: ${target.id}]`);
    expect(prompt).toContain('português do Brasil');
    expect(prompt).toContain('CTB');
    expect(prompt).toContain('P0300 falha de ignição');
    expect(prompt).toContain('1.200,00');

    // Malformed paste -> pt-BR error
    const bad = parseAndValidateAnalysisJson('Aqui está um texto sem JSON nenhum');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors[0]).toMatch(/Nenhum bloco JSON válido/i);
    }

    // Mixed markdown + prose response -> extracts & converts BRL Reais to integer cents
    const aiMarkdown = `
Claro! Segue a análise técnica em português:

\`\`\`json
{
  "summary": "Priorizar freios dianteiros antes de viajar.",
  "recommendations": [
    {
      "title": "Troca do kit de pastilhas e discos dianteiros",
      "category": "Freios",
      "priority": "safety",
      "linkedInspectionItemIds": ["${target.id}"],
      "diagnosis": "Pastilhas no limite de uso aumentam a distância de frenagem.",
      "legalNote": "Sistema de freios deficiente impede aprovação em vistoria (CTB art. 230).",
      "estimatedPartsCost": 280,
      "estimatedLaborCost": 150.5
    }
  ]
}
\`\`\`

Espero ter ajudado!
`;
    const parsed = parseAndValidateAnalysisJson(aiMarkdown, new Set(items.map((i) => i.id)));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.summary).toContain('freios dianteiros');
      expect(parsed.recommendations.length).toBe(1);
      expect(parsed.recommendations[0].estimatedPartsCost).toBe(28000);
      expect(parsed.recommendations[0].estimatedLaborCost).toBe(15050);
      expect(parsed.recommendations[0].linkedInspectionItemIds).toEqual([target.id]);
    }
  });

  it('prevents duplicates on report shortcuts and recommendation promotions, sorts safety first, computes financial totals, and closes the loop atomically', async () => {
    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', version: 'LS', year: 2013, mileage: 100000 });
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const brakeCat = cats.find((c) => c.key === 'freios')!;
    const brakeItem = items.find((i) => i.categoryId === brakeCat.id)!;
    const lampItem = items.find((i) => i.id !== brakeItem.id)!;

    await saveInspectionItem({ ...brakeItem, status: 'substituir', priority: 'critica', diagnostics: ['pastilha no fim'] });
    await saveInspectionItem({ ...lampItem, status: 'reparo', priority: 'alta' });

    const triage = buildTriageSummary(cats, await getByVehicle<InspectionItem>('inspectionItems', v.id));
    const brakeEntry = triage.critical.find((x) => x.item.id === brakeItem.id)!;

    // 1. Report shortcut prevents duplicate active tasks
    const s1 = await createActionFromReportItem(v.id, brakeEntry);
    const s2 = await createActionFromReportItem(v.id, brakeEntry);
    expect(s1.alreadyExisted).toBe(false);
    expect(s2.alreadyExisted).toBe(true);
    expect(s1.item.source).toBe('report_shortcut');

    // 2. Analysis session promotion stores promotedToActionId and prevents duplicates
    const session: AnalysisSession = {
      id: 'sess-1',
      vehicleId: v.id,
      snapshotId: '',
      createdAt: new Date().toISOString(),
      scope: 'complete',
      severityFilter: 'critical_and_attention',
      includedObdData: false,
      source: 'manual_json',
      summary: 'Resumo de teste',
      generatedPrompt: 'prompt',
      recommendations: [
        {
          id: 'rec-upgrade',
          title: 'Instalar lâmpadas de LED homologadas',
          category: 'Iluminação',
          priority: 'upgrade',
          linkedInspectionItemIds: [lampItem.id],
          diagnosis: 'Melhora visibilidade noturna.',
          estimatedPartsCost: 12000,
          estimatedLaborCost: 5000,
        },
        {
          id: 'rec-safety',
          title: 'Revisão completa de freio dianteiro',
          category: 'Freios',
          priority: 'safety',
          linkedInspectionItemIds: [brakeItem.id],
          diagnosis: 'Risco crítico na frenagem.',
          estimatedPartsCost: 28000,
          estimatedLaborCost: 15000,
        },
      ],
    };
    await saveAnalysisSession(session);

    const p1 = await promoteRecommendationToAction('sess-1', 'rec-safety');
    const p1Again = await promoteRecommendationToAction('sess-1', 'rec-safety');
    expect(p1.alreadyPromoted).toBe(false);
    expect(p1Again.alreadyPromoted).toBe(true);

    const bulk = await promoteAllRecommendationsToActions('sess-1');
    expect(bulk.createdCount).toBe(1);
    expect(bulk.skippedCount).toBe(1);

    // 3. Priority sorting pins safety first & financial totals separate pending/committed/paid
    await saveActionItem({ ...p1.action, status: 'quoting' });
    const manualPreventive = await saveActionItem(
      newActionItem(v.id, { title: 'Troca de filtro de ar', priority: 'preventive', status: 'pending', partsCost: 4500, laborCost: 0 }),
    );
    const allActions = sortActionItems(await getByVehicle<ActionItem>('actionItems', v.id));
    expect(allActions[0].priority).toBe('safety');
    expect(allActions[allActions.length - 1].priority).toBe('upgrade');

    const finBefore = computeActionPlanTotals(allActions);
    expect(finBefore.committed).toBe(43000); // 28000 + 15000 (quoting)
    expect(finBefore.totalPaid).toBe(0);
    expect(finBefore.toSpend).toBeGreaterThanOrEqual(4500 + 17000);

    // 4. Atomic loop closure: mark p1.action as done
    const closed = await completeActionItem(p1.action.id, {
      completedMileageKm: 101250,
      finalPaidCents: 44500,
      workshopName: 'Oficina Central',
      notes: 'Peças originais instaladas.',
    });

    expect(closed.action.status).toBe('done');
    expect(closed.action.completedMileageKm).toBe(101250);
    expect(closed.vehicleMileageUpdated).toBe(true);
    expect(closed.resolvedInspectionIds).toEqual([brakeItem.id]);

    // Verify all 4 atomic effects persisted
    const updatedVehicle = await getOne<Vehicle>('vehicles', v.id);
    expect(updatedVehicle?.mileage).toBe(101250);

    const logs = await getByVehicle<MaintenanceLogEntry>('maintenanceLogs', v.id);
    expect(logs.length).toBe(1);
    expect(logs[0].totalPaid).toBe(44500);
    expect(logs[0].mileageKm).toBe(101250);
    expect(logs[0].workshopName).toBe('Oficina Central');

    const resolvedInsp = await getOne<InspectionItem>('inspectionItems', brakeItem.id);
    expect(resolvedInsp?.status).toBe('concluido');

    // Resolved item immediately disappears from Report's critical/attention lists
    const triageAfter = buildTriageSummary(cats, await getByVehicle<InspectionItem>('inspectionItems', v.id));
    expect(triageAfter.critical.some((x) => x.item.id === brakeItem.id)).toBe(false);
    expect(triageAfter.approved.some((x) => x.item.id === brakeItem.id)).toBe(true);

    // Total paid updated accurately
    const finAfter = computeActionPlanTotals(await getByVehicle<ActionItem>('actionItems', v.id));
    expect(finAfter.totalPaid).toBe(44500);
    expect(manualPreventive.status).toBe('pending');
  });

  it('returns friendly pt-BR error from /api/analyze-vehicle when GEMINI_API_KEY is missing without crashing', async () => {
    const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
    const prevKey = env?.GEMINI_API_KEY;
    if (env) delete env.GEMINI_API_KEY;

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

    try {
      await analyzeHandler(
        {
          method: 'POST',
          body: JSON.stringify({ prompt: 'Contexto técnico completo do Chevrolet Classic LS 2013 com itens sinalizados.' }),
          headers: { 'x-real-ip': '2.2.2.2' },
        },
        res,
      );
      expect(statusCode).toBe(200);
      expect(payload.ok).toBe(false);
      expect(String(payload.reason)).toContain('GEMINI_API_KEY');
    } finally {
      if (prevKey !== undefined && env) env.GEMINI_API_KEY = prevKey;
    }
  });
});
