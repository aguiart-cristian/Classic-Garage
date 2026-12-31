import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne, putOne } from '../src/db/idb';
import {
  createVehicle,
  newExpense,
  newMaintenance,
  newProjectItem,
  newReminder,
  saveExpense,
  saveInspectionItem,
  saveMaintenance,
  saveProjectItem,
  saveReminder,
  saveSettings,
  saveVehicle,
} from '../src/db/repo';
import { crc32, createZipBlob, readZipBlob } from '../src/lib/zip';
import {
  BACKUP_APP_ID,
  BACKUP_FORMAT_VERSION,
  exportBackup,
  inspectBackupZip,
  restoreFromPreview,
} from '../src/services/backup';
import type { Expense, InspectionItem, MediaBlob, MediaRecord, Vehicle } from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await closeDB();
  await deleteDatabase();
});

describe('ZIP puro com CRC-32', () => {
  it('grava e lê entradas binárias preservando bytes e detecta corrupção', async () => {
    const bin = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const text = new TextEncoder().encode('Classic Garage — ação');
    const zip = await createZipBlob([
      { name: 'data/teste.json', data: text },
      { name: 'media/blobs/m1', data: new Blob([bin], { type: 'image/jpeg' }) },
    ]);

    const archive = await readZipBlob(zip);
    expect(archive.entries.size).toBe(2);
    expect(new Uint8Array(await archive.entries.get('media/blobs/m1')!.readBytes())).toEqual(bin);
    expect(new TextDecoder().decode(await archive.entries.get('data/teste.json')!.readBytes())).toBe('Classic Garage — ação');
    expect(crc32(bin)).toBe(archive.entries.get('media/blobs/m1')!.crc);

    // Corrompe 1 byte dentro do payload da mídia
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const idx = bytes.findIndex((_, i) => i > 30 && bytes[i] === 127 && bytes[i + 1] === 128);
    expect(idx).toBeGreaterThan(0);
    bytes[idx] ^= 0xff;
    const corrupted = new Blob([bytes], { type: 'application/zip' });
    const badArchive = await readZipBlob(corrupted);
    await expect(badArchive.entries.get('media/blobs/m1')!.readBytes()).rejects.toThrow(/CRC-32/i);
  });
});

describe('Backup completo, validação e restauração atômica', () => {
  it('exporta e restaura múltiplos veículos, centavos inteiros, histórico, mídia compartilhada e exclui chave de API', async () => {
    const v1 = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013, version: 'LS', engine: '1.0', mileage: 112000, purchaseValue: 2150000 });
    const v2 = await createVehicle({ make: 'Volkswagen', model: 'Gol', year: 2015, mileage: 85000 });
    await saveSettings({
      activeVehicleId: v1.id,
      budgetTotal: 500000,
      theme: 'claro',
      ai: {
        provider: 'openai',
        apiKey: 'sk-segredo-nao-exportar',
        rememberKey: true,
        model: 'gpt-4o',
        baseUrl: '',
        maxImages: 8,
        framesPerVideo: 6,
        imageMaxSide: 1280,
        temperature: 0.4,
        acceptedTerms: true,
      },
    });

    const itemsV1 = (await getAll<InspectionItem>('inspectionItems')).filter((i) => i.vehicleId === v1.id);
    const itemA = await saveInspectionItem({ ...itemsV1[0], status: 'reparo', priority: 'critica', notes: 'Verificar', estimatedCost: 35000 });
    const itemB = itemsV1[1];
    await saveProjectItem(newProjectItem(v1.id, { title: 'Trocar correia', estimatedCost: 40000 }));
    await saveMaintenance(newMaintenance(v1.id, { description: 'Óleo', partsCost: 12050, laborCost: 6000 }));
    await saveReminder(newReminder(v1.id, { title: 'Troca de óleo', intervalKm: 10000, lastKm: 105000 }));
    await saveExpense(newExpense(v1.id, { description: 'Filtro', amount: 4590, paymentStatus: 'pago' }));

    // Mídia compartilhada entre 2 itens de inspeção e foto principal
    const rawPhoto = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const rawThumb = new Uint8Array([0xff, 0xd8, 5, 6, 7]);
    const mediaRec: MediaRecord = {
      id: 'shared-m1',
      vehicleId: v1.id,
      kind: 'image',
      mime: 'image/jpeg',
      name: 'frente.jpg',
      size: rawPhoto.byteLength,
      width: 800,
      height: 600,
      duration: null,
      description: 'Foto frente',
      takenAt: '2026-12-20',
      phase: 'original',
      categoryId: itemA.categoryId,
      refs: [`vehicle:${v1.id}`, `inspection:${itemA.id}`, `inspection:${itemB.id}`],
      hasThumb: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await putOne('media', mediaRec);
    await putOne('mediaBlobs', { id: 'shared-m1', blob: new Blob([rawPhoto], { type: 'image/jpeg' }) });
    await putOne('mediaThumbs', { id: 'shared-m1', blob: new Blob([rawThumb], { type: 'image/jpeg' }) });
    await saveVehicle({ ...v1, mainPhotoId: 'shared-m1' });

    const exp = await exportBackup();
    expect(exp.manifest.formatVersion).toBe(BACKUP_FORMAT_VERSION);
    expect(exp.manifest.schemaVersion).toBe(10);
    expect(exp.manifest.moneyUnit).toBe('cents');
    expect(exp.manifest.mediaCount).toBe(1);
    expect(exp.manifest.thumbCount).toBe(1);
    // A chave NUNCA foi persistida no IndexedDB por saveSettings
    const rawSettings = await getOne<{ ai: { apiKey: string; rememberKey: boolean } }>('settings', 'app');
    expect(rawSettings?.ai.apiKey).toBe('');
    expect(rawSettings?.ai.rememberKey).toBe(false);
    expect(exp.manifest.stores).toContain('vehicles');
    expect(exp.manifest.stores).toContain('expenses');
    expect(exp.manifest.stores).toContain('inspectionItems');

    // Simula um navegador completamente vazio
    await closeDB();
    await deleteDatabase();

    // Inspeciona sem alterar o banco vazio
    const preview = await inspectBackupZip(exp.blob, exp.filename);
    expect(preview.canRestore).toBe(true);
    expect(preview.errors).toEqual([]);
    expect(preview.summary.vehicles).toBe(2);
    expect(preview.summary.expenses).toBe(1);
    expect(preview.summary.mediaCount).toBe(1);
    expect((await getAll<Vehicle>('vehicles')).length).toBe(0);

    // Restaura
    const res = await restoreFromPreview(preview);
    expect(res.restoredMedia).toBe(1);
    expect(res.restoredThumbs).toBe(1);

    const restoredVehicles = await getAll<Vehicle>('vehicles');
    expect(restoredVehicles.length).toBe(2);
    const rv1 = restoredVehicles.find((v) => v.id === v1.id);
    expect(rv1?.version).toBe('LS');
    expect(rv1?.purchaseValue).toBe(2150000);
    expect(rv1?.mainPhotoId).toBe('shared-m1');

    const rExpenses = await getAll<Expense>('expenses');
    expect(rExpenses[0].amount).toBe(4590);

    const rSettings = await getOne<{ ai: { apiKey: string }; theme: string }>('settings', 'app');
    expect(rSettings?.theme).toBe('claro');
    expect(rSettings?.ai.apiKey).toBe(''); // segredo não foi exportado nem restaurado

    const rMedia = await getOne<MediaRecord>('media', 'shared-m1');
    expect(rMedia?.refs).toEqual([`vehicle:${v1.id}`, `inspection:${itemA.id}`, `inspection:${itemB.id}`]);

    const rBlob = await getOne<MediaBlob>('mediaBlobs', 'shared-m1');
    expect(rBlob?.blob.type).toBe('image/jpeg');
    expect(new Uint8Array(await rBlob!.blob.arrayBuffer())).toEqual(rawPhoto);

    const rItem = await getOne<InspectionItem>('inspectionItems', itemA.id);
    expect(rItem?.estimatedCost).toBe(35000);
    expect(rItem?.history?.length).toBeGreaterThan(0);

    expect(await getOne('vehicles', v2.id)).toBeDefined();
  });

  it('rejeita arquivo inválido, versão futura e centavos inválidos', async () => {
    const notZip = new Blob(['isto nao e um zip'], { type: 'text/plain' });
    const p1 = await inspectBackupZip(notZip, 'lixo.txt');
    expect(p1.canRestore).toBe(false);

    // Versão de formato futura
    const futureManifest = {
      app: BACKUP_APP_ID,
      formatVersion: 99,
      appVersion: '9.0.0',
      schemaVersion: 2,
      moneyUnit: 'cents',
      createdAt: new Date().toISOString(),
      stores: [],
      recordCounts: {},
      mediaCount: 0,
      mediaTotalBytes: 0,
      thumbCount: 0,
      missingMediaIds: [],
      orphanBlobIds: [],
      strippedSecrets: [],
      warnings: [],
    };
    const futureZip = await createZipBlob([{ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(futureManifest)) }]);
    const pFuture = await inspectBackupZip(futureZip, 'futuro.zip');
    expect(pFuture.canRestore).toBe(false);
    expect(pFuture.errors[0]).toMatch(/mais novo/i);

    // Valor monetário em float dentro de backup v2 (espera centavos inteiros)
    const badMoneyManifest = { ...futureManifest, formatVersion: 1, stores: ['expenses'], recordCounts: { expenses: 1 } };
    const badMoneyZip = await createZipBlob([
      { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(badMoneyManifest)) },
      { name: 'data/expenses.json', data: new TextEncoder().encode(JSON.stringify([{ id: 'e1', vehicleId: 'v1', amount: 12.34 }])) },
    ]);
    const pBadMoney = await inspectBackupZip(badMoneyZip, 'bad-money.zip');
    expect(pBadMoney.canRestore).toBe(false);
    expect(pBadMoney.errors.some((e) => /centavos inteiros/i.test(e))).toBe(true);

    // Mídia ausente no ZIP
    const missingBlobManifest = { ...futureManifest, formatVersion: 1, stores: ['media'], recordCounts: { media: 1 } };
    const missingBlobZip = await createZipBlob([
      { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(missingBlobManifest)) },
      { name: 'data/media.json', data: new TextEncoder().encode(JSON.stringify([{ id: 'm-missing', vehicleId: 'v1', mime: 'image/jpeg' }])) },
    ]);
    const pMissing = await inspectBackupZip(missingBlobZip, 'missing.zip');
    expect(pMissing.canRestore).toBe(false);
    expect(pMissing.errors.some((e) => /sem arquivo binário/i.test(e))).toBe(true);
  });

  it('suporta backup antigo v1 (reais) convertendo para centavos e avisa sobre tabela desconhecida', async () => {
    const legacyManifest = {
      app: BACKUP_APP_ID,
      formatVersion: 1,
      appVersion: '0.9.0',
      schemaVersion: 1,
      moneyUnit: 'reais',
      createdAt: '2026-10-01T10:00:00.000Z',
      stores: ['vehicles', 'expenses', 'tabelaFutura'],
      recordCounts: { vehicles: 1, expenses: 1, tabelaFutura: 1 },
      mediaCount: 0,
      mediaTotalBytes: 0,
      thumbCount: 0,
      missingMediaIds: [],
      orphanBlobIds: [],
      strippedSecrets: [],
      warnings: [],
    };
    const legacyZip = await createZipBlob([
      { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(legacyManifest)) },
      { name: 'data/vehicles.json', data: new TextEncoder().encode(JSON.stringify([{ id: 'v-leg', make: 'Chevrolet', model: 'Classic', year: 2013, purchaseValue: 19500.5 }])) },
      { name: 'data/expenses.json', data: new TextEncoder().encode(JSON.stringify([{ id: 'e-leg', vehicleId: 'v-leg', description: 'Óleo', amount: 149.99 }])) },
      { name: 'data/tabelaFutura.json', data: new TextEncoder().encode(JSON.stringify([{ id: 'x1' }])) },
    ]);

    const preview = await inspectBackupZip(legacyZip, 'v1.zip');
    expect(preview.canRestore).toBe(true);
    expect(preview.warnings.some((w) => /centavos inteiros/i.test(w))).toBe(true);
    expect(preview.warnings.some((w) => /tabelaFutura/.test(w))).toBe(true);

    await restoreFromPreview(preview);
    expect((await getOne<Vehicle>('vehicles', 'v-leg'))?.purchaseValue).toBe(1950050);
    expect((await getOne<Expense>('expenses', 'e-leg'))?.amount).toBe(14999);
  });

  it('preserva dados existentes se restauração for cancelada ou se a transação falhar', async () => {
    const existing = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013, version: 'Original' });
    await saveExpense(newExpense(existing.id, { description: 'Gasto existente', amount: 9900 }));

    // Cria backup válido com outro veículo
    const otherZip = await createZipBlob([
      {
        name: 'manifest.json',
        data: new TextEncoder().encode(
          JSON.stringify({
            app: BACKUP_APP_ID,
            formatVersion: 1,
            appVersion: '1.0.0',
            schemaVersion: 2,
            moneyUnit: 'cents',
            createdAt: new Date().toISOString(),
            stores: ['vehicles'],
            recordCounts: { vehicles: 1 },
            mediaCount: 0,
            mediaTotalBytes: 0,
            thumbCount: 0,
            missingMediaIds: [],
            orphanBlobIds: [],
            strippedSecrets: [],
            warnings: [],
          }),
        ),
      },
      {
        name: 'data/vehicles.json',
        data: new TextEncoder().encode(JSON.stringify([{ id: 'v-new', make: 'Fiat', model: 'Uno', year: 2010 }])),
      },
    ]);

    // 1. Apenas inspecionar (cancelamento): dados originais intactos
    const preview = await inspectBackupZip(otherZip, 'other.zip');
    expect(preview.canRestore).toBe(true);
    expect((await getOne<Vehicle>('vehicles', existing.id))?.version).toBe('Original');
    expect((await getAll<Expense>('expenses')).length).toBe(1);

    // 2. Simula falha no meio da transação atômica (registro sem keyPath 'id')
    const brokenPreview = {
      ...preview,
      stagedData: {
        ...preview.stagedData,
        expenses: [{ description: 'Sem ID — causa falha no IDB!' }],
      },
    };
    await expect(restoreFromPreview(brokenPreview)).rejects.toThrow();

    // Rollback total: dados originais continuam 100% preservados
    expect((await getOne<Vehicle>('vehicles', existing.id))?.version).toBe('Original');
    expect((await getAll<Expense>('expenses'))[0].description).toBe('Gasto existente');
    expect(await getOne('vehicles', 'v-new')).toBeUndefined();
  });
});
