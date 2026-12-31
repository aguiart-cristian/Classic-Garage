import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DB_NAME,
  VEHICLE_STORES,
  closeDB,
  getAll,
  getOne,
  getSchemaMeta,
  openDB,
  putOne,
} from '../src/db/idb';
import {
  createVehicle,
  deleteAnalysis,
  deleteCategory,
  deleteExpense,
  deleteInspectionItem,
  deleteMaintenance,
  deleteProjectItem,
  deletePurchase,
  deleteRecommendation,
  deleteVehicleCascade,
  ensureInitialData,
  newCategory,
  newExpense,
  newInspectionItem,
  newMaintenance,
  newProjectItem,
  newPurchase,
  newRecommendation,
  newReminder,
  saveCategory,
  saveExpense,
  saveInspectionItem,
  saveMaintenance,
  saveProjectItem,
  savePurchase,
  saveRecommendation,
  saveReminder,
  saveSettings,
  saveVehicle,
} from '../src/db/repo';
import { deleteMedia } from '../src/services/media';
import type {
  AIAnalysis,
  ChatThread,
  Expense,
  MediaRecord,
  ProjectItem,
  Purchase,
  Recommendation,
  Reminder,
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

function seedLegacyV1Database(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('vehicles', { keyPath: 'id' });
      db.createObjectStore('settings', { keyPath: 'key' });
      db.createObjectStore('mediaBlobs', { keyPath: 'id' });
      db.createObjectStore('mediaThumbs', { keyPath: 'id' });
      for (const name of VEHICLE_STORES) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
        if (name === 'inspectionItems') s.createIndex('categoryId', 'categoryId', { unique: false });
        if (name === 'media') s.createIndex('refs', 'refs', { unique: false, multiEntry: true });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const stores = [
        'vehicles',
        'settings',
        'inspectionItems',
        'projectItems',
        'recommendations',
        'purchases',
        'expenses',
        'maintenance',
      ];
      const tx = db.transaction(stores, 'readwrite');
      const now = '2026-01-01T12:00:00.000Z';

      tx.objectStore('vehicles').put({
        id: 'v1',
        make: 'Chevrolet',
        model: 'Classic',
        year: 2013,
        purchaseValue: 18500.5,
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore('settings').put({
        key: 'app',
        activeVehicleId: 'v1',
        budgetTotal: 5000,
        budgetMonthly: 650.25,
        categoryBudgets: { pecas: 1200.5, manutencao: 800 },
      });

      tx.objectStore('inspectionItems').put({
        id: 'i1',
        vehicleId: 'v1',
        categoryId: 'c1',
        name: 'Farol',
        estimatedCost: 199.99,
        actualCost: null,
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore('projectItems').put({
        id: 'p1',
        vehicleId: 'v1',
        title: 'Polimento',
        estimatedCost: 350.75,
        actualCost: 320,
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore('recommendations').put({
        id: 'r1',
        vehicleId: 'v1',
        title: 'Multimídia',
        estimatedCostMin: 400.1,
        estimatedCostMax: 1200.99,
        products: [
          { id: 'pr1', name: 'Opção A', estimatedPrice: 499.9 },
          { id: 'pr2', name: 'Opção B', estimatedPrice: null },
        ],
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore('purchases').put({
        id: 'pu1',
        vehicleId: 'v1',
        name: 'Palhetas',
        price: 89.9,
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore('expenses').put({
        id: 'e1',
        vehicleId: 'v1',
        description: 'Óleo',
        amount: 145.67,
        createdAt: now,
        updatedAt: now,
      });

      // Registro com valor inválido em campo monetário não deve ser apagado durante migração
      tx.objectStore('expenses').put({
        id: 'e-bad',
        vehicleId: 'v1',
        description: 'Dado corrompido',
        amount: 'nao-numerico',
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore('maintenance').put({
        id: 'm1',
        vehicleId: 'v1',
        partsCost: 120.3,
        laborCost: 80.2,
        totalCost: 200.5,
        createdAt: now,
        updatedAt: now,
      });

      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

beforeEach(async () => {
  await closeDB();
  await deleteDatabase();
});

describe('IndexedDB v2: migração monetária e integridade', () => {
  it('cria banco novo já na versão 2 com metadados de centavos', async () => {
    const db = await openDB();
    expect(db.version).toBe(11);
    expect(db.objectStoreNames.contains('confirmedParts')).toBe(true);
    expect(db.objectStoreNames.contains('obdLogs')).toBe(true);
    expect(db.objectStoreNames.contains('fuelLogs')).toBe(true);
    expect(db.objectStoreNames.contains('electricalFuses')).toBe(true);
    expect(db.objectStoreNames.contains('electricalMeta')).toBe(true);
    expect(db.objectStoreNames.contains('electricalSchematics')).toBe(true);
    expect(db.objectStoreNames.contains('visualScans')).toBe(true);
    expect(db.objectStoreNames.contains('tires')).toBe(true);
    expect(db.objectStoreNames.contains('tireEvents')).toBe(true);
    const meta = await getSchemaMeta();
    expect(meta?.version).toBe(11);
    expect(meta?.moneyUnit).toBe('cents');
    expect(meta?.migratedFrom).toBe(0);
    expect(meta?.convertedRecords).toBe(0);
  });

  it('migra banco v1 (reais) para v2 (centavos inteiros) sem perder dados', async () => {
    await seedLegacyV1Database();

    const db = await openDB();
    expect(db.version).toBe(11);

    const v = await getOne<Vehicle>('vehicles', 'v1');
    expect(v?.purchaseValue).toBe(1850050);
    expect(v?.model).toBe('Classic');

    const settings = await getOne<{ budgetTotal: number; budgetMonthly: number; categoryBudgets: Record<string, number> }>('settings', 'app');
    expect(settings?.budgetTotal).toBe(500000);
    expect(settings?.budgetMonthly).toBe(65025);
    expect(settings?.categoryBudgets).toEqual({ pecas: 120050, manutencao: 80000 });

    const item = await getOne<{ estimatedCost: number; actualCost: number | null }>('inspectionItems', 'i1');
    expect(item?.estimatedCost).toBe(19999);
    expect(item?.actualCost).toBeNull();

    const proj = await getOne<{ estimatedCost: number; actualCost: number }>('projectItems', 'p1');
    expect(proj?.estimatedCost).toBe(35075);
    expect(proj?.actualCost).toBe(32000);

    const rec = await getOne<Recommendation>('recommendations', 'r1');
    expect(rec?.estimatedCostMin).toBe(40010);
    expect(rec?.estimatedCostMax).toBe(120099);
    expect(rec?.products[0].estimatedPrice).toBe(49990);
    expect(rec?.products[1].estimatedPrice).toBeNull();

    const pu = await getOne<Purchase>('purchases', 'pu1');
    expect(pu?.price).toBe(8990);

    const e = await getOne<Expense>('expenses', 'e1');
    expect(e?.amount).toBe(14567);

    const eBad = await getOne<{ amount: unknown }>('expenses', 'e-bad');
    expect(eBad?.amount).toBe('nao-numerico');

    const m = await getOne<{ partsCost: number; laborCost: number; totalCost: number }>('maintenance', 'm1');
    expect(m?.partsCost).toBe(12030);
    expect(m?.laborCost).toBe(8020);
    expect(m?.totalCost).toBe(20050);

    const meta = await getSchemaMeta();
    expect(meta?.migratedFrom).toBe(1);
    expect(meta?.moneyUnit).toBe('cents');
    expect(meta?.convertedRecords).toBe(8);
    expect(meta?.warnings.length).toBe(1);
  });

  it('ensureInitialData mantém banco zerado vazio e não duplica veículo legado em chamadas concorrentes', async () => {
    const [e1, e2] = await Promise.all([ensureInitialData(), ensureInitialData()]);
    expect(e1.vehicle).toBeNull();
    expect(e2.vehicle).toBeNull();
    expect((await getAll<Vehicle>('vehicles')).length).toBe(0);

    // Com registro legado sem vehicleId, chamadas concorrentes criam apenas 1 Classic padrão
    await putOne('inspectionItems', newInspectionItem('', 'legacy-cat', { id: 'legacy-1', name: 'Farol' }));
    const [r1, r2, r3] = await Promise.all([
      ensureInitialData(),
      ensureInitialData(),
      ensureInitialData(),
    ]);
    expect(r1.vehicle).not.toBeNull();
    expect(r1.vehicle?.id).toBe(r2.vehicle?.id);
    expect(r2.vehicle?.id).toBe(r3.vehicle?.id);
    const vehicles = await getAll<Vehicle>('vehicles');
    expect(vehicles.length).toBe(1);
  });

  it('rejeita valores monetários fora de centavos inteiros ao salvar', async () => {
    const v = await createVehicle();
    await expect(saveExpense(newExpense(v.id, { description: 'Teste', amount: 12.34 }))).rejects.toThrow(/centavos/i);
    await expect(saveVehicle({ ...v, purchaseValue: 18500.5 })).rejects.toThrow(/centavos/i);
    await expect(savePurchase(newPurchase(v.id, { name: 'Item', price: -100 }))).rejects.toThrow(/negativo/i);
    await expect(saveSettings({ budgetTotal: 100.5 })).rejects.toThrow(/centavos/i);
  });

  it('saveMaintenance calcula total e atualiza lembrete e km atomicamente', async () => {
    const v = await createVehicle({ mileage: 100000 });
    const rem = await saveReminder(newReminder(v.id, { title: 'Troca de óleo', lastDate: '2026-01-01', lastKm: 95000 }));
    const saved = await saveMaintenance(
      newMaintenance(v.id, {
        description: 'Troca de óleo 5W30',
        date: '2026-06-15',
        mileage: 105000,
        partsCost: 18050,
        laborCost: 7000,
        totalCost: 123, // deve ser normalizado para 25050
        reminderId: rem.id,
      }),
    );
    expect(saved.totalCost).toBe(25050);

    const updatedRem = await getOne<Reminder>('reminders', rem.id);
    expect(updatedRem?.lastDate).toBe('2026-06-15');
    expect(updatedRem?.lastKm).toBe(105000);

    const updatedVeh = await getOne<Vehicle>('vehicles', v.id);
    expect(updatedVeh?.mileage).toBe(105000);

    // Serviço antigo com km menor não reduz a quilometragem do veículo nem do lembrete
    await saveMaintenance(
      newMaintenance(v.id, {
        description: 'Registro antigo',
        date: '2025-12-01',
        mileage: 90000,
        reminderId: rem.id,
      }),
    );
    expect((await getOne<Vehicle>('vehicles', v.id))?.mileage).toBe(105000);
    expect((await getOne<Reminder>('reminders', rem.id))?.lastDate).toBe('2026-06-15');
  });

  it('deleteCategory e deleteInspectionItem limpam todos os vínculos sem deixar órfãos', async () => {
    const v = await createVehicle();
    const cat = await saveCategory(newCategory(v.id, { name: 'Categoria teste' }));
    const itemA = await saveInspectionItem(newInspectionItem(v.id, cat.id, { name: 'Item A' }));
    const itemB = await saveInspectionItem(newInspectionItem(v.id, cat.id, { name: 'Item B' }));

    const proj = await saveProjectItem(
      newProjectItem(v.id, { title: 'Tarefa', categoryId: cat.id, inspectionItemIds: [itemA.id, itemB.id] }),
    );
    const rec = await saveRecommendation(
      newRecommendation(v.id, { title: 'Rec', inspectionItemIds: [itemA.id, itemB.id] }),
    );
    const analysis: AIAnalysis = {
      id: 'an1',
      vehicleId: v.id,
      title: 'Análise',
      categoryId: cat.id,
      areaLabel: 'Teste',
      mediaIds: [],
      frameCount: 0,
      ownerNotes: '',
      provider: 'nenhum',
      model: '',
      status: 'rascunho',
      error: '',
      summary: '',
      limitations: '',
      findings: [],
      rawResponse: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await putOne('analyses', analysis);

    const media: MediaRecord = {
      id: 'med1',
      vehicleId: v.id,
      kind: 'image',
      mime: 'image/jpeg',
      name: 'foto.jpg',
      size: 100,
      width: 10,
      height: 10,
      duration: null,
      description: '',
      takenAt: '2026-01-01',
      phase: 'antes',
      categoryId: cat.id,
      refs: [`category:${cat.id}`, `inspection:${itemA.id}`, `inspection:${itemB.id}`, `project:${proj.id}`],
      hasThumb: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await putOne('media', media);

    // Excluir apenas itemA deve preservar itemB e categoria
    await deleteInspectionItem(itemA.id);
    expect(await getOne('inspectionItems', itemA.id)).toBeUndefined();
    expect((await getOne<ProjectItem>('projectItems', proj.id))?.inspectionItemIds).toEqual([itemB.id]);
    expect((await getOne<Recommendation>('recommendations', rec.id))?.inspectionItemIds).toEqual([itemB.id]);
    expect((await getOne<MediaRecord>('media', media.id))?.refs).not.toContain(`inspection:${itemA.id}`);
    expect((await getOne<MediaRecord>('media', media.id))?.refs).toContain(`inspection:${itemB.id}`);

    // Excluir a categoria deve remover itemB e limpar todos os vínculos restantes
    await deleteCategory(cat.id);
    expect(await getOne('inspectionCategories', cat.id)).toBeUndefined();
    expect(await getOne('inspectionItems', itemB.id)).toBeUndefined();

    const pAfter = await getOne<ProjectItem>('projectItems', proj.id);
    expect(pAfter?.categoryId).toBe('');
    expect(pAfter?.inspectionItemIds).toEqual([]);
    expect((await getOne<Recommendation>('recommendations', rec.id))?.inspectionItemIds).toEqual([]);
    expect((await getOne<AIAnalysis>('analyses', 'an1'))?.categoryId).toBe('');
    const mAfter = await getOne<MediaRecord>('media', media.id);
    expect(mAfter?.categoryId).toBe('');
    expect(mAfter?.refs).toEqual([`project:${proj.id}`]);
  });

  it('exclusões atômicas de projeto, recomendação, compra, gasto, manutenção e análise limpam referências', async () => {
    const v = await createVehicle();
    const rec = await saveRecommendation(newRecommendation(v.id, { title: 'Rec 1' }));
    const p1 = await saveProjectItem(newProjectItem(v.id, { title: 'Base', recommendationIds: [rec.id] }));
    const p2 = await saveProjectItem(newProjectItem(v.id, { title: 'Depende', dependsOn: [p1.id] }));
    const pu = await savePurchase(newPurchase(v.id, { name: 'Peça', projectItemId: p1.id, recommendationId: rec.id }));
    const mt = await saveMaintenance(newMaintenance(v.id, { description: 'Revisão' }));
    const ex = await saveExpense(
      newExpense(v.id, { description: 'Compra peça', amount: 10000, projectItemId: p1.id, purchaseId: pu.id, maintenanceId: mt.id }),
    );
    const an: AIAnalysis = {
      id: 'an-x',
      vehicleId: v.id,
      title: 'Análise',
      categoryId: '',
      areaLabel: '',
      mediaIds: [],
      frameCount: 0,
      ownerNotes: '',
      provider: 'nenhum',
      model: '',
      status: 'rascunho',
      error: '',
      summary: '',
      limitations: '',
      findings: [],
      rawResponse: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await putOne('analyses', an);
    await putOne('media', {
      id: 'm-x',
      vehicleId: v.id,
      kind: 'image',
      mime: 'image/jpeg',
      name: 'a.jpg',
      size: 10,
      width: 1,
      height: 1,
      duration: null,
      description: '',
      takenAt: '2026-01-01',
      phase: 'geral',
      categoryId: '',
      refs: [`project:${p1.id}`, `recommendation:${rec.id}`, `purchase:${pu.id}`, `expense:${ex.id}`, `maintenance:${mt.id}`, `analysis:${an.id}`],
      hasThumb: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies MediaRecord);

    await deleteRecommendation(rec.id);
    expect((await getOne<ProjectItem>('projectItems', p1.id))?.recommendationIds).toEqual([]);
    expect((await getOne<Purchase>('purchases', pu.id))?.recommendationId).toBe('');

    await deleteProjectItem(p1.id);
    expect((await getOne<ProjectItem>('projectItems', p2.id))?.dependsOn).toEqual([]);
    expect((await getOne<Purchase>('purchases', pu.id))?.projectItemId).toBe('');
    expect((await getOne<Expense>('expenses', ex.id))?.projectItemId).toBe('');

    await deletePurchase(pu.id);
    expect((await getOne<Expense>('expenses', ex.id))?.purchaseId).toBe('');

    await deleteMaintenance(mt.id);
    expect((await getOne<Expense>('expenses', ex.id))?.maintenanceId).toBe('');

    await deleteExpense(ex.id);
    await deleteAnalysis(an.id);
    expect((await getOne<MediaRecord>('media', 'm-x'))?.refs).toEqual([]);
  });

  it('deleteMedia limpa mainPhotoId, análises e mensagens de chat', async () => {
    const v = await createVehicle();
    await saveVehicle({ ...v, mainPhotoId: 'pic1' });
    await putOne('media', {
      id: 'pic1',
      vehicleId: v.id,
      kind: 'image',
      mime: 'image/jpeg',
      name: 'car.jpg',
      size: 10,
      width: 1,
      height: 1,
      duration: null,
      description: '',
      takenAt: '2026-01-01',
      phase: 'original',
      categoryId: '',
      refs: [],
      hasThumb: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies MediaRecord);
    await putOne('mediaBlobs', { id: 'pic1', blob: new Blob(['abc']) });
    await putOne('mediaThumbs', { id: 'pic1', blob: new Blob(['th']) });
    await putOne('analyses', {
      id: 'a1',
      vehicleId: v.id,
      title: 'A',
      categoryId: '',
      areaLabel: '',
      mediaIds: ['pic1', 'pic2'],
      frameCount: 0,
      ownerNotes: '',
      provider: 'nenhum',
      model: '',
      status: 'rascunho',
      error: '',
      summary: '',
      limitations: '',
      findings: [],
      rawResponse: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies AIAnalysis);
    await putOne('chats', {
      id: 'c1',
      vehicleId: v.id,
      title: 'Chat',
      messages: [{ id: 'msg1', role: 'user', content: 'olá', createdAt: new Date().toISOString(), mediaIds: ['pic1', 'pic2'] }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies ChatThread);

    await deleteMedia('pic1');

    expect(await getOne('media', 'pic1')).toBeUndefined();
    expect(await getOne('mediaBlobs', 'pic1')).toBeUndefined();
    expect(await getOne('mediaThumbs', 'pic1')).toBeUndefined();
    expect((await getOne<Vehicle>('vehicles', v.id))?.mainPhotoId).toBeNull();
    expect((await getOne<AIAnalysis>('analyses', 'a1'))?.mediaIds).toEqual(['pic2']);
    expect((await getOne<ChatThread>('chats', 'c1'))?.messages[0].mediaIds).toEqual(['pic2']);
  });

  it('deleteVehicleCascade apaga todos os dados do veículo e atualiza activeVehicleId', async () => {
    const v1 = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const v2 = await createVehicle({ make: 'Volkswagen', model: 'Gol', year: 2015 });
    await saveSettings({ activeVehicleId: v1.id });
    await saveExpense(newExpense(v1.id, { description: 'Gasto V1', amount: 5000 }));
    await putOne('media', {
      id: 'mv1',
      vehicleId: v1.id,
      kind: 'image',
      mime: 'image/jpeg',
      name: 'v1.jpg',
      size: 10,
      width: 1,
      height: 1,
      duration: null,
      description: '',
      takenAt: '2026-01-01',
      phase: 'geral',
      categoryId: '',
      refs: [],
      hasThumb: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies MediaRecord);
    await putOne('mediaBlobs', { id: 'mv1', blob: new Blob(['v1']) });

    await deleteVehicleCascade(v1.id);

    expect(await getOne('vehicles', v1.id)).toBeUndefined();
    expect(await getOne('media', 'mv1')).toBeUndefined();
    expect(await getOne('mediaBlobs', 'mv1')).toBeUndefined();
    expect((await getAll<Expense>('expenses')).length).toBe(0);
    expect(await getOne('vehicles', v2.id)).toBeDefined();

    const settings = await getOne<{ activeVehicleId: string | null }>('settings', 'app');
    expect(settings?.activeVehicleId).toBe(v2.id);
  });
});
