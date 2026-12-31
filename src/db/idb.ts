/**
 * Camada de acesso ao IndexedDB.
 * Sem dependências externas. Toda gravação emite um evento de mudança
 * para que as telas se atualizem automaticamente (inclusive em outras abas).
 */

import { resolveVehicleEquipmentFlags } from '../lib/equipment';
import { MONEY_STORES, convertRecordMoneyToCents } from './migrations';
import type { SchemaMeta, Vehicle, VehicleEquipmentRecord } from '../types';

export const DB_NAME = 'classic-garage';
export const DB_VERSION = 11;

export const STORES = [
  'meta',
  'vehicles',
  'vehicleEquipment',
  'confirmedParts',
  'obdLogs',
  'fuelLogs',
  'electricalFuses',
  'electricalMeta',
  'electricalSchematics',
  'visualScans',
  'tires',
  'tireEvents',
  'settings',
  'inspectionCategories',
  'inspectionItems',
  'inspectionSnapshots',
  'projectItems',
  'recommendations',
  'purchases',
  'productCategories',
  'productComparisons',
  'expenses',
  'financeAccounts',
  'financeCategories',
  'creditCards',
  'creditInvoices',
  'financeRecurring',
  'maintenance',
  'maintenanceLogs',
  'reminders',
  'media',
  'mediaBlobs',
  'mediaThumbs',
  'mediaComparisons',
  'analyses',
  'analysisDossiers',
  'analysisSessions',
  'actionPlanConfigs',
  'actionItems',
  'chats',
  'activity',
] as const;

export type StoreName = (typeof STORES)[number];

/** Stores que pertencem a um veículo (possuem índice vehicleId). */
export const VEHICLE_STORES: StoreName[] = [
  'vehicleEquipment',
  'confirmedParts',
  'obdLogs',
  'fuelLogs',
  'electricalFuses',
  'electricalMeta',
  'electricalSchematics',
  'visualScans',
  'tires',
  'tireEvents',
  'inspectionCategories',
  'inspectionItems',
  'inspectionSnapshots',
  'projectItems',
  'recommendations',
  'purchases',
  'productCategories',
  'productComparisons',
  'expenses',
  'financeAccounts',
  'financeCategories',
  'creditCards',
  'creditInvoices',
  'financeRecurring',
  'maintenance',
  'maintenanceLogs',
  'reminders',
  'media',
  'mediaComparisons',
  'analyses',
  'analysisDossiers',
  'analysisSessions',
  'actionPlanConfigs',
  'actionItems',
  'chats',
  'activity',
];

let dbPromise: Promise<IDBDatabase> | null = null;

function upgrade(db: IDBDatabase, oldVersion: number, tx: IDBTransaction) {
  if (oldVersion < 1) {
    db.createObjectStore('vehicles', { keyPath: 'id' });
    db.createObjectStore('settings', { keyPath: 'key' });
    db.createObjectStore('mediaBlobs', { keyPath: 'id' });
    db.createObjectStore('mediaThumbs', { keyPath: 'id' });
    for (const name of VEHICLE_STORES) {
      const s = db.createObjectStore(name, { keyPath: 'id' });
      s.createIndex('vehicleId', 'vehicleId', { unique: false });
      if (name === 'inspectionItems') s.createIndex('categoryId', 'categoryId', { unique: false });
      if (name === 'media') s.createIndex('refs', 'refs', { unique: false, multiEntry: true });
    }
  }

  if (oldVersion < 2) {
    const metaStore = db.objectStoreNames.contains('meta')
      ? tx.objectStore('meta')
      : db.createObjectStore('meta', { keyPath: 'key' });

    if (oldVersion === 0) {
      const meta: SchemaMeta = {
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: 0,
        migratedAt: new Date().toISOString(),
        convertedRecords: 0,
        warnings: [],
      };
      metaStore.put(meta);
      return;
    }

    // Migração segura e atômica v1 (reais) -> v2 (centavos inteiros).
    // Executada integralmente dentro da transação versionchange: qualquer erro faz rollback total.
    let remaining = MONEY_STORES.length;
    let convertedRecords = 0;
    const warnings: string[] = [];

    const finishStore = () => {
      remaining -= 1;
      if (remaining === 0) {
        const meta: SchemaMeta = {
          key: 'schema',
          version: DB_VERSION,
          moneyUnit: 'cents',
          migratedFrom: oldVersion,
          migratedAt: new Date().toISOString(),
          convertedRecords,
          warnings,
        };
        metaStore.put(meta);
      }
    };

    for (const storeName of MONEY_STORES) {
      if (!db.objectStoreNames.contains(storeName)) {
        finishStore();
        continue;
      }
      const req = tx.objectStore(storeName).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          finishStore();
          return;
        }
        const res = convertRecordMoneyToCents(storeName, cursor.value as Record<string, unknown>);
        if (res.warnings.length) warnings.push(...res.warnings);
        if (res.changed) {
          convertedRecords += 1;
          cursor.update(res.record);
        }
        cursor.continue();
      };
    }
  }

  if (oldVersion < 3) {
    // v3: adiciona tabelas do módulo financeiro completo de forma não destrutiva.
    const financeStores: StoreName[] = [
      'financeAccounts',
      'financeCategories',
      'creditCards',
      'creditInvoices',
      'financeRecurring',
    ];
    for (const name of financeStores) {
      if (!db.objectStoreNames.contains(name)) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
      }
    }
  }

  if (oldVersion < 4) {
    // v4: adiciona comparações antes/depois (referenciam IDs originais, sem duplicar Blobs).
    if (!db.objectStoreNames.contains('mediaComparisons')) {
      const s = db.createObjectStore('mediaComparisons', { keyPath: 'id' });
      s.createIndex('vehicleId', 'vehicleId', { unique: false });
    }
  }

  if (oldVersion < 5) {
    // v5: adiciona categorias personalizadas de produtos e comparações salvas.
    for (const name of ['productCategories', 'productComparisons'] as StoreName[]) {
      if (!db.objectStoreNames.contains(name)) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
      }
    }
    const metaStore = tx.objectStore('meta');
    const getMeta = metaStore.get('schema');
    getMeta.onsuccess = () => {
      const prev = getMeta.result as SchemaMeta | undefined;
      metaStore.put({
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: prev ? prev.migratedFrom : oldVersion,
        migratedAt: new Date().toISOString(),
        convertedRecords: prev?.convertedRecords ?? 0,
        warnings: prev?.warnings ?? [],
      } satisfies SchemaMeta);
    };
  }

  if (oldVersion < 6) {
    // v6: adiciona configurações e histórico da Central de Análises (dossiês Markdown).
    if (!db.objectStoreNames.contains('analysisDossiers')) {
      const s = db.createObjectStore('analysisDossiers', { keyPath: 'id' });
      s.createIndex('vehicleId', 'vehicleId', { unique: false });
    }
    const metaStore = tx.objectStore('meta');
    const getMeta = metaStore.get('schema');
    getMeta.onsuccess = () => {
      const prev = getMeta.result as SchemaMeta | undefined;
      metaStore.put({
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: prev ? prev.migratedFrom : oldVersion,
        migratedAt: new Date().toISOString(),
        convertedRecords: prev?.convertedRecords ?? 0,
        warnings: prev?.warnings ?? [],
      } satisfies SchemaMeta);
    };
  }

  if (oldVersion < 7) {
    // v7: additive stores for closed-loop workflow (snapshots, analysis sessions, action plan, maintenance logs).
    const workflowStores: StoreName[] = [
      'inspectionSnapshots',
      'analysisSessions',
      'actionItems',
      'maintenanceLogs',
    ];
    for (const name of workflowStores) {
      if (!db.objectStoreNames.contains(name)) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
      }
    }
  }

  if (oldVersion < 8) {
    // v8: additive store for Action Plan scheduling & autopilot configuration per vehicle.
    if (!db.objectStoreNames.contains('actionPlanConfigs')) {
      const s = db.createObjectStore('actionPlanConfigs', { keyPath: 'id' });
      s.createIndex('vehicleId', 'vehicleId', { unique: false });
    }
    const metaStore = tx.objectStore('meta');
    const getMeta = metaStore.get('schema');
    getMeta.onsuccess = () => {
      const prev = getMeta.result as SchemaMeta | undefined;
      metaStore.put({
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: prev ? prev.migratedFrom : oldVersion,
        migratedAt: new Date().toISOString(),
        convertedRecords: prev?.convertedRecords ?? 0,
        warnings: prev?.warnings ?? [],
      } satisfies SchemaMeta);
    };
  }

  if (oldVersion < 9) {
    // v9: unified equipment registry store (single source of truth per vehicle).
    const equipStore = db.objectStoreNames.contains('vehicleEquipment')
      ? tx.objectStore('vehicleEquipment')
      : (() => {
          const s = db.createObjectStore('vehicleEquipment', { keyPath: 'id' });
          s.createIndex('vehicleId', 'vehicleId', { unique: false });
          return s;
        })();

    if (db.objectStoreNames.contains('vehicles')) {
      const vehReq = tx.objectStore('vehicles').openCursor();
      const now = new Date().toISOString();
      vehReq.onsuccess = () => {
        const cursor = vehReq.result;
        if (!cursor) return;
        const v = cursor.value as Vehicle;
        const checkReq = equipStore.get(v.id);
        checkReq.onsuccess = () => {
          if (!checkReq.result) {
            const record: VehicleEquipmentRecord = {
              id: v.id,
              vehicleId: v.id,
              flags: resolveVehicleEquipmentFlags(v),
              updatedAt: now,
            };
            equipStore.put(record);
          }
        };
        cursor.continue();
      };
    }

    const metaStore = tx.objectStore('meta');
    const getMeta = metaStore.get('schema');
    getMeta.onsuccess = () => {
      const prev = getMeta.result as SchemaMeta | undefined;
      metaStore.put({
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: prev ? prev.migratedFrom : oldVersion,
        migratedAt: new Date().toISOString(),
        convertedRecords: prev?.convertedRecords ?? 0,
        warnings: prev?.warnings ?? [],
      } satisfies SchemaMeta);
    };
  }

  if (oldVersion < 10) {
    // v10: strictly additive stores for confirmed parts registry, OBD-II/symptom logs, and fuel tracking.
    const v10Stores: StoreName[] = ['confirmedParts', 'obdLogs', 'fuelLogs'];
    for (const name of v10Stores) {
      if (!db.objectStoreNames.contains(name)) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
      }
    }

    const metaStore = tx.objectStore('meta');
    const getMeta = metaStore.get('schema');
    getMeta.onsuccess = () => {
      const prev = getMeta.result as SchemaMeta | undefined;
      metaStore.put({
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: prev ? prev.migratedFrom : oldVersion,
        migratedAt: new Date().toISOString(),
        convertedRecords: prev?.convertedRecords ?? 0,
        warnings: prev?.warnings ?? [],
      } satisfies SchemaMeta);
    };
  }

  if (oldVersion < 11) {
    // v11: strictly additive stores for electrical fuses/relays/schematics, visual scanner history, and tires/events.
    const v11Stores: StoreName[] = [
      'electricalFuses',
      'electricalMeta',
      'electricalSchematics',
      'visualScans',
      'tires',
      'tireEvents',
    ];
    for (const name of v11Stores) {
      if (!db.objectStoreNames.contains(name)) {
        const s = db.createObjectStore(name, { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
      }
    }

    const metaStore = tx.objectStore('meta');
    const getMeta = metaStore.get('schema');
    getMeta.onsuccess = () => {
      const prev = getMeta.result as SchemaMeta | undefined;
      metaStore.put({
        key: 'schema',
        version: DB_VERSION,
        moneyUnit: 'cents',
        migratedFrom: prev ? prev.migratedFrom : oldVersion,
        migratedAt: new Date().toISOString(),
        convertedRecords: prev?.convertedRecords ?? 0,
        warnings: prev?.warnings ?? [],
      } satisfies SchemaMeta);
    };
  }
}

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Este navegador não oferece armazenamento local (IndexedDB).'));
      return;
    }
    let settled = false;
    let blockTimer: ReturnType<typeof setTimeout> | null = null;
    const clearBlockTimer = () => {
      if (blockTimer) {
        clearTimeout(blockTimer);
        blockTimer = null;
      }
    };
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      if (req.transaction) upgrade(req.result, ev.oldVersion, req.transaction);
    };
    req.onsuccess = () => {
      clearBlockTimer();
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      resolve(db);
    };
    req.onerror = () => {
      clearBlockTimer();
      if (settled) return;
      settled = true;
      reject(req.error ?? new Error('Falha ao abrir o banco de dados local.'));
    };
    req.onblocked = () => {
      // Aguarda um curto prazo caso outra aba esteja fechando via onversionchange.
      if (blockTimer || settled) return;
      blockTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('O banco de dados está bloqueado por outra aba do Classic Garage. Feche as outras abas e tente novamente.'));
      }, 3000);
    };
  });
  dbPromise.catch(() => (dbPromise = null));
  return dbPromise;
}

/** Fecha a conexão (usado em testes e na exclusão total). */
export async function closeDB() {
  if (!dbPromise) return;
  try {
    (await dbPromise).close();
  } catch {
    /* ignora */
  }
  dbPromise = null;
}

/* ------------------------------------------------------------------ */
/* Eventos de mudança                                                  */
/* ------------------------------------------------------------------ */

type Listener = (stores: StoreName[]) => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('classic-garage-db');
    channel.onmessage = (ev) => listeners.forEach((l) => l(ev.data as StoreName[]));
  }
} catch {
  channel = null;
}

let pending = new Set<StoreName>();
let scheduled = false;

export function emitChange(stores: StoreName[]) {
  stores.forEach((s) => pending.add(s));
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    const list = [...pending];
    pending = new Set();
    scheduled = false;
    listeners.forEach((l) => l(list));
    try {
      channel?.postMessage(list);
    } catch {
      /* ignora */
    }
  });
}

export function onChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/* ------------------------------------------------------------------ */
/* Operações básicas                                                   */
/* ------------------------------------------------------------------ */

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Falha na transação.'));
    tx.onabort = () => reject(tx.error ?? new Error('Transação cancelada (talvez falta de espaço no dispositivo).'));
  });
}

/** Converte erros do IndexedDB em mensagens claras. */
export function friendlyDbError(err: unknown): string {
  const e = err as DOMException | Error | undefined;
  const name = (e as DOMException)?.name;
  if (name === 'QuotaExceededError') return 'Espaço de armazenamento insuficiente. Libere espaço excluindo vídeos grandes ou faça um backup e remova mídias antigas.';
  if (name === 'InvalidStateError') return 'O banco de dados local foi fechado. Recarregue a página.';
  return e?.message || 'Erro desconhecido ao acessar os dados locais.';
}

export async function getAll<T>(store: StoreName): Promise<T[]> {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  return reqToPromise(tx.objectStore(store).getAll() as IDBRequest<T[]>);
}

export async function getAllByIndex<T>(store: StoreName, index: string, value: IDBValidKey): Promise<T[]> {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  return reqToPromise(tx.objectStore(store).index(index).getAll(value) as IDBRequest<T[]>);
}

export async function getByVehicle<T>(store: StoreName, vehicleId: string): Promise<T[]> {
  return getAllByIndex<T>(store, 'vehicleId', vehicleId);
}

export async function getOne<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  return reqToPromise(tx.objectStore(store).get(key) as IDBRequest<T | undefined>);
}

export async function putOne<T>(store: StoreName, value: T, silent = false): Promise<T> {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value as unknown as object);
  await txDone(tx);
  if (!silent) emitChange([store]);
  return value;
}

export async function putMany<T>(store: StoreName, values: T[], silent = false): Promise<void> {
  if (!values.length) return;
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const v of values) os.put(v as unknown as object);
  await txDone(tx);
  if (!silent) emitChange([store]);
}

export async function deleteOne(store: StoreName, key: IDBValidKey): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await txDone(tx);
  emitChange([store]);
}

export async function deleteMany(store: StoreName, keys: IDBValidKey[]): Promise<void> {
  if (!keys.length) return;
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const k of keys) os.delete(k);
  await txDone(tx);
  emitChange([store]);
}

export async function clearStore(store: StoreName): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  await txDone(tx);
  emitChange([store]);
}

export async function countStore(store: StoreName): Promise<number> {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  return reqToPromise(tx.objectStore(store).count());
}

export async function getSchemaMeta(): Promise<SchemaMeta | undefined> {
  return getOne<SchemaMeta>('meta', 'schema');
}

/**
 * Percorre todos os registros (ou os que casam com um índice) dentro de uma
 * transação já aberta, permitindo atualizar ou excluir de forma atômica.
 */
export function txUpdateRecords<T>(
  store: IDBObjectStore,
  indexName: string | null,
  key: IDBValidKey | null,
  transform: (row: T) => T | null | 'DELETE',
): void {
  const req = indexName
    ? store.index(indexName).openCursor(key === null ? undefined : key)
    : store.openCursor();
  req.onsuccess = () => {
    const cursor = req.result;
    if (!cursor) return;
    const res = transform(cursor.value as T);
    if (res === 'DELETE') cursor.delete();
    else if (res !== null) cursor.update(res as unknown as object);
    cursor.continue();
  };
}

/**
 * Executa várias gravações em uma única transação atômica
 * (tudo é salvo ou nada é salvo).
 */
export async function atomic(stores: StoreName[], fn: (get: (s: StoreName) => IDBObjectStore, tx: IDBTransaction) => void): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(stores, 'readwrite');
  try {
    fn((s) => tx.objectStore(s), tx);
  } catch (err) {
    try {
      tx.abort();
    } catch {
      /* transação já encerrada */
    }
    throw err;
  }
  await txDone(tx);
  emitChange(stores);
}
