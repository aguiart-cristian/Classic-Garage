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
import { assertCents, formatBRL, maintenanceTotalCents, nowISO, todayISO, uid } from '../lib/utils';
import { diffInspectionHistory, makeHistoryEntry } from '../lib/inspection';
import { wouldCreateCycle } from '../lib/project-maintenance';
import { INSPECTION_STATUS, PROJECT_STATUS, labelOf } from '../data/options';
import type {
  Activity,
  AppSettings,
  Expense,
  ID,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaRecord,
  ProjectItem,
  Purchase,
  Recommendation,
  Reminder,
  Vehicle,
  AIAnalysis,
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
  accent: 'ciano',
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
  ai: {
    provider: 'nenhum',
    apiKey: '',
    rememberKey: true,
    model: '',
    baseUrl: '',
    maxImages: 8,
    framesPerVideo: 6,
    imageMaxSide: 1280,
    temperature: 0.4,
    acceptedTerms: false,
  },
  lastBackupAt: '',
  onboarded: false,
};

/** Chave de API mantida apenas na memória quando o dono escolhe não gravá-la. */
let sessionApiKey = '';
export const getSessionApiKey = () => sessionApiKey;
export const setSessionApiKey = (k: string) => {
  sessionApiKey = k;
  emitChange(['settings']);
};

export async function getSettings(): Promise<AppSettings> {
  const s = await getOne<AppSettings>('settings', 'app');
  const merged: AppSettings = { ...DEFAULT_SETTINGS, ...(s || {}), ai: { ...DEFAULT_SETTINGS.ai, ...(s?.ai || {}) } };
  if (!merged.ai.rememberKey && sessionApiKey) merged.ai.apiKey = sessionApiKey;
  return merged;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const next: AppSettings = { ...current, ...patch, key: 'app', ai: { ...current.ai, ...(patch.ai || {}) } };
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
  const toStore = { ...next, ai: { ...next.ai } };
  if (!next.ai.rememberKey) {
    sessionApiKey = next.ai.apiKey;
    toStore.ai.apiKey = '';
  }
  await putOne('settings', toStore);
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

/** Cria as categorias e itens de inspeção padrão para um veículo. */
export function buildInspectionSeed(vehicleId: ID): { categories: InspectionCategory[]; items: InspectionItem[] } {
  const now = nowISO();
  const categories: InspectionCategory[] = [];
  const items: InspectionItem[] = [];
  INSPECTION_CATALOG.forEach((cat, ci) => {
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
  const seed = buildInspectionSeed(v.id);
  await atomic(['vehicles', 'inspectionCategories', 'inspectionItems'], (os) => {
    os('vehicles').put(v);
    seed.categories.forEach((c) => os('inspectionCategories').put(c));
    seed.items.forEach((i) => os('inspectionItems').put(i));
  });
  await logActivity(v.id, `Veículo ${v.make} ${v.model} ${v.year ?? ''} cadastrado`, 'car', '#/veiculo');
  return v;
}

export async function saveVehicle(v: Vehicle): Promise<Vehicle> {
  const next = { ...v, purchaseValue: assertCents(v.purchaseValue, 'Valor de aquisição'), updatedAt: nowISO() };
  await putOne('vehicles', next);
  return next;
}

export async function listVehicles(): Promise<Vehicle[]> {
  return getAll<Vehicle>('vehicles');
}

let initPromise: Promise<{ settings: AppSettings; vehicle: Vehicle }> | null = null;

async function ensureInitialDataUnlocked(): Promise<{ settings: AppSettings; vehicle: Vehicle }> {
  let settings = await getSettings();
  const vehicles = await listVehicles();
  let vehicle = vehicles.find((v) => v.id === settings.activeVehicleId) || vehicles[0];
  if (!vehicle) {
    vehicle = await createVehicle();
  }
  if (settings.activeVehicleId !== vehicle.id) {
    settings = await saveSettings({ activeVehicleId: vehicle.id });
  }
  return { settings, vehicle };
}

/** Garante que exista ao menos um veículo e um veículo ativo (protegido contra concorrência). */
export async function ensureInitialData(): Promise<{ settings: AppSettings; vehicle: Vehicle }> {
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

/** Exclui um veículo e TODOS os dados vinculados a ele em uma única transação atômica. */
export async function deleteVehicleCascade(vehicleId: ID): Promise<void> {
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

    const settingsReq = os('settings').get('app');
    settingsReq.onsuccess = () => {
      const settings = settingsReq.result as AppSettings | undefined;
      if (settings && settings.activeVehicleId === vehicleId) {
        const vehiclesReq = os('vehicles').getAll();
        vehiclesReq.onsuccess = () => {
          const remaining = (vehiclesReq.result as Vehicle[]).filter((v) => v.id !== vehicleId);
          os('settings').put({ ...settings, activeVehicleId: remaining[0]?.id ?? null });
        };
      }
    };
  });
}

/* ------------------------------------------------------------------ */
/* Inspeção                                                            */
/* ------------------------------------------------------------------ */

export async function saveInspectionItem(item: InspectionItem, opts: { log?: boolean } = {}): Promise<InspectionItem> {
  const prev = await getOne<InspectionItem>('inspectionItems', item.id);
  const now = nowISO();
  const baseHistory = item.history ?? prev?.history ?? [];
  const addedEntries = prev ? diffInspectionHistory(prev, item, now) : [];
  const completedAt =
    item.status === 'concluido'
      ? item.completedAt || todayISO()
      : prev?.status === 'concluido' && prev.completedAt === item.completedAt
        ? ''
        : item.completedAt ?? '';

  const next: InspectionItem = {
    ...item,
    completedAt,
    estimatedCost: assertCents(item.estimatedCost, 'Custo estimado'),
    actualCost: assertCents(item.actualCost, 'Custo real'),
    history: addedEntries.length ? [...addedEntries, ...baseHistory].slice(0, 100) : baseHistory,
    updatedAt: now,
  };
  await putOne('inspectionItems', next);
  if (opts.log !== false && prev && addedEntries.length > 0) {
    if (prev.status !== next.status) {
      await logActivity(item.vehicleId, `Inspeção: "${item.name}" → ${labelOf(INSPECTION_STATUS, next.status)}`, 'check', `#/inspecao/item/${item.id}`);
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
    description: '',
    features: '',
    pros: '',
    cons: '',
    price: null,
    store: '',
    url: '',
    compatibility: 'verificar',
    adaptations: '',
    priority: 'media',
    plannedDate: '',
    status: 'desejado',
    chosen: false,
    recommendationId: '',
    projectItemId: '',
    notes: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function savePurchase(p: Purchase): Promise<Purchase> {
  const prev = await getOne<Purchase>('purchases', p.id);
  const next: Purchase = { ...p, price: assertCents(p.price, 'Preço'), updatedAt: nowISO() };
  await putOne('purchases', next);
  if (!prev) await logActivity(p.vehicleId, `Lista de compras: "${p.name}" adicionado`, 'cart', `#/compras`);
  else if (prev.status !== next.status && (next.status === 'comprado' || next.status === 'instalado')) {
    await logActivity(p.vehicleId, `"${p.name}" marcado como ${next.status}`, 'cart', `#/compras`);
  }
  return next;
}

/** Exclui um item de compra e limpa os vínculos em uma única transação atômica. */
export async function deletePurchase(id: ID): Promise<void> {
  const ref: RefKey = `purchase:${id}`;
  await atomic(['purchases', 'expenses', 'media'], (os) => {
    const req = os('purchases').get(id);
    req.onsuccess = () => {
      const p = req.result as Purchase | undefined;
      if (!p) return;
      const now = nowISO();
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', p.vehicleId, (e) =>
        e.purchaseId === id ? { ...e, purchaseId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', p.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('purchases').delete(id);
    };
  });
}

/* ------------------------------------------------------------------ */
/* Financeiro                                                          */
/* ------------------------------------------------------------------ */

export function newExpense(vehicleId: ID, partial: Partial<Expense> = {}): Expense {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    description: '',
    category: 'pecas',
    date: todayISO(),
    amount: 0,
    paymentStatus: 'pago',
    installments: null,
    store: '',
    notes: '',
    projectItemId: '',
    purchaseId: '',
    maintenanceId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveExpense(e: Expense): Promise<Expense> {
  const amount = assertCents(e.amount, 'Valor do gasto', { required: true }) as number;
  const prev = await getOne<Expense>('expenses', e.id);
  const next: Expense = { ...e, amount, updatedAt: nowISO() };
  await putOne('expenses', next);
  if (!prev) {
    await logActivity(e.vehicleId, `Gasto registrado: ${e.description} (${formatBRL(next.amount)})`, 'money', '#/financeiro');
  }
  return next;
}

/** Exclui um gasto e limpa os vínculos de mídia em uma única transação atômica. */
export async function deleteExpense(id: ID): Promise<void> {
  const ref: RefKey = `expense:${id}`;
  await atomic(['expenses', 'media'], (os) => {
    const req = os('expenses').get(id);
    req.onsuccess = () => {
      const e = req.result as Expense | undefined;
      if (!e) return;
      const now = nowISO();
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', e.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('expenses').delete(id);
    };
  });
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
  const next = { ...r, updatedAt: nowISO() };
  await putOne('reminders', next);
  return next;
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
