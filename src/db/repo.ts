/**
 * Repositório: regras de negócio sobre os dados (criar, atualizar, excluir,
 * relacionar registros e registrar atividades).
 */
import {
  atomic,
  deleteOne,
  getAll,
  getAllByIndex,
  getByVehicle,
  getOne,
  putMany,
  putOne,
  txUpdateRecords,
  type StoreName,
  VEHICLE_STORES,
  emitChange,
} from './idb';
import { INSPECTION_CATALOG, parseCatalogItem } from '../data/inspectionCatalog';
import { getDiagnosticOptionsForItem } from '../data/inspectionDiagnostics';
import {
  CLASSIC_LS_2013_EQUIPMENT,
  filterCatalogForVehicle,
  formatVehicleTitle,
  profileToVehicleFields,
  vehicleToProfile,
} from '../lib/catalog-filter';
import { inferActionPriorityFromTriage, type TriageItemView } from '../lib/workflow';
import { assertCents, formatBRL, maintenanceTotalCents, normalize, nowISO, todayISO, uid } from '../lib/utils';
import { addCycleMonth, computeCardCycleMonth, nextRecurringDate, splitCents } from '../lib/finance';
import { findBeforeMediaForInspection } from '../lib/gallery';
import {
  diffInspectionHistory,
  deriveStatusFromDiagnostics,
  formatItemDiagnosisSummary,
  makeHistoryEntry,
  readItemDiagnostics,
  sanitizeDiagnostics,
} from '../lib/inspection';
import { wouldCreateCycle } from '../lib/project-maintenance';
import { INSPECTION_STATUS, ISSUE_STATUSES, PROJECT_STATUS, labelOf } from '../data/options';
import type {
  ActionItem,
  ActionPlanConfig,
  ActionPlanMode,
  Activity,
  AnalysisRecommendation,
  AnalysisSession,
  AppSettings,
  Cents,
  ConfirmedPart,
  CreditCard,
  ElectricalFuseItem,
  ElectricalMetaRecord,
  ElectricalSchematicRecord,
  Expense,
  ExpenseCategory,
  FinanceAccount,
  FinanceCategory,
  FuelLog,
  ID,
  InspectionCategory,
  InspectionItem,
  InspectionSnapshot,
  MaintenanceLogEntry,
  MaintenanceRecord,
  MaintenanceType,
  MediaComparison,
  MediaRecord,
  ObdLog,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  Purchase,
  Recommendation,
  RecurringOperation,
  Reminder,
  TireEventRecord,
  TirePosition,
  TireRecord,
  Vehicle,
  VehicleEquipmentFlags,
  VehicleEquipmentRecord,
  VehicleProfile,
  VisualScanRecord,
  AIAnalysis,
  AnalysisDossierRecord,
  ChatThread,
  RefKey,
} from '../types';

/* ------------------------------------------------------------------ */
/* Configurações                                                       */
/* ------------------------------------------------------------------ */

export const DEFAULT_SETTINGS: AppSettings = {
  key: 'app',
  activeVehicleId: null,
  theme: 'escuro',
  accent: 'ambar',
  compactMode: false,
  optimizeImages: true,
  maxImageMB: 25,
  maxVideoMB: 300,
  preferences: ['equilibrado'],
  preferencesNotes: '',
  useBudgetInAI: false,
  budgetTotal: null,
  budgetMonthly: null,
  categoryBudgets: {},
  reminderLeadDays: 30,
  reminderLeadKm: 1000,
  tireAlignmentIntervalKm: 10000,
  ai: {
    provider: 'nenhum',
    apiKey: '',
    rememberKey: false,
    model: '',
    baseUrl: '',
    maxImages: 4,
    framesPerVideo: 4,
    imageMaxSide: 1280,
    temperature: 0.3,
    acceptedTerms: false,
  },
  lastBackupAt: '',
  onboarded: false,
};

/**
 * Legacy API key safety scrub: the application uses a centralized server-side Gemini key.
 * No personal API keys are ever stored in memory, IndexedDB, localStorage, sessionStorage, or backups.
 */
export async function getSettings(): Promise<AppSettings> {
  const s = await getOne<AppSettings>('settings', 'app');
  const hadPersistedKey = Boolean(s?.ai?.apiKey);
  const hadRememberFlag = Boolean(s?.ai?.rememberKey);

  const merged: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...(s || {}),
    ai: {
      ...DEFAULT_SETTINGS.ai,
      ...(s?.ai || {}),
      rememberKey: false,
      apiKey: '',
    },
  };

  // Migração de segurança: se algum registro legado continha chave ou rememberKey=true, apaga do IndexedDB
  if (s && (hadPersistedKey || hadRememberFlag)) {
    await putOne('settings', merged);
  }

  return merged;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const nextAi = { ...current.ai, ...(patch.ai || {}), apiKey: '', rememberKey: false };
  const next: AppSettings = { ...current, ...patch, key: 'app', ai: nextAi };
  next.budgetTotal = assertCents(next.budgetTotal, 'Orçamento total');
  next.budgetMonthly = assertCents(next.budgetMonthly, 'Orçamento mensal');
  if (next.categoryBudgets) {
    const validated: AppSettings['categoryBudgets'] = {};
    for (const [k, v] of Object.entries(next.categoryBudgets)) {
      if (v === undefined || v === null) continue;
      validated[k as keyof AppSettings['categoryBudgets']] = assertCents(v, `Orçamento (${k})`) ?? undefined;
    }
    next.categoryBudgets = validated;
  }

  await putOne('settings', next);
  return next;
}

/* ------------------------------------------------------------------ */
/* Atividades                                                          */
/* ------------------------------------------------------------------ */

const MAX_ACTIVITIES_PER_VEHICLE = 500;

export async function logActivity(vehicleId: ID, text: string, icon = 'dot', link = ''): Promise<void> {
  const a: Activity = { id: uid(), vehicleId, at: nowISO(), icon, text, link };
  await atomic(['activity'], (os) => {
    const store = os('activity');
    store.put(a);
    const req = store.index('vehicleId').getAll(vehicleId);
    req.onsuccess = () => {
      const list = req.result as Activity[];
      if (list.length <= MAX_ACTIVITIES_PER_VEHICLE) return;
      list.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
      const excess = list.length - MAX_ACTIVITIES_PER_VEHICLE;
      for (let i = 0; i < excess; i++) store.delete(list[i].id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Veículos                                                            */
/* ------------------------------------------------------------------ */

export function newVehicle(partial: Partial<Vehicle> = {}): Vehicle {
  const now = nowISO();
  return {
    id: uid(),
    make: 'Chevrolet',
    model: 'Classic',
    year: 2013,
    modelYear: null,
    version: '',
    engine: '',
    fuel: '',
    transmission: '',
    color: '',
    plate: '',
    vin: '',
    renavam: '',
    mileage: null,
    purchaseDate: '',
    purchaseValue: null,
    condition: '',
    projectPhase: 'avaliacao',
    notes: '',
    equipment: [],
    missingEquipment: [],
    mainPhotoId: null,
    confirmed: {},
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

/** Cria as categorias e itens de inspeção adaptados ao perfil do veículo. */
export function buildInspectionSeed(
  vehicleId: ID,
  profile?: VehicleProfile,
): { categories: InspectionCategory[]; items: InspectionItem[] } {
  const now = nowISO();
  const categories: InspectionCategory[] = [];
  const items: InspectionItem[] = [];
  const effectiveProfile = profile ?? vehicleToProfile(newVehicle({ id: vehicleId }));
  const filteredCatalog = filterCatalogForVehicle(INSPECTION_CATALOG, effectiveProfile);
  filteredCatalog.forEach((cat, ci) => {
    const c: InspectionCategory = {
      id: uid(),
      vehicleId,
      key: cat.key,
      name: cat.name,
      description: cat.description,
      icon: cat.icon,
      group: cat.group,
      order: ci,
      custom: false,
      createdAt: now,
      updatedAt: now,
    };
    categories.push(c);
    cat.items.forEach((raw, ii) => {
      const p = parseCatalogItem(raw);
      items.push(newInspectionItem(vehicleId, c.id, { name: p.name, hint: p.hint, conditional: p.conditional, order: ii, custom: false }));
    });
  });
  return { categories, items };
}

export function newInspectionItem(vehicleId: ID, categoryId: ID, partial: Partial<InspectionItem> = {}): InspectionItem {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    categoryId,
    name: '',
    hint: '',
    conditional: false,
    status: 'nao-avaliado',
    diagnostics: [],
    priority: '',
    description: '',
    notes: '',
    inspectedAt: '',
    completedAt: '',
    estimatedCost: null,
    actualCost: null,
    order: 999,
    custom: true,
    history: [],
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function createVehicle(partial: Partial<Vehicle> = {}): Promise<Vehicle> {
  const v = newVehicle(partial);
  v.purchaseValue = assertCents(v.purchaseValue, 'Valor de aquisição');
  const profile = vehicleToProfile(v);
  const seed = buildInspectionSeed(v.id, profile);
  const equipRecord: VehicleEquipmentRecord = {
    id: v.id,
    vehicleId: v.id,
    flags: { ...profile.equipment },
    updatedAt: v.updatedAt,
  };
  await atomic(['vehicles', 'vehicleEquipment', 'inspectionCategories', 'inspectionItems'], (os) => {
    os('vehicles').put(v);
    os('vehicleEquipment').put(equipRecord);
    seed.categories.forEach((c) => os('inspectionCategories').put(c));
    seed.items.forEach((i) => os('inspectionItems').put(i));
  });
  await logActivity(v.id, `Veículo ${formatVehicleTitle(v)} cadastrado`, 'car', '#/veiculo');
  return v;
}

export async function saveVehicle(v: Vehicle): Promise<Vehicle> {
  const now = nowISO();
  const next = { ...v, purchaseValue: assertCents(v.purchaseValue, 'Valor de aquisição'), updatedAt: now };
  if (next.equipmentProfile) {
    const equipRecord: VehicleEquipmentRecord = {
      id: next.id,
      vehicleId: next.id,
      flags: { ...next.equipmentProfile },
      updatedAt: now,
    };
    await atomic(['vehicles', 'vehicleEquipment'], (os) => {
      os('vehicles').put(next);
      os('vehicleEquipment').put(equipRecord);
    });
  } else {
    await putOne('vehicles', next);
  }
  return next;
}

/** Reads the canonical equipment registry record for a vehicle from IndexedDB. */
export async function getVehicleEquipment(vehicleId: ID): Promise<VehicleEquipmentRecord | undefined> {
  return getOne<VehicleEquipmentRecord>('vehicleEquipment', vehicleId);
}

/**
 * Updates the unified `vehicleEquipment` IndexedDB record (single source of truth),
 * keeps `Vehicle.equipmentProfile` / `equipment` / `missingEquipment` synchronized,
 * and optionally syncs the inspection checklist non-destructively in one atomic transaction.
 */
export async function saveVehicleEquipment(
  vehicleId: ID,
  flags: VehicleEquipmentFlags,
  opts: { syncChecklist?: boolean } = {},
): Promise<{ vehicle: Vehicle; record: VehicleEquipmentRecord; added: number; removed: number }> {
  const existing = await getOne<Vehicle>('vehicles', vehicleId);
  if (!existing) throw new Error('Veículo não encontrado.');

  const currentProfile = vehicleToProfile(existing, await getVehicleEquipment(vehicleId));
  const nextProfile: Omit<VehicleProfile, 'id' | 'createdAt'> = {
    nickname: currentProfile.nickname,
    brand: currentProfile.brand,
    model: currentProfile.model,
    version: currentProfile.version,
    year: currentProfile.year,
    engine: currentProfile.engine,
    fuel: currentProfile.fuel,
    transmission: currentProfile.transmission,
    timingSystem: currentProfile.timingSystem,
    equipment: { ...flags },
    summary: currentProfile.summary,
  };

  if (opts.syncChecklist !== false) {
    const res = await updateVehicleProfile(vehicleId, nextProfile);
    const record = (await getVehicleEquipment(vehicleId)) ?? {
      id: vehicleId,
      vehicleId,
      flags: { ...flags },
      updatedAt: res.vehicle.updatedAt,
    };
    return { vehicle: res.vehicle, record, added: res.added, removed: res.removed };
  }

  const now = nowISO();
  const fields = profileToVehicleFields(nextProfile, existing.equipment, existing.missingEquipment);
  const updatedVehicle: Vehicle = {
    ...existing,
    ...fields,
    purchaseValue: assertCents(existing.purchaseValue, 'Valor de aquisição'),
    updatedAt: now,
  };
  const record: VehicleEquipmentRecord = {
    id: vehicleId,
    vehicleId,
    flags: { ...flags },
    updatedAt: now,
  };
  await atomic(['vehicles', 'vehicleEquipment'], (os) => {
    os('vehicles').put(updatedVehicle);
    os('vehicleEquipment').put(record);
  });
  return { vehicle: updatedVehicle, record, added: 0, removed: 0 };
}

export async function listVehicles(): Promise<Vehicle[]> {
  return getAll<Vehicle>('vehicles');
}

/** Define o veículo ativo globalmente (persiste em settings). */
export async function selectActiveVehicle(vehicleId: ID): Promise<AppSettings> {
  const target = await getOne<Vehicle>('vehicles', vehicleId);
  if (!target) throw new Error('Veículo selecionado não encontrado.');
  return saveSettings({ activeVehicleId: vehicleId });
}

/**
 * Cria um novo veículo a partir de um VehicleProfile confirmado, gera seu
 * checklist adaptado aos equipamentos reais e seleciona-o como veículo ativo.
 */
export async function createVehicleFromProfile(
  profile: Omit<VehicleProfile, 'id' | 'createdAt'>,
): Promise<Vehicle> {
  const fields = profileToVehicleFields(profile);
  const v = newVehicle(fields);
  v.purchaseValue = assertCents(v.purchaseValue, 'Valor de aquisição');
  const fullProfile: VehicleProfile = { ...profile, id: v.id, createdAt: v.createdAt };
  const seed = buildInspectionSeed(v.id, fullProfile);
  const equipRecord: VehicleEquipmentRecord = {
    id: v.id,
    vehicleId: v.id,
    flags: { ...profile.equipment },
    updatedAt: v.updatedAt,
  };
  await atomic(['vehicles', 'vehicleEquipment', 'inspectionCategories', 'inspectionItems'], (os) => {
    os('vehicles').put(v);
    os('vehicleEquipment').put(equipRecord);
    seed.categories.forEach((c) => os('inspectionCategories').put(c));
    seed.items.forEach((i) => os('inspectionItems').put(i));
  });
  await saveSettings({ activeVehicleId: v.id });
  await logActivity(
    v.id,
    `Veículo ${formatVehicleTitle(v)} cadastrado (${seed.items.length} itens de inspeção)`,
    'car',
    '#/inspecao',
  );
  return v;
}

function canonicalCatalogBaseName(name: string): string {
  return normalize(
    name
      .replace(/\s*\(dianteiros\)\s*$/i, '')
      .replace(/\s*\(traseiros\)\s*$/i, ''),
  );
}

function isUntouchedInspectionItem(item: InspectionItem): boolean {
  return (
    !item.custom &&
    item.status === 'nao-avaliado' &&
    (!item.diagnostics || item.diagnostics.length === 0) &&
    !item.notes.trim() &&
    !item.description.trim() &&
    item.estimatedCost === null &&
    item.actualCost === null &&
    (!item.history || item.history.length === 0)
  );
}

/**
 * Atualiza a ficha técnica e equipamentos de um veículo existente e sincroniza
 * o checklist de inspeção de forma não destrutiva (nunca apaga itens já avaliados
 * ou personalizados pelo usuário).
 */
export async function updateVehicleProfile(
  vehicleId: ID,
  profile: Omit<VehicleProfile, 'id' | 'createdAt'>,
): Promise<{ vehicle: Vehicle; added: number; removed: number; renamed: number }> {
  const existing = await getOne<Vehicle>('vehicles', vehicleId);
  if (!existing) throw new Error('Veículo não encontrado.');

  const now = nowISO();
  const fields = profileToVehicleFields(profile, existing.equipment, existing.missingEquipment);
  const updatedVehicle: Vehicle = {
    ...existing,
    ...fields,
    purchaseValue: assertCents(existing.purchaseValue, 'Valor de aquisição'),
    updatedAt: now,
  };

  const fullProfile: VehicleProfile = { ...profile, id: vehicleId, createdAt: existing.createdAt };
  const desiredCatalog = filterCatalogForVehicle(INSPECTION_CATALOG, fullProfile);

  const existingCats = await getByVehicle<InspectionCategory>('inspectionCategories', vehicleId);
  const existingItems = await getByVehicle<InspectionItem>('inspectionItems', vehicleId);

  const catByKey = new Map(existingCats.map((c) => [c.key, c]));
  const catsToPut: InspectionCategory[] = [];
  const itemsToPut: InspectionItem[] = [];
  const itemIdsToDelete: ID[] = [];
  let added = 0;
  let removed = 0;
  let renamed = 0;

  desiredCatalog.forEach((catDef, ci) => {
    let cat = catByKey.get(catDef.key);
    if (!cat) {
      cat = {
        id: uid(),
        vehicleId,
        key: catDef.key,
        name: catDef.name,
        description: catDef.description,
        icon: catDef.icon,
        group: catDef.group,
        order: ci,
        custom: false,
        createdAt: now,
        updatedAt: now,
      };
      catByKey.set(cat.key, cat);
      catsToPut.push(cat);
    }

    const catItems = existingItems.filter((it) => it.categoryId === cat!.id);
    const matchedIds = new Set<ID>();

    catDef.items.forEach((raw, ii) => {
      const parsed = parseCatalogItem(raw);
      const normDesired = normalize(parsed.name);
      const baseDesired = canonicalCatalogBaseName(parsed.name);

      let found = catItems.find((it) => !matchedIds.has(it.id) && normalize(it.name) === normDesired);
      if (!found) {
        found = catItems.find(
          (it) => !matchedIds.has(it.id) && !it.custom && canonicalCatalogBaseName(it.name) === baseDesired,
        );
      }

      if (found) {
        matchedIds.add(found.id);
        if (found.name !== parsed.name || found.hint !== parsed.hint || found.order !== ii) {
          if (found.name !== parsed.name) renamed++;
          itemsToPut.push({
            ...found,
            name: parsed.name,
            hint: parsed.hint,
            conditional: parsed.conditional,
            order: ii,
            updatedAt: now,
          });
        }
      } else {
        added++;
        itemsToPut.push(
          newInspectionItem(vehicleId, cat!.id, {
            name: parsed.name,
            hint: parsed.hint,
            conditional: parsed.conditional,
            order: ii,
            custom: false,
          }),
        );
      }
    });

    for (const it of catItems) {
      if (matchedIds.has(it.id)) continue;
      if (isUntouchedInspectionItem(it)) {
        itemIdsToDelete.push(it.id);
        removed++;
      }
    }
  });

  const equipRecord: VehicleEquipmentRecord = {
    id: vehicleId,
    vehicleId,
    flags: { ...profile.equipment },
    updatedAt: now,
  };

  await atomic(['vehicles', 'vehicleEquipment', 'inspectionCategories', 'inspectionItems'], (os) => {
    os('vehicles').put(updatedVehicle);
    os('vehicleEquipment').put(equipRecord);
    catsToPut.forEach((c) => os('inspectionCategories').put(c));
    itemsToPut.forEach((i) => os('inspectionItems').put(i));
    itemIdsToDelete.forEach((id) => os('inspectionItems').delete(id));
  });

  await logActivity(
    vehicleId,
    `Ficha e checklist de ${formatVehicleTitle(updatedVehicle)} atualizados (+${added} / -${removed})`,
    'car',
    '#/inspecao',
  );

  return { vehicle: updatedVehicle, added, removed, renamed };
}

let initPromise: Promise<{ settings: AppSettings; vehicle: Vehicle | null }> | null = null;

async function ensureInitialDataUnlocked(): Promise<{ settings: AppSettings; vehicle: Vehicle | null }> {
  let settings = await getSettings();
  const vehicles = await listVehicles();
  const allCats = await getAll<InspectionCategory>('inspectionCategories');
  const allItems = await getAll<InspectionItem>('inspectionItems');
  const orphanCats = allCats.filter((c) => !c.vehicleId);
  const orphanItems = allItems.filter((i) => !i.vehicleId);
  const hasLegacyOrphans = orphanCats.length > 0 || orphanItems.length > 0;

  let vehicle: Vehicle | null = vehicles.find((v) => v.id === settings.activeVehicleId) || vehicles[0] || null;

  // Só cria o Classic LS 2013 automaticamente se houver registros legados sem vehicleId.
  // Em primeiro acesso real (banco vazio), mantém a garagem vazia para acionar o onboarding.
  if (!vehicle && hasLegacyOrphans) {
    vehicle = await createVehicle({
      make: 'Chevrolet',
      model: 'Classic',
      version: 'LS',
      year: 2013,
      engine: '1.0 VHC-E',
      fuel: 'Flex',
      transmission: 'Manual',
      timingSystem: 'belt',
      equipmentProfile: { ...CLASSIC_LS_2013_EQUIPMENT },
      profileConfirmed: true,
    });
  }

  const desiredActiveId = vehicle ? vehicle.id : null;
  if (settings.activeVehicleId !== desiredActiveId) {
    settings = await saveSettings({ activeVehicleId: desiredActiveId });
  }

  // Preservação retroativa: vincula categorias ou itens legados sem vehicleId ao veículo recuperado/ativo
  if (vehicle && hasLegacyOrphans) {
    const targetVehicleId = vehicle.id;
    await atomic(['inspectionCategories', 'inspectionItems'], (os) => {
      for (const c of orphanCats) {
        os('inspectionCategories').put({ ...c, vehicleId: targetVehicleId });
      }
      for (const i of orphanItems) {
        os('inspectionItems').put({ ...i, vehicleId: targetVehicleId });
      }
    });
  }

  return { settings, vehicle };
}

/**
 * Inicializa os dados locais preservando registros legados.
 * Retorna `vehicle: null` quando o banco está completamente vazio (primeiro acesso).
 */
export async function ensureInitialData(): Promise<{ settings: AppSettings; vehicle: Vehicle | null }> {
  if (initPromise) return initPromise;
  const run = async () => {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks?.request) {
      return locks.request('classic-garage-init', () => ensureInitialDataUnlocked());
    }
    return ensureInitialDataUnlocked();
  };
  initPromise = run();
  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

/**
 * Exclui um veículo e TODOS os dados vinculados a ele (inspeções, manutenções, projeto,
 * despesas, mídias, etc.) em uma única transação atômica.
 * Se era o carro ativo, seleciona o próximo restante ou define `activeVehicleId = null`.
 */
export async function deleteVehicle(
  vehicleId: ID,
): Promise<{ nextActiveVehicleId: ID | null; remainingCount: number }> {
  let nextActiveVehicleId: ID | null = null;
  let remainingCount = 0;

  await atomic([...VEHICLE_STORES, 'vehicles', 'mediaBlobs', 'mediaThumbs', 'settings'], (os) => {
    const mediaReq = os('media').index('vehicleId').getAll(vehicleId);
    mediaReq.onsuccess = () => {
      const media = mediaReq.result as MediaRecord[];
      for (const m of media) {
        os('mediaBlobs').delete(m.id);
        os('mediaThumbs').delete(m.id);
        os('media').delete(m.id);
      }
    };
    for (const s of VEHICLE_STORES) {
      if (s === 'media') continue;
      txUpdateRecords<{ id: string }>(os(s), 'vehicleId', vehicleId, () => 'DELETE');
    }
    os('vehicles').delete(vehicleId);

    const vehiclesReq = os('vehicles').getAll();
    vehiclesReq.onsuccess = () => {
      const remaining = (vehiclesReq.result as Vehicle[]).filter((v) => v.id !== vehicleId);
      remainingCount = remaining.length;
      const settingsReq = os('settings').get('app');
      settingsReq.onsuccess = () => {
        const current = (settingsReq.result as AppSettings | undefined) ?? { ...DEFAULT_SETTINGS };
        const shouldReplaceActive =
          current.activeVehicleId === vehicleId ||
          !remaining.some((v) => v.id === current.activeVehicleId);
        nextActiveVehicleId = shouldReplaceActive ? (remaining[0]?.id ?? null) : current.activeVehicleId;
        if (shouldReplaceActive || current.activeVehicleId !== nextActiveVehicleId) {
          os('settings').put({
            ...DEFAULT_SETTINGS,
            ...current,
            key: 'app',
            activeVehicleId: nextActiveVehicleId,
            ai: { ...DEFAULT_SETTINGS.ai, ...(current.ai || {}), apiKey: '', rememberKey: false },
          });
        }
      };
    };
  });

  return { nextActiveVehicleId, remainingCount };
}

/** Alias retrocompatível para exclusão em cascata de um veículo. */
export async function deleteVehicleCascade(vehicleId: ID): Promise<void> {
  await deleteVehicle(vehicleId);
}

/* ------------------------------------------------------------------ */
/* Inspeção                                                            */
/* ------------------------------------------------------------------ */

export async function saveInspectionItem(item: InspectionItem, opts: { log?: boolean } = {}): Promise<InspectionItem> {
  const prev = await getOne<InspectionItem>('inspectionItems', item.id);
  const cat = await getOne<InspectionCategory>('inspectionCategories', item.categoryId);
  const { definition } = getDiagnosticOptionsForItem(item.name, cat?.key);
  const now = nowISO();

  const rawDiagnostics =
    item.diagnostics !== undefined
      ? readItemDiagnostics(item)
      : readItemDiagnostics(prev ?? {});
  const nextDiagnostics = sanitizeDiagnostics(rawDiagnostics, definition);

  const normNormal = normalize(definition.normal);
  const hasDefects =
    nextDiagnostics.length > 0 && nextDiagnostics.some((d) => normalize(d) !== normNormal);
  const isNormalOnly =
    nextDiagnostics.length === 1 && normalize(nextDiagnostics[0]) === normNormal;

  let nextStatus = item.status;
  if (hasDefects && (nextStatus === 'bom' || nextStatus === 'nao-avaliado' || nextStatus === 'concluido')) {
    nextStatus = deriveStatusFromDiagnostics(nextDiagnostics, definition);
  } else if (isNormalOnly && ISSUE_STATUSES.includes(nextStatus)) {
    nextStatus = 'bom';
  }

  const sanitizedCandidate: InspectionItem = {
    ...item,
    diagnostics: nextDiagnostics,
    status: nextStatus,
  };

  const baseHistory = item.history ?? prev?.history ?? [];
  const addedEntries = prev ? diffInspectionHistory(prev, sanitizedCandidate, now) : [];
  const completedAt =
    nextStatus === 'concluido'
      ? item.completedAt || todayISO()
      : prev?.status === 'concluido' && prev.completedAt === item.completedAt
        ? ''
        : item.completedAt ?? '';

  const next: InspectionItem = {
    ...sanitizedCandidate,
    completedAt,
    estimatedCost: assertCents(item.estimatedCost, 'Custo estimado'),
    actualCost: assertCents(item.actualCost, 'Custo real'),
    history: addedEntries.length ? [...addedEntries, ...baseHistory].slice(0, 100) : baseHistory,
    updatedAt: now,
  };
  await putOne('inspectionItems', next);
  if (opts.log !== false && prev && addedEntries.length > 0) {
    const diagChanged = addedEntries.some((e) => e.kind === 'diagnostico');
    if (diagChanged || prev.status !== next.status) {
      await logActivity(
        item.vehicleId,
        `Inspeção: "${item.name}" → ${formatItemDiagnosisSummary(next, cat?.key)}`,
        'check',
        `#/inspecao/item/${item.id}`,
      );
    } else if (prev.priority !== next.priority) {
      await logActivity(item.vehicleId, `Inspeção: prioridade de "${item.name}" atualizada`, 'flag', `#/inspecao/item/${item.id}`);
    } else if (prev.notes.trim() !== next.notes.trim()) {
      await logActivity(item.vehicleId, `Inspeção: observações de "${item.name}" atualizadas`, 'edit', `#/inspecao/item/${item.id}`);
    }
  }
  return next;
}

/** Adiciona um registro de mídia ao histórico do item de inspeção sem alterar demais campos. */
export async function appendInspectionMediaHistory(
  itemId: ID,
  kind: 'midia-adicionada' | 'midia-removida',
  summary: string,
): Promise<void> {
  const item = await getOne<InspectionItem>('inspectionItems', itemId);
  if (!item) return;
  const entry = makeHistoryEntry(kind, summary);
  const next: InspectionItem = {
    ...item,
    history: [entry, ...(item.history ?? [])].slice(0, 100),
    updatedAt: nowISO(),
  };
  await putOne('inspectionItems', next);
  await logActivity(item.vehicleId, `Inspeção "${item.name}": ${summary}`, 'camera', `#/inspecao/item/${itemId}`);
}

/** Exclui um item de inspeção e limpa todas as referências em uma única transação atômica. */
export async function deleteInspectionItem(itemId: ID): Promise<void> {
  const ref: RefKey = `inspection:${itemId}`;
  await atomic(['inspectionItems', 'projectItems', 'recommendations', 'maintenance', 'media'], (os) => {
    const req = os('inspectionItems').get(itemId);
    req.onsuccess = () => {
      const item = req.result as InspectionItem | undefined;
      if (!item) return;
      const now = nowISO();
      txUpdateRecords<ProjectItem>(os('projectItems'), 'vehicleId', item.vehicleId, (p) =>
        p.inspectionItemIds.includes(itemId)
          ? { ...p, inspectionItemIds: p.inspectionItemIds.filter((i) => i !== itemId), updatedAt: now }
          : null,
      );
      txUpdateRecords<Recommendation>(os('recommendations'), 'vehicleId', item.vehicleId, (r) =>
        r.inspectionItemIds.includes(itemId)
          ? { ...r, inspectionItemIds: r.inspectionItemIds.filter((i) => i !== itemId), updatedAt: now }
          : null,
      );
      txUpdateRecords<MaintenanceRecord>(os('maintenance'), 'vehicleId', item.vehicleId, (m) =>
        m.inspectionItemId === itemId ? { ...m, inspectionItemId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', item.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('inspectionItems').delete(itemId);
    };
  });
}

export async function saveCategory(cat: InspectionCategory): Promise<InspectionCategory> {
  const next = { ...cat, updatedAt: nowISO() };
  await putOne('inspectionCategories', next);
  return next;
}

export function newCategory(vehicleId: ID, partial: Partial<InspectionCategory> = {}): InspectionCategory {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    key: 'custom-' + uid().slice(0, 8),
    name: '',
    description: '',
    icon: 'folder',
    group: 'exterior',
    order: 100,
    custom: true,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

/** Exclui uma categoria, seus itens e limpa todos os vínculos em uma única transação atômica. */
export async function deleteCategory(categoryId: ID): Promise<void> {
  await atomic(['inspectionCategories', 'inspectionItems', 'projectItems', 'recommendations', 'maintenance', 'analyses', 'media'], (os) => {
    const catReq = os('inspectionCategories').get(categoryId);
    catReq.onsuccess = () => {
      const cat = catReq.result as InspectionCategory | undefined;
      if (!cat) return;
      const itemsReq = os('inspectionItems').index('categoryId').getAll(categoryId);
      itemsReq.onsuccess = () => {
        const items = itemsReq.result as InspectionItem[];
        const deletedItemIds = new Set(items.map((i) => i.id));
        const deletedRefs = new Set<RefKey>([
          `category:${categoryId}`,
          ...items.map((i) => `inspection:${i.id}` as RefKey),
        ]);
        const now = nowISO();

        txUpdateRecords<ProjectItem>(os('projectItems'), 'vehicleId', cat.vehicleId, (p) => {
          const hasCat = p.categoryId === categoryId;
          const hasItem = p.inspectionItemIds.some((id) => deletedItemIds.has(id));
          if (!hasCat && !hasItem) return null;
          return {
            ...p,
            categoryId: hasCat ? '' : p.categoryId,
            inspectionItemIds: hasItem ? p.inspectionItemIds.filter((id) => !deletedItemIds.has(id)) : p.inspectionItemIds,
            updatedAt: now,
          };
        });

        txUpdateRecords<Recommendation>(os('recommendations'), 'vehicleId', cat.vehicleId, (r) => {
          const hasItem = r.inspectionItemIds.some((id) => deletedItemIds.has(id));
          if (!hasItem) return null;
          return {
            ...r,
            inspectionItemIds: r.inspectionItemIds.filter((id) => !deletedItemIds.has(id)),
            updatedAt: now,
          };
        });

        txUpdateRecords<MaintenanceRecord>(os('maintenance'), 'vehicleId', cat.vehicleId, (m) =>
          m.inspectionItemId && deletedItemIds.has(m.inspectionItemId) ? { ...m, inspectionItemId: '', updatedAt: now } : null,
        );

        txUpdateRecords<AIAnalysis>(os('analyses'), 'vehicleId', cat.vehicleId, (a) =>
          a.categoryId === categoryId ? { ...a, categoryId: '', updatedAt: now } : null,
        );

        txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', cat.vehicleId, (m) => {
          const hasCat = m.categoryId === categoryId;
          const hasRef = m.refs.some((r) => deletedRefs.has(r));
          if (!hasCat && !hasRef) return null;
          return {
            ...m,
            categoryId: hasCat ? '' : m.categoryId,
            refs: hasRef ? m.refs.filter((r) => !deletedRefs.has(r)) : m.refs,
            updatedAt: now,
          };
        });

        for (const item of items) os('inspectionItems').delete(item.id);
        os('inspectionCategories').delete(categoryId);
      };
    };
  });
}

/* ------------------------------------------------------------------ */
/* Projeto                                                             */
/* ------------------------------------------------------------------ */

export function newProjectItem(vehicleId: ID, partial: Partial<ProjectItem> = {}): ProjectItem {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    description: '',
    type: 'reparo',
    categoryId: '',
    priority: 'media',
    status: 'quero-fazer',
    estimatedCost: null,
    actualCost: null,
    plannedDate: '',
    completedAt: '',
    notes: '',
    order: Date.now(),
    dependsOn: [],
    inspectionItemIds: [],
    recommendationIds: [],
    maintenanceIds: [],
    parentId: '',
    supplier: '',
    links: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveProjectItem(item: ProjectItem): Promise<ProjectItem> {
  const [prev, allItems] = await Promise.all([
    getOne<ProjectItem>('projectItems', item.id),
    getByVehicle<ProjectItem>('projectItems', item.vehicleId),
  ]);
  for (const depId of item.dependsOn) {
    if (wouldCreateCycle(allItems, item.id, depId)) {
      throw new Error('Dependência inválida: esta relação criaria um ciclo entre tarefas.');
    }
  }
  const next: ProjectItem = {
    ...item,
    estimatedCost: assertCents(item.estimatedCost, 'Custo estimado'),
    actualCost: assertCents(item.actualCost, 'Custo real'),
    updatedAt: nowISO(),
  };
  if (next.status === 'concluido' && !next.completedAt) next.completedAt = todayISO();
  if (next.status !== 'concluido' && prev?.status === 'concluido' && prev.completedAt === next.completedAt) next.completedAt = '';
  await putOne('projectItems', next);
  if (!prev) await logActivity(item.vehicleId, `Projeto: "${item.title}" adicionado`, 'plus', `#/projeto/${item.id}`);
  else if (prev.status !== next.status) {
    await logActivity(item.vehicleId, `Projeto: "${item.title}" → ${labelOf(PROJECT_STATUS, next.status)}`, next.status === 'concluido' ? 'check' : 'flag', `#/projeto/${item.id}`);
  }
  return next;
}

/** Exclui um item de projeto e limpa dependências e vínculos em uma única transação atômica. */
export async function deleteProjectItem(id: ID): Promise<void> {
  const ref: RefKey = `project:${id}`;
  await atomic(['projectItems', 'purchases', 'expenses', 'maintenance', 'media'], (os) => {
    const req = os('projectItems').get(id);
    req.onsuccess = () => {
      const item = req.result as ProjectItem | undefined;
      if (!item) return;
      const now = nowISO();
      txUpdateRecords<ProjectItem>(os('projectItems'), 'vehicleId', item.vehicleId, (p) => {
        if (p.id === id) return null;
        const hasDep = p.dependsOn.includes(id);
        const hasParent = p.parentId === id;
        if (!hasDep && !hasParent) return null;
        return {
          ...p,
          dependsOn: hasDep ? p.dependsOn.filter((d) => d !== id) : p.dependsOn,
          parentId: hasParent ? '' : p.parentId,
          updatedAt: now,
        };
      });
      txUpdateRecords<Purchase>(os('purchases'), 'vehicleId', item.vehicleId, (p) =>
        p.projectItemId === id ? { ...p, projectItemId: '', updatedAt: now } : null,
      );
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', item.vehicleId, (e) =>
        e.projectItemId === id ? { ...e, projectItemId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MaintenanceRecord>(os('maintenance'), 'vehicleId', item.vehicleId, (m) =>
        m.projectItemId === id ? { ...m, projectItemId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', item.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('projectItems').delete(id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Recomendações                                                       */
/* ------------------------------------------------------------------ */

export function newRecommendation(vehicleId: ID, partial: Partial<Recommendation> = {}): Recommendation {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    description: '',
    reason: '',
    benefits: '',
    estimatedCostText: '',
    estimatedCostMin: null,
    estimatedCostMax: null,
    difficulty: '',
    compatibility: 'verificar',
    compatibilityNotes: '',
    disadvantages: '',
    safety: '',
    legalNotes: '',
    priority: 'media',
    kind: 'opcional',
    area: 'outro',
    nextStep: '',
    status: 'nova',
    source: 'manual',
    catalogKey: '',
    aiModel: '',
    products: [],
    inspectionItemIds: [],
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveRecommendation(rec: Recommendation): Promise<Recommendation> {
  const prev = await getOne<Recommendation>('recommendations', rec.id);
  const next: Recommendation = {
    ...rec,
    estimatedCostMin: assertCents(rec.estimatedCostMin, 'Custo estimado mínimo'),
    estimatedCostMax: assertCents(rec.estimatedCostMax, 'Custo estimado máximo'),
    products: rec.products.map((p) => ({
      ...p,
      estimatedPrice: assertCents(p.estimatedPrice, `Preço estimado (${p.name || 'produto'})`),
    })),
    updatedAt: nowISO(),
  };
  await putOne('recommendations', next);
  if (prev && prev.status !== next.status && (next.status === 'aprovada' || next.status === 'rejeitada')) {
    await logActivity(rec.vehicleId, `Recomendação "${rec.title}" ${next.status === 'aprovada' ? 'aprovada' : 'rejeitada'}`, next.status === 'aprovada' ? 'check' : 'x', `#/recomendacoes/${rec.id}`);
  }
  return next;
}

/** Exclui uma recomendação e limpa os vínculos em uma única transação atômica. */
export async function deleteRecommendation(id: ID): Promise<void> {
  const ref: RefKey = `recommendation:${id}`;
  await atomic(['recommendations', 'projectItems', 'purchases', 'media'], (os) => {
    const req = os('recommendations').get(id);
    req.onsuccess = () => {
      const rec = req.result as Recommendation | undefined;
      if (!rec) return;
      const now = nowISO();
      txUpdateRecords<ProjectItem>(os('projectItems'), 'vehicleId', rec.vehicleId, (p) =>
        p.recommendationIds.includes(id)
          ? { ...p, recommendationIds: p.recommendationIds.filter((r) => r !== id), updatedAt: now }
          : null,
      );
      txUpdateRecords<Purchase>(os('purchases'), 'vehicleId', rec.vehicleId, (p) =>
        p.recommendationId === id ? { ...p, recommendationId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', rec.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('recommendations').delete(id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Compras                                                             */
/* ------------------------------------------------------------------ */

export function newPurchase(vehicleId: ID, partial: Partial<Purchase> = {}): Purchase {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    group: '',
    optionLabel: '',
    name: '',
    brand: '',
    model: '',
    manufacturer: '',
    sku: '',
    category: '',
    description: '',
    features: '',
    pros: '',
    cons: '',
    price: null,
    originalPrice: null,
    shippingCost: null,
    extraCost: null,
    priceDate: todayISO(),
    priceNotes: '',
    priceSource: 'manual',
    store: '',
    url: '',
    warranty: '',
    compatibility: 'verificar',
    compatibilitySource: '',
    compatibilityVerifiedAt: '',
    adaptations: '',
    requiredModifications: '',
    limitations: '',
    priority: 'media',
    plannedDate: '',
    status: 'pesquisando',
    chosen: false,
    decisionReason: '',
    specs: [],
    priceHistory: [],
    recommendationId: '',
    projectItemId: '',
    maintenanceId: '',
    expenseId: '',
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function savePurchase(p: Purchase): Promise<Purchase> {
  const prev = await getOne<Purchase>('purchases', p.id);
  const priceHistory = (p.priceHistory ?? []).map((h) => ({
    ...h,
    price: assertCents(h.price, 'Preço no histórico', { required: true }) as number,
    shippingCost: assertCents(h.shippingCost, 'Frete no histórico'),
  }));
  const next: Purchase = {
    ...p,
    price: assertCents(p.price, 'Preço'),
    originalPrice: assertCents(p.originalPrice, 'Preço original'),
    shippingCost: assertCents(p.shippingCost, 'Frete'),
    extraCost: assertCents(p.extraCost, 'Custos extras'),
    priceHistory,
    updatedAt: nowISO(),
  };
  await putOne('purchases', next);
  if (!prev) await logActivity(p.vehicleId, `Produto adicionado: "${p.name}"`, 'cart', `#/comparar/${next.id}`);
  else if (prev.status !== next.status && (next.status === 'comprado' || next.status === 'instalado')) {
    await logActivity(p.vehicleId, `"${p.name}" marcado como ${next.status}`, 'cart', `#/comparar/${next.id}`);
  }
  return next;
}

/** Exclui um item de compra e limpa os vínculos em uma única transação atômica. */
export async function deletePurchase(id: ID): Promise<void> {
  const ref: RefKey = `purchase:${id}`;
  await atomic(['purchases', 'productComparisons', 'expenses', 'media'], (os) => {
    const req = os('purchases').get(id);
    req.onsuccess = () => {
      const p = req.result as Purchase | undefined;
      if (!p) return;
      const now = nowISO();
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', p.vehicleId, (e) =>
        e.purchaseId === id ? { ...e, purchaseId: '', updatedAt: now } : null,
      );
      txUpdateRecords<ProductComparison>(os('productComparisons'), 'vehicleId', p.vehicleId, (cmp) =>
        cmp.productIds.includes(id)
          ? { ...cmp, productIds: cmp.productIds.filter((pid) => pid !== id), updatedAt: now }
          : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', p.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('purchases').delete(id);
    };
  });
}

/* Categorias personalizadas de produtos (sem "Outros" automático) */
export function newProductCategory(vehicleId: ID, name: string): ProductCategory {
  const now = nowISO();
  return { id: uid(), vehicleId, name: name.trim(), createdAt: now, updatedAt: now };
}

export async function saveProductCategory(cat: ProductCategory): Promise<ProductCategory> {
  if (!cat.name.trim()) throw new Error('Informe o nome da categoria.');
  const next = { ...cat, name: cat.name.trim(), updatedAt: nowISO() };
  await putOne('productCategories', next);
  return next;
}

export async function deleteProductCategory(id: ID): Promise<void> {
  const cat = await getOne<ProductCategory>('productCategories', id);
  if (!cat) return;
  const products = await getByVehicle<Purchase>('purchases', cat.vehicleId);
  if (products.some((p) => p.category === id || p.category === cat.name)) {
    throw new Error('Esta categoria está em uso por produtos cadastrados e não pode ser excluída.');
  }
  await deleteOne('productCategories', id);
}

/* Comparações salvas de produtos */
export function newProductComparison(vehicleId: ID, partial: Partial<ProductComparison> = {}): ProductComparison {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    productIds: [],
    projectItemId: '',
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveProductComparison(cmp: ProductComparison): Promise<ProductComparison> {
  const uniqueIds = [...new Set(cmp.productIds)].slice(0, 3);
  if (uniqueIds.length < 2) throw new Error('Selecione pelo menos 2 produtos para salvar a comparação.');
  const next = { ...cmp, productIds: uniqueIds, title: cmp.title.trim() || 'Comparação de produtos', updatedAt: nowISO() };
  await putOne('productComparisons', next);
  return next;
}

export async function deleteProductComparison(id: ID): Promise<void> {
  await deleteOne('productComparisons', id);
}

/**
 * Cria uma despesa financeira a partir de um produto comprado (APENAS após confirmação explícita).
 * Bloqueia duplicatas verificando `purchase.expenseId` e `expenses.purchaseId`.
 */
export async function createExpenseFromPurchase(input: {
  productId: ID;
  amount: Cents;
  date: string;
  accountId: ID | '';
  category: Expense['category'];
  categoryId?: ID | '';
  description?: string;
  paymentStatus?: Expense['paymentStatus'];
  notes?: string;
}): Promise<Expense> {
  const amount = assertCents(input.amount, 'Valor da despesa', { required: true }) as number;
  let created!: Expense;
  let validationErr: Error | null = null;

  try {
    await atomic(['purchases', 'expenses'], (os, tx) => {
      const pReq = os('purchases').get(input.productId);
      pReq.onsuccess = () => {
        const product = pReq.result as Purchase | undefined;
        if (!product) {
          validationErr = new Error('Produto não encontrado.');
          tx.abort();
          return;
        }
        const expReq = os('expenses').index('vehicleId').getAll(product.vehicleId);
        expReq.onsuccess = () => {
          const list = expReq.result as Expense[];
          const dup = list.find((e) => e.purchaseId === product.id || (product.expenseId && e.id === product.expenseId));
          if (dup) {
            validationErr = new Error('Já existe uma despesa vinculada a este produto.');
            tx.abort();
            return;
          }
          created = newExpense(product.vehicleId, {
            kind: 'expense',
            description: input.description?.trim() || product.name,
            amount,
            date: input.date || todayISO(),
            paidDate: input.paymentStatus === 'pendente' ? '' : (input.date || todayISO()),
            accountId: input.accountId,
            category: input.category,
            categoryId: input.categoryId || '',
            paymentStatus: input.paymentStatus || 'pago',
            store: product.store,
            purchaseId: product.id,
            projectItemId: product.projectItemId,
            maintenanceId: product.maintenanceId || '',
            notes: input.notes?.trim() || '',
          });
          os('expenses').put(created);
          os('purchases').put({ ...product, expenseId: created.id, updatedAt: nowISO() });
        };
      };
    });
  } catch (err) {
    if (validationErr) throw validationErr;
    throw err;
  }

  await logActivity(created.vehicleId, `Despesa criada do produto: ${created.description} (${formatBRL(created.amount)})`, 'money', '#/financeiro');
  return created;
}

/* ------------------------------------------------------------------ */
/* Financeiro                                                          */
/* ------------------------------------------------------------------ */

export function newExpense(vehicleId: ID, partial: Partial<Expense> = {}): Expense {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    kind: 'expense',
    description: '',
    category: 'pecas',
    categoryId: '',
    accountId: '',
    toAccountId: '',
    transferId: '',
    date: todayISO(),
    dueDate: '',
    paidDate: '',
    amount: 0,
    paidAmount: null,
    paymentStatus: 'pago',
    installments: null,
    installmentNumber: null,
    installmentGroupId: '',
    cardId: '',
    invoiceMonth: '',
    isCardPurchase: false,
    recurringId: '',
    store: '',
    notes: '',
    projectItemId: '',
    purchaseId: '',
    maintenanceId: '',
    inspectionItemId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveExpense(e: Expense): Promise<Expense> {
  const kind = e.kind ?? 'expense';
  const amount = assertCents(e.amount, 'Valor do lançamento', {
    required: true,
    allowNegative: kind === 'adjustment',
  }) as number;
  const paidAmount = e.paymentStatus === 'parcial'
    ? assertCents(e.paidAmount, 'Valor pago parcialmente', { required: false })
    : e.paidAmount ?? null;
  if (e.paymentStatus === 'parcial' && paidAmount !== null && paidAmount > amount) {
    throw new Error('O valor pago parcialmente não pode ser maior que o valor total.');
  }
  const prev = await getOne<Expense>('expenses', e.id);
  const next: Expense = {
    ...e,
    kind,
    amount,
    paidAmount,
    paidDate: e.paymentStatus === 'pago' && !e.paidDate ? (e.date || todayISO()) : (e.paidDate ?? ''),
    updatedAt: nowISO(),
  };
  await putOne('expenses', next);
  if (!prev) {
    const label =
      kind === 'income' ? 'Receita registrada' :
      kind === 'transfer' ? 'Transferência registrada' :
      kind === 'adjustment' ? 'Ajuste de saldo registrado' :
      kind === 'card-payment' ? 'Pagamento de fatura registrado' :
      'Gasto registrado';
    await logActivity(e.vehicleId, `${label}: ${e.description} (${formatBRL(next.amount)})`, 'money', '#/financeiro');
  }
  return next;
}

/** Cria uma transferência atômica entre duas contas distintas (nunca conta como receita/despesa). */
export async function saveTransfer(input: {
  vehicleId: ID;
  fromAccountId: ID;
  toAccountId: ID;
  amount: Cents;
  date: string;
  description: string;
  notes?: string;
}): Promise<Expense> {
  if (!input.fromAccountId || !input.toAccountId) {
    throw new Error('Selecione a conta de origem e a conta de destino.');
  }
  if (input.fromAccountId === input.toAccountId) {
    throw new Error('A conta de origem e a de destino devem ser diferentes.');
  }
  const amount = assertCents(input.amount, 'Valor da transferência', { required: true }) as number;
  if (amount <= 0) throw new Error('O valor da transferência deve ser maior que zero.');

  const transferId = uid();
  return saveExpense(
    newExpense(input.vehicleId, {
      kind: 'transfer',
      transferId,
      accountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      amount,
      date: input.date || todayISO(),
      paidDate: input.date || todayISO(),
      paymentStatus: 'pago',
      description: input.description.trim() || 'Transferência entre contas',
      notes: input.notes?.trim() || '',
    }),
  );
}

/** Exclui um gasto e limpa vínculos de mídia e produto em uma única transação atômica. */
export async function deleteExpense(id: ID): Promise<void> {
  const ref: RefKey = `expense:${id}`;
  await atomic(['expenses', 'purchases', 'media', 'fuelLogs'], (os) => {
    const req = os('expenses').get(id);
    req.onsuccess = () => {
      const e = req.result as Expense | undefined;
      if (!e) return;
      const now = nowISO();
      txUpdateRecords<Purchase>(os('purchases'), 'vehicleId', e.vehicleId, (p) =>
        p.expenseId === id ? { ...p, expenseId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', e.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      txUpdateRecords<FuelLog>(os('fuelLogs'), 'vehicleId', e.vehicleId, (f) =>
        f.expenseId === id ? { ...f, expenseId: '', updatedAt: now } : null,
      );
      os('expenses').delete(id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Contas bancárias, carteira e reservas                               */
/* ------------------------------------------------------------------ */

export function newFinanceAccount(vehicleId: ID, partial: Partial<FinanceAccount> = {}): FinanceAccount {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    name: '',
    type: 'corrente',
    institution: '',
    description: '',
    color: '#38bdf8',
    openingBalance: 0,
    archived: false,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveFinanceAccount(a: FinanceAccount): Promise<FinanceAccount> {
  if (!a.name.trim()) throw new Error('Informe o nome da conta.');
  const openingBalance = assertCents(a.openingBalance, 'Saldo inicial', { required: true, allowNegative: true }) as number;
  const next: FinanceAccount = { ...a, name: a.name.trim(), openingBalance, updatedAt: nowISO() };
  await putOne('financeAccounts', next);
  return next;
}

/** Exclui uma conta apenas se NÃO houver nenhum lançamento ou cartão vinculado a ela. */
export async function deleteFinanceAccount(id: ID): Promise<void> {
  const acct = await getOne<FinanceAccount>('financeAccounts', id);
  if (!acct) return;
  const [ops, cards] = await Promise.all([
    getByVehicle<Expense>('expenses', acct.vehicleId),
    getByVehicle<CreditCard>('creditCards', acct.vehicleId),
  ]);
  const usedInOps = ops.some((o) => o.accountId === id || o.toAccountId === id);
  const usedInCards = cards.some((c) => c.accountId === id);
  if (usedInOps || usedInCards) {
    throw new Error('Esta conta possui histórico ou cartão vinculado e não pode ser excluída. Use a opção "Arquivar".');
  }
  await deleteOne('financeAccounts', id);
}

/* ------------------------------------------------------------------ */
/* Categorias personalizáveis (sem "Outros" automático)                */
/* ------------------------------------------------------------------ */

export function newFinanceCategory(vehicleId: ID, partial: Partial<FinanceCategory> = {}): FinanceCategory {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    name: '',
    kind: 'despesa',
    color: '#38bdf8',
    icon: 'tag',
    budgetMonthly: null,
    archived: false,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveFinanceCategory(c: FinanceCategory): Promise<FinanceCategory> {
  if (!c.name.trim()) throw new Error('Informe o nome da categoria.');
  const budgetMonthly = assertCents(c.budgetMonthly, 'Orçamento mensal da categoria');
  const next: FinanceCategory = { ...c, name: c.name.trim(), budgetMonthly, updatedAt: nowISO() };
  await putOne('financeCategories', next);
  return next;
}

export async function deleteFinanceCategory(id: ID): Promise<void> {
  const cat = await getOne<FinanceCategory>('financeCategories', id);
  if (!cat) return;
  const ops = await getByVehicle<Expense>('expenses', cat.vehicleId);
  if (ops.some((o) => o.categoryId === id)) {
    throw new Error('Esta categoria está em uso em lançamentos e não pode ser excluída. Use a opção "Arquivar".');
  }
  await deleteOne('financeCategories', id);
}

/** Cria categorias iniciais sugeridas de posse automotiva (sem categoria genérica "Outros"). */
export async function seedDefaultFinanceCategories(vehicleId: ID): Promise<number> {
  const existing = await getByVehicle<FinanceCategory>('financeCategories', vehicleId);
  const existingNames = new Set(existing.map((c) => c.name.toLowerCase()));
  const defaults: { name: string; kind: 'despesa' | 'receita'; color: string; icon: string }[] = [
    { name: 'Combustível', kind: 'despesa', color: '#f59e0b', icon: 'oil' },
    { name: 'Manutenção', kind: 'despesa', color: '#38bdf8', icon: 'wrench' },
    { name: 'Reparos', kind: 'despesa', color: '#f87171', icon: 'tool' },
    { name: 'Peças', kind: 'despesa', color: '#60a5fa', icon: 'gear' },
    { name: 'Acessórios', kind: 'despesa', color: '#a78bfa', icon: 'plus' },
    { name: 'Personalização', kind: 'despesa', color: '#c084fc', icon: 'brush' },
    { name: 'Seguro', kind: 'despesa', color: '#34d399', icon: 'shield' },
    { name: 'Documentação', kind: 'despesa', color: '#94a3b8', icon: 'doc' },
    { name: 'Limpeza', kind: 'despesa', color: '#22d3ee', icon: 'sparkle' },
    { name: 'Estacionamento e pedágios', kind: 'despesa', color: '#fb923c', icon: 'car' },
    { name: 'Impostos e taxas', kind: 'despesa', color: '#fbbf24', icon: 'receipt' },
    { name: 'Aporte para o projeto', kind: 'receita', color: '#34d399', icon: 'money' },
    { name: 'Reembolso', kind: 'receita', color: '#60a5fa', icon: 'swap' },
  ];
  const toAdd = defaults
    .filter((d) => !existingNames.has(d.name.toLowerCase()))
    .map((d) => newFinanceCategory(vehicleId, d));
  if (toAdd.length) await putMany('financeCategories', toAdd);
  return toAdd.length;
}

/* ------------------------------------------------------------------ */
/* Cartões de crédito e faturas                                        */
/* ------------------------------------------------------------------ */

export function newCreditCard(vehicleId: ID, partial: Partial<CreditCard> = {}): CreditCard {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    name: '',
    issuer: '',
    lastFour: '',
    creditLimit: 0,
    closingDay: 10,
    dueDay: 20,
    accountId: '',
    color: '#a78bfa',
    archived: false,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveCreditCard(c: CreditCard): Promise<CreditCard> {
  if (!c.name.trim()) throw new Error('Informe o nome do cartão.');
  const lastFour = c.lastFour.replace(/\D/g, '').slice(0, 4);
  const creditLimit = assertCents(c.creditLimit, 'Limite do cartão', { required: true }) as number;
  if (c.closingDay < 1 || c.closingDay > 28) throw new Error('O dia de fechamento deve ficar entre 1 e 28.');
  if (c.dueDay < 1 || c.dueDay > 28) throw new Error('O dia de vencimento deve ficar entre 1 e 28.');
  const next: CreditCard = { ...c, name: c.name.trim(), lastFour, creditLimit, updatedAt: nowISO() };
  await putOne('creditCards', next);
  return next;
}

export async function deleteCreditCard(id: ID): Promise<void> {
  const card = await getOne<CreditCard>('creditCards', id);
  if (!card) return;
  const ops = await getByVehicle<Expense>('expenses', card.vehicleId);
  if (ops.some((o) => o.cardId === id)) {
    throw new Error('Este cartão possui compras ou faturas registradas e não pode ser excluído. Use "Arquivar".');
  }
  await deleteOne('creditCards', id);
}

/**
 * Registra compra no cartão (à vista ou parcelada) atomicamente.
 * Cada parcela recebe sua fração exata em centavos (`splitCents`), com `date === purchaseDate`
 * para que a compra seja contabilizada como DESPESA exatamente uma vez na data da compra.
 */
export async function saveCardPurchase(input: {
  vehicleId: ID;
  cardId: ID;
  description: string;
  category: Expense['category'];
  categoryId?: ID | '';
  purchaseDate: string;
  totalAmount: Cents;
  installments: number;
  firstInvoice?: string;
  store?: string;
  notes?: string;
  projectItemId?: ID | '';
  maintenanceId?: ID | '';
  inspectionItemId?: ID | '';
}): Promise<Expense[]> {
  const card = await getOne<CreditCard>('creditCards', input.cardId);
  if (!card) throw new Error('Cartão de crédito não encontrado.');
  if (!input.description.trim()) throw new Error('Informe a descrição da compra.');
  const total = assertCents(input.totalAmount, 'Valor total da compra', { required: true }) as number;
  if (total <= 0) throw new Error('O valor total da compra deve ser maior que zero.');
  const n = Math.max(1, Math.min(60, Math.floor(input.installments || 1)));

  const parts = splitCents(total, n);
  const firstMonth = input.firstInvoice || computeCardCycleMonth(input.purchaseDate, card.closingDay);
  const groupId = uid();

  const rows: Expense[] = parts.map((partAmount, idx) =>
    newExpense(input.vehicleId, {
      kind: 'expense',
      isCardPurchase: true,
      cardId: card.id,
      description: n > 1 ? `${input.description.trim()} (${idx + 1}/${n})` : input.description.trim(),
      category: input.category,
      categoryId: input.categoryId || '',
      date: input.purchaseDate || todayISO(),
      amount: partAmount,
      paymentStatus: 'pendente',
      installments: n,
      installmentNumber: idx + 1,
      installmentGroupId: groupId,
      invoiceMonth: addCycleMonth(firstMonth, idx),
      store: input.store?.trim() || '',
      notes: input.notes?.trim() || '',
      projectItemId: input.projectItemId || '',
      maintenanceId: input.maintenanceId || '',
      inspectionItemId: input.inspectionItemId || '',
    }),
  );

  await atomic(['expenses'], (os) => {
    for (const r of rows) os('expenses').put(r);
  });
  await logActivity(
    input.vehicleId,
    `Compra no cartão ${card.name}: ${input.description.trim()} (${formatBRL(total)}${n > 1 ? ` em ${n}x` : ''})`,
    'money',
    '#/financeiro',
  );
  return rows;
}

/** Exclui todas as parcelas de uma mesma compra no cartão atomicamente e limpa vínculos. */
export async function deleteCardPurchaseGroup(groupId: ID): Promise<void> {
  await atomic(['expenses', 'purchases', 'media'], (os) => {
    const allReq = os('expenses').getAll();
    allReq.onsuccess = () => {
      const all = allReq.result as Expense[];
      const targets = all.filter((e) => e.installmentGroupId === groupId);
      if (!targets.length) return;
      const ids = new Set(targets.map((t) => t.id));
      const refs = new Set<RefKey>(targets.map((t): RefKey => `expense:${t.id}`));
      const vehicleId = targets[0].vehicleId;
      const now = nowISO();

      txUpdateRecords<Purchase>(os('purchases'), 'vehicleId', vehicleId, (p) =>
        p.expenseId && ids.has(p.expenseId) ? { ...p, expenseId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', vehicleId, (m) =>
        m.refs.some((r) => refs.has(r)) ? { ...m, refs: m.refs.filter((r) => !refs.has(r)), updatedAt: now } : null,
      );
      for (const t of targets) os('expenses').delete(t.id);
    };
  });
}

/**
 * Registra o pagamento (total ou parcial) de uma fatura de cartão.
 * Cria um lançamento `card-payment` que debita a conta bancária SEM duplicar a despesa!
 */
export async function payCardInvoice(input: {
  vehicleId: ID;
  cardId: ID;
  invoiceMonth: string;
  accountId: ID;
  amount: Cents;
  date: string;
}): Promise<Expense> {
  const card = await getOne<CreditCard>('creditCards', input.cardId);
  if (!card) throw new Error('Cartão não encontrado.');
  if (!input.accountId) throw new Error('Selecione a conta para pagamento da fatura.');
  const amount = assertCents(input.amount, 'Valor do pagamento', { required: true }) as number;
  if (amount <= 0) throw new Error('O valor do pagamento deve ser maior que zero.');

  return saveExpense(
    newExpense(input.vehicleId, {
      kind: 'card-payment',
      cardId: card.id,
      invoiceMonth: input.invoiceMonth,
      accountId: input.accountId,
      amount,
      date: input.date || todayISO(),
      paidDate: input.date || todayISO(),
      paymentStatus: 'pago',
      description: `Pagamento fatura ${card.name} (${input.invoiceMonth})`,
      category: 'documentacao',
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Operações recorrentes (geração explícita pelo usuário)              */
/* ------------------------------------------------------------------ */

export function newRecurringOperation(vehicleId: ID, partial: Partial<RecurringOperation> = {}): RecurringOperation {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    description: '',
    kind: 'expense',
    amount: 0,
    accountId: '',
    category: 'manutencao',
    categoryId: '',
    frequency: 'mensal',
    nextDate: todayISO(),
    lastGeneratedDate: '',
    active: true,
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveRecurringOperation(r: RecurringOperation): Promise<RecurringOperation> {
  if (!r.description.trim()) throw new Error('Informe a descrição da recorrência.');
  const amount = assertCents(r.amount, 'Valor recorrente', { required: true }) as number;
  const next: RecurringOperation = { ...r, description: r.description.trim(), amount, updatedAt: nowISO() };
  await putOne('financeRecurring', next);
  return next;
}

export async function deleteRecurringOperation(id: ID): Promise<void> {
  await deleteOne('financeRecurring', id);
}

/** Gera explicitamente um lançamento pendente a partir de uma regra recorrente e avança nextDate. */
export async function generateFromRecurring(id: ID): Promise<Expense> {
  const rec = await getOne<RecurringOperation>('financeRecurring', id);
  if (!rec) throw new Error('Recorrência não encontrada.');
  const op = newExpense(rec.vehicleId, {
    kind: rec.kind,
    description: rec.description,
    amount: rec.amount,
    accountId: rec.accountId,
    category: rec.category,
    categoryId: rec.categoryId,
    date: rec.nextDate,
    dueDate: rec.nextDate,
    paymentStatus: 'pendente',
    recurringId: rec.id,
    notes: rec.notes,
  });
  const updatedRec: RecurringOperation = {
    ...rec,
    lastGeneratedDate: rec.nextDate,
    nextDate: nextRecurringDate(rec.nextDate, rec.frequency),
    updatedAt: nowISO(),
  };
  await atomic(['expenses', 'financeRecurring'], (os) => {
    os('expenses').put(op);
    os('financeRecurring').put(updatedRec);
  });
  await logActivity(rec.vehicleId, `Lançamento recorrente gerado: ${op.description} (${formatBRL(op.amount)})`, 'money', '#/financeiro');
  return op;
}

/* ------------------------------------------------------------------ */
/* Manutenção                                                          */
/* ------------------------------------------------------------------ */

export function newMaintenance(vehicleId: ID, partial: Partial<MaintenanceRecord> = {}): MaintenanceRecord {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    type: 'revisao',
    component: '',
    status: 'concluida',
    date: todayISO(),
    mileage: null,
    description: '',
    parts: '',
    partsCost: null,
    laborCost: null,
    totalCost: null,
    provider: '',
    responsible: '',
    warranty: '',
    notes: '',
    reminderId: '',
    inspectionItemId: '',
    projectItemId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveMaintenance(m: MaintenanceRecord): Promise<MaintenanceRecord> {
  const partsCost = assertCents(m.partsCost, 'Custo das peças');
  const laborCost = assertCents(m.laborCost, 'Custo da mão de obra');
  const rawTotal = assertCents(m.totalCost, 'Custo total');
  const totalCost = maintenanceTotalCents({ partsCost, laborCost, totalCost: rawTotal });
  const status = m.status ?? 'concluida';
  const now = nowISO();
  const next: MaintenanceRecord = { ...m, status, partsCost, laborCost, totalCost, updatedAt: now };

  let isNew = false;
  await atomic(['maintenance', 'reminders', 'vehicles', 'projectItems'], (os) => {
    const prevReq = os('maintenance').get(m.id);
    prevReq.onsuccess = () => {
      isNew = !prevReq.result;
    };
    os('maintenance').put(next);

    // Somente manutenções concluídas atualizam lembrete e quilometragem do veículo
    if (status === 'concluida') {
      if (next.reminderId) {
        const remReq = os('reminders').get(next.reminderId);
        remReq.onsuccess = () => {
          const r = remReq.result as Reminder | undefined;
          if (r && (!r.lastDate || next.date >= r.lastDate)) {
            os('reminders').put({
              ...r,
              lastDate: next.date,
              lastKm: next.mileage ?? r.lastKm,
              nextDueDate: '',
              nextDueKm: null,
              completedAt: next.date,
              updatedAt: now,
            });
          }
        };
      }

      if (next.mileage !== null && next.mileage !== undefined) {
        const vehReq = os('vehicles').get(next.vehicleId);
        vehReq.onsuccess = () => {
          const v = vehReq.result as Vehicle | undefined;
          if (v && (v.mileage ?? 0) < next.mileage!) {
            os('vehicles').put({ ...v, mileage: next.mileage, updatedAt: now });
          }
        };
      }
    }

    // Mantém vínculo bidirecional em projectItems.maintenanceIds (sem alterar status ou criar despesa)
    if (next.projectItemId) {
      const pReq = os('projectItems').get(next.projectItemId);
      pReq.onsuccess = () => {
        const p = pReq.result as ProjectItem | undefined;
        if (p) {
          const ids = p.maintenanceIds ?? [];
          if (!ids.includes(next.id)) {
            os('projectItems').put({ ...p, maintenanceIds: [...ids, next.id], updatedAt: now });
          }
        }
      };
    }
  });

  if (isNew) {
    await logActivity(
      m.vehicleId,
      `Manutenção ${status === 'planejada' ? 'planejada' : 'registrada'}: ${m.description || m.component || 'serviço'}`,
      'wrench',
      `#/manutencao/${next.id}`,
    );
  }
  return next;
}

/** Exclui um registro de manutenção e limpa os vínculos em uma única transação atômica. */
export async function deleteMaintenance(id: ID): Promise<void> {
  const ref: RefKey = `maintenance:${id}`;
  await atomic(['maintenance', 'expenses', 'projectItems', 'media'], (os) => {
    const req = os('maintenance').get(id);
    req.onsuccess = () => {
      const m = req.result as MaintenanceRecord | undefined;
      if (!m) return;
      const now = nowISO();
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', m.vehicleId, (e) =>
        e.maintenanceId === id ? { ...e, maintenanceId: '', updatedAt: now } : null,
      );
      txUpdateRecords<ProjectItem>(os('projectItems'), 'vehicleId', m.vehicleId, (p) => {
        const ids = p.maintenanceIds ?? [];
        return ids.includes(id) ? { ...p, maintenanceIds: ids.filter((mid) => mid !== id), updatedAt: now } : null;
      });
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', m.vehicleId, (media) =>
        media.refs.includes(ref) ? { ...media, refs: media.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('maintenance').delete(id);
    };
  });
}

export function newReminder(vehicleId: ID, partial: Partial<Reminder> = {}): Reminder {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    type: 'troca-oleo',
    component: '',
    intervalKm: null,
    intervalMonths: null,
    lastDate: '',
    lastKm: null,
    nextDueDate: '',
    nextDueKm: null,
    completedAt: '',
    source: 'dono',
    sourceNote: '',
    active: true,
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveReminder(r: Reminder): Promise<Reminder> {
  const hasHistory = Boolean(r.lastDate || (r.lastKm !== null && r.lastKm !== undefined));
  const next: Reminder = {
    ...r,
    unknownHistory: hasHistory ? false : Boolean(r.unknownHistory),
    updatedAt: nowISO(),
  };
  await putOne('reminders', next);
  return next;
}

export async function activatePreventiveStarterPack(
  vehicleId: ID,
  drafts: {
    title: string;
    type: MaintenanceType;
    component?: string;
    intervalKm: number | null;
    intervalMonths: number | null;
    lastDate?: string;
    lastKm?: number | null;
    unknownHistory?: boolean;
    notes?: string;
  }[],
): Promise<Reminder[]> {
  const existing = await getByVehicle<Reminder>('reminders', vehicleId);
  const existingTitles = new Set(existing.map((r) => normalize(r.title)));
  const created: Reminder[] = [];

  for (const d of drafts) {
    const cleanTitle = d.title.trim();
    if (!cleanTitle || existingTitles.has(normalize(cleanTitle))) continue;
    const hasHistory = Boolean(d.lastDate || (d.lastKm !== null && d.lastKm !== undefined));
    const rec = newReminder(vehicleId, {
      title: cleanTitle,
      type: d.type,
      component: (d.component || '').trim(),
      intervalKm: d.intervalKm,
      intervalMonths: d.intervalMonths,
      lastDate: hasHistory ? d.lastDate || '' : '',
      lastKm: hasHistory ? (d.lastKm ?? null) : null,
      unknownHistory: hasHistory ? false : Boolean(d.unknownHistory ?? true),
      source: 'dono',
      sourceNote: 'Pacote inicial de manutenção preventiva',
      notes: (d.notes || '').trim(),
      active: true,
    });
    await putOne('reminders', rec);
    existingTitles.add(normalize(cleanTitle));
    created.push(rec);
  }

  if (created.length > 0) {
    await logActivity(
      vehicleId,
      `Manutenção preventiva: pacote inicial ativado (${created.length} itens)`,
      'clock',
      '#/manutencao',
    );
  }
  return created;
}

export async function deleteReminder(id: ID): Promise<void> {
  await deleteOne('reminders', id);
}

/* ------------------------------------------------------------------ */
/* IA                                                                  */
/* ------------------------------------------------------------------ */

export async function saveAnalysis(a: AIAnalysis): Promise<AIAnalysis> {
  const next = { ...a, updatedAt: nowISO() };
  await putOne('analyses', next);
  return next;
}

/** Exclui uma análise da IA e limpa os vínculos de mídia em uma única transação atômica. */
export async function deleteAnalysis(id: ID): Promise<void> {
  const ref: RefKey = `analysis:${id}`;
  await atomic(['analyses', 'media'], (os) => {
    const req = os('analyses').get(id);
    req.onsuccess = () => {
      const a = req.result as AIAnalysis | undefined;
      if (!a) return;
      const now = nowISO();
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', a.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('analyses').delete(id);
    };
  });
}

export async function saveChat(c: ChatThread): Promise<ChatThread> {
  const next = { ...c, updatedAt: nowISO() };
  await putOne('chats', next);
  return next;
}

export async function deleteChat(id: ID): Promise<void> {
  await deleteOne('chats', id);
}

/* ------------------------------------------------------------------ */
/* Mídia (vínculos)                                                    */
/* ------------------------------------------------------------------ */

/** Remove um vínculo de todas as mídias (a mídia continua na galeria). */
export async function unlinkMediaRef(ref: RefKey): Promise<void> {
  const list = await getAllByIndex<MediaRecord>('media', 'refs', ref);
  if (!list.length) return;
  await putMany(
    'media',
    list.map((m) => ({ ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: nowISO() })),
  );
}

export async function linkMedia(mediaIds: ID[], ref: RefKey): Promise<void> {
  const list: MediaRecord[] = [];
  for (const id of mediaIds) {
    const m = await getOne<MediaRecord>('media', id);
    if (m && !m.refs.includes(ref)) list.push({ ...m, refs: [...m.refs, ref], updatedAt: nowISO() });
  }
  await putMany('media', list);
}

/* ------------------------------------------------------------------ */
/* Comparações visuais antes/depois (sem duplicar Blobs)               */
/* ------------------------------------------------------------------ */

export function newMediaComparison(vehicleId: ID, partial: Partial<MediaComparison> = {}): MediaComparison {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    beforeMediaId: '',
    afterMediaId: '',
    categoryId: '',
    inspectionItemId: '',
    projectItemId: '',
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveMediaComparison(c: MediaComparison): Promise<MediaComparison> {
  if (!c.beforeMediaId || !c.afterMediaId) {
    throw new Error('Selecione duas fotos existentes para salvar a comparação.');
  }
  if (c.beforeMediaId === c.afterMediaId) {
    throw new Error('As fotos de antes e depois devem ser diferentes.');
  }
  const [before, after] = await Promise.all([
    getOne<MediaRecord>('media', c.beforeMediaId),
    getOne<MediaRecord>('media', c.afterMediaId),
  ]);
  if (!before || !after) {
    throw new Error('Uma ou ambas as fotos selecionadas não foram encontradas.');
  }
  if (before.kind !== 'image' || after.kind !== 'image') {
    throw new Error('A comparação antes/depois aceita apenas fotos.');
  }
  const next: MediaComparison = {
    ...c,
    title: c.title.trim() || `${before.description || before.name} → ${after.description || after.name}`,
    updatedAt: nowISO(),
  };
  await putOne('mediaComparisons', next);
  return next;
}

export async function deleteMediaComparison(id: ID): Promise<void> {
  await deleteOne('mediaComparisons', id);
}

/* ------------------------------------------------------------------ */
/* Central de Análises (configurações e histórico de dossiês .md)      */
/* ------------------------------------------------------------------ */

export function newAnalysisDossier(
  vehicleId: ID,
  partial: Pick<AnalysisDossierRecord, 'title' | 'generatedDate' | 'filename' | 'config' | 'charCount' | 'mediaCount'>,
): AnalysisDossierRecord {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: partial.title,
    generatedDate: partial.generatedDate,
    filename: partial.filename,
    config: {
      ...partial.config,
      // Garante que identificadores sensíveis nunca fiquem marcados ao salvar por descuido?
      // Preserva a configuração do usuário explicitamente, apenas valida valores monetários abaixo.
      selectedMediaIds: [...partial.config.selectedMediaIds],
      categories: [...partial.config.categories],
      priorities: [...partial.config.priorities],
    },
    charCount: partial.charCount,
    mediaCount: partial.mediaCount,
    createdAt: now,
    updatedAt: now,
  };
}

export async function saveAnalysisDossier(rec: AnalysisDossierRecord): Promise<AnalysisDossierRecord> {
  const next: AnalysisDossierRecord = {
    ...rec,
    title: rec.title.trim() || 'Análise',
    config: {
      ...rec.config,
      budgetMax: assertCents(rec.config.budgetMax, 'Orçamento máximo'),
      budgetMin: assertCents(rec.config.budgetMin, 'Orçamento mínimo'),
    },
    updatedAt: nowISO(),
  };
  await putOne('analysisDossiers', next);
  await logActivity(rec.vehicleId, `Dossiê salvo na Central de Análises: "${next.title}"`, 'doc', '#/analises');
  return next;
}

export async function deleteAnalysisDossier(id: ID): Promise<void> {
  await deleteOne('analysisDossiers', id);
}

/* ------------------------------------------------------------------ */
/* Closed-Loop Workflow: Snapshots, Analysis Sessions, Action Plan,    */
/* and Immutable Maintenance Log Entries                               */
/* ------------------------------------------------------------------ */

export async function saveInspectionSnapshot(snapshot: InspectionSnapshot): Promise<InspectionSnapshot> {
  await putOne('inspectionSnapshots', snapshot);
  await logActivity(
    snapshot.vehicleId,
    `Registro de relatório salvo (${snapshot.dossierCode})`,
    'doc',
    '#/relatorios',
  );
  return snapshot;
}

export async function deleteInspectionSnapshot(id: ID): Promise<void> {
  await deleteOne('inspectionSnapshots', id);
}

export async function saveAnalysisSession(session: AnalysisSession): Promise<AnalysisSession> {
  const next: AnalysisSession = {
    ...session,
    budgetLimit:
      session.budgetLimit !== undefined && session.budgetLimit !== null
        ? assertCents(session.budgetLimit, 'Teto de orçamento')
        : null,
    recommendations: session.recommendations.map((rec) => ({
      ...rec,
      estimatedPartsCost: assertCents(rec.estimatedPartsCost, 'Custo estimado de peças') ?? 0,
      estimatedLaborCost: assertCents(rec.estimatedLaborCost, 'Custo estimado de mão de obra') ?? 0,
    })),
  };
  await putOne('analysisSessions', next);
  await logActivity(
    next.vehicleId,
    `Análise salva na Central (${next.recommendations.length} recomendação(ões))`,
    'sparkle',
    '#/analises',
  );
  return next;
}

export async function deleteAnalysisSession(id: ID): Promise<void> {
  await deleteOne('analysisSessions', id);
}

export function newActionItem(vehicleId: ID, partial: Partial<ActionItem> = {}): ActionItem {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    category: 'Geral',
    priority: 'preventive',
    status: 'pending',
    source: 'manual',
    linkedInspectionItemIds: [],
    partName: '',
    partUrl: '',
    workshopName: '',
    partsCost: 0,
    laborCost: 0,
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveActionItem(item: ActionItem): Promise<ActionItem> {
  const next: ActionItem = {
    ...item,
    title: item.title.trim() || 'Tarefa sem título',
    category: item.category.trim() || 'Geral',
    partsCost: assertCents(item.partsCost, 'Valor da peça') ?? 0,
    laborCost: assertCents(item.laborCost, 'Mão de obra') ?? 0,
    linkedInspectionItemIds: Array.from(new Set(item.linkedInspectionItemIds || [])),
    updatedAt: nowISO(),
  };
  await putOne('actionItems', next);
  return next;
}

export async function deleteActionItem(id: ID): Promise<void> {
  await deleteOne('actionItems', id);
}

export async function getActionPlanConfig(vehicleId: ID): Promise<ActionPlanConfig | undefined> {
  return getOne<ActionPlanConfig>('actionPlanConfigs', vehicleId);
}

export async function saveActionPlanConfig(
  vehicleId: ID,
  patch: {
    mode: ActionPlanMode;
    monthlyBudgetLimit?: Cents | null;
    tasksPerMonth?: number | null;
    targetEndDate?: string;
  },
): Promise<ActionPlanConfig> {
  const next: ActionPlanConfig = {
    id: vehicleId,
    vehicleId,
    mode: patch.mode,
    monthlyBudgetLimit:
      patch.monthlyBudgetLimit !== undefined && patch.monthlyBudgetLimit !== null
        ? assertCents(patch.monthlyBudgetLimit, 'Orçamento mensal')
        : null,
    tasksPerMonth:
      patch.tasksPerMonth !== undefined && patch.tasksPerMonth !== null && patch.tasksPerMonth > 0
        ? Math.floor(patch.tasksPerMonth)
        : null,
    targetEndDate: patch.targetEndDate?.trim() || '',
    updatedAt: nowISO(),
  };
  await putOne('actionPlanConfigs', next);
  return next;
}

/**
 * Atomically saves the ActionPlanConfig and a batch of reviewed ActionItems
 * (skipping exact active duplicates by recommendationId or title + category).
 */
export async function saveGeneratedActionPlan(
  vehicleId: ID,
  configInput: {
    mode: ActionPlanMode;
    monthlyBudgetLimit?: Cents | null;
    tasksPerMonth?: number | null;
    targetEndDate?: string;
  },
  draftItems: Partial<ActionItem>[],
): Promise<{ config: ActionPlanConfig; created: ActionItem[]; skipped: number }> {
  const existing = await getByVehicle<ActionItem>('actionItems', vehicleId);
  const config: ActionPlanConfig = {
    id: vehicleId,
    vehicleId,
    mode: configInput.mode,
    monthlyBudgetLimit:
      configInput.monthlyBudgetLimit !== undefined && configInput.monthlyBudgetLimit !== null
        ? assertCents(configInput.monthlyBudgetLimit, 'Orçamento mensal')
        : null,
    tasksPerMonth:
      configInput.tasksPerMonth !== undefined &&
      configInput.tasksPerMonth !== null &&
      configInput.tasksPerMonth > 0
        ? Math.floor(configInput.tasksPerMonth)
        : null,
    targetEndDate: configInput.targetEndDate?.trim() || '',
    updatedAt: nowISO(),
  };

  const created: ActionItem[] = [];
  let skipped = 0;

  for (const draft of draftItems) {
    const cleanTitle = (draft.title || '').trim();
    if (!cleanTitle) continue;
    const normTitle = normalize(cleanTitle);

    const isDup = existing.some(
      (ex) =>
        ex.status !== 'done' &&
        ((draft.recommendationId && ex.recommendationId === draft.recommendationId) ||
          normalize(ex.title) === normTitle),
    );
    if (isDup) {
      skipped++;
      continue;
    }

    const item = newActionItem(vehicleId, {
      ...draft,
      title: cleanTitle,
      category: (draft.category || 'Geral').trim() || 'Geral',
      partsCost: assertCents(draft.partsCost ?? 0, 'Valor da peça') ?? 0,
      laborCost: assertCents(draft.laborCost ?? 0, 'Mão de obra') ?? 0,
      source: draft.source || (config.mode === 'ai_autopilot' ? 'ai_plan' : 'manual'),
      status: 'pending',
    });
    created.push(item);
    existing.push(item);
  }

  await atomic(['actionPlanConfigs', 'actionItems'], (os) => {
    os('actionPlanConfigs').put(config);
    created.forEach((item) => os('actionItems').put(item));
  });

  await logActivity(
    vehicleId,
    `Plano de Ação configurado (${config.mode === 'ai_autopilot' ? 'IA' : 'Manual'} · ${created.length} tarefa(s) adicionada(s))`,
    'roadmap',
    '#/plano-de-acao',
  );

  return { config, created, skipped };
}

/**
 * Creates an ActionItem directly from a flagged Report item (source: 'report_shortcut').
 * Prevents duplicates if an active (non-done) ActionItem already links to the same inspection item.
 */
export async function createActionFromReportItem(
  vehicleId: ID,
  entry: TriageItemView,
): Promise<{ item: ActionItem; alreadyExisted: boolean }> {
  const existing = await getByVehicle<ActionItem>('actionItems', vehicleId);
  const activeMatch = existing.find(
    (a) => a.status !== 'done' && a.linkedInspectionItemIds.includes(entry.item.id),
  );
  if (activeMatch) {
    return { item: activeMatch, alreadyExisted: true };
  }

  const created = await saveActionItem(
    newActionItem(vehicleId, {
      title: entry.item.name,
      category: entry.category?.name || 'Vistoria',
      priority: inferActionPriorityFromTriage(entry),
      status: 'pending',
      source: 'report_shortcut',
      linkedInspectionItemIds: [entry.item.id],
      partsCost: entry.item.estimatedCost ?? 0,
      laborCost: 0,
      notes: [entry.diagnosisSummary, entry.item.notes.trim()].filter(Boolean).join(' — '),
    }),
  );

  await logActivity(
    vehicleId,
    `Item "${created.title}" enviado do Relatório para o Plano de Ação`,
    'roadmap',
    '#/plano-de-acao',
  );
  return { item: created, alreadyExisted: false };
}

/**
 * Promotes a single AnalysisRecommendation into an ActionItem and persists
 * `promotedToActionId` atomically on the AnalysisSession to prevent duplicates.
 */
export async function promoteRecommendationToAction(
  sessionId: ID,
  recommendationId: ID,
): Promise<{ action: ActionItem; session: AnalysisSession; alreadyPromoted: boolean }> {
  const session = await getOne<AnalysisSession>('analysisSessions', sessionId);
  if (!session) throw new Error('Sessão de análise não encontrada.');

  const rec = session.recommendations.find((r) => r.id === recommendationId);
  if (!rec) throw new Error('Recomendação não encontrada nesta análise.');

  if (rec.promotedToActionId) {
    const existingAction = await getOne<ActionItem>('actionItems', rec.promotedToActionId);
    if (existingAction) {
      return { action: existingAction, session, alreadyPromoted: true };
    }
  }

  const action = newActionItem(session.vehicleId, {
    title: rec.title,
    category: rec.category,
    priority: rec.priority,
    status: 'pending',
    source: 'analysis',
    analysisSessionId: session.id,
    recommendationId: rec.id,
    linkedInspectionItemIds: [...rec.linkedInspectionItemIds],
    partsCost: assertCents(rec.estimatedPartsCost, 'Valor estimado de peças') ?? 0,
    laborCost: assertCents(rec.estimatedLaborCost, 'Valor estimado de mão de obra') ?? 0,
    notes: [rec.diagnosis, rec.legalNote ? `Atenção legal (CTB/CONTRAN): ${rec.legalNote}` : '']
      .filter(Boolean)
      .join('\n'),
  });

  const updatedSession: AnalysisSession = {
    ...session,
    recommendations: session.recommendations.map((r) =>
      r.id === rec.id ? { ...r, promotedToActionId: action.id } : r,
    ),
  };

  await atomic(['actionItems', 'analysisSessions'], (os) => {
    os('actionItems').put(action);
    os('analysisSessions').put(updatedSession);
  });

  await logActivity(
    session.vehicleId,
    `Recomendação "${action.title}" adicionada ao Plano de Ação`,
    'roadmap',
    '#/plano-de-acao',
  );

  return { action, session: updatedSession, alreadyPromoted: false };
}

/**
 * Promotes every unpromoted recommendation in an AnalysisSession into ActionItems in one atomic batch.
 */
export async function promoteAllRecommendationsToActions(
  sessionId: ID,
): Promise<{ createdCount: number; skippedCount: number; session: AnalysisSession }> {
  const session = await getOne<AnalysisSession>('analysisSessions', sessionId);
  if (!session) throw new Error('Sessão de análise não encontrada.');

  const actionsToCreate: ActionItem[] = [];
  let skippedCount = 0;

  const updatedRecs: AnalysisRecommendation[] = session.recommendations.map((rec) => {
    if (rec.promotedToActionId) {
      skippedCount++;
      return rec;
    }
    const action = newActionItem(session.vehicleId, {
      title: rec.title,
      category: rec.category,
      priority: rec.priority,
      status: 'pending',
      source: 'analysis',
      analysisSessionId: session.id,
      recommendationId: rec.id,
      linkedInspectionItemIds: [...rec.linkedInspectionItemIds],
      partsCost: assertCents(rec.estimatedPartsCost, 'Valor estimado de peças') ?? 0,
      laborCost: assertCents(rec.estimatedLaborCost, 'Valor estimado de mão de obra') ?? 0,
      notes: [rec.diagnosis, rec.legalNote ? `Atenção legal (CTB/CONTRAN): ${rec.legalNote}` : '']
        .filter(Boolean)
        .join('\n'),
    });
    actionsToCreate.push(action);
    return { ...rec, promotedToActionId: action.id };
  });

  if (actionsToCreate.length === 0) {
    return { createdCount: 0, skippedCount, session };
  }

  const updatedSession: AnalysisSession = {
    ...session,
    recommendations: updatedRecs,
  };

  await atomic(['actionItems', 'analysisSessions'], (os) => {
    actionsToCreate.forEach((a) => os('actionItems').put(a));
    os('analysisSessions').put(updatedSession);
  });

  await logActivity(
    session.vehicleId,
    `${actionsToCreate.length} recomendação(ões) enviadas da Central de Análise para o Plano de Ação`,
    'roadmap',
    '#/plano-de-acao',
  );

  return { createdCount: actionsToCreate.length, skippedCount, session: updatedSession };
}

/**
 * Infers the best financial expense category for a completed Action Plan task.
 */
export function inferExpenseCategoryFromAction(
  action: Pick<ActionItem, 'category' | 'priority' | 'title'>,
): ExpenseCategory {
  const text = normalize(`${action.category} ${action.title}`);
  if (/(document|ipva|licenciamento|vistoria detran|taxa|multa|seguro)/.test(text)) return 'documentacao';
  if (/(limpeza|higieniza|lavagem|polimento|cera|estetica)/.test(text)) return 'limpeza';
  if (/(ferramenta|chave|macaco|torquimetro)/.test(text)) return 'ferramentas';
  if (/(acessorio|multimidia|som|radio|alto-falante|camera|sensor|pelicula|insulfilm|calota)/.test(text)) {
    return action.priority === 'upgrade' ? 'personalizacao' : 'acessorios';
  }
  if (/(instalacao|instalar)/.test(text)) return 'instalacao';
  if (action.priority === 'upgrade') return 'personalizacao';
  if (/(reparo|conserto|solda|troca|substitu)/.test(text)) return 'reparos';
  return 'manutencao';
}

/**
 * Infers the best MaintenanceRecord type for a completed Action Plan task.
 */
export function inferMaintenanceTypeFromAction(
  action: Pick<ActionItem, 'category' | 'title'>,
): MaintenanceType {
  const text = normalize(`${action.category} ${action.title}`);
  if (/(troca de oleo|oleo do motor|\boleo\b)/.test(text)) return 'troca-oleo';
  if (/filtro de oleo/.test(text)) return 'filtro-oleo';
  if (/filtro de ar/.test(text)) return 'filtro-ar';
  if (/filtro de combustivel/.test(text)) return 'filtro-combustivel';
  if (/filtro de cabine|ar interno/.test(text)) return 'filtro-cabine';
  if (/\bfiltro/.test(text)) return 'filtros';
  if (/\bfreio|pastilha|disco|lona|fluido de freio/.test(text)) return 'freios';
  if (/\bpneu|estepe/.test(text)) return 'pneus';
  if (/alinhamento|balanceamento|geometria/.test(text)) return 'alinhamento';
  if (/suspens|amortecedor|mola|bucha|pivo|terminal|bandeja/.test(text)) return 'suspensao';
  if (/bateria|alternador/.test(text)) return 'bateria';
  if (/arrefec|radiador|ventoinha|aditivo|mangueira/.test(text)) return 'arrefecimento';
  if (/direcao|volante|caixa de direcao/.test(text)) return 'direcao';
  if (/ar-condicionado|ar condicionado|compressor|evaporador/.test(text)) return 'ar-condicionado';
  if (/eletric|farol|lanterna|lampada|chicote|fusivel|rele/.test(text)) return 'eletrica';
  if (/cambio|embreagem|marcha/.test(text)) return 'cambio';
  if (/motor|correia|vela|bobina|junta|injecao/.test(text)) return 'motor';
  return 'revisao';
}

/**
 * Batch-promotes multiple flagged report items into the Action Plan in one atomic transaction,
 * automatically skipping items that already have an active linked action.
 */
export async function createActionsFromReportItems(
  vehicleId: ID,
  entries: TriageItemView[],
): Promise<{ created: ActionItem[]; skippedCount: number }> {
  if (entries.length === 0) return { created: [], skippedCount: 0 };

  const existingActions = await getByVehicle<ActionItem>('actionItems', vehicleId);
  const workingActions = [...existingActions];
  const seenItemIds = new Set<ID>();
  const created: ActionItem[] = [];
  let skippedCount = 0;

  for (const entry of entries) {
    if (seenItemIds.has(entry.item.id)) {
      skippedCount++;
      continue;
    }
    seenItemIds.add(entry.item.id);

    const activeMatch = workingActions.find(
      (a) => a.status !== 'done' && a.linkedInspectionItemIds.includes(entry.item.id),
    );
    if (activeMatch) {
      skippedCount++;
      continue;
    }

    const item = newActionItem(vehicleId, {
      title: entry.item.name,
      category: entry.category?.name || 'Vistoria',
      priority: inferActionPriorityFromTriage(entry),
      status: 'pending',
      source: 'report_shortcut',
      linkedInspectionItemIds: [entry.item.id],
      partsCost: entry.item.estimatedCost ?? 0,
      laborCost: 0,
      notes: [entry.diagnosisSummary, entry.item.notes.trim()].filter(Boolean).join(' — '),
    });
    created.push(item);
    workingActions.push(item);
  }

  if (created.length > 0) {
    await atomic(['actionItems'], (os) => {
      created.forEach((a) => os('actionItems').put(a));
    });
    await logActivity(
      vehicleId,
      created.length === 1
        ? `Item "${created[0].title}" enviado do Relatório para o Plano de Ação`
        : `${created.length} itens enviados do Relatório para o Plano de Ação`,
      'roadmap',
      '#/plano-de-acao',
    );
  }

  return { created, skippedCount };
}

/**
 * Atomically completes an ActionItem and closes the entire workflow loop:
 * 1. Marks ActionItem as 'done' with completedAt and completedMileageKm.
 * 2. Updates Vehicle.mileage if completedMileageKm is higher.
 * 3. Appends an immutable MaintenanceLogEntry AND creates a linked MaintenanceRecord.
 * 4. Creates a paid Expense in Financeiro (with category) when finalPaidCents > 0.
 * 5. Reverts linked InspectionItems to healthy/intact state via `sanitizeDiagnostics`.
 */
export async function completeActionItem(
  actionId: ID,
  params: {
    completedMileageKm: number | null;
    finalPaidCents: Cents;
    expenseCategory?: ExpenseCategory;
    maintenanceType?: MaintenanceType;
    workshopName?: string;
    notes?: string;
    afterMediaId?: ID | null;
    pinPart?: {
      system: string;
      partName: string;
      oemCode?: string;
      aftermarketCode?: string;
      brand?: string;
      notes?: string;
      sourceProductId?: ID | '';
    } | null;
  },
): Promise<{
  action: ActionItem;
  logEntry: MaintenanceLogEntry;
  maintenanceRecord: MaintenanceRecord;
  expenseRecord: Expense | null;
  resolvedInspectionIds: ID[];
  vehicleMileageUpdated: boolean;
  pairedComparison: MediaComparison | null;
  pinnedPart: ConfirmedPart | null;
}> {
  const existing = await getOne<ActionItem>('actionItems', actionId);
  if (!existing) throw new Error('Tarefa do Plano de Ação não encontrada.');

  const finalPaid = assertCents(params.finalPaidCents, 'Valor final pago') ?? 0;
  const mileageKm = params.completedMileageKm;
  if (mileageKm !== null && (!Number.isInteger(mileageKm) || mileageKm < 0)) {
    throw new Error('A quilometragem atual deve ser um número inteiro não negativo.');
  }

  const vehicle = await getOne<Vehicle>('vehicles', existing.vehicleId);
  const categories = await getByVehicle<InspectionCategory>('inspectionCategories', existing.vehicleId);
  const catMap = new Map(categories.map((c) => [c.id, c]));

  const now = nowISO();
  const today = todayISO();

  // Keep partsCost + laborCost synchronized with finalPaid so financial summaries stay exact
  let nextPartsCost = existing.partsCost;
  let nextLaborCost = existing.laborCost;
  if (nextPartsCost + nextLaborCost !== finalPaid) {
    if (finalPaid >= existing.laborCost) {
      nextPartsCost = finalPaid - existing.laborCost;
    } else {
      nextPartsCost = finalPaid;
      nextLaborCost = 0;
    }
  }

  const workshopName =
    params.workshopName !== undefined ? params.workshopName.trim() : existing.workshopName || '';
  const notes = params.notes !== undefined ? params.notes.trim() : existing.notes || '';
  const resolvedExpenseCategory: ExpenseCategory =
    params.expenseCategory ?? inferExpenseCategoryFromAction(existing);
  const resolvedMaintenanceType: MaintenanceType =
    params.maintenanceType ?? inferMaintenanceTypeFromAction(existing);
  const primaryInspectionId = existing.linkedInspectionItemIds[0] || '';

  const updatedAction: ActionItem = {
    ...existing,
    status: 'done',
    partsCost: nextPartsCost,
    laborCost: nextLaborCost,
    workshopName: workshopName || undefined,
    notes: notes || undefined,
    completedAt: now,
    completedMileageKm: mileageKm,
    updatedAt: now,
  };

  const logEntry: MaintenanceLogEntry = {
    id: uid(),
    vehicleId: existing.vehicleId,
    actionItemId: existing.id,
    title: existing.title,
    category: existing.category,
    doneAt: now,
    mileageKm,
    totalPaid: finalPaid,
    workshopName: workshopName || undefined,
    notes: notes || undefined,
  };

  const maintenanceRecord: MaintenanceRecord = newMaintenance(existing.vehicleId, {
    type: resolvedMaintenanceType,
    component: existing.category,
    status: 'concluida',
    date: today,
    mileage: mileageKm,
    description: existing.title,
    parts: existing.partName || '',
    partsCost: nextPartsCost,
    laborCost: nextLaborCost,
    totalCost: finalPaid,
    provider: workshopName,
    notes,
    inspectionItemId: primaryInspectionId,
  });

  const expenseRecord: Expense | null =
    finalPaid > 0
      ? newExpense(existing.vehicleId, {
          kind: 'expense',
          description: existing.title,
          category: resolvedExpenseCategory,
          date: today,
          paidDate: today,
          amount: finalPaid,
          paymentStatus: 'pago',
          store: workshopName,
          notes,
          maintenanceId: maintenanceRecord.id,
          inspectionItemId: primaryInspectionId,
        })
      : null;

  let vehicleMileageUpdated = false;
  let updatedVehicle: Vehicle | null = null;
  if (vehicle && mileageKm !== null && (vehicle.mileage === null || mileageKm > vehicle.mileage)) {
    vehicleMileageUpdated = true;
    updatedVehicle = { ...vehicle, mileage: mileageKm, updatedAt: now };
  }

  const itemsToResolve: InspectionItem[] = [];
  for (const inspId of existing.linkedInspectionItemIds) {
    const insp = await getOne<InspectionItem>('inspectionItems', inspId);
    if (!insp || insp.vehicleId !== existing.vehicleId) continue;
    const cat = catMap.get(insp.categoryId);
    const { definition } = getDiagnosticOptionsForItem(insp.name, cat?.key);
    const healthyDiagnostics = sanitizeDiagnostics([definition.normal], definition);
    const historyEntry = makeHistoryEntry(
      'status',
      `Resolvido pelo Plano de Ação ("${existing.title}") — marcado como ${definition.normal}.`,
    );
    itemsToResolve.push({
      ...insp,
      status: 'concluido',
      diagnostics: healthyDiagnostics,
      inspectedAt: today,
      completedAt: today,
      history: [...(insp.history || []), historyEntry],
      updatedAt: now,
    });
  }

  let pairedComparison: MediaComparison | null = null;
  if (params.afterMediaId) {
    const vehicleMedia = await getByVehicle<MediaRecord>('media', existing.vehicleId);
    const afterMedia = vehicleMedia.find((m) => m.id === params.afterMediaId);
    const beforeMedia = findBeforeMediaForInspection(vehicleMedia, existing.linkedInspectionItemIds);
    if (afterMedia && beforeMedia && beforeMedia.id !== afterMedia.id) {
      pairedComparison = newMediaComparison(existing.vehicleId, {
        title: existing.title,
        beforeMediaId: beforeMedia.id,
        afterMediaId: afterMedia.id,
        inspectionItemId: primaryInspectionId,
        maintenanceId: maintenanceRecord.id,
        actionItemId: existing.id,
        notes: notes || 'Comparação registrada automaticamente ao concluir o reparo.',
      });
    }
  }

  await atomic(
    ['actionItems', 'vehicles', 'maintenanceLogs', 'maintenance', 'expenses', 'inspectionItems', 'mediaComparisons', 'media'],
    (os) => {
      os('actionItems').put(updatedAction);
      if (updatedVehicle) os('vehicles').put(updatedVehicle);
      os('maintenanceLogs').put(logEntry);
      os('maintenance').put(maintenanceRecord);
      if (expenseRecord) os('expenses').put(expenseRecord);
      itemsToResolve.forEach((it) => os('inspectionItems').put(it));
      if (pairedComparison) os('mediaComparisons').put(pairedComparison);
      if (params.afterMediaId) {
        const mediaReq = os('media').get(params.afterMediaId);
        mediaReq.onsuccess = () => {
          const m = mediaReq.result as MediaRecord | undefined;
          if (!m) return;
          const nextRefs = new Set<RefKey>(m.refs);
          nextRefs.add(`maintenance:${maintenanceRecord.id}`);
          if (primaryInspectionId) nextRefs.add(`inspection:${primaryInspectionId}`);
          const nextTags = new Set(m.tags ?? []);
          nextTags.add('peca-nova');
          os('media').put({
            ...m,
            phase: 'depois',
            refs: [...nextRefs],
            tags: [...nextTags],
            updatedAt: now,
          });
        };
      }
    },
  );

  let pinnedPart: ConfirmedPart | null = null;
  if (params.pinPart && params.pinPart.partName.trim()) {
    const pinned = await pinConfirmedPart(existing.vehicleId, {
      ...params.pinPart,
      sourceActionId: existing.id,
    });
    pinnedPart = pinned.part;
  }

  await logActivity(
    existing.vehicleId,
    expenseRecord
      ? `Serviço concluído: "${existing.title}" (${formatBRL(finalPaid)}) lançado em Manutenção e Financeiro`
      : `Serviço concluído: "${existing.title}" lançado em Manutenção`,
    'checkCircle',
    '#/manutencao',
  );

  return {
    action: updatedAction,
    logEntry,
    maintenanceRecord,
    expenseRecord,
    resolvedInspectionIds: itemsToResolve.map((i) => i.id),
    vehicleMileageUpdated,
    pairedComparison,
    pinnedPart,
  };
}

/* ------------------------------------------------------------------ */
/* Peças confirmadas na prática (`confirmedParts`)                     */
/* ------------------------------------------------------------------ */

export function newConfirmedPart(vehicleId: ID, partial: Partial<ConfirmedPart> = {}): ConfirmedPart {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    system: '',
    partName: '',
    oemCode: '',
    aftermarketCode: '',
    brand: '',
    notes: '',
    sourceProductId: '',
    sourceActionId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveConfirmedPart(part: ConfirmedPart): Promise<ConfirmedPart> {
  const next: ConfirmedPart = {
    ...part,
    system: part.system.trim(),
    partName: part.partName.trim(),
    oemCode: part.oemCode.trim(),
    aftermarketCode: part.aftermarketCode.trim(),
    brand: part.brand.trim(),
    notes: part.notes.trim(),
    updatedAt: nowISO(),
  };
  await putOne('confirmedParts', next);
  return next;
}

export async function deleteConfirmedPart(id: ID): Promise<void> {
  await deleteOne('confirmedParts', id);
}

/**
 * Pins a confirmed part into `confirmedParts` without creating duplicate entries.
 * Duplicates match by normalized part name + brand + (OEM code or aftermarket code).
 */
export async function pinConfirmedPart(
  vehicleId: ID,
  input: {
    system?: string;
    partName: string;
    oemCode?: string;
    aftermarketCode?: string;
    brand?: string;
    notes?: string;
    sourceProductId?: ID | '';
    sourceActionId?: ID | '';
  },
): Promise<{ part: ConfirmedPart; alreadyExisted: boolean }> {
  const partName = input.partName.trim();
  if (!partName) throw new Error('Informe o nome da peça para fixar na ficha do veículo.');

  const brand = (input.brand || '').trim();
  const oemCode = (input.oemCode || '').trim();
  const aftermarketCode = (input.aftermarketCode || '').trim();

  const existing = await getByVehicle<ConfirmedPart>('confirmedParts', vehicleId);
  const normName = normalize(partName);
  const normBrand = normalize(brand);
  const normOem = normalize(oemCode);
  const normAlt = normalize(aftermarketCode);

  const match = existing.find((p) => {
    const pOem = normalize(p.oemCode);
    const pAlt = normalize(p.aftermarketCode);
    const sameCode =
      (normOem && (pOem === normOem || pAlt === normOem)) ||
      (normAlt && (pOem === normAlt || pAlt === normAlt));
    const sameNameBrand = normalize(p.partName) === normName && normalize(p.brand) === normBrand;
    if (normOem || normAlt) {
      return sameCode && normalize(p.partName) === normName;
    }
    return sameNameBrand;
  });

  if (match) {
    return { part: match, alreadyExisted: true };
  }

  const created = await saveConfirmedPart(
    newConfirmedPart(vehicleId, {
      system: (input.system || '').trim() || 'Geral',
      partName,
      oemCode,
      aftermarketCode,
      brand,
      notes: (input.notes || '').trim(),
      sourceProductId: input.sourceProductId || '',
      sourceActionId: input.sourceActionId || '',
    }),
  );

  await logActivity(
    vehicleId,
    `Peça confirmada fixada na ficha: "${created.partName}"${created.brand ? ` (${created.brand})` : ''}`,
    'gear',
    '#/veiculo',
  );

  return { part: created, alreadyExisted: false };
}

/* ------------------------------------------------------------------ */
/* OBD-II e Diário de Sintomas (`obdLogs`)                             */
/* ------------------------------------------------------------------ */

export function newObdLog(vehicleId: ID, partial: Partial<ObdLog> = {}): ObdLog {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    dtcCode: '',
    title: '',
    date: todayISO(),
    mileageKm: null,
    condition: 'intermitente',
    status: 'ativo',
    notes: '',
    source: 'manual',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveObdLog(log: ObdLog): Promise<ObdLog> {
  const next: ObdLog = {
    ...log,
    dtcCode: log.dtcCode.trim().toUpperCase(),
    title: log.title.trim(),
    notes: log.notes.trim(),
    updatedAt: nowISO(),
  };
  await putOne('obdLogs', next);
  return next;
}

export async function deleteObdLog(id: ID): Promise<void> {
  await deleteOne('obdLogs', id);
}

/* ------------------------------------------------------------------ */
/* Abastecimento e consumo real (`fuelLogs`)                           */
/* ------------------------------------------------------------------ */

export function newFuelLog(vehicleId: ID, partial: Partial<FuelLog> = {}): FuelLog {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    date: todayISO(),
    mileageKm: 0,
    liters: 0,
    totalPaidCents: 0,
    pricePerLiterCents: 0,
    fuelType: 'gasolina-comum',
    fullTank: true,
    station: '',
    notes: '',
    expenseId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

const FUEL_LABEL_MAP: Record<FuelLog['fuelType'], string> = {
  'gasolina-comum': 'Gasolina comum',
  'gasolina-aditivada': 'Gasolina aditivada',
  etanol: 'Etanol',
  diesel: 'Diesel',
  gnv: 'GNV',
};

/**
 * Atomically saves a fill-up record:
 * 1. Computes `pricePerLiterCents` in integer BRL cents.
 * 2. Creates or updates the linked paid Expense in Financeiro under category `'combustivel'`.
 * 3. Updates `vehicle.mileage` if the logged odometer is higher.
 */
export async function saveFuelLogAtomic(log: FuelLog): Promise<{
  fuelLog: FuelLog;
  expense: Expense;
  vehicleMileageUpdated: boolean;
}> {
  if (!Number.isFinite(log.liters) || log.liters <= 0) {
    throw new Error('Informe uma quantidade de litros maior que zero.');
  }
  if (!Number.isInteger(log.mileageKm) || log.mileageKm < 0) {
    throw new Error('Informe uma quilometragem inteira válida.');
  }
  const totalPaidCents = assertCents(log.totalPaidCents, 'Valor total pago') ?? 0;
  if (totalPaidCents <= 0) {
    throw new Error('Informe um valor total pago maior que zero.');
  }

  const pricePerLiterCents = Math.round(totalPaidCents / log.liters);
  const now = nowISO();
  const existingExpense = log.expenseId ? await getOne<Expense>('expenses', log.expenseId) : undefined;
  const vehicle = await getOne<Vehicle>('vehicles', log.vehicleId);
  const station = log.station.trim();
  const fuelLabel = FUEL_LABEL_MAP[log.fuelType] || 'Combustível';
  const litersStr = log.liters.toFixed(2).replace('.', ',');
  const desc = station
    ? `Abastecimento (${fuelLabel} · ${litersStr} L) — ${station}`
    : `Abastecimento (${fuelLabel} · ${litersStr} L)`;

  const expense: Expense = existingExpense
    ? {
        ...existingExpense,
        description: desc,
        category: 'combustivel',
        date: log.date || todayISO(),
        paidDate: log.date || todayISO(),
        amount: totalPaidCents,
        paymentStatus: 'pago',
        store: station,
        notes: log.notes.trim(),
        fuelLogId: log.id,
        updatedAt: now,
      }
    : newExpense(log.vehicleId, {
        kind: 'expense',
        description: desc,
        category: 'combustivel',
        date: log.date || todayISO(),
        paidDate: log.date || todayISO(),
        amount: totalPaidCents,
        paymentStatus: 'pago',
        store: station,
        notes: log.notes.trim(),
        fuelLogId: log.id,
      });

  const fuelLog: FuelLog = {
    ...log,
    totalPaidCents,
    pricePerLiterCents,
    station,
    notes: log.notes.trim(),
    expenseId: expense.id,
    updatedAt: now,
  };

  let vehicleMileageUpdated = false;
  let updatedVehicle: Vehicle | null = null;
  if (vehicle && (vehicle.mileage === null || log.mileageKm > vehicle.mileage)) {
    vehicleMileageUpdated = true;
    updatedVehicle = { ...vehicle, mileage: log.mileageKm, updatedAt: now };
  }

  await atomic(['fuelLogs', 'expenses', 'vehicles'], (os) => {
    os('fuelLogs').put(fuelLog);
    os('expenses').put(expense);
    if (updatedVehicle) os('vehicles').put(updatedVehicle);
  });

  await logActivity(
    log.vehicleId,
    `Abastecimento: ${fuelLabel} · ${litersStr} L (${formatBRL(totalPaidCents)})`,
    'oil',
    '#/manutencao?tab=abastecimento',
  );

  return { fuelLog, expense, vehicleMileageUpdated };
}

/**
 * Atomically removes a fuel fill-up AND its linked Financeiro expense (preventing orphans).
 */
export async function deleteFuelLogAtomic(id: ID): Promise<void> {
  await atomic(['fuelLogs', 'expenses', 'purchases', 'media'], (os) => {
    const req = os('fuelLogs').get(id);
    req.onsuccess = () => {
      const f = req.result as FuelLog | undefined;
      if (!f) return;
      if (f.expenseId) {
        const expRef: RefKey = `expense:${f.expenseId}`;
        const now = nowISO();
        txUpdateRecords<Purchase>(os('purchases'), 'vehicleId', f.vehicleId, (p) =>
          p.expenseId === f.expenseId ? { ...p, expenseId: '', updatedAt: now } : null,
        );
        txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', f.vehicleId, (m) =>
          m.refs.includes(expRef) ? { ...m, refs: m.refs.filter((r) => r !== expRef), updatedAt: now } : null,
        );
        os('expenses').delete(f.expenseId);
      }
      os('fuelLogs').delete(id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Fase 1 — Elétrica: Fusíveis, Relés e Esquemas                       */
/* ------------------------------------------------------------------ */

export function newElectricalFuse(
  vehicleId: ID,
  partial: Partial<ElectricalFuseItem> = {},
): ElectricalFuseItem {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    box: 'cofre',
    position: '',
    amperage: '',
    circuit: '',
    kind: 'fusivel',
    status: 'pendente_conferencia',
    source: 'manual',
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveElectricalFuse(item: ElectricalFuseItem): Promise<ElectricalFuseItem> {
  const record: ElectricalFuseItem = {
    ...item,
    position: item.position.trim(),
    amperage: item.amperage.trim(),
    circuit: item.circuit.trim(),
    notes: item.notes.trim(),
    updatedAt: nowISO(),
  };
  await putOne('electricalFuses', record);
  return record;
}

export async function deleteElectricalFuse(id: ID): Promise<void> {
  await deleteOne('electricalFuses', id);
}

export async function getElectricalMeta(vehicleId: ID): Promise<ElectricalMetaRecord | undefined> {
  return getOne<ElectricalMetaRecord>('electricalMeta', vehicleId);
}

export async function saveElectricalMeta(
  vehicleId: ID,
  patch: Partial<ElectricalMetaRecord>,
): Promise<ElectricalMetaRecord> {
  const existing = await getElectricalMeta(vehicleId);
  const now = nowISO();
  const next: ElectricalMetaRecord = {
    id: vehicleId,
    vehicleId,
    status: 'idle',
    lastLookupAt: '',
    vehicleSignature: '',
    coverPhotoCofreId: null,
    coverPhotoCabineId: null,
    references: [],
    safetyNote: '',
    createdAt: existing?.createdAt ?? now,
    ...(existing ?? {}),
    ...patch,
    updatedAt: now,
  };
  await putOne('electricalMeta', next);
  return next;
}

export async function saveElectricalSchematic(
  item: Omit<ElectricalSchematicRecord, 'id' | 'createdAt' | 'updatedAt'> &
    Partial<Pick<ElectricalSchematicRecord, 'id' | 'createdAt'>>,
): Promise<ElectricalSchematicRecord> {
  const now = nowISO();
  const record: ElectricalSchematicRecord = {
    id: item.id ?? uid(),
    vehicleId: item.vehicleId,
    title: item.title.trim(),
    circuitTag: item.circuitTag.trim(),
    mediaId: item.mediaId,
    mimeType: item.mimeType,
    fileName: item.fileName,
    size: item.size,
    notes: item.notes.trim(),
    createdAt: item.createdAt ?? now,
    updatedAt: now,
  };
  await putOne('electricalSchematics', record);
  return record;
}

export async function deleteElectricalSchematic(id: ID): Promise<void> {
  await atomic(['electricalSchematics', 'media', 'mediaBlobs', 'mediaThumbs'], (os) => {
    const req = os('electricalSchematics').get(id);
    req.onsuccess = () => {
      const rec = req.result as ElectricalSchematicRecord | undefined;
      if (rec?.mediaId) {
        os('media').delete(rec.mediaId);
        os('mediaBlobs').delete(rec.mediaId);
        os('mediaThumbs').delete(rec.mediaId);
      }
      os('electricalSchematics').delete(id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Fase 2 — Scanner Visual de Cofre e Garagem                          */
/* ------------------------------------------------------------------ */

export async function saveVisualScan(
  scan: Omit<VisualScanRecord, 'id' | 'createdAt' | 'updatedAt'> &
    Partial<Pick<VisualScanRecord, 'id' | 'createdAt'>>,
): Promise<VisualScanRecord> {
  const now = nowISO();
  const record: VisualScanRecord = {
    id: scan.id ?? uid(),
    vehicleId: scan.vehicleId,
    mediaId: scan.mediaId,
    userNote: scan.userNote.trim(),
    identifiedComponent: scan.identifiedComponent.trim(),
    confidence: scan.confidence,
    visualObservations: scan.visualObservations.trim(),
    probableCauses: scan.probableCauses.map((c) => c.trim()).filter(Boolean),
    urgency: scan.urgency,
    safetyAlert: scan.safetyAlert.trim(),
    relatedElectricalCircuit: scan.relatedElectricalCircuit.trim(),
    recommendedAction: scan.recommendedAction.trim(),
    createdInspectionItemId: scan.createdInspectionItemId ?? '',
    createdActionItemId: scan.createdActionItemId ?? '',
    createdAt: scan.createdAt ?? now,
    updatedAt: now,
  };
  await putOne('visualScans', record);
  return record;
}

export async function deleteVisualScan(id: ID): Promise<void> {
  await deleteOne('visualScans', id);
}

/* ------------------------------------------------------------------ */
/* Fase 3 — Controle de Pneus, Rodízio e Alinhamento                   */
/* ------------------------------------------------------------------ */

export function newTireRecord(
  vehicleId: ID,
  position: TirePosition,
  partial: Partial<TireRecord> = {},
): TireRecord {
  const now = nowISO();
  return {
    id: `${vehicleId}:tire:${position}`,
    vehicleId,
    position,
    brand: '',
    model: '',
    size: '',
    dotCode: '',
    installedAt: todayISO(),
    installedKm: null,
    kmAccumulated: 0,
    treadCondition: 'bom',
    treadDepthMm: null,
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveTire(tire: TireRecord): Promise<TireRecord> {
  const record: TireRecord = {
    ...tire,
    id: tire.id || `${tire.vehicleId}:tire:${tire.position}`,
    brand: tire.brand.trim(),
    model: tire.model.trim(),
    size: tire.size.trim(),
    dotCode: tire.dotCode.replace(/\D/g, '').slice(0, 4),
    notes: tire.notes.trim(),
    updatedAt: nowISO(),
  };
  await putOne('tires', record);
  return record;
}

export async function saveTiresBatch(
  tires: TireRecord[],
  event?: Omit<TireEventRecord, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<void> {
  const now = nowISO();
  const stores: StoreName[] = event ? ['tires', 'tireEvents'] : ['tires'];
  await atomic(stores, (os) => {
    for (const t of tires) {
      os('tires').put({ ...t, updatedAt: now });
    }
    if (event) {
      os('tireEvents').put({
        id: uid(),
        ...event,
        createdAt: now,
        updatedAt: now,
      } satisfies TireEventRecord);
    }
  });
}

export async function deleteTire(id: ID): Promise<void> {
  await deleteOne('tires', id);
}

export async function saveTireEvent(
  event: Omit<TireEventRecord, 'id' | 'createdAt' | 'updatedAt'> &
    Partial<Pick<TireEventRecord, 'id' | 'createdAt'>>,
): Promise<TireEventRecord> {
  const now = nowISO();
  const record: TireEventRecord = {
    id: event.id ?? uid(),
    vehicleId: event.vehicleId,
    kind: event.kind,
    date: event.date,
    mileageKm: event.mileageKm,
    ...(event.pattern ? { pattern: event.pattern } : {}),
    summary: event.summary.trim(),
    workshop: event.workshop.trim(),
    notes: event.notes.trim(),
    createdAt: event.createdAt ?? now,
    updatedAt: now,
  };
  await putOne('tireEvents', record);
  return record;
}

export async function deleteTireEvent(id: ID): Promise<void> {
  await deleteOne('tireEvents', id);
}
