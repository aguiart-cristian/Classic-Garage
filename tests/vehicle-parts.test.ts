import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getByVehicle, putOne } from '../src/db/idb';
import {
  completeActionItem,
  createVehicle,
  newActionItem,
  pinConfirmedPart,
  saveActionItem,
  saveInspectionItem,
} from '../src/db/repo';
import { resolveWorkshopSpecs } from '../src/lib/vehicle-specs';
import type { ConfirmedPart, InspectionItem, MediaRecord } from '../src/types';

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

describe('Workshop specs & confirmed parts registry', () => {
  it('merges saved workshop specs without inventing missing values', async () => {
    const v = await createVehicle({
      make: 'Chevrolet',
      model: 'Classic',
      workshopSpecs: {
        oilViscosity: '5W-30 API SN',
        oilCapacity: '3,5 L',
        frontTirePsi: '30 psi',
        rearTirePsi: '28 psi',
        frontWiperSize: '',
        rearWiperSize: '',
        headlightBulb: 'H4',
        tailBulb: '',
        coolantSpec: '',
        sparkPlugSpec: '',
      },
    });
    const specs = resolveWorkshopSpecs(v);
    expect(specs.oilViscosity).toBe('5W-30 API SN');
    expect(specs.frontWiperSize).toBe('');
  });

  it('pins confirmed parts without duplicating existing entries', async () => {
    const v = await createVehicle();

    const first = await pinConfirmedPart(v.id, {
      system: 'Motor',
      partName: 'Filtro de óleo',
      brand: 'Wega',
      oemCode: '93380421',
      aftermarketCode: 'WO-130',
    });
    expect(first.alreadyExisted).toBe(false);

    // Repeating same part with same code/brand returns existing record
    const dup = await pinConfirmedPart(v.id, {
      system: 'Motor',
      partName: 'filtro de óleo',
      brand: 'wega',
      aftermarketCode: 'wo-130',
    });
    expect(dup.alreadyExisted).toBe(true);
    expect(dup.part.id).toBe(first.part.id);

    const stored = await getByVehicle<ConfirmedPart>('confirmedParts', v.id);
    expect(stored.length).toBe(1);
  });

  it('pairs Before/After photos and pins confirmed part atomically on completeActionItem', async () => {
    const v = await createVehicle();
    const items = await getByVehicle<InspectionItem>('inspectionItems', v.id);
    const brakeItem = items.find((i) => i.name === 'Pastilhas de freio')!;
    await saveInspectionItem({ ...brakeItem, status: 'substituir', priority: 'critica' });

    const beforeMedia: MediaRecord = {
      id: 'm-before',
      vehicleId: v.id,
      kind: 'image',
      mime: 'image/webp',
      name: 'pastilha-gasta.webp',
      size: 5000,
      width: 800,
      height: 600,
      duration: null,
      description: 'Pastilha gasta',
      takenAt: '2026-12-01',
      phase: 'antes',
      categoryId: brakeItem.categoryId,
      refs: [`inspection:${brakeItem.id}`],
      tags: ['avaria'],
      hasThumb: false,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    const afterMedia: MediaRecord = {
      ...beforeMedia,
      id: 'm-after',
      name: 'pastilha-nova.webp',
      phase: 'depois',
      tags: ['peca-nova'],
      refs: [],
      createdAt: '2026-12-20T10:00:00Z',
    };
    await putOne('media', beforeMedia);
    await putOne('media', afterMedia);

    const action = await saveActionItem(
      newActionItem(v.id, {
        title: 'Troca de pastilhas dianteiras',
        category: 'Freios',
        priority: 'safety',
        linkedInspectionItemIds: [brakeItem.id],
        partName: 'Pastilha dianteira',
        partBrand: 'Cobreq',
        partCode: 'N-1402',
      }),
    );

    const res = await completeActionItem(action.id, {
      completedMileageKm: 121000,
      finalPaidCents: 28000,
      afterMediaId: 'm-after',
      pinPart: {
        system: 'Freios',
        partName: 'Pastilha dianteira',
        brand: 'Cobreq',
        aftermarketCode: 'N-1402',
      },
    });

    expect(res.pairedComparison).not.toBeNull();
    expect(res.pairedComparison?.beforeMediaId).toBe('m-before');
    expect(res.pairedComparison?.afterMediaId).toBe('m-after');
    expect(res.pinnedPart?.aftermarketCode).toBe('N-1402');

    const parts = await getByVehicle<ConfirmedPart>('confirmedParts', v.id);
    expect(parts.length).toBe(1);
  });
});
