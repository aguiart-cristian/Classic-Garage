import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from '../api/_utils/auth';
import handler, {
  parseJsonFromGemini,
  resetServerLookupState,
  sanitizeLookupPayload,
} from '../api/car-lookup';
import { INSPECTION_CATALOG, parseCatalogItem } from '../src/data/inspectionCatalog';
import { getDiagnosticOptionsForItem } from '../src/data/inspectionDiagnostics';
import { DB_NAME, closeDB, getAll, getByVehicle, getOne, putOne } from '../src/db/idb';
import {
  createVehicle,
  createVehicleFromProfile,
  deleteVehicle,
  ensureInitialData,
  getSettings,
  getVehicleEquipment,
  listVehicles,
  newCategory,
  newExpense,
  newInspectionItem,
  saveExpense,
  saveInspectionItem,
  saveVehicleEquipment,
  selectActiveVehicle,
  updateVehicleProfile,
} from '../src/db/repo';
import { UNIFIED_EQUIPMENT_REGISTRY, resolveVehicleEquipmentFlags } from '../src/lib/equipment';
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
  Expense,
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

const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env;
const TEST_SESSION_SECRET = '9'.repeat(64);
let prevSessionSecret: string | undefined;

function authCookieHeader(): string {
  const { token } = createSessionToken(TEST_SESSION_SECRET);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

beforeEach(async () => {
  prevSessionSecret = nodeEnv?.SESSION_SECRET;
  if (nodeEnv) nodeEnv.SESSION_SECRET = TEST_SESSION_SECRET;
  clearCarLookupCache();
  resetServerLookupState();
  await closeDB();
  await deleteDatabase();
});

afterEach(() => {
  if (nodeEnv) {
    if (prevSessionSecret === undefined) delete nodeEnv.SESSION_SECRET;
    else nodeEnv.SESSION_SECRET = prevSessionSecret;
  }
  vi.restoreAllMocks();
});

describe('Normalização, parse de IA e cache de ficha técnica', () => {
  it('normaliza acentos, maiúsculas e espaços extras de forma consistente', () => {
    expect(normalizeCarQuery('  Gol   G5 1.6  Power  2011 ')).toBe('gol g5 1.6 power 2011');
    expect(normalizeCarQuery('Corolla XEi Automático 2015')).toBe('corolla xei automatico 2015');
    expect(normalizeCarQuery('Citröen C3 Exclusíve 2012')).toBe('citroen c3 exclusive 2012');
  });

  it('remove blocos markdown ```json ... ``` e valida payload retornado pelo Gemini', () => {
    const rawFromGemini = '```json\n{"brand":"Volkswagen","model":"Gol","version":"G5 Power","year":"2011","engine":"1.6 8V","fuel":"Flex","transmission":"manual","timingSystem":"belt","equipment":{"hasAC":true,"hasFrontPowerWindows":true,"hasRearPowerWindows":false,"hasPowerLocks":true,"hasABS":false,"hasSparkPlugWires":true},"summary":"Versão Power."}\n```';
    const parsed = parseJsonFromGemini(rawFromGemini);
    expect(parsed).not.toBeNull();

    const sanitized = sanitizeLookupPayload(parsed!);
    expect(sanitized).not.toBeNull();
    expect(sanitized?.brand).toBe('Volkswagen');
    expect(sanitized?.model).toBe('Gol');
    expect(sanitized?.year).toBe(2011);
    expect(sanitized?.equipment.hasAC).toBe(true);
    expect(sanitized?.equipment.hasRearPowerWindows).toBe(false);

    // Payload incompleto (sem model) deve ser rejeitado
    expect(sanitizeLookupPayload({ brand: 'VW' })).toBeNull();
  });

  it('handler da Vercel lê body como string JSON e nunca grava fallback/erro no cache', async () => {
    const makeRes = () => {
      let statusCode = 0;
      let payload: unknown = null;
      const res = {
        status(code: number) {
          statusCode = code;
          return res;
        },
        setHeader() {},
        json(data: unknown) {
          payload = data;
        },
      };
      return { res, getResult: () => ({ statusCode, payload: payload as Record<string, unknown> }) };
    };

    // Sem GEMINI_API_KEY configurada -> fallbackManual com motivo real e sem cachear erro
    const prevKey = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
      ?.GEMINI_API_KEY;
    if ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env) {
      delete (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env.GEMINI_API_KEY;
    }

    try {
      const r1 = makeRes();
      await handler(
        {
          method: 'POST',
          body: JSON.stringify({ query: 'Fiat Uno Mille 2010' }),
          headers: { 'x-real-ip': '1.1.1.1', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        r1.res,
      );
      expect(r1.getResult().statusCode).toBe(503);
      expect(r1.getResult().payload.fallbackManual).toBe(true);
      expect(r1.getResult().payload.code).toBeUndefined();
      expect(String(r1.getResult().payload.reason)).not.toContain('GEMINI_API_KEY');
      expect(String(r1.getResult().payload.reason)).not.toContain('Vercel');

      // Segunda chamada continua indo ao fluxo normal (não devolve cached: true para erro)
      const r2 = makeRes();
      await handler(
        {
          method: 'POST',
          body: { query: 'Fiat Uno Mille 2010' },
          headers: { 'x-real-ip': '1.1.1.1', 'content-type': 'application/json', cookie: authCookieHeader() },
        },
        r2.res,
      );
      expect(r2.getResult().statusCode).toBe(503);
      expect(r2.getResult().payload.fallbackManual).toBe(true);
      expect(r2.getResult().payload.cached).toBeUndefined();
    } finally {
      if (prevKey !== undefined && (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env) {
        (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env.GEMINI_API_KEY = prevKey;
      }
    }
  });

  it('salva e recupera resultados válidos no cache local evitando novas requisições', async () => {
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

  it('retorna fallbackManual com motivo/status real e nunca grava erro no cache local', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ fallbackManual: true, httpStatus: 403, reason: 'Chave recusada.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await lookupCarSpec('Uno Mille 2010');
    expect(res.fallbackManual).toBe(true);
    expect(res.httpStatus).toBe(403);
    expect(res.reason).toContain('Chave recusada');
    expect(getCachedCarLookup('Uno Mille 2010')).toBeNull();
  });

  it('parseia resposta de sucesso da API /api/car-lookup e armazena no cache local', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          fallbackManual: false,
          cached: false,
          brand: 'Honda',
          model: 'Fit',
          version: 'LX',
          year: 2014,
          engine: '1.4 i-VTEC',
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
          summary: 'Fit LX 2014 traz ABS, 4 vidros elétricos e corrente de comando.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await lookupCarSpec('Honda Fit LX 2014');
    expect(res.fallbackManual).toBe(false);
    expect(res.source).toBe('api');
    expect(res.data?.brand).toBe('Honda');
    expect(res.data?.transmission).toBe('automatic');
    expect(getCachedCarLookup('honda fit lx 2014')?.model).toBe('Fit');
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

    expect(names).toContain('Botões dos vidros elétricos (dianteiros)');
    expect(names).toContain('Manivelas dos vidros manuais (traseiros)');
    expect(names).toContain('Vidros elétricos (dianteiros)');
    expect(names).toContain('Ar-condicionado');
    expect(names).toContain('Pedal da embreagem');
    expect(names).toContain('Cabos de vela');
    expect(names).toContain('Calotas');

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

    expect(names).not.toContain('Pedal da embreagem');
    expect(names).not.toContain('Cabos de vela');
    expect(names).not.toContain('Manivelas dos vidros manuais');
    expect(names).not.toContain('Manivelas dos vidros manuais (traseiros)');
    expect(names).not.toContain('Calotas');

    expect(names).toContain('Botões dos vidros elétricos');
    expect(names).toContain('Vidros elétricos');
    expect(names).toContain('ABS');
    expect(names).toContain('Trava elétrica');
    expect(names).toContain('Alarme');
    expect(names).toContain('Controles remotos');
    expect(names).toContain('Carregador USB');
    expect(names).toContain('Rebatimento do banco traseiro');

    const motorCat = filtered.find((c) => c.key === 'motor')!;
    const correiasRaw = motorCat.items.find((raw) => raw.startsWith('Correias'));
    expect(correiasRaw).toContain('corrente de comando');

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

describe('Primeiro acesso vazio, migração legada e exclusão segura de veículos', () => {
  it('começa com a garagem vazia em um banco novo (sem criar Classic automaticamente)', async () => {
    const { settings, vehicle } = await ensureInitialData();
    expect(vehicle).toBeNull();
    expect(settings.activeVehicleId).toBeNull();
    expect(await listVehicles()).toEqual([]);
  });

  it('vincula inspeções legadas sem vehicleId ao Classic LS 2013 durante ensureInitialData sem perda', async () => {
    const legacyCat = newCategory('', { id: 'legacy-cat', name: 'Categoria Legada' });
    const legacyItem = newInspectionItem('', 'legacy-cat', {
      id: 'legacy-item',
      name: 'Item Legado',
      status: 'bom',
    });
    await putOne('inspectionCategories', legacyCat);
    await putOne('inspectionItems', legacyItem);

    const { vehicle, settings } = await ensureInitialData();
    expect(vehicle).not.toBeNull();
    expect(vehicle?.make).toBe('Chevrolet');
    expect(vehicle?.model).toBe('Classic');
    expect(settings.activeVehicleId).toBe(vehicle?.id);

    const repairedCat = await getOne<InspCat>('inspectionCategories', 'legacy-cat');
    const repairedItem = await getOne<InspItem>('inspectionItems', 'legacy-item');

    expect(repairedCat?.vehicleId).toBe(vehicle?.id);
    expect(repairedItem?.vehicleId).toBe(vehicle?.id);
    expect(repairedItem?.status).toBe('bom');
  });

  it('cria múltiplos veículos, preserva avaliações ao editar equipamentos e exclui em cascata atualizando o veículo ativo', async () => {
    const classic = await createVehicle({
      make: 'Chevrolet',
      model: 'Classic',
      version: 'LS',
      year: 2013,
      equipmentProfile: { ...CLASSIC_LS_2013_EQUIPMENT },
    });
    await selectActiveVehicle(classic.id);
    expect((await getByVehicle<InspItem>('inspectionItems', classic.id)).length).toBe(203);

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

    // Adiciona uma despesa ao Corolla para verificar exclusão em cascata completa
    await saveExpense(newExpense(corolla.id, { description: 'Revisão 60 mil km', amount: 85000 }));

    const allVehicles = await listVehicles();
    expect(allVehicles.length).toBe(2);

    const corollaItems = await getByVehicle<InspItem>('inspectionItems', corolla.id);
    expect(corollaItems.some((i) => i.name === 'Pedal da embreagem')).toBe(false);
    expect(corollaItems.some((i) => i.name === 'ABS')).toBe(true);

    // Avalia ABS e depois desmarca ABS e Alarme: ABS avaliado permanece; Alarme não avaliado sai
    const absItem = corollaItems.find((i) => i.name === 'ABS')!;
    const absDef = getDiagnosticOptionsForItem('ABS').definition;
    await saveInspectionItem({ ...absItem, status: 'bom', diagnostics: [absDef.normal] });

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
    expect(editRes.removed).toBe(1);
    expect((await getOne<InspItem>('inspectionItems', absItem.id))?.status).toBe('bom');

    // Exclui o Corolla (que é o veículo ativo) -> deve limpar todos os dados dele e ativar o Classic
    const del1 = await deleteVehicle(corolla.id);
    expect(del1.remainingCount).toBe(1);
    expect(del1.nextActiveVehicleId).toBe(classic.id);
    expect((await getSettings()).activeVehicleId).toBe(classic.id);
    expect((await getByVehicle<InspItem>('inspectionItems', corolla.id)).length).toBe(0);
    expect((await getByVehicle<InspCat>('inspectionCategories', corolla.id)).length).toBe(0);
    expect((await getByVehicle<Expense>('expenses', corolla.id)).length).toBe(0);
    // Dados do Classic permanecem intactos
    expect((await getByVehicle<InspItem>('inspectionItems', classic.id)).length).toBe(203);

    // Exclui o último carro da garagem -> activeVehicleId vira null para acionar tela de boas-vindas
    const del2 = await deleteVehicle(classic.id);
    expect(del2.remainingCount).toBe(0);
    expect(del2.nextActiveVehicleId).toBeNull();
    expect((await getSettings()).activeVehicleId).toBeNull();
    expect((await listVehicles()).length).toBe(0);
    expect((await getAll<InspItem>('inspectionItems')).length).toBe(0);
  });
});

describe('Registro unificado de equipamentos no IndexedDB (vehicleEquipment)', () => {
  it('mantém Meu veículo e o modal de inspeção sincronizados pela mesma fonte de verdade', async () => {
    expect(UNIFIED_EQUIPMENT_REGISTRY.length).toBe(11);
    expect(Object.isFrozen(UNIFIED_EQUIPMENT_REGISTRY)).toBe(true);

    const vehicle = await createVehicleFromProfile({
      brand: 'Chevrolet',
      model: 'Classic',
      version: 'LS',
      year: 2013,
      engine: '1.0 VHC-E',
      fuel: 'Flex',
      transmission: 'manual',
      timingSystem: 'belt',
      equipment: { ...CLASSIC_LS_2013_EQUIPMENT },
    });

    const initialRecord = await getVehicleEquipment(vehicle.id);
    expect(initialRecord).toBeDefined();
    expect(initialRecord?.flags.hasAC).toBe(true);

    // Disable A/C via saveVehicleEquipment (same path used by Meu veículo)
    const disabled = await saveVehicleEquipment(vehicle.id, {
      ...initialRecord!.flags,
      hasAC: false,
    });
    expect(disabled.record.flags.hasAC).toBe(false);
    expect(disabled.removed).toBe(1);
    expect(disabled.vehicle.missingEquipment).toContain('ar-condicionado');
    expect(disabled.vehicle.equipment).not.toContain('ar-condicionado');

    const afterDisable = await getByVehicle<InspItem>('inspectionItems', vehicle.id);
    expect(afterDisable.some((i) => i.name === 'Ar-condicionado')).toBe(false);

    // Re-enable A/C via updateVehicleProfile (same path used by Inspection modal)
    const modalUpdated = await updateVehicleProfile(vehicle.id, {
      brand: 'Chevrolet',
      model: 'Classic',
      version: 'LS',
      year: 2013,
      engine: '1.0 VHC-E',
      fuel: 'Flex',
      transmission: 'manual',
      timingSystem: 'belt',
      equipment: {
        ...disabled.record.flags,
        hasAC: true,
      },
    });
    expect(modalUpdated.added).toBe(1);

    const syncedRecord = await getVehicleEquipment(vehicle.id);
    expect(syncedRecord?.flags.hasAC).toBe(true);
    expect(resolveVehicleEquipmentFlags(modalUpdated.vehicle, syncedRecord).hasAC).toBe(true);
    expect(modalUpdated.vehicle.equipment).toContain('ar-condicionado');
    expect(modalUpdated.vehicle.missingEquipment).not.toContain('ar-condicionado');

    const afterEnable = await getByVehicle<InspItem>('inspectionItems', vehicle.id);
    expect(afterEnable.some((i) => i.name === 'Ar-condicionado')).toBe(true);

    // Deleting the vehicle also removes its vehicleEquipment record
    await deleteVehicle(vehicle.id);
    expect(await getVehicleEquipment(vehicle.id)).toBeUndefined();
  });
});
