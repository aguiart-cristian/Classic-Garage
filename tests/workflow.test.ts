import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from '../api/_utils/auth';
import analyzeHandler, { resetAnalyzeRateLimit } from '../api/analyze-vehicle';
import planHandler, { resetActionPlanRateLimit } from '../api/generate-action-plan';
import { DB_NAME, DB_VERSION, closeDB, getByVehicle, getOne, openDB } from '../src/db/idb';
import {
  completeActionItem,
  createActionFromReportItem,
  createActionsFromReportItems,
  createVehicle,
  getActionPlanConfig,
  inferExpenseCategoryFromAction,
  newActionItem,
  promoteAllRecommendationsToActions,
  promoteRecommendationToAction,
  saveActionItem,
  saveAnalysisSession,
  saveGeneratedActionPlan,
  saveInspectionItem,
  saveInspectionSnapshot,
} from '../src/db/repo';
import {
  autoScheduleDraftTasks,
  buildActionPlanPrompt,
  buildAnalysisPrompt,
  buildTriageSummary,
  classifyForTriage,
  computeActionPlanTotals,
  computeMonthlyBudgetIndicator,
  createInspectionSnapshotPayload,
  defaultActionPlanMonth,
  filterTriageItemsForAnalysis,
  formatMonthPT,
  groupActionItemsByMonth,
  parseAndValidateAnalysisJson,
  sortActionItems,
} from '../src/lib/workflow';
import { formatDate, toLocalISODate, todayISO } from '../src/lib/utils';
import type {
  Expense,
  MaintenanceRecord,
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

const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env;
const TEST_SESSION_SECRET = 'c'.repeat(64);
let prevSessionSecret: string | undefined;

function authCookieHeader(): string {
  const { token } = createSessionToken(TEST_SESSION_SECRET);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

beforeEach(async () => {
  prevSessionSecret = nodeEnv?.SESSION_SECRET;
  if (nodeEnv) nodeEnv.SESSION_SECRET = TEST_SESSION_SECRET;
  resetAnalyzeRateLimit();
  resetActionPlanRateLimit();
  await closeDB();
  await deleteDatabase();
});

afterEach(() => {
  if (nodeEnv) {
    if (prevSessionSecret === undefined) delete nodeEnv.SESSION_SECRET;
    else nodeEnv.SESSION_SECRET = prevSessionSecret;
  }
});

describe('Closed-loop workflow: Report -> Analysis Center -> Action Plan -> Maintenance History', () => {
  it('opens IndexedDB at v9 with all 5 additive workflow stores and unified vehicleEquipment store', async () => {
    const db = await openDB();
    expect(db.version).toBe(DB_VERSION);
    expect(DB_VERSION).toBe(10);
    expect(db.objectStoreNames.contains('vehicleEquipment')).toBe(true);
    expect(db.objectStoreNames.contains('inspectionSnapshots')).toBe(true);
    expect(db.objectStoreNames.contains('analysisSessions')).toBe(true);
    expect(db.objectStoreNames.contains('actionPlanConfigs')).toBe(true);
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

    // Verify seamless closing loop also created MaintenanceRecord and categorized paid Expense
    const maintRecords = await getByVehicle<MaintenanceRecord>('maintenance', v.id);
    expect(maintRecords.length).toBe(1);
    expect(maintRecords[0].description).toBe(p1.action.title);
    expect(maintRecords[0].totalCost).toBe(44500);
    expect(maintRecords[0].provider).toBe('Oficina Central');

    const expenses = await getByVehicle<Expense>('expenses', v.id);
    expect(expenses.length).toBe(1);
    expect(expenses[0].amount).toBe(44500);
    expect(expenses[0].paymentStatus).toBe('pago');
    expect(expenses[0].maintenanceId).toBe(maintRecords[0].id);
    expect(expenses[0].category).toBe(inferExpenseCategoryFromAction(p1.action));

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
          headers: { 'x-real-ip': '2.2.2.2', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        res,
      );
      expect(statusCode).toBe(503);
      expect(payload.ok).toBe(false);
      expect(payload.code).toBeUndefined();
      expect(String(payload.reason)).not.toContain('GEMINI_API_KEY');
      expect(String(payload.reason)).not.toContain('Vercel');
    } finally {
      if (prevKey !== undefined && env) env.GEMINI_API_KEY = prevKey;
    }
  });

  it('schedules tasks respecting optional monthlyBudgetLimit/tasksPerMonth, parses scheduledMonth/targetDate, persists ActionPlanConfig, and handles /api/generate-action-plan fallback', async () => {
    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', version: 'LS', year: 2013, mileage: 108000 });
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const brakeItem = items[0];
    await saveInspectionItem({ ...brakeItem, status: 'substituir', priority: 'critica', notes: 'Trocar urgente' });
    const triage = buildTriageSummary(cats, await getByVehicle<InspectionItem>('inspectionItems', v.id));

    // 1. Auto-scheduler pins safety first and splits across months when monthly budget cap is exceeded
    const scheduled = autoScheduleDraftTasks(
      [
        {
          id: 't1',
          title: 'Polimento estético',
          category: 'Estética',
          priority: 'upgrade',
          linkedInspectionItemIds: [],
          partsCost: 25000,
          laborCost: 15000,
          source: 'manual',
        },
        {
          id: 't2',
          title: 'Troca de pastilhas e discos',
          category: 'Freios',
          priority: 'safety',
          linkedInspectionItemIds: [brakeItem.id],
          partsCost: 28000,
          laborCost: 15000,
          source: 'manual',
        },
      ],
      { monthlyBudgetLimit: 50000, tasksPerMonth: 2, startMonth: '2027-01' },
    );

    expect(scheduled[0].priority).toBe('safety');
    expect(scheduled[0].scheduledMonth).toBe('2027-01');
    // 430 + 400 = 830 > 500 -> upgrade moves to next month
    expect(scheduled[1].scheduledMonth).toBe('2027-02');
    expect(formatMonthPT('2027-01')).toBe('Jan/2027');

    // 2. AI Autopilot prompt & JSON parsing with scheduledMonth + targetDate
    const prompt = buildActionPlanPrompt({
      vehicle: v,
      flaggedItems: [...triage.critical, ...triage.attention],
      existingRecommendations: [],
      existingOpenActions: [],
      constraints: { monthlyBudgetLimit: 50000, tasksPerMonth: 2, targetEndDate: '2027-06-30', startMonth: '2027-01' },
    });
    expect(prompt).toContain('scheduledMonth');
    expect(prompt).toContain('500,00');

    const parsedAiPlan = parseAndValidateAnalysisJson(
      `\`\`\`json
      {
        "summary": "Cronograma em 2 meses respeitando R$ 500/mês.",
        "recommendations": [
          {
            "title": "Troca de pastilhas e discos",
            "category": "Freios",
            "priority": "safety",
            "linkedInspectionItemIds": ["${brakeItem.id}"],
            "diagnosis": "Item crítico de segurança.",
            "estimatedPartsCost": 280,
            "estimatedLaborCost": 150,
            "scheduledMonth": "2027-01",
            "targetDate": "2027-01-20"
          },
          {
            "title": "Revisão de filtros",
            "category": "Motor",
            "priority": "preventive",
            "linkedInspectionItemIds": [],
            "diagnosis": "Preventiva programada.",
            "estimatedPartsCost": 180,
            "estimatedLaborCost": 100,
            "scheduledMonth": "2027-02"
          }
        ]
      }
      \`\`\``,
      new Set(items.map((i) => i.id)),
    );
    expect(parsedAiPlan.ok).toBe(true);
    if (!parsedAiPlan.ok) return;
    expect(parsedAiPlan.recommendations[0].scheduledMonth).toBe('2027-01');
    expect(parsedAiPlan.recommendations[0].targetDate).toBe('2027-01-20');

    // 3. Persist ActionPlanConfig + AI items atomically & compute monthly grouping + budget indicator
    const savedPlan = await saveGeneratedActionPlan(
      v.id,
      { mode: 'ai_autopilot', monthlyBudgetLimit: 50000, tasksPerMonth: 2, targetEndDate: '2027-06-30' },
      parsedAiPlan.recommendations.map((r) => ({
        title: r.title,
        category: r.category,
        priority: r.priority,
        source: 'ai_plan',
        linkedInspectionItemIds: r.linkedInspectionItemIds,
        scheduledMonth: r.scheduledMonth,
        targetDate: r.targetDate,
        partsCost: r.estimatedPartsCost,
        laborCost: r.estimatedLaborCost,
        notes: r.diagnosis,
      })),
    );
    expect(savedPlan.created.length).toBe(2);
    expect(savedPlan.created[0].source).toBe('ai_plan');

    const storedCfg = await getActionPlanConfig(v.id);
    expect(storedCfg?.mode).toBe('ai_autopilot');
    expect(storedCfg?.monthlyBudgetLimit).toBe(50000);

    const allActions = await getByVehicle<ActionItem>('actionItems', v.id);
    const groups = groupActionItemsByMonth(allActions);
    expect(groups.map((g) => g.monthKey)).toEqual(['2027-01', '2027-02']);

    const indicator = computeMonthlyBudgetIndicator(allActions, storedCfg, '2027-01');
    expect(indicator?.plannedCents).toBe(43000);
    expect(indicator?.exceeded).toBe(false);
    expect(indicator?.remainingCents).toBe(7000);

    // 4. /api/generate-action-plan graceful fallback when GEMINI_API_KEY is absent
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
      await planHandler(
        {
          method: 'POST',
          body: JSON.stringify({ prompt: 'Monte o cronograma de manutenção do Chevrolet Classic LS 2013.' }),
          headers: { 'x-real-ip': '3.3.3.3', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        res,
      );
      expect(statusCode).toBe(503);
      expect(payload.ok).toBe(false);
      expect(payload.code).toBeUndefined();
      expect(String(payload.reason)).not.toContain('GEMINI_API_KEY');
      expect(String(payload.reason)).not.toContain('Vercel');
    } finally {
      if (prevKey !== undefined && env) env.GEMINI_API_KEY = prevKey;
    }
  });

  it('locks inspection dates strictly to America/Sao_Paulo (BRT) across the 21:00+ UTC boundary', () => {
    // 2026-12-31T00:30:00Z = 2026-12-30 21:30 BRT (must NOT shift to Dec 31!)
    const nineThirtyPMBRT = new Date('2026-12-31T00:30:00.000Z');
    expect(toLocalISODate(nineThirtyPMBRT)).toBe('2026-12-30');
    expect(todayISO(nineThirtyPMBRT)).toBe('2026-12-30');
    expect(formatDate(nineThirtyPMBRT.toISOString())).toBe('30/12/2026');

    // 2026-12-31T02:59:59Z = 2026-12-30 23:59:59 BRT
    const justBeforeMidnightBRT = new Date('2026-12-31T02:59:59.000Z');
    expect(toLocalISODate(justBeforeMidnightBRT)).toBe('2026-12-30');
    expect(formatDate(justBeforeMidnightBRT.toISOString())).toBe('30/12/2026');

    // 2026-12-31T03:00:00Z = 2026-12-31 00:00:00 BRT
    const exactMidnightBRT = new Date('2026-12-31T03:00:00.000Z');
    expect(toLocalISODate(exactMidnightBRT)).toBe('2026-12-31');
    expect(formatDate(exactMidnightBRT.toISOString())).toBe('31/12/2026');

    // Calendar-only YYYY-MM-DD strings never shift
    expect(toLocalISODate('2026-12-30')).toBe('2026-12-30');
    expect(formatDate('2026-12-30')).toBe('30/12/2026');
  });

  it('batch-promotes critical report items without duplicates and sanitizes linked defects on close', async () => {
    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', version: 'LS', year: 2013 });
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const bodyCat = cats.find((c) => c.key === 'carroceria')!;
    const doorAlign = items.find((i) => i.categoryId === bodyCat.id && i.name === 'Alinhamento das portas')!;
    const hood = items.find((i) => i.categoryId === bodyCat.id && i.name === 'Capô')!;

    await saveInspectionItem({
      ...doorAlign,
      status: 'reparo',
      priority: 'critica',
      diagnostics: ['porta caída com folga no batente', 'desalinhamento em relação ao para-lama'],
    });
    await saveInspectionItem({
      ...hood,
      status: 'reparo',
      priority: 'critica',
      diagnostics: ['desalinhado nas laterais'],
    });

    const refreshed = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const triage = buildTriageSummary(cats, refreshed);
    expect(triage.critical.length).toBeGreaterThanOrEqual(2);

    // First batch creates 2 actions
    const batch1 = await createActionsFromReportItems(v.id, triage.critical);
    expect(batch1.created.length).toBe(triage.critical.length);
    expect(batch1.skippedCount).toBe(0);

    // Repeating batch skips all already promoted items
    const batch2 = await createActionsFromReportItems(v.id, triage.critical);
    expect(batch2.created.length).toBe(0);
    expect(batch2.skippedCount).toBe(triage.critical.length);

    // Completing doorAlign task purges defect flags via sanitizeDiagnostics and logs finance/maintenance
    const doorAction = batch1.created.find((a) => a.linkedInspectionItemIds.includes(doorAlign.id))!;
    const closed = await completeActionItem(doorAction.id, {
      completedMileageKm: 120000,
      finalPaidCents: 35000,
      expenseCategory: 'reparos',
      workshopName: 'Funilaria Silva',
    });
    expect(closed.expenseRecord?.category).toBe('reparos');
    expect(closed.expenseRecord?.amount).toBe(35000);
    expect(closed.maintenanceRecord.totalCost).toBe(35000);

    const updatedDoor = await getOne<InspectionItem>('inspectionItems', doorAlign.id);
    expect(updatedDoor?.status).toBe('concluido');
    expect(updatedDoor?.diagnostics).toEqual(['vãos uniformes']);
  });

  it('pre-selects the next calendar month when 5 or fewer days remain in BRT', () => {
    expect(defaultActionPlanMonth('2026-12-10')).toBe('2026-12');
    expect(defaultActionPlanMonth('2026-12-25')).toBe('2026-12'); // 6 days left
    expect(defaultActionPlanMonth('2026-12-26')).toBe('2027-01'); // 5 days left -> next year/month!
    expect(defaultActionPlanMonth('2026-12-30')).toBe('2027-01'); // 1 day left
    expect(defaultActionPlanMonth('2026-04-25')).toBe('2026-05'); // April has 30 days -> 5 days left
  });
});
