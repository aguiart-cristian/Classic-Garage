import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getByVehicle, getOne, putOne } from '../src/db/idb';
import {
  appendInspectionMediaHistory,
  createVehicle,
  newCategory,
  newInspectionItem,
  saveCategory,
  saveInspectionItem,
  saveVehicle,
} from '../src/db/repo';
import {
  computeCategoryProgress,
  diffInspectionHistory,
  filterInspectionItems,
  getComparablePhotos,
  validateVehicle,
} from '../src/lib/inspection';
import { detachMediaFromRef, hasOtherMediaReferences, setVehicleMainPhoto } from '../src/services/media';
import type { Expense, InspectionItem, MediaRecord, Vehicle } from '../src/types';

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

  it('mantém catálogo completo de 15 categorias e 209 itens no banco', async () => {
    const v = await createVehicle();
    const cats = await getByVehicle('inspectionCategories', v.id);
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    expect(cats.length).toBe(15);
    expect(items.length).toBe(209);
    // Nenhum item é marcado como bom ou inspecionado automaticamente
    expect(items.every((i) => i.status === 'nao-avaliado')).toBe(true);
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
});
