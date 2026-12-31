import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne, putOne } from '../src/db/idb';
import {
  createVehicle,
  deleteMediaComparison,
  newMediaComparison,
  saveMediaComparison,
} from '../src/db/repo';
import {
  filterAndSortMedia,
  findBeforeMediaForInspection,
  findBrokenComparisonIds,
  groupMediaByTimeline,
  resolveMediaOrigins,
  uniqueMediaById,
  validateComparisonSelection,
} from '../src/lib/gallery';
import { createZipBlob } from '../src/lib/zip';
import {
  BACKUP_APP_ID,
  exportBackup,
  inspectBackupZip,
  restoreFromPreview,
} from '../src/services/backup';
import { deleteMedia, detachMediaFromRef, updateMedia } from '../src/services/media';
import type { MediaBlob, MediaComparison, MediaRecord } from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

async function seedMedia(
  vehicleId: string,
  id: string,
  partial: Partial<MediaRecord> = {},
): Promise<MediaRecord> {
  const kind = partial.kind ?? 'image';
  const rec: MediaRecord = {
    id,
    vehicleId,
    kind,
    mime: kind === 'video' ? 'video/mp4' : 'image/jpeg',
    name: `${id}.${kind === 'video' ? 'mp4' : 'jpg'}`,
    size: 50,
    width: 800,
    height: 600,
    duration: kind === 'video' ? 12 : null,
    description: `Mídia ${id}`,
    notes: '',
    takenAt: '2026-12-10',
    phase: 'geral',
    categoryId: '',
    refs: [],
    hasThumb: false,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...partial,
  };
  await putOne('media', rec);
  await putOne('mediaBlobs', { id, blob: new Blob([new Uint8Array([1, 2, 3, id.length])], { type: rec.mime }) });
  return rec;
}

beforeEach(async () => {
  await closeDB();
  await deleteDatabase();
});

describe('Galeria — filtros, timeline e ausência de duplicatas', () => {
  it('deduplica por ID, filtra por categoria/tipo/data/vínculo e ordena timeline', async () => {
    const m1 = await seedMedia('v1', 'm1', { takenAt: '2026-12-01', phase: 'antes', categoryId: 'cat-1', refs: ['inspection:i1'], description: 'Farol opaco' });
    const m2 = await seedMedia('v1', 'm2', { takenAt: '2026-12-15', phase: 'depois', categoryId: 'cat-1', refs: ['project:p1'], notes: 'Polimento finalizado' });
    const m3 = await seedMedia('v1', 'm3', { takenAt: '2026-12-10', kind: 'video', refs: ['maintenance:mt1'], description: 'Som do motor' });

    expect(uniqueMediaById([m1, m1, m2]).length).toBe(2);
    expect(filterAndSortMedia([m1, m2, m3], { kind: 'video' }).map((m) => m.id)).toEqual(['m3']);
    expect(filterAndSortMedia([m1, m2, m3], { categoryId: 'cat-1' }, 'oldest').map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(filterAndSortMedia([m1, m2, m3], { inspectionItemId: 'i1' }).map((m) => m.id)).toEqual(['m1']);
    expect(filterAndSortMedia([m1, m2, m3], { projectItemId: 'p1' }).map((m) => m.id)).toEqual(['m2']);
    expect(filterAndSortMedia([m1, m2, m3], { maintenanceId: 'mt1' }).map((m) => m.id)).toEqual(['m3']);
    expect(filterAndSortMedia([m1, m2, m3], { fromDate: '2026-12-05', toDate: '2026-12-12' }).map((m) => m.id)).toEqual(['m3']);
    expect(filterAndSortMedia([m1, m2, m3], { query: 'polimento' }).map((m) => m.id)).toEqual(['m2']);

    const sortedNewest = filterAndSortMedia([m1, m2, m3], {}, 'newest');
    const groups = groupMediaByTimeline(sortedNewest);
    expect(groups.map((g) => g.date)).toEqual(['2026-12-15', '2026-12-10', '2026-12-01']);
  });
});

describe('Metadados, comparações antes/depois e exclusão segura', () => {
  it('edita metadados sem duplicar Blob e protege fotos usadas em comparações salvas', async () => {
    const v = await createVehicle();
    const before = await seedMedia(v.id, 'b1', { phase: 'antes', refs: ['inspection:i1'] });
    const after = await seedMedia(v.id, 'a1', { phase: 'depois', refs: ['inspection:i1'] });
    const video = await seedMedia(v.id, 'vid1', { kind: 'video' });

    // Validação de comparação
    expect(validateComparisonSelection(before, before)).toBeTruthy();
    expect(validateComparisonSelection(before, video)).toBeTruthy();
    expect(validateComparisonSelection(before, after)).toBeNull();

    // Edita metadados mantendo identidade e contagem de Blobs
    await updateMedia({ ...before, description: 'Capô antes', notes: 'Riscos leves' });
    expect((await getOne<MediaRecord>('media', 'b1'))?.notes).toBe('Riscos leves');
    expect((await getAll<MediaBlob>('mediaBlobs')).length).toBe(3);

    // Salva comparação (não copia Blobs!)
    const cmp = await saveMediaComparison(
      newMediaComparison(v.id, { title: 'Polimento capô', beforeMediaId: before.id, afterMediaId: after.id }),
    );
    expect((await getAll<MediaBlob>('mediaBlobs')).length).toBe(3);

    // Desvincular da inspeção NÃO deve apagar o Blob pois a comparação ainda referencia b1!
    const det = await detachMediaFromRef('b1', 'inspection:i1');
    expect(det.deleted).toBe(false);
    expect(await getOne('mediaBlobs', 'b1')).toBeDefined();

    // Ao excluir a comparação, o último vínculo de b1 desaparece e agora pode ser removido
    await deleteMediaComparison(cmp.id);
    const det2 = await detachMediaFromRef('b1', 'inspection:i1');
    expect(det2.deleted).toBe(true);
    expect(await getOne('mediaBlobs', 'b1')).toBeUndefined();
  });

  it('deleteMedia limpa comparações associadas atomicamente', async () => {
    const v = await createVehicle();
    const b = await seedMedia(v.id, 'b2', { phase: 'antes' });
    const a = await seedMedia(v.id, 'a2', { phase: 'depois' });
    const cmp = await saveMediaComparison(newMediaComparison(v.id, { beforeMediaId: b.id, afterMediaId: a.id }));

    await deleteMedia(a.id);
    expect(await getOne('media', a.id)).toBeUndefined();
    expect(await getOne('mediaComparisons', cmp.id)).toBeUndefined();
    expect(await getOne('media', b.id)).toBeDefined();
  });

  it('preserva comparações e notas no backup/restauração e alerta sobre referências quebradas', async () => {
    const v = await createVehicle();
    const b = await seedMedia(v.id, 'cb1', { phase: 'antes', description: 'Antes', notes: 'Original' });
    const a = await seedMedia(v.id, 'ca1', { phase: 'depois', description: 'Depois', notes: 'Pronto' });
    const cmp = await saveMediaComparison(
      newMediaComparison(v.id, { title: 'Frente', beforeMediaId: b.id, afterMediaId: a.id, notes: 'Ótima evolução visual' }),
    );

    const exported = await exportBackup();
    await closeDB();
    await deleteDatabase();

    const preview = await inspectBackupZip(exported.blob, exported.filename);
    expect(preview.canRestore).toBe(true);
    await restoreFromPreview(preview);

    const rCmp = await getOne<MediaComparison>('mediaComparisons', cmp.id);
    expect(rCmp?.title).toBe('Frente');
    expect(rCmp?.notes).toBe('Ótima evolução visual');
    expect((await getOne<MediaRecord>('media', 'cb1'))?.notes).toBe('Original');
    expect((await getAll<MediaBlob>('mediaBlobs')).length).toBe(2);

    // Detecta comparação quebrada
    expect(findBrokenComparisonIds([rCmp!], [b])).toEqual([cmp.id]);

    const brokenZip = await createZipBlob([
      {
        name: 'manifest.json',
        data: new TextEncoder().encode(
          JSON.stringify({
            app: BACKUP_APP_ID,
            formatVersion: 1,
            appVersion: '1.0.0',
            schemaVersion: 4,
            moneyUnit: 'cents',
            createdAt: new Date().toISOString(),
            stores: ['mediaComparisons'],
            recordCounts: { mediaComparisons: 1 },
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
        name: 'data/mediaComparisons.json',
        data: new TextEncoder().encode(JSON.stringify([{ id: 'cmp-x', vehicleId: 'v1', beforeMediaId: 'missing-1', afterMediaId: 'missing-2' }])),
      },
    ]);
    const brokenPreview = await inspectBackupZip(brokenZip, 'broken-cmp.zip');
    expect(brokenPreview.warnings.some((w) => /comparação/i.test(w))).toBe(true);
  });

  it('aggregates cross-module media origins, filters by tags, and finds before-repair defect photo', () => {
    const base: Omit<MediaRecord, 'id' | 'refs' | 'tags' | 'phase' | 'createdAt'> = {
      vehicleId: 'v1',
      kind: 'image',
      mime: 'image/webp',
      name: 'foto.webp',
      size: 1024,
      width: 800,
      height: 600,
      duration: null,
      description: '',
      takenAt: '2026-12-20',
      categoryId: '',
      hasThumb: true,
      updatedAt: '2026-12-20T12:00:00Z',
    };

    const mVeh: MediaRecord = { ...base, id: 'm1', refs: [], tags: ['frente'], phase: 'geral', createdAt: '2026-12-01T10:00:00Z' };
    const mInsp: MediaRecord = { ...base, id: 'm2', refs: ['inspection:i1'], tags: ['avaria'], phase: 'antes', createdAt: '2026-12-02T10:00:00Z' };
    const mMaint: MediaRecord = { ...base, id: 'm3', refs: ['maintenance:mt1'], tags: ['peca-nova'], phase: 'depois', createdAt: '2026-12-10T10:00:00Z' };
    const mFin: MediaRecord = { ...base, id: 'm4', refs: ['expense:e1'], tags: ['nota-fiscal'], phase: 'geral', createdAt: '2026-12-11T10:00:00Z' };

    expect(resolveMediaOrigins(mVeh, 'm1')).toEqual(['vehicle']);
    expect(resolveMediaOrigins(mInsp, 'm1')).toEqual(['inspection']);
    expect(resolveMediaOrigins(mMaint, 'm1')).toEqual(['maintenance']);
    expect(resolveMediaOrigins(mFin, 'm1')).toEqual(['finance']);

    const list = [mVeh, mInsp, mMaint, mFin];
    expect(filterAndSortMedia(list, { origin: 'finance' }, 'newest', 'm1').map((m) => m.id)).toEqual(['m4']);
    expect(filterAndSortMedia(list, { origin: 'vehicle' }, 'newest', 'm1').map((m) => m.id)).toEqual(['m1']);
    expect(filterAndSortMedia(list, { tag: 'peca-nova' }, 'newest', 'm1').map((m) => m.id)).toEqual(['m3']);

    // Finds defect photo linked to inspection item for automatic Before / After pairing
    expect(findBeforeMediaForInspection(list, ['i1'])?.id).toBe('m2');
    expect(findBeforeMediaForInspection(list, ['non-existent'])).toBeUndefined();
  });
});
