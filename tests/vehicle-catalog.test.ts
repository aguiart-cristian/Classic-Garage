import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INSPECTION_CATALOG, parseCatalogItem } from '../src/data/inspectionCatalog';
import { getDiagnosticOptionsForItem } from '../src/data/inspectionDiagnostics';
import { DB_NAME, closeDB, getByVehicle, getOne, putOne } from '../src/db/idb';
import {
  createVehicleFromProfile,
  ensureInitialData,
  listVehicles,
  newCategory,
  newInspectionItem,
  saveInspectionItem,
  selectActiveVehicle,
  updateVehicleProfile,
} from '../src/db/repo';
import {
  CLASSIC_LS_2013_EQUIPMENT,
  countCatalogItems,
  createDefaultVehicleProfile,
  filterCatalogForVehicle,
} from '../src/lib/catalog-filter';
import {
  clearCarLookupCache,
  getCachedCarLookup,
  lookupCarSpec,
  normalizeCarQuery,
  setCachedCarLookup,
} from '../src/services/carLookup';
import type {
  CarLookupResult as LookupResult,
  InspectionCategory as InspCat,
  InspectionItem as InspItem,
  VehicleProfile as VProfile,
} from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

function collectFilteredNames(profile: VProfile): string[] {
  return filterCatalogForVehicle(INSPECTION_CATALOG, profile).flatMap((c) =>
    c.items.map((raw) => parseCatalogItem(raw).name),
  );
}

beforeEach(async () => {
  clearCarLookupCache();
  await closeDB();
  await deleteDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Normalização de busca e cache local de ficha técnica', () => {
  it('normaliza acentos, maiúsculas e espaços extras de forma consistente', () => {
    expect(normalizeCarQuery('  Gol   G5 1.6  Power  2011 ')).toBe('gol g5 1.6 power 2011');
    expect(normalizeCarQuery('Corolla XEi Automático 2015')).toBe('corolla xei automatico 2015');
    expect(normalizeCarQuery('Citröen C3 Exclusíve 2012')).toBe('citroen c3 exclusive 2012');
  });

  it('salva e recupera resultados no cache local evitando novas requisições', async () => {
    const sample: LookupResult = {
      brand: 'Volkswagen',
      model: 'Gol',
      version: 'G5 1.6 Power',
      year: 2011,
      engine: '1.6 8V EA111',
      fuel: 'Flex',
      transmission: 'manual',
      timingSystem: 'belt',
      equipment: {
        hasAC: true,
        hasFrontPowerWindows: true,
        hasRearPowerWindows: false,
        hasPowerLocks: true,
        hasRemoteControl: true,
        hasAlarm: true,
        hasABS: false,
        hasUsbCharger: false,
        hasFoldingRearSeat: true,
        hasHubcaps: false,
        hasSparkPlugWires: true,
      },
      summary: 'Versão Power costuma trazer direção hidráulica, travas e vidros dianteiros.',
    };

    setCachedCarLookup('Gol G5 1.6 Power 2011', sample);
    expect(getCachedCarLookup('  gol   g5 1.6 POWER 2011 ')).toEqual(sample);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await lookupCarSpec('GOL G5 1.6 Power 2011');
    expect(res.fallbackManual).toBe(false);
    expect(res.source).toBe('local-cache');
    expect(res.data?.model).toBe('Gol');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('retorna fallbackManual amigável quando a API não está disponível ou responde em modo manual', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ fallbackManual: true, reason: 'Chave Gemini ausente.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await lookupCarSpec('Uno Mille 2010');
    expect(res.fallbackManual).toBe(true);
    expect(res.reason).toContain('Chave Gemini');
  });
});

describe('Filtro dinâmico do catálogo (filterCatalogForVehicle)', () => {
  it('adapta corretamente o Classic LS 2013 (vidro elétrico só na frente, manual atrás, sem trava elétrica e sem ABS)', () => {
    const classic = createDefaultVehicleProfile({
      id: 'classic-2013',
      brand: 'Chevrolet',
      model: 'Classic',
      version: 'LS',
      year: 2013,
      engine: '1.0 VHC-E',
      transmission: 'manual',
      timingSystem: 'belt',
      equipment: { ...CLASSIC_LS_2013_EQUIPMENT },
    });

    const filtered = filterCatalogForVehicle(INSPECTION_CATALOG, classic);
    const names = collectFilteredNames(classic);

    expect(filtered.length).toBe(15);
    expect(countCatalogItems(filtered)).toBe(203);

    // Mantém vidros mistos devidamente identificados
    expect(names).toContain('Botões dos vidros elétricos (dianteiros)');
    expect(names).toContain('Manivelas dos vidros manuais (traseiros)');
    expect(names).toContain('Vidros elétricos (dianteiros)');

    // Mantém itens presentes no Classic LS
    expect(names).toContain('Ar-condicionado');
    expect(names).toContain('Pedal da embreagem');
    expect(names).toContain('Cabos de vela');
    expect(names).toContain('Calotas');

    // Oculta itens ausentes
    expect(names).not.toContain('Trava elétrica');
    expect(names).not.toContain('Controles remotos');
    expect(names).not.toContain('Alarme');
    expect(names).not.toContain('ABS');
    expect(names).not.toContain('Carregador USB');
    expect(names).not.toContain('Rebatimento do banco traseiro');
  });

  it('adapta um carro automático completo com corrente de comando e vidros elétricos nas 4 portas', () => {
    const corolla: VProfile = {
      id: 'corolla-2015',
      brand: 'Toyota',
      model: 'Corolla',
      version: 'XEi',
      year: 2015,
      engine: '2.0 Dual VVT-i',
      fuel: 'Flex',
      transmission: 'automatic',
      timingSystem: 'chain',
      equipment: {
        hasAC: true,
        hasFrontPowerWindows: true,
        hasRearPowerWindows: true,
        hasPowerLocks: true,
        hasRemoteControl: true,
        hasAlarm: true,
        hasABS: true,
        hasUsbCharger: true,
        hasFoldingRearSeat: true,
        hasHubcaps: false,
        hasSparkPlugWires: false,
      },
      createdAt: new Date().toISOString(),
    };

    const filtered = filterCatalogForVehicle(INSPECTION_CATALOG, corolla);
    const names = collectFilteredNames(corolla);

    // Oculta itens que não existem nesse carro
    expect(names).not.toContain('Pedal da embreagem');
    expect(names).not.toContain('Cabos de vela');
    expect(names).not.toContain('Manivelas dos vidros manuais');
    expect(names).not.toContain('Manivelas dos vidros manuais (traseiros)');
    expect(names).not.toContain('Calotas');

    // Mantém vidros elétricos sem sufixo restritivo e inclui opcionais
    expect(names).toContain('Botões dos vidros elétricos');
    expect(names).toContain('Vidros elétricos');
    expect(names).toContain('ABS');
    expect(names).toContain('Trava elétrica');
    expect(names).toContain('Alarme');
    expect(names).toContain('Controles remotos');
    expect(names).toContain('Carregador USB');
    expect(names).toContain('Rebatimento do banco traseiro');

    // Hint de correias adaptado para corrente de comando
    const motorCat = filtered.find((c) => c.key === 'motor')!;
    const correiasRaw = motorCat.items.find((raw) => raw.startsWith('Correias'));
    expect(correiasRaw).toContain('corrente de comando');

    // Todos os itens filtrados continuam com diagnóstico técnico específico (nunca genérico)
    const missingDiag: string[] = [];
    for (const cat of filtered) {
      for (const raw of cat.items) {
        const parsed = parseCatalogItem(raw);
        const { matchedCatalog } = getDiagnosticOptionsForItem(parsed.name, cat.key);
        if (!matchedCatalog) missingDiag.push(`${cat.key}:${parsed.name}`);
      }
    }
    expect(missingDiag).toEqual([]);
  });

  it('oculta vidros elétricos e ar-condicionado em carro básico com 4 vidros manuais', () => {
    const basic: VProfile = {
      id: 'uno-basico',
      brand: 'Fiat',
      model: 'Uno',
      version: 'Mille Fire',
      year: 2008,
      engine: '1.0 8V',
      fuel: 'Flex',
      transmission: 'manual',
      timingSystem: 'belt',
      equipment: {
        hasAC: false,
        hasFrontPowerWindows: false,
        hasRearPowerWindows: false,
        hasPowerLocks: false,
        hasRemoteControl: false,
        hasAlarm: false,
        hasABS: false,
        hasUsbCharger: false,
        hasFoldingRearSeat: true,
        hasHubcaps: true,
        hasSparkPlugWires: true,
      },
      createdAt: new Date().toISOString(),
    };

    const names = collectFilteredNames(basic);
    expect(names).not.toContain('Ar-condicionado');
    expect(names).not.toContain('Botões dos vidros elétricos');
    expect(names).not.toContain('Botões dos vidros elétricos (dianteiros)');
    expect(names).not.toContain('Vidros elétricos');
    expect(names).toContain('Manivelas dos vidros manuais');
    expect(names).toContain('Rebatimento do banco traseiro');
  });
});

describe('Repositório multi-veículos e preservação de inspeções', () => {
  it('cria múltiplos veículos com checklists independentes, alterna o veículo ativo e preserva avaliações ao ajustar equipamentos', async () => {
    const { vehicle: classic } = await ensureInitialData();
    const classicItems = await getByVehicle<InspItem>('inspectionItems', classic.id);
    expect(classicItems.length).toBe(203);

    // Cria um segundo carro automático com ABS e trava elétrica
    const corolla = await createVehicleFromProfile({
      nickname: 'Corolla da família',
      brand: 'Toyota',
      model: 'Corolla',
      version: 'XEi',
      year: 2015,
      engine: '2.0 16V',
      fuel: 'Flex',
      transmission: 'automatic',
      timingSystem: 'chain',
      equipment: {
        hasAC: true,
        hasFrontPowerWindows: true,
        hasRearPowerWindows: true,
        hasPowerLocks: true,
        hasRemoteControl: true,
        hasAlarm: true,
        hasABS: true,
        hasUsbCharger: true,
        hasFoldingRearSeat: true,
        hasHubcaps: false,
        hasSparkPlugWires: false,
      },
    });

    const allVehicles = await listVehicles();
    expect(allVehicles.length).toBe(2);

    const corollaItems = await getByVehicle<InspItem>('inspectionItems', corolla.id);
    expect(corollaItems.some((i) => i.name === 'Pedal da embreagem')).toBe(false);
    expect(corollaItems.some((i) => i.name === 'ABS')).toBe(true);
    expect(corollaItems.some((i) => i.name === 'Trava elétrica')).toBe(true);

    // Avalia o item ABS no Corolla e depois desmarca ABS ao editar o perfil:
    // item já avaliado deve ser preservado (não destrutivo), enquanto um item não avaliado (Alarme) é removido
    const absItem = corollaItems.find((i) => i.name === 'ABS')!;
    await saveInspectionItem({ ...absItem, status: 'bom', diagnostics: ['funcionando sem luz de alerta'] });

    const editRes = await updateVehicleProfile(corolla.id, {
      nickname: 'Corolla da família',
      brand: 'Toyota',
      model: 'Corolla',
      version: 'XEi',
      year: 2015,
      engine: '2.0 16V',
      fuel: 'Flex',
      transmission: 'automatic',
      timingSystem: 'chain',
      equipment: {
        hasAC: true,
        hasFrontPowerWindows: true,
        hasRearPowerWindows: true,
        hasPowerLocks: true,
        hasRemoteControl: true,
        hasAlarm: false,
        hasABS: false,
        hasUsbCharger: true,
        hasFoldingRearSeat: true,
        hasHubcaps: false,
        hasSparkPlugWires: false,
      },
    });

    expect(editRes.removed).toBe(1); // Removeu apenas Alarme (não avaliado)
    const afterItems = await getByVehicle<InspItem>('inspectionItems', corolla.id);
    expect(afterItems.some((i) => i.name === 'Alarme')).toBe(false);
    const preservedAbs = await getOne<InspItem>('inspectionItems', absItem.id);
    expect(preservedAbs?.status).toBe('bom');

    // Volta para o Classic LS 2013 sem afetar seus dados
    const settingsAfterSwitch = await selectActiveVehicle(classic.id);
    expect(settingsAfterSwitch.activeVehicleId).toBe(classic.id);
    expect((await getByVehicle<InspItem>('inspectionItems', classic.id)).length).toBe(203);
  });

  it('vincula inspeções legadas sem vehicleId ao veículo padrão durante ensureInitialData', async () => {
    const legacyCat = newCategory('', { id: 'legacy-cat', name: 'Categoria Legada' });
    const legacyItem = newInspectionItem('', 'legacy-cat', {
      id: 'legacy-item',
      name: 'Item Legado',
      status: 'bom',
    });
    await putOne('inspectionCategories', legacyCat);
    await putOne('inspectionItems', legacyItem);

    const { vehicle } = await ensureInitialData();
    const repairedCat = await getOne<InspCat>('inspectionCategories', 'legacy-cat');
    const repairedItem = await getOne<InspItem>('inspectionItems', 'legacy-item');

    expect(repairedCat?.vehicleId).toBe(vehicle.id);
    expect(repairedItem?.vehicleId).toBe(vehicle.id);
    expect(repairedItem?.status).toBe('bom');
  });
});
