/**
 * Repositório: regras de negócio sobre os dados (criar, atualizar, excluir,
 * relacionar registros e registrar atividades).
 */
import {
  atomic,
  deleteMany,
  deleteOne,
  getAll,
  getAllByIndex,
  getByVehicle,
  getOne,
  putMany,
  putOne,
  type StoreName,
  VEHICLE_STORES,
  emitChange,
} from './idb';
import { INSPECTION_CATALOG, parseCatalogItem } from '../data/inspectionCatalog';
import { formatBRL, nowISO, todayISO, uid } from '../lib/utils';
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

export async function logActivity(vehicleId: ID, text: string, icon = 'dot', link = ''): Promise<void> {
  const a: Activity = { id: uid(), vehicleId, at: nowISO(), icon, text, link };
  await putOne('activity', a);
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
    estimatedCost: null,
    actualCost: null,
    order: 999,
    custom: true,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function createVehicle(partial: Partial<Vehicle> = {}): Promise<Vehicle> {
  const v = newVehicle(partial);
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
  const next = { ...v, updatedAt: nowISO() };
  await putOne('vehicles', next);
  return next;
}

export async function listVehicles(): Promise<Vehicle[]> {
  return getAll<Vehicle>('vehicles');
}

/** Garante que exista ao menos um veículo e um veículo ativo. */
export async function ensureInitialData(): Promise<{ settings: AppSettings; vehicle: Vehicle }> {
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

/** Exclui um veículo e TODOS os dados vinculados a ele. */
export async function deleteVehicleCascade(vehicleId: ID): Promise<void> {
  const media = await getByVehicle<MediaRecord>('media', vehicleId);
  const mediaIds = media.map((m) => m.id);
  const perStore: Partial<Record<StoreName, string[]>> = {};
  for (const s of VEHICLE_STORES) {
    const rows = await getByVehicle<{ id: string }>(s, vehicleId);
    perStore[s] = rows.map((r) => r.id);
  }
  await atomic([...VEHICLE_STORES, 'vehicles', 'mediaBlobs', 'mediaThumbs'], (os) => {
    for (const s of VEHICLE_STORES) for (const id of perStore[s] || []) os(s).delete(id);
    for (const id of mediaIds) {
      os('mediaBlobs').delete(id);
      os('mediaThumbs').delete(id);
    }
    os('vehicles').delete(vehicleId);
  });
}

/* ------------------------------------------------------------------ */
/* Inspeção                                                            */
/* ------------------------------------------------------------------ */

export async function saveInspectionItem(item: InspectionItem, opts: { log?: boolean } = {}): Promise<InspectionItem> {
  const prev = await getOne<InspectionItem>('inspectionItems', item.id);
  const next = { ...item, updatedAt: nowISO() };
  await putOne('inspectionItems', next);
  if (opts.log !== false && prev && prev.status !== next.status) {
    await logActivity(item.vehicleId, `Inspeção: "${item.name}" → ${labelOf(INSPECTION_STATUS, next.status)}`, 'check', `#/inspecao/item/${item.id}`);
  }
  return next;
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

export async function deleteCategory(categoryId: ID): Promise<void> {
  const items = await getAllByIndex<InspectionItem>('inspectionItems', 'categoryId', categoryId);
  await deleteMany(
    'inspectionItems',
    items.map((i) => i.id),
  );
  await deleteOne('inspectionCategories', categoryId);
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
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveProjectItem(item: ProjectItem): Promise<ProjectItem> {
  const prev = await getOne<ProjectItem>('projectItems', item.id);
  const next: ProjectItem = { ...item, updatedAt: nowISO() };
  if (next.status === 'concluido' && !next.completedAt) next.completedAt = todayISO();
  if (next.status !== 'concluido' && prev?.status === 'concluido' && prev.completedAt === next.completedAt) next.completedAt = '';
  await putOne('projectItems', next);
  if (!prev) await logActivity(item.vehicleId, `Projeto: "${item.title}" adicionado`, 'plus', `#/projeto/${item.id}`);
  else if (prev.status !== next.status) {
    await logActivity(item.vehicleId, `Projeto: "${item.title}" → ${labelOf(PROJECT_STATUS, next.status)}`, next.status === 'concluido' ? 'check' : 'flag', `#/projeto/${item.id}`);
  }
  return next;
}

export async function deleteProjectItem(id: ID): Promise<void> {
  const item = await getOne<ProjectItem>('projectItems', id);
  if (!item) return;
  // Remove dependências e vínculos que apontam para este item
  const all = await getByVehicle<ProjectItem>('projectItems', item.vehicleId);
  const changed = all.filter((p) => p.dependsOn.includes(id)).map((p) => ({ ...p, dependsOn: p.dependsOn.filter((d) => d !== id) }));
  await putMany('projectItems', changed);
  const purchases = (await getByVehicle<Purchase>('purchases', item.vehicleId)).filter((p) => p.projectItemId === id).map((p) => ({ ...p, projectItemId: '' as const }));
  await putMany('purchases', purchases);
  const expenses = (await getByVehicle<Expense>('expenses', item.vehicleId)).filter((e) => e.projectItemId === id).map((e) => ({ ...e, projectItemId: '' as const }));
  await putMany('expenses', expenses);
  await unlinkMediaRef(`project:${id}`);
  await deleteOne('projectItems', id);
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
  const next = { ...rec, updatedAt: nowISO() };
  await putOne('recommendations', next);
  if (prev && prev.status !== next.status && (next.status === 'aprovada' || next.status === 'rejeitada')) {
    await logActivity(rec.vehicleId, `Recomendação "${rec.title}" ${next.status === 'aprovada' ? 'aprovada' : 'rejeitada'}`, next.status === 'aprovada' ? 'check' : 'x', `#/recomendacoes/${rec.id}`);
  }
  return next;
}

export async function deleteRecommendation(id: ID): Promise<void> {
  const rec = await getOne<Recommendation>('recommendations', id);
  if (!rec) return;
  const items = (await getByVehicle<ProjectItem>('projectItems', rec.vehicleId))
    .filter((p) => p.recommendationIds.includes(id))
    .map((p) => ({ ...p, recommendationIds: p.recommendationIds.filter((r) => r !== id) }));
  await putMany('projectItems', items);
  const purchases = (await getByVehicle<Purchase>('purchases', rec.vehicleId)).filter((p) => p.recommendationId === id).map((p) => ({ ...p, recommendationId: '' as const }));
  await putMany('purchases', purchases);
  await unlinkMediaRef(`recommendation:${id}`);
  await deleteOne('recommendations', id);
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
  const next = { ...p, updatedAt: nowISO() };
  await putOne('purchases', next);
  if (!prev) await logActivity(p.vehicleId, `Lista de compras: "${p.name}" adicionado`, 'cart', `#/compras`);
  else if (prev.status !== next.status && (next.status === 'comprado' || next.status === 'instalado')) {
    await logActivity(p.vehicleId, `"${p.name}" marcado como ${next.status}`, 'cart', `#/compras`);
  }
  return next;
}

export async function deletePurchase(id: ID): Promise<void> {
  const p = await getOne<Purchase>('purchases', id);
  if (!p) return;
  const expenses = (await getByVehicle<Expense>('expenses', p.vehicleId)).filter((e) => e.purchaseId === id).map((e) => ({ ...e, purchaseId: '' as const }));
  await putMany('expenses', expenses);
  await unlinkMediaRef(`purchase:${id}`);
  await deleteOne('purchases', id);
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
  const prev = await getOne<Expense>('expenses', e.id);
  const next = { ...e, updatedAt: nowISO() };
  await putOne('expenses', next);
  if (!prev) {
    await logActivity(e.vehicleId, `Gasto registrado: ${e.description} (${formatBRL(e.amount)})`, 'money', '#/financeiro');
  }
  return next;
}

export async function deleteExpense(id: ID): Promise<void> {
  await unlinkMediaRef(`expense:${id}`);
  await deleteOne('expenses', id);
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
    date: todayISO(),
    mileage: null,
    description: '',
    parts: '',
    partsCost: null,
    laborCost: null,
    totalCost: null,
    provider: '',
    notes: '',
    reminderId: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export async function saveMaintenance(m: MaintenanceRecord): Promise<MaintenanceRecord> {
  const prev = await getOne<MaintenanceRecord>('maintenance', m.id);
  const next = { ...m, updatedAt: nowISO() };
  await putOne('maintenance', next);
  if (!prev) await logActivity(m.vehicleId, `Manutenção registrada: ${m.description || 'serviço'}`, 'wrench', '#/manutencao');
  // Atualiza o lembrete vinculado (último serviço)
  if (next.reminderId) {
    const r = await getOne<Reminder>('reminders', next.reminderId);
    if (r && (!r.lastDate || next.date >= r.lastDate)) {
      await putOne('reminders', { ...r, lastDate: next.date, lastKm: next.mileage ?? r.lastKm, updatedAt: nowISO() });
    }
  }
  // Atualiza a quilometragem do veículo se for maior
  if (next.mileage) {
    const v = await getOne<Vehicle>('vehicles', m.vehicleId);
    if (v && (v.mileage ?? 0) < next.mileage) await putOne('vehicles', { ...v, mileage: next.mileage, updatedAt: nowISO() });
  }
  return next;
}

export async function deleteMaintenance(id: ID): Promise<void> {
  const m = await getOne<MaintenanceRecord>('maintenance', id);
  if (!m) return;
  const expenses = (await getByVehicle<Expense>('expenses', m.vehicleId)).filter((e) => e.maintenanceId === id).map((e) => ({ ...e, maintenanceId: '' as const }));
  await putMany('expenses', expenses);
  await unlinkMediaRef(`maintenance:${id}`);
  await deleteOne('maintenance', id);
}

export function newReminder(vehicleId: ID, partial: Partial<Reminder> = {}): Reminder {
  const now = nowISO();
  return {
    id: uid(),
    vehicleId,
    title: '',
    type: 'troca-oleo',
    intervalKm: null,
    intervalMonths: null,
    lastDate: '',
    lastKm: null,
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

export async function deleteAnalysis(id: ID): Promise<void> {
  await unlinkMediaRef(`analysis:${id}`);
  await deleteOne('analyses', id);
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
