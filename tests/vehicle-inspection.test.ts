import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { INSPECTION_CATALOG, parseCatalogItem, TOTAL_CATALOG_ITEMS } from '../src/data/inspectionCatalog';
import { getDiagnosticOptionsForItem, TOTAL_DIAGNOSTIC_ITEMS } from '../src/data/inspectionDiagnostics';
import { ISSUE_STATUSES } from '../src/data/options';
import { DB_NAME, closeDB, getAll, getByVehicle, getOne, putOne } from '../src/db/idb';
import {
  appendInspectionMediaHistory,
  createVehicle,
  deleteInspectionItem,
  deleteVehicle,
  getSettings,
  newCategory,
  newInspectionItem,
  saveCategory,
  saveInspectionItem,
  saveVehicle,
} from '../src/db/repo';
import {
  classifyInspectionItem,
  computeCategoryProgress,
  computeInspectionProgress,
  deriveStatusFromDiagnostics,
  diffInspectionHistory,
  filterByUnevaluated,
  filterInspectionItems,
  formatItemDiagnosisSummary,
  getComparablePhotos,
  sanitizeDiagnostics,
  selectQuickCheckupItems,
  toggleDiagnosticOption,
  validateVehicle,
} from '../src/lib/inspection';
import { DEFAULT_SETTINGS } from '../src/db/repo';
import { computeDashboardMetrics } from '../src/lib/dashboard';
import { buildReportDocument, createDefaultReportConfig } from '../src/lib/reports';
import { exportBackup, inspectBackupZip, restoreFromPreview } from '../src/services/backup';
import { detachMediaFromRef, hasOtherMediaReferences, setVehicleMainPhoto } from '../src/services/media';
import type { Expense, InspectionCategory, InspectionItem, MediaRecord, Vehicle } from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

async function seedMedia(vehicleId: string, id: string, refs: MediaRecord['refs'], phase: MediaRecord['phase'] = 'geral') {
  const rec: MediaRecord = {
    id,
    vehicleId,
    kind: 'image',
    mime: 'image/jpeg',
    name: `${id}.jpg`,
    size: 120,
    width: 100,
    height: 100,
    duration: null,
    description: '',
    takenAt: '2026-12-20',
    phase,
    categoryId: '',
    refs,
    hasThumb: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await putOne('media', rec);
  await putOne('mediaBlobs', { id, blob: new Blob(['dados-' + id]) });
  await putOne('mediaThumbs', { id, blob: new Blob(['thumb-' + id]) });
  return rec;
}

beforeEach(async () => {
  await closeDB();
  await deleteDatabase();
});

describe('Perfil do veículo e validações', () => {
  it('valida campos obrigatórios, ano, quilometragem e valor em centavos', () => {
    expect(validateVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013, mileage: 0, purchaseValue: 1850000 })).toEqual({});
    expect(validateVehicle({ make: '', model: '' }).make).toBeTruthy();
    expect(validateVehicle({ make: 'GM', model: 'Classic', mileage: -10 }).mileage).toBeTruthy();
    expect(validateVehicle({ make: 'GM', model: 'Classic', mileage: 10.5 }).mileage).toBeTruthy();
    expect(validateVehicle({ make: 'GM', model: 'Classic', year: 1800 }).year).toBeTruthy();
    expect(validateVehicle({ make: 'GM', model: 'Classic', purchaseValue: 150.5 }).purchaseValue).toBeTruthy();
  });

  it('salva perfil do veículo mantendo campos opcionais em branco', async () => {
    const v = await createVehicle();
    expect(v.version).toBe('');
    expect(v.engine).toBe('');

    const updated = await saveVehicle({
      ...v,
      version: 'LS',
      engine: '1.0',
      mileage: 98500,
      purchaseValue: 2150000,
      equipment: ['travas-eletricas'],
      missingEquipment: ['ar-condicionado'],
    });
    const reloaded = await getOne<Vehicle>('vehicles', v.id);
    expect(reloaded?.version).toBe('LS');
    expect(reloaded?.engine).toBe('1.0');
    expect(reloaded?.plate).toBe('');
    expect(reloaded?.purchaseValue).toBe(2150000);
    expect(reloaded?.equipment).toEqual(['travas-eletricas']);
    expect(reloaded?.missingEquipment).toEqual(['ar-condicionado']);
    expect(updated.mileage).toBe(98500);
  });
});

describe('Sistema de inspeções, progresso e histórico', () => {
  it('calcula progresso excluindo itens não aplicáveis e separa pendências de desejos', () => {
    const items = [
      newInspectionItem('v1', 'c1', { name: 'Farol', status: 'bom' }),
      newInspectionItem('v1', 'c1', { name: 'Freio', status: 'substituir', priority: 'critica' }),
      newInspectionItem('v1', 'c1', { name: 'Multimídia', status: 'instalar', priority: 'baixa' }),
      newInspectionItem('v1', 'c1', { name: 'ABS', status: 'nao-aplicavel' }),
      newInspectionItem('v1', 'c1', { name: 'Teto', status: 'nao-avaliado' }),
    ];
    const p = computeCategoryProgress(items);
    expect(p.total).toBe(5);
    expect(p.applicable).toBe(4);
    expect(p.evaluated).toBe(3);
    expect(p.completionPct).toBe(75);
    expect(p.ok).toBe(1);
    expect(p.issues).toBe(1);
    expect(p.wishes).toBe(1);
    expect(p.criticalOrHigh).toBe(1);
  });

  it('filtra itens por texto, status e prioridade', () => {
    const items = [
      newInspectionItem('v1', 'c1', { name: 'Correia dentada', hint: 'Troca preventiva', status: 'inspecionar', priority: 'critica' }),
      newInspectionItem('v1', 'c1', { name: 'Rádio', hint: 'Som', status: 'instalar', priority: 'baixa' }),
    ];
    expect(filterInspectionItems(items, { query: 'preventiva' }).map((i) => i.name)).toEqual(['Correia dentada']);
    expect(filterInspectionItems(items, { status: 'instalar' }).map((i) => i.name)).toEqual(['Rádio']);
    expect(filterInspectionItems(items, { priority: 'critica' }).map((i) => i.name)).toEqual(['Correia dentada']);
  });

  it('registra histórico apenas para mudanças reais e não cria despesas automáticas', async () => {
    const v = await createVehicle();
    const cat = await saveCategory(newCategory(v.id, { name: 'Cat' }));
    const item = await saveInspectionItem(
      newInspectionItem(v.id, cat.id, { name: 'Pastilhas de freio' }),
      { log: false },
    );

    // Salvar sem mudanças não adiciona histórico
    expect(diffInspectionHistory(item, { ...item })).toEqual([]);
    const sameSaved = await saveInspectionItem({ ...item });
    expect(sameSaved.history?.length ?? 0).toBe(0);

    // Alterar status, prioridade, notas e custos
    const changed = await saveInspectionItem({
      ...sameSaved,
      status: 'concluido',
      priority: 'alta',
      notes: 'Pastilhas trocadas.',
      estimatedCost: 22000,
      actualCost: 21500,
    });

    expect(changed.completedAt).toBeTruthy();
    expect(changed.estimatedCost).toBe(22000);
    expect(changed.actualCost).toBe(21500);
    expect(changed.history?.length).toBe(3);

    // Nenhuma despesa financeira automática deve ser criada
    const expenses = await getAll<Expense>('expenses');
    expect(expenses.length).toBe(0);

    await appendInspectionMediaHistory(item.id, 'midia-adicionada', '1 foto anexada.');
    const withMediaHist = await getOne<InspectionItem>('inspectionItems', item.id);
    expect(withMediaHist?.history?.length).toBe(4);
  });

  it('mantém catálogo completo de 15 categorias e 203 itens específicos do Classic LS 2013 sem opção genérica residual', async () => {
    expect(INSPECTION_CATALOG.length).toBe(15);
    expect(TOTAL_CATALOG_ITEMS).toBe(209);
    expect(TOTAL_DIAGNOSTIC_ITEMS).toBe(209);

    // Verifica que 100% dos itens das 15 categorias possuem diagnóstico técnico específico
    const missing: string[] = [];
    for (const cat of INSPECTION_CATALOG) {
      for (const raw of cat.items) {
        const parsed = parseCatalogItem(raw);
        const { definition, matchedCatalog } = getDiagnosticOptionsForItem(parsed.name, cat.key);
        if (!matchedCatalog || definition.options.length < 3) {
          missing.push(`${cat.key}:${parsed.name}`);
        }
      }
    }
    expect(missing).toEqual([]);

    const v = await createVehicle();
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    expect(cats.length).toBe(15);
    expect(items.length).toBe(203);
    // Nenhum item é marcado como bom ou inspecionado automaticamente
    expect(items.every((i) => i.status === 'nao-avaliado')).toBe(true);
    // Respeita a configuração real do Classic LS 2013 (vidros elétricos dianteiros, manuais traseiros, sem ABS/trava elétrica de fábrica)
    expect(items.some((i) => i.name === 'Botões dos vidros elétricos (dianteiros)')).toBe(true);
    expect(items.some((i) => i.name === 'Manivelas dos vidros manuais (traseiros)')).toBe(true);
    expect(items.some((i) => i.name === 'Vidros elétricos (dianteiros)')).toBe(true);
    expect(items.some((i) => i.name === 'Ar-condicionado')).toBe(true);
    expect(items.some((i) => i.name === 'Trava elétrica')).toBe(false);
    expect(items.some((i) => i.name === 'ABS')).toBe(false);
  });

  it('alterna estado íntegro e múltiplos defeitos com exclusividade mútua, persiste, exclui e exibe em relatórios', async () => {
    const v = await createVehicle();
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const portas = items.find((i) => i.name === 'Portas')!;
    const { definition } = getDiagnosticOptionsForItem('Portas', 'carroceria');

    // Marcar íntegro
    let sel = toggleDiagnosticOption([], definition.normal, definition);
    expect(sel).toEqual(['íntegras sem folga']);
    expect(deriveStatusFromDiagnostics(sel, definition)).toBe('bom');

    // Marcar defeito 1 desmarca íntegro automaticamente
    sel = toggleDiagnosticOption(sel, 'amassado na folha externa', definition);
    expect(sel).toEqual(['amassado na folha externa']);
    expect(ISSUE_STATUSES).toContain(deriveStatusFromDiagnostics(sel, definition));

    // Marcar defeito 2 acumula múltiplos defeitos simultaneamente
    sel = toggleDiagnosticOption(sel, 'ferrugem na borda inferior', definition);
    expect(sel).toEqual(['amassado na folha externa', 'ferrugem na borda inferior']);

    const saved = await saveInspectionItem({
      ...portas,
      diagnostics: sel,
      status: deriveStatusFromDiagnostics(sel, definition),
      notes: 'Porta dianteira esquerda',
      inspectedAt: '2026-12-24',
    });

    // Simula recarregamento do banco local (fechar e reabrir IndexedDB)
    await closeDB();
    const reloaded = await getOne<InspectionItem>('inspectionItems', saved.id);
    expect(reloaded?.diagnostics).toEqual(['amassado na folha externa', 'ferrugem na borda inferior']);
    expect(reloaded?.notes).toBe('Porta dianteira esquerda');
    expect(formatItemDiagnosisSummary(reloaded!, 'carroceria')).toBe(
      'amassado na folha externa · ferrugem na borda inferior',
    );

    // Relatório exibe os diagnósticos técnicos específicos escolhidos
    const repDoc = buildReportDocument(createDefaultReportConfig('inspecoes', '2026-12-24'), {
      vehicle: v,
      settings: {
        key: 'app', activeVehicleId: v.id, theme: 'escuro', accent: 'ciano', compactMode: false,
        optimizeImages: true, maxImageMB: 10, maxVideoMB: 50, preferences: [], preferencesNotes: '',
        useBudgetInAI: false, budgetTotal: null, budgetMonthly: null, categoryBudgets: {},
        reminderLeadDays: 30, reminderLeadKm: 1000,
        ai: { provider: 'nenhum', apiKey: '', rememberKey: false, model: '', baseUrl: '', maxImages: 4, framesPerVideo: 4, imageMaxSide: 1280, temperature: 0.3, acceptedTerms: false },
        lastBackupAt: '', onboarded: false,
      },
      categories: cats,
      inspectionItems: [reloaded!],
      projectItems: [], maintenance: [], reminders: [], expenses: [],
      financeAccounts: [], financeCategories: [], creditCards: [], creditInvoices: [],
      products: [], productCategories: [], productComparisons: [], media: [], mediaComparisons: [],
      today: '2026-12-24',
    });
    expect(JSON.stringify(repDoc)).toContain('amassado na folha externa');
    expect(JSON.stringify(repDoc)).toContain('ferrugem na borda inferior');

    // Marcar íntegro limpa os defeitos automaticamente
    const backToNormal = toggleDiagnosticOption(sel, definition.normal, definition);
    expect(backToNormal).toEqual(['íntegras sem folga']);
    expect(deriveStatusFromDiagnostics(backToNormal, definition)).toBe('bom');

    // Backup/restauração preserva diagnostics[]
    const backup = await exportBackup();
    await closeDB();
    await deleteDatabase();
    const preview = await inspectBackupZip(backup.blob, backup.filename);
    expect(preview.canRestore).toBe(true);
    await restoreFromPreview(preview);
    expect((await getOne<InspectionItem>('inspectionItems', saved.id))?.diagnostics).toEqual([
      'amassado na folha externa',
      'ferrugem na borda inferior',
    ]);

    // Excluir item personalizado funciona sem erro
    const custom = await saveInspectionItem(
      newInspectionItem(v.id, cats[0].id, { name: 'Item temporário', custom: true }),
      { log: false },
    );
    await deleteInspectionItem(custom.id);
    expect(await getOne<InspectionItem>('inspectionItems', custom.id)).toBeUndefined();
  });

  it('mantém compatibilidade retroativa com vistorias legadas (string simples como bom/ruim/regular e nomes antigos)', () => {
    // Registro legado sem campo diagnostics e com string arbitrária "ruim"
    const legacyRuim = {
      ...newInspectionItem('v1', 'c1', { name: 'Portas', status: 'ruim' as InspectionItem['status'] }),
      diagnostics: undefined,
    };
    const clsRuim = classifyInspectionItem(legacyRuim, 'carroceria');
    expect(clsRuim.bucket).toBe('issue');
    expect(clsRuim.isLegacy).toBe(true);
    expect(formatItemDiagnosisSummary(legacyRuim, 'carroceria')).toContain('ruim');

    const legacyBom = {
      ...newInspectionItem('v1', 'c1', { name: 'Faróis', status: 'bom' }),
      diagnostics: undefined,
    };
    const clsBom = classifyInspectionItem(legacyBom, 'iluminacao');
    expect(clsBom.bucket).toBe('ok');
    expect(clsBom.isLegacy).toBe(true);

    // Aliases de nomes salvos em bancos anteriores continuam resolvendo as opções técnicas corretas
    expect(getDiagnosticOptionsForItem('Botões dos vidros elétricos', 'vidros').matchedCatalog).toBe(true);
    expect(getDiagnosticOptionsForItem('Manivelas dos vidros manuais', 'vidros').matchedCatalog).toBe(true);
    expect(getDiagnosticOptionsForItem('Vidros elétricos', 'conforto').matchedCatalog).toBe(true);
    expect(getDiagnosticOptionsForItem('ABS', 'freios').matchedCatalog).toBe(true);
  });
});

describe('Gerenciamento seguro de mídia e prevenção de órfãos', () => {
  it('não exclui mídia ainda referenciada por outro registro e exclui quando é o último vínculo', async () => {
    const v = await createVehicle();
    await seedMedia(v.id, 'shared-1', ['inspection:item-1', 'inspection:item-2']);

    expect(await hasOtherMediaReferences('shared-1', 'inspection:item-1')).toBe(true);

    // Desvincula de item-1 -> arquivo deve permanecer
    const r1 = await detachMediaFromRef('shared-1', 'inspection:item-1');
    expect(r1.deleted).toBe(false);
    expect(r1.remainingRefs).toBe(1);
    expect(await getOne('mediaBlobs', 'shared-1')).toBeDefined();

    // Desvincula de item-2 (último vínculo) -> registro, Blob e miniatura devem ser apagados
    const r2 = await detachMediaFromRef('shared-1', 'inspection:item-2');
    expect(r2.deleted).toBe(true);
    expect(await getOne('media', 'shared-1')).toBeUndefined();
    expect(await getOne('mediaBlobs', 'shared-1')).toBeUndefined();
    expect(await getOne('mediaThumbs', 'shared-1')).toBeUndefined();
  });

  it('trocar ou remover foto principal evita órfãos mas preserva mídia compartilhada', async () => {
    const v = await createVehicle();
    await seedMedia(v.id, 'main-old', [`vehicle:${v.id}`]);
    await seedMedia(v.id, 'main-new', [`vehicle:${v.id}`, 'inspection:x']);

    await setVehicleMainPhoto(v.id, 'main-old');
    expect((await getOne<Vehicle>('vehicles', v.id))?.mainPhotoId).toBe('main-old');

    // Substituir main-old (sem outros vínculos) por main-new
    const rep = await setVehicleMainPhoto(v.id, 'main-new', { removeOldIfUnreferenced: true });
    expect(rep.removedOldBlob).toBe(true);
    expect(await getOne('mediaBlobs', 'main-old')).toBeUndefined();
    expect((await getOne<Vehicle>('vehicles', v.id))?.mainPhotoId).toBe('main-new');

    // Remover main-new (ainda usada em inspection:x) -> Blob DEVE ser preservado
    const rem = await setVehicleMainPhoto(v.id, null, { removeOldIfUnreferenced: true });
    expect(rem.removedOldBlob).toBe(false);
    expect((await getOne<Vehicle>('vehicles', v.id))?.mainPhotoId).toBeNull();
    expect(await getOne('mediaBlobs', 'main-new')).toBeDefined();
  });

  it('identifica corretamente pares comparáveis antes/depois', async () => {
    const v = await createVehicle();
    const m1 = await seedMedia(v.id, 'b1', [`inspection:i1`], 'antes');
    const m2 = await seedMedia(v.id, 'a1', [`inspection:i1`], 'depois');
    const m3 = await seedMedia(v.id, 'g1', [`inspection:i1`], 'geral');
    const pairs = getComparablePhotos([m1, m2, m3]);
    expect(pairs.before.map((m) => m.id)).toEqual(['b1']);
    expect(pairs.after.map((m) => m.id)).toEqual(['a1']);
  });

  it('deleteVehicle remove veículo, itens de inspeção e mídias sem deixar órfãos', async () => {
    const v = await createVehicle();
    await seedMedia(v.id, 'm-del-1', [`vehicle:${v.id}`]);
    const res = await deleteVehicle(v.id);
    expect(res.remainingCount).toBe(0);
    expect(res.nextActiveVehicleId).toBeNull();
    expect((await getSettings()).activeVehicleId).toBeNull();
    expect(await getOne('vehicles', v.id)).toBeUndefined();
    expect((await getByVehicle<InspectionItem>('inspectionItems', v.id)).length).toBe(0);
    expect(await getOne('media', 'm-del-1')).toBeUndefined();
    expect(await getOne('mediaBlobs', 'm-del-1')).toBeUndefined();
  });
});

describe('Contador centralizado e exclusividade mútua estrita', () => {
  it('computeInspectionProgress retorna exatamente a mesma contagem usada no Dashboard', async () => {
    const v = await createVehicle();
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);

    // Evaluate 2 items as intact, 1 as defect, and 1 as not applicable
    const { definition: d0 } = getDiagnosticOptionsForItem(items[0].name, cats.find((c) => c.id === items[0].categoryId)?.key);
    const { definition: d1 } = getDiagnosticOptionsForItem(items[1].name, cats.find((c) => c.id === items[1].categoryId)?.key);
    const { definition: d2 } = getDiagnosticOptionsForItem(items[2].name, cats.find((c) => c.id === items[2].categoryId)?.key);

    await saveInspectionItem({ ...items[0], diagnostics: [d0.normal], status: 'bom' });
    await saveInspectionItem({ ...items[1], diagnostics: [d1.normal], status: 'bom' });
    await saveInspectionItem({ ...items[2], diagnostics: [d2.issues[0]], status: 'reparo' });
    await saveInspectionItem({ ...items[3], diagnostics: [], status: 'nao-aplicavel' });

    const reloadedItems = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const shared = computeInspectionProgress(reloadedItems, cats);
    const dash = computeDashboardMetrics({
      vehicle: v,
      categories: cats,
      items: reloadedItems,
      projectItems: [],
      expenses: [],
      reminders: [],
      activities: [],
      settings: { ...DEFAULT_SETTINGS },
      today: '2026-12-30',
    }).inspection;

    expect(shared.evaluated).toBe(3);
    expect(shared.applicable).toBe(reloadedItems.length - 1);
    expect(dash.evaluated).toBe(shared.evaluated);
    expect(dash.applicable).toBe(shared.applicable);
    expect(dash.completionPct).toBe(shared.completionPct);
    expect(dash.issues).toBe(shared.issues);
    expect(dash.ok).toBe(shared.ok);
  });

  it('impõe exclusividade mútua estrita entre estado íntegro e defeitos ( inclusive autocura de dados corrompidos )', async () => {
    const v = await createVehicle();
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const doorCat = cats.find((c) => c.key === 'carroceria')!;
    const doorAlign = items.find((i) => i.categoryId === doorCat.id && i.name === 'Alinhamento das portas')!;
    const { definition } = getDiagnosticOptionsForItem(doorAlign.name, doorCat.key);

    // 1. Selecting intact then toggling two defects immediately removes intact
    const step1 = toggleDiagnosticOption([], definition.normal, definition);
    expect(step1).toEqual([definition.normal]);
    const step2 = toggleDiagnosticOption(step1, definition.issues[0], definition);
    const step3 = toggleDiagnosticOption(step2, definition.issues[1], definition);
    expect(step3).not.toContain(definition.normal);
    expect(step3).toEqual([definition.issues[0], definition.issues[1]]);

    // 2. Selecting intact clears ALL active defects
    const step4 = toggleDiagnosticOption(step3, definition.normal, definition);
    expect(step4).toEqual([definition.normal]);

    // 3. Corrupted persisted item containing BOTH intact and 2 defects self-heals on classify, sanitize, and save
    const corrupted: InspectionItem = {
      ...doorAlign,
      diagnostics: [definition.normal, definition.issues[0], definition.issues[1]],
      status: 'bom',
    };
    expect(sanitizeDiagnostics(corrupted.diagnostics!, definition)).toEqual([
      definition.issues[0],
      definition.issues[1],
    ]);
    const cls = classifyInspectionItem(corrupted, doorCat.key);
    expect(cls.bucket).toBe('issue');
    expect(cls.issueCount).toBe(2);
    expect(cls.badgeLabel).toBe('2 condições registradas');

    const saved = await saveInspectionItem(corrupted);
    expect(saved.diagnostics).not.toContain(definition.normal);
    expect(saved.diagnostics).toEqual([definition.issues[0], definition.issues[1]]);
    expect(saved.status).not.toBe('bom');
    expect(saved.status).not.toBe('nao-avaliado');
  });

  it('maps Quick Check-up strictly to existing canonical items without duplicates and filters unevaluated items', async () => {
    const v = await createVehicle();
    const cats = await getByVehicle<InspectionCategory>('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);

    const quick = selectQuickCheckupItems(items, cats);
    expect(quick.length).toBeGreaterThanOrEqual(20);
    expect(quick.length).toBeLessThanOrEqual(30);
    // Zero duplicates
    const quickIds = new Set(quick.map((i) => i.id));
    expect(quickIds.size).toBe(quick.length);
    // Every quick item exists in canonical items list
    const canonicalIds = new Set(items.map((i) => i.id));
    for (const q of quick) {
      expect(canonicalIds.has(q.id)).toBe(true);
    }

    // Initially all unevaluated
    expect(filterByUnevaluated(quick, cats).length).toBe(quick.length);

    // Evaluate first item and confirm it disappears from unevaluated filter
    await saveInspectionItem({ ...quick[0], status: 'bom' });
    const refreshed = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const quickAfter = selectQuickCheckupItems(refreshed, cats);
    expect(filterByUnevaluated(quickAfter, cats).length).toBe(quick.length - 1);
  });
});
