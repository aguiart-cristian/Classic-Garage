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
  Cents,
  Expense,
  ID,
  InspectionCategory,
  InspectionItem,
  InstallmentPurchase,
  MaintenanceRecord,
  MediaComparison,
  MediaRecord,
  PaymentMethod,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  Purchase,
  Recommendation,
  Reminder,
  Vehicle,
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
  accent: 'ciano',
  compactMode: false,
  optimizeImages: true,
  maxImageMB: 25,
  maxVideoMB: 300,
  preferences: ['equilibrado'],
  preferencesNotes: '',
  reminderLeadDays: 30,
  reminderLeadKm: 1000,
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
 * Chave de API mantida EXCLUSIVAMENTE na memória da sessão atual.
 * Nunca é gravada em IndexedDB, localStorage, sessionStorage, URLs, logs ou backups.
 */
let sessionApiKey = '';
export const getSessionApiKey = () => sessionApiKey;
export const setSessionApiKey = (k: string) => {
  sessionApiKey = k.trim();
  emitChange(['settings']);
};
export const clearSessionApiKey = () => {
  sessionApiKey = '';
  emitChange(['settings']);
};

// Limpa a chave da memória ao encerrar a sessão da página
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    sessionApiKey = '';
  });
}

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
      // Nunca confia nem preserva chave persistida em disco
      rememberKey: false,
      apiKey: sessionApiKey,
    },
  };

  // Migração de segurança: se algum registro legado continha chave ou rememberKey=true, apaga do IndexedDB
  if (s && (hadPersistedKey || hadRememberFlag)) {
    const cleaned: AppSettings = {
      ...merged,
      ai: { ...merged.ai, apiKey: '', rememberKey: false },
    };
    await putOne('settings', cleaned);
  }

  return merged;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const nextAi = { ...current.ai, ...(patch.ai || {}), rememberKey: false };
  const next: AppSettings = { ...current, ...patch, key: 'app', ai: nextAi };

  // Atualiza chave apenas em memória; nunca persiste no IndexedDB
  if (patch.ai && 'apiKey' in patch.ai) {
    sessionApiKey = (patch.ai.apiKey || '').trim();
  }
  next.ai.apiKey = sessionApiKey;

  const toStore: AppSettings = {
    ...next,
    ai: { ...next.ai, apiKey: '', rememberKey: false },
  };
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
  await atomic(['inspectionItems', 'projectItems', 'recommendations', 'maintenance', 'expenses', 'installmentPurchases', 'media'], (os) => {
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
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', item.vehicleId, (e) =>
        e.inspectionItemId === itemId ? { ...e, inspectionItemId: '', updatedAt: now } : null,
      );
      txUpdateRecords<InstallmentPurchase>(os('installmentPurchases'), 'vehicleId', item.vehicleId, (ip) =>
        ip.inspectionItemId === itemId ? { ...ip, inspectionItemId: '', updatedAt: now } : null,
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
  await atomic(['inspectionCategories', 'inspectionItems', 'projectItems', 'recommendations', 'maintenance', 'expenses', 'installmentPurchases', 'analyses', 'media'], (os) => {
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

        txUpdateRecords<Expense>(os('expenses'), 'vehicleId', cat.vehicleId, (e) =>
          e.inspectionItemId && deletedItemIds.has(e.inspectionItemId) ? { ...e, inspectionItemId: '', updatedAt: now } : null,
        );

        txUpdateRecords<InstallmentPurchase>(os('installmentPurchases'), 'vehicleId', cat.vehicleId, (ip) =>
          ip.inspectionItemId && deletedItemIds.has(ip.inspectionItemId) ? { ...ip, inspectionItemId: '', updatedAt: now } : null,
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
  await atomic(['projectItems', 'purchases', 'expenses', 'installmentPurchases', 'maintenance', 'media'], (os) => {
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
      txUpdateRecords<InstallmentPurchase>(os('installmentPurchases'), 'vehicleId', item.vehicleId, (ip) =>
        ip.projectItemId === id ? { ...ip, projectItemId: '', updatedAt: now } : null,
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
  await atomic(['purchases', 'productComparisons', 'expenses', 'installmentPurchases', 'media'], (os) => {
    const req = os('purchases').get(id);
    req.onsuccess = () => {
      const p = req.result as Purchase | undefined;
      if (!p) return;
      const now = nowISO();
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', p.vehicleId, (e) =>
        e.purchaseId === id ? { ...e, purchaseId: '', updatedAt: now } : null,
      );
      txUpdateRecords<InstallmentPurchase>(os('installmentPurchases'), 'vehicleId', p.vehicleId, (ip) =>
        ip.purchaseId === id ? { ...ip, purchaseId: '', updatedAt: now } : null,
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
 * Bloqueia duplicatas verificando `purchase.expenseId`, `expenses.purchaseId` e `installmentPurchases.purchaseId`.
 */
export async function createExpenseFromPurchase(input: {
  productId: ID;
  amount: Cents;
  date: string;
  paymentMethod?: PaymentMethod;
  category: Expense['category'];
  description?: string;
  paymentStatus?: Expense['paymentStatus'];
  notes?: string;
}): Promise<Expense> {
  const amount = assertCents(input.amount, 'Valor da despesa', { required: true }) as number;
  if (amount <= 0) throw new Error('O valor da despesa deve ser maior que zero.');
  let created!: Expense;
  let validationErr: Error | null = null;

  try {
    await atomic(['purchases', 'expenses', 'installmentPurchases'], (os, tx) => {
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
          const dupExp = list.find((e) => e.purchaseId === product.id || (product.expenseId && e.id === product.expenseId));
          if (dupExp) {
            validationErr = new Error('Já existe uma despesa vinculada a este produto.');
            tx.abort();
            return;
          }
          const instReq = os('installmentPurchases').index('vehicleId').getAll(product.vehicleId);
          instReq.onsuccess = () => {
            const instList = instReq.result as InstallmentPurchase[];
            const dupInst = instList.find((ip) => ip.purchaseId === product.id || (product.expenseId && ip.id === product.expenseId));
            if (dupInst) {
              validationErr = new Error('Já existe uma compra parcelada vinculada a este produto.');
              tx.abort();
              return;
            }
            const date = input.date || todayISO();
            const paymentStatus = input.paymentStatus || 'pago';
            created = newExpense(product.vehicleId, {
              description: input.description?.trim() || product.name,
              amount,
              date,
              paidDate: paymentStatus === 'pendente' ? '' : date,
              category: input.category,
              paymentMethod: input.paymentMethod || 'pix',
              paymentStatus,
              purchaseId: product.id,
              projectItemId: product.projectItemId,
              maintenanceId: product.maintenanceId || '',
              notes: input.notes?.trim() || '',
            });
            os('expenses').put(created);
            os('purchases').put({ ...product, expenseId: created.id, updatedAt: nowISO() });
          };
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
/* Financeiro do veículo (despesas e compras parceladas simplificadas) */
/* ------------------------------------------------------------------ */

export function newExpense(vehicleId: ID, partial: Partial<Expense> = {}): Expense {
  const now = nowISO();
  const date = partial.date || todayISO();
  const status = partial.paymentStatus ?? 'pago';
  return {
    id: uid(),
    vehicleId,
    description: '',
    amount: 0,
    date,
    paidDate: status === 'pago' ? (partial.paidDate ?? date) : '',
    category: 'manutencao-mecanica',
    paymentMethod: 'pix',
    paymentStatus: status,
    notes: '',
    projectItemId: '',
    maintenanceId: '',
    inspectionItemId: '',
    purchaseId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveExpense(e: Expense): Promise<Expense> {
  const amount = assertCents(e.amount, 'Valor da despesa', { required: true }) as number;
  if (!e.description.trim()) throw new Error('Informe a descrição da despesa.');
  if (amount <= 0) throw new Error('O valor da despesa deve ser maior que zero.');

  const prev = await getOne<Expense>('expenses', e.id);
  const date = e.date || todayISO();
  const paymentStatus = e.paymentStatus === 'pendente' ? 'pendente' : 'pago';
  const next: Expense = {
    ...e,
    description: e.description.trim(),
    amount,
    date,
    paymentStatus,
    paidDate: paymentStatus === 'pago' ? (e.paidDate || date) : '',
    notes: (e.notes ?? '').trim(),
    updatedAt: nowISO(),
  };

  await atomic(['expenses', 'purchases'], (os) => {
    os('expenses').put(next);
    if (next.purchaseId) {
      const pReq = os('purchases').get(next.purchaseId);
      pReq.onsuccess = () => {
        const p = pReq.result as Purchase | undefined;
        if (p && !p.expenseId) {
          os('purchases').put({ ...p, expenseId: next.id, updatedAt: nowISO() });
        }
      };
    }
  });

  if (!prev) {
    await logActivity(next.vehicleId, `Despesa registrada: ${next.description} (${formatBRL(next.amount)})`, 'money', '#/financeiro');
  }
  return next;
}

/** Exclui uma despesa e limpa vínculos de mídia e produto em uma única transação atômica. */
export async function deleteExpense(id: ID): Promise<void> {
  const ref: RefKey = `expense:${id}`;
  await atomic(['expenses', 'purchases', 'media'], (os) => {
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
      os('expenses').delete(id);
    };
  });
}

export function newInstallmentPurchase(
  vehicleId: ID,
  partial: Partial<InstallmentPurchase> = {},
): InstallmentPurchase {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    description: '',
    totalAmount: 0,
    installmentCount: 2,
    installmentAmount: 0,
    firstDueDate: todayISO(),
    interval: 'mensal',
    paidInstallments: 0,
    status: 'em-andamento',
    category: 'acessorios-personalizacao',
    paymentMethod: 'credito',
    notes: '',
    projectItemId: '',
    maintenanceId: '',
    inspectionItemId: '',
    purchaseId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveInstallmentPurchase(
  item: InstallmentPurchase,
): Promise<InstallmentPurchase> {
  const totalAmount = assertCents(item.totalAmount, 'Valor total da compra', { required: true }) as number;
  if (item.installmentAmount !== undefined && item.installmentAmount !== null && item.installmentAmount !== 0) {
    assertCents(item.installmentAmount, 'Valor da parcela');
  }
  if (!item.description.trim()) throw new Error('Informe a descrição da compra parcelada.');
  if (totalAmount <= 0) throw new Error('O valor total da compra deve ser maior que zero.');
  if (!Number.isInteger(item.installmentCount) || item.installmentCount < 1 || item.installmentCount > 120) {
    throw new Error('A quantidade de parcelas deve ser um número inteiro entre 1 e 120.');
  }
  const rawPaid = Number.isFinite(item.paidInstallments) ? Math.floor(item.paidInstallments) : 0;
  let paidInstallments = Math.max(0, Math.min(item.installmentCount, rawPaid));
  let status = item.status;
  if (status === 'cancelada') {
    status = 'cancelada';
  } else if (status === 'quitada' || paidInstallments >= item.installmentCount) {
    status = 'quitada';
    paidInstallments = item.installmentCount;
  } else {
    status = 'em-andamento';
  }

  const installmentAmount = Math.floor(totalAmount / item.installmentCount);
  const prev = await getOne<InstallmentPurchase>('installmentPurchases', item.id);
  const next: InstallmentPurchase = {
    ...item,
    description: item.description.trim(),
    totalAmount,
    installmentAmount,
    paidInstallments,
    status,
    firstDueDate: item.firstDueDate || todayISO(),
    interval: item.interval || 'mensal',
    notes: (item.notes ?? '').trim(),
    updatedAt: nowISO(),
  };

  await atomic(['installmentPurchases', 'purchases'], (os) => {
    os('installmentPurchases').put(next);
    if (next.purchaseId) {
      const pReq = os('purchases').get(next.purchaseId);
      pReq.onsuccess = () => {
        const p = pReq.result as Purchase | undefined;
        if (p && !p.expenseId) {
          os('purchases').put({ ...p, expenseId: next.id, updatedAt: nowISO() });
        }
      };
    }
  });

  if (!prev) {
    await logActivity(
      next.vehicleId,
      `Compra parcelada registrada: ${next.description} (${formatBRL(next.totalAmount)} em ${next.installmentCount}x)`,
      'money',
      '#/financeiro?tab=parcelamentos',
    );
  }
  return next;
}

/** Atualiza a quantidade de parcelas pagas de uma compra parcelada e ajusta sua situação. */
export async function advanceInstallmentPayment(
  id: ID,
  nextPaidCount: number,
): Promise<InstallmentPurchase> {
  const existing = await getOne<InstallmentPurchase>('installmentPurchases', id);
  if (!existing) throw new Error('Compra parcelada não encontrada.');
  const clamped = Math.max(0, Math.min(existing.installmentCount, Math.floor(nextPaidCount)));
  const status =
    existing.status === 'cancelada'
      ? 'cancelada'
      : clamped >= existing.installmentCount
        ? 'quitada'
        : 'em-andamento';
  const saved = await saveInstallmentPurchase({ ...existing, paidInstallments: clamped, status });
  await logActivity(
    saved.vehicleId,
    `Parcelamento "${saved.description}": ${saved.paidInstallments}/${saved.installmentCount} parcela(s) paga(s)`,
    'check',
    '#/financeiro?tab=parcelamentos',
  );
  return saved;
}

/** Exclui uma compra parcelada e limpa vínculos de mídia e produto em uma única transação atômica. */
export async function deleteInstallmentPurchase(id: ID): Promise<void> {
  const ref: RefKey = `installment:${id}`;
  await atomic(['installmentPurchases', 'purchases', 'media'], (os) => {
    const req = os('installmentPurchases').get(id);
    req.onsuccess = () => {
      const ip = req.result as InstallmentPurchase | undefined;
      if (!ip) return;
      const now = nowISO();
      txUpdateRecords<Purchase>(os('purchases'), 'vehicleId', ip.vehicleId, (p) =>
        p.expenseId === id ? { ...p, expenseId: '', updatedAt: now } : null,
      );
      txUpdateRecords<MediaRecord>(os('media'), 'vehicleId', ip.vehicleId, (m) =>
        m.refs.includes(ref) ? { ...m, refs: m.refs.filter((r) => r !== ref), updatedAt: now } : null,
      );
      os('installmentPurchases').delete(id);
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
  await atomic(['maintenance', 'expenses', 'installmentPurchases', 'projectItems', 'media'], (os) => {
    const req = os('maintenance').get(id);
    req.onsuccess = () => {
      const m = req.result as MaintenanceRecord | undefined;
      if (!m) return;
      const now = nowISO();
      txUpdateRecords<Expense>(os('expenses'), 'vehicleId', m.vehicleId, (e) =>
        e.maintenanceId === id ? { ...e, maintenanceId: '', updatedAt: now } : null,
      );
      txUpdateRecords<InstallmentPurchase>(os('installmentPurchases'), 'vehicleId', m.vehicleId, (ip) =>
        ip.maintenanceId === id ? { ...ip, maintenanceId: '', updatedAt: now } : null,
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
