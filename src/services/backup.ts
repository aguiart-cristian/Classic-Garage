/**
 * Sistema completo de Backup e Restauração do Classic Garage.
 * - Descoberta dinâmica de todos os object stores do IndexedDB.
 * - Mídias gravadas em binário original dentro do ZIP (sem Base64).
 * - Validação rigorosa de manifesto, esquema, centavos inteiros, CRC-32 e vínculos.
 * - Restauração atômica por transação única (tudo é substituído ou nada é alterado).
 * - Chaves de API são excluídas do backup por segurança.
 */
import { DB_VERSION, atomic, emitChange, openDB, type StoreName } from '../db/idb';
import {
  MONEY_STORES,
  convertRecordMoneyToCents,
  type MoneyStoreName,
} from '../db/migrations';
import { nowISO, todayISO } from '../lib/utils';
import { createZipBlob, readZipBlob, type ZipWriteEntry } from '../lib/zip';
import { clearMediaUrlCache } from './media';
import type { AIAnalysis, AppSettings, ChatThread, MediaBlob, MediaComparison, MediaRecord, ProductComparison, Purchase, SchemaMeta, Vehicle } from '../types';

export const BACKUP_APP_ID = 'classic-garage';
export const BACKUP_FORMAT_VERSION = 1;
export const APP_VERSION = '1.0.0';

const BINARY_STORES = new Set<string>(['mediaBlobs', 'mediaThumbs']);
const KEY_BY_STORE = (storeName: string) => (storeName === 'settings' || storeName === 'meta' ? 'key' : 'id');

export interface BackupManifest {
  app: typeof BACKUP_APP_ID;
  formatVersion: number;
  appVersion: string;
  schemaVersion: number;
  moneyUnit: 'cents' | 'reais';
  createdAt: string;
  stores: string[];
  recordCounts: Record<string, number>;
  mediaCount: number;
  mediaTotalBytes: number;
  thumbCount: number;
  missingMediaIds: string[];
  orphanBlobIds: string[];
  strippedSecrets: string[];
  warnings: string[];
}

export interface ExportBackupResult {
  blob: Blob;
  filename: string;
  manifest: BackupManifest;
}

export interface BackupPreview {
  fileName: string;
  fileSize: number;
  manifest: BackupManifest;
  /** Dados JSON validados (e migrados em memória se vierem de schemaVersion 1). */
  stagedData: Record<string, Record<string, unknown>[]>;
  /** Arquivos binários prontos para restauração com MIME original. */
  stagedBlobs: { id: string; blob: Blob }[];
  stagedThumbs: { id: string; blob: Blob }[];
  /** Erros críticos que impedem a restauração. */
  errors: string[];
  /** Avisos informativos (compatibilidade, referências faltantes, lojas desconhecidas). */
  warnings: string[];
  /** Contagem agrupada para exibição amigável. */
  summary: {
    vehicles: number;
    inspectionCategories: number;
    inspectionItems: number;
    projectItems: number;
    maintenance: number;
    reminders: number;
    expenses: number;
    purchases: number;
    recommendations: number;
    analyses: number;
    chats: number;
    activities: number;
    mediaCount: number;
    mediaTotalBytes: number;
  };
  canRestore: boolean;
}

export interface RestoreResult {
  restoredStores: number;
  restoredRecords: number;
  restoredMedia: number;
  restoredThumbs: number;
  warnings: string[];
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

function readAllFromStore<T>(store: IDBObjectStore): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}

function makeBackupFilename(date = new Date()): string {
  const day = todayISO(date);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `classic-garage-backup-${day}-${hh}${mm}.zip`;
}

/** Remove segredos (chave de API da IA) antes de exportar settings. */
function sanitizeSettingsForExport(records: Record<string, unknown>[]): {
  records: Record<string, unknown>[];
  stripped: string[];
} {
  const stripped: string[] = [];
  const next = records.map((rec) => {
    if (rec.key !== 'app' || !rec.ai || typeof rec.ai !== 'object') return rec;
    const ai = { ...(rec.ai as Record<string, unknown>) };
    if (typeof ai.apiKey === 'string' && ai.apiKey.length > 0) {
      ai.apiKey = '';
      stripped.push('ai.apiKey');
    } else {
      ai.apiKey = '';
    }
    ai.rememberKey = false;
    return { ...rec, ai };
  });
  return { records: next, stripped };
}

/**
 * Cria um backup completo em ZIP contendo todos os object stores descobertos
 * dinamicamente no IndexedDB e todas as mídias em binário original.
 */
export async function exportBackup(
  onProgress?: (stage: string, pct?: number) => void,
): Promise<ExportBackupResult> {
  onProgress?.('Lendo dados locais do banco de dados…', 10);

  const db = await openDB();
  const storeNames = Array.from(db.objectStoreNames).sort();

  // Leitura consistente em uma única transação readonly
  const tx = db.transaction(storeNames, 'readonly');
  const allJson: Record<string, Record<string, unknown>[]> = {};
  let mediaBlobs: MediaBlob[] = [];
  let mediaThumbs: MediaBlob[] = [];

  const readPromises: Promise<void>[] = [];
  for (const name of storeNames) {
    const os = tx.objectStore(name);
    if (name === 'mediaBlobs') {
      readPromises.push(
        readAllFromStore<MediaBlob>(os).then((rows) => {
          mediaBlobs = rows;
        }),
      );
    } else if (name === 'mediaThumbs') {
      readPromises.push(
        readAllFromStore<MediaBlob>(os).then((rows) => {
          mediaThumbs = rows;
        }),
      );
    } else {
      readPromises.push(
        readAllFromStore<Record<string, unknown>>(os).then((rows) => {
          allJson[name] = rows;
        }),
      );
    }
  }
  await Promise.all(readPromises);

  // Sanitiza segredos de configuração
  const strippedSecrets: string[] = [];
  if (allJson.settings) {
    const sanitized = sanitizeSettingsForExport(allJson.settings);
    allJson.settings = sanitized.records;
    strippedSecrets.push(...sanitized.stripped);
  }

  // Valida referências entre media e mediaBlobs
  const mediaRecords = (allJson.media ?? []) as unknown as MediaRecord[];
  const blobIds = new Set(mediaBlobs.map((b) => b.id));
  const mediaIds = new Set(mediaRecords.map((m) => m.id));
  const missingMediaIds = [...mediaIds].filter((id) => !blobIds.has(id));
  const orphanBlobIds = [...blobIds].filter((id) => !mediaIds.has(id));

  const warnings: string[] = [];
  if (missingMediaIds.length > 0) {
    warnings.push(`${missingMediaIds.length} registro(s) de mídia estão sem o arquivo binário correspondente.`);
  }
  if (orphanBlobIds.length > 0) {
    warnings.push(`${orphanBlobIds.length} arquivo(s) binário(s) não têm registro de metadados (preservados no backup).`);
  }
  if (strippedSecrets.length > 0) {
    warnings.push('Por segurança, a chave de API da IA não foi incluída no backup.');
  }

  const recordCounts: Record<string, number> = {};
  for (const name of storeNames) {
    if (BINARY_STORES.has(name)) continue;
    recordCounts[name] = allJson[name]?.length ?? 0;
  }

  const mediaTotalBytes = mediaBlobs.reduce((sum, b) => sum + (b.blob?.size ?? 0), 0);
  const createdAt = nowISO();

  const manifest: BackupManifest = {
    app: BACKUP_APP_ID,
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: APP_VERSION,
    schemaVersion: db.version,
    moneyUnit: 'cents',
    createdAt,
    stores: storeNames.filter((s) => !BINARY_STORES.has(s)),
    recordCounts,
    mediaCount: mediaBlobs.length,
    mediaTotalBytes,
    thumbCount: mediaThumbs.length,
    missingMediaIds,
    orphanBlobIds,
    strippedSecrets,
    warnings,
  };

  const entries: ZipWriteEntry[] = [
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2)) },
  ];

  for (const name of manifest.stores) {
    entries.push({
      name: `data/${name}.json`,
      data: enc.encode(JSON.stringify(allJson[name] ?? [])),
    });
  }

  for (const item of mediaBlobs) {
    if (!item.blob) continue;
    entries.push({ name: `media/blobs/${item.id}`, data: item.blob });
  }

  for (const item of mediaThumbs) {
    if (!item.blob) continue;
    entries.push({ name: `media/thumbs/${item.id}`, data: item.blob });
  }

  onProgress?.(`Empacotando ${entries.length} arquivo(s) no ZIP…`, 40);
  const blob = await createZipBlob(entries, (current, total) => {
    const p = 40 + Math.round((current / Math.max(1, total)) * 55);
    onProgress?.(`Empacotando arquivos (${current}/${total})…`, p);
  });

  onProgress?.('Backup concluído.', 100);
  return { blob, filename: makeBackupFilename(new Date(createdAt)), manifest };
}

function validateCentsFields(
  storeName: string,
  record: Record<string, unknown>,
  errors: string[],
): void {
  const id = String(record.id ?? record.key ?? 'sem-id');
  const check = (val: unknown, field: string, required = false, allowNeg = false) => {
    if (val === null || val === undefined) {
      if (required) errors.push(`${storeName}[${id}].${field}: campo monetário obrigatório ausente.`);
      return;
    }
    if (typeof val !== 'number' || !Number.isSafeInteger(val)) {
      errors.push(`${storeName}[${id}].${field}: valor monetário inválido (esperado centavos inteiros).`);
      return;
    }
    if (!allowNeg && val < 0) {
      errors.push(`${storeName}[${id}].${field}: valor monetário negativo não permitido.`);
    }
  };

  if (storeName === 'vehicles') check(record.purchaseValue, 'purchaseValue');
  else if (storeName === 'inspectionItems' || storeName === 'projectItems') {
    check(record.estimatedCost, 'estimatedCost');
    check(record.actualCost, 'actualCost');
  } else if (storeName === 'recommendations') {
    check(record.estimatedCostMin, 'estimatedCostMin');
    check(record.estimatedCostMax, 'estimatedCostMax');
    if (Array.isArray(record.products)) {
      record.products.forEach((p, idx) => {
        if (p && typeof p === 'object') check((p as Record<string, unknown>).estimatedPrice, `products[${idx}].estimatedPrice`);
      });
    }
  } else if (storeName === 'purchases') {
    check(record.price, 'price');
    check(record.originalPrice, 'originalPrice');
    check(record.shippingCost, 'shippingCost');
    check(record.extraCost, 'extraCost');
    if (Array.isArray(record.priceHistory)) {
      record.priceHistory.forEach((h, idx) => {
        if (h && typeof h === 'object') {
          check((h as Record<string, unknown>).price, `priceHistory[${idx}].price`, true);
          check((h as Record<string, unknown>).shippingCost, `priceHistory[${idx}].shippingCost`);
        }
      });
    }
  } else if (storeName === 'expenses') {
    check(record.amount, 'amount', true, record.kind === 'adjustment');
    check(record.paidAmount, 'paidAmount');
  } else if (storeName === 'maintenance') {
    check(record.partsCost, 'partsCost');
    check(record.laborCost, 'laborCost');
    check(record.totalCost, 'totalCost');
  } else if (storeName === 'settings' && record.key === 'app') {
    check(record.budgetTotal, 'budgetTotal');
    check(record.budgetMonthly, 'budgetMonthly');
    if (record.categoryBudgets && typeof record.categoryBudgets === 'object') {
      for (const [k, v] of Object.entries(record.categoryBudgets as Record<string, unknown>)) {
        if (v !== null && v !== undefined) check(v, `categoryBudgets.${k}`);
      }
    }
  } else if (storeName === 'financeCategories') {
    check(record.budgetMonthly, 'budgetMonthly');
  } else if (storeName === 'financeAccounts') {
    check(record.openingBalance, 'openingBalance', true, true);
  } else if (storeName === 'creditCards') {
    check(record.creditLimit, 'creditLimit', true);
  } else if (storeName === 'financeRecurring') {
    check(record.amount, 'amount', true);
  } else if (storeName === 'analysisDossiers') {
    if (record.config && typeof record.config === 'object') {
      const cfg = record.config as Record<string, unknown>;
      check(cfg.budgetMax, 'config.budgetMax');
      check(cfg.budgetMin, 'config.budgetMin');
    }
  } else if (storeName === 'analysisSessions') {
    check(record.budgetLimit, 'budgetLimit');
    if (Array.isArray(record.recommendations)) {
      record.recommendations.forEach((rec, idx) => {
        if (rec && typeof rec === 'object') {
          const r = rec as Record<string, unknown>;
          check(r.estimatedPartsCost, `recommendations[${idx}].estimatedPartsCost`, true);
          check(r.estimatedLaborCost, `recommendations[${idx}].estimatedLaborCost`, true);
        }
      });
    }
  } else if (storeName === 'actionPlanConfigs') {
    check(record.monthlyBudgetLimit, 'monthlyBudgetLimit');
  } else if (storeName === 'actionItems') {
    check(record.partsCost, 'partsCost', true);
    check(record.laborCost, 'laborCost', true);
  } else if (storeName === 'maintenanceLogs') {
    check(record.totalPaid, 'totalPaid', true);
  }
}

/**
 * Inspeciona e valida completamente um arquivo de backup ZIP em memória,
 * SEM alterar nada no IndexedDB.
 */
export async function inspectBackupZip(file: Blob, fileName = 'backup.zip'): Promise<BackupPreview> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const stagedData: Record<string, Record<string, unknown>[]> = {};
  const stagedBlobs: { id: string; blob: Blob }[] = [];
  const stagedThumbs: { id: string; blob: Blob }[] = [];

  const emptyPreview = (msg: string, manifest?: BackupManifest): BackupPreview => ({
    fileName,
    fileSize: file.size,
    manifest: manifest ?? {
      app: BACKUP_APP_ID,
      formatVersion: 0,
      appVersion: '',
      schemaVersion: 0,
      moneyUnit: 'cents',
      createdAt: '',
      stores: [],
      recordCounts: {},
      mediaCount: 0,
      mediaTotalBytes: 0,
      thumbCount: 0,
      missingMediaIds: [],
      orphanBlobIds: [],
      strippedSecrets: [],
      warnings: [],
    },
    stagedData,
    stagedBlobs,
    stagedThumbs,
    errors: [msg],
    warnings,
    summary: {
      vehicles: 0,
      inspectionCategories: 0,
      inspectionItems: 0,
      projectItems: 0,
      maintenance: 0,
      reminders: 0,
      expenses: 0,
      purchases: 0,
      recommendations: 0,
      analyses: 0,
      chats: 0,
      activities: 0,
      mediaCount: 0,
      mediaTotalBytes: 0,
    },
    canRestore: false,
  });

  let archive;
  try {
    archive = await readZipBlob(file);
  } catch (err) {
    return emptyPreview((err as Error).message || 'Arquivo ZIP inválido.');
  }

  const manifestEntry = archive.entries.get('manifest.json');
  if (!manifestEntry) {
    return emptyPreview('Este arquivo ZIP não contém manifest.json. Selecione um backup gerado pelo Classic Garage.');
  }

  let manifest: BackupManifest;
  try {
    const raw = JSON.parse(dec.decode(await manifestEntry.readBytes())) as BackupManifest;
    manifest = raw;
  } catch (err) {
    return emptyPreview(`manifest.json inválido ou corrompido: ${(err as Error).message}`);
  }

  if (manifest.app !== BACKUP_APP_ID) {
    return emptyPreview('Este backup não pertence ao aplicativo Classic Garage.', manifest);
  }
  if (typeof manifest.formatVersion !== 'number' || manifest.formatVersion < 1) {
    return emptyPreview('Versão do formato de backup inválida.', manifest);
  }
  if (manifest.formatVersion > BACKUP_FORMAT_VERSION) {
    return emptyPreview(
      `Este backup usa um formato mais novo (v${manifest.formatVersion}) não suportado por esta versão do aplicativo (suporta até v${BACKUP_FORMAT_VERSION}). Atualize o Classic Garage antes de restaurar.`,
      manifest,
    );
  }
  if (typeof manifest.schemaVersion !== 'number' || manifest.schemaVersion < 1) {
    return emptyPreview('Versão do esquema de banco de dados inválida no manifesto.', manifest);
  }
  if (manifest.schemaVersion > DB_VERSION) {
    return emptyPreview(
      `Este backup foi criado com uma versão mais recente do banco de dados (v${manifest.schemaVersion}, atual v${DB_VERSION}). Atualize o aplicativo antes de restaurar.`,
      manifest,
    );
  }
  if (!Array.isArray(manifest.stores) || !manifest.recordCounts || typeof manifest.recordCounts !== 'object') {
    return emptyPreview('Estrutura do manifesto incompleta (faltando stores ou recordCounts).', manifest);
  }

  const legacyReaisBackup = manifest.schemaVersion === 1 || manifest.moneyUnit === 'reais';
  if (legacyReaisBackup) {
    warnings.push('Backup de versão anterior (valores em reais). Durante a restauração, os valores serão convertidos automaticamente para centavos inteiros.');
  }

  const db = await openDB();
  const knownStores = new Set(Array.from(db.objectStoreNames));
  const unknownStores = manifest.stores.filter((s) => !knownStores.has(s) && !BINARY_STORES.has(s));
  if (unknownStores.length > 0) {
    warnings.push(`O backup contém tabela(s) desconhecida(s) nesta versão (${unknownStores.join(', ')}). Elas não serão restauradas nesta versão, mas nenhum dado desconhecido foi apagado do arquivo.`);
  }

  // Lê e valida cada arquivo JSON de store
  for (const storeName of manifest.stores) {
    if (BINARY_STORES.has(storeName)) continue;
    const entry = archive.entries.get(`data/${storeName}.json`);
    if (!entry) {
      errors.push(`Arquivo ausente no backup: data/${storeName}.json.`);
      continue;
    }

    let rows: unknown;
    try {
      rows = JSON.parse(dec.decode(await entry.readBytes()));
    } catch (err) {
      errors.push(`Falha ao ler data/${storeName}.json: ${(err as Error).message}`);
      continue;
    }

    if (!Array.isArray(rows)) {
      errors.push(`data/${storeName}.json não contém uma lista válida de registros.`);
      continue;
    }

    const expectedCount = manifest.recordCounts[storeName];
    if (typeof expectedCount === 'number' && rows.length !== expectedCount) {
      errors.push(`Contagem divergente em ${storeName}: manifesto indica ${expectedCount}, arquivo contém ${rows.length}.`);
    }

    if (!knownStores.has(storeName)) continue;

    const keyField = KEY_BY_STORE(storeName);
    const seenKeys = new Set<string>();
    const validatedRows: Record<string, unknown>[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        errors.push(`${storeName}[${i}]: registro inválido.`);
        continue;
      }
      const rec = row as Record<string, unknown>;
      const keyVal = rec[keyField];
      if (typeof keyVal !== 'string' || !keyVal) {
        errors.push(`${storeName}[${i}]: campo obrigatório "${keyField}" ausente ou inválido.`);
        continue;
      }
      if (seenKeys.has(keyVal)) {
        errors.push(`${storeName}: chave duplicada "${keyVal}".`);
        continue;
      }
      seenKeys.add(keyVal);

      let finalRec = rec;
      if (
        MONEY_STORES.includes(storeName as MoneyStoreName) ||
        storeName === 'financeCategories' ||
        storeName === 'financeAccounts' ||
        storeName === 'creditCards' ||
        storeName === 'financeRecurring'
      ) {
        if (legacyReaisBackup && MONEY_STORES.includes(storeName as MoneyStoreName)) {
          const mig = convertRecordMoneyToCents(storeName as MoneyStoreName, rec);
          finalRec = mig.record;
          warnings.push(...mig.warnings);
        }
        validateCentsFields(storeName, finalRec, errors);
      }
      validatedRows.push(finalRec);
    }

    stagedData[storeName] = validatedRows;
  }

  // Lê e valida mídias binárias preservando MIME original
  const mediaRecords = (stagedData.media ?? []) as unknown as MediaRecord[];
  const mimeById = new Map(mediaRecords.map((m) => [m.id, m.mime || 'application/octet-stream']));

  for (const [name, entry] of archive.entries) {
    if (name.startsWith('media/blobs/')) {
      const id = name.slice('media/blobs/'.length);
      if (!id) continue;
      try {
        const bytes = await entry.readBytes();
        const blob = new Blob([new Uint8Array(bytes)], { type: mimeById.get(id) || 'application/octet-stream' });
        stagedBlobs.push({ id, blob });
      } catch (err) {
        errors.push((err as Error).message || `Falha ao validar mídia "${id}".`);
      }
    } else if (name.startsWith('media/thumbs/')) {
      const id = name.slice('media/thumbs/'.length);
      if (!id) continue;
      try {
        const bytes = await entry.readBytes();
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
        stagedThumbs.push({ id, blob });
      } catch (err) {
        warnings.push(`Miniatura "${id}" ignorada por falha de leitura: ${(err as Error).message}`);
      }
    }
  }

  const blobIdSet = new Set(stagedBlobs.map((b) => b.id));
  const missingBlobs = mediaRecords.filter((m) => !blobIdSet.has(m.id));
  if (missingBlobs.length > 0) {
    errors.push(`${missingBlobs.length} registro(s) de mídia estão sem arquivo binário no backup.`);
  }

  const mediaIdSet = new Set(mediaRecords.map((m) => m.id));
  const orphanBlobs = stagedBlobs.filter((b) => !mediaIdSet.has(b.id));
  if (orphanBlobs.length > 0) {
    warnings.push(`${orphanBlobs.length} arquivo(s) de mídia no backup não possuem registro de metadados.`);
  }

  // Checa referências cruzadas básicas (avisos)
  const vehicles = (stagedData.vehicles ?? []) as unknown as Vehicle[];
  const brokenMainPhotos = vehicles.filter((v) => v.mainPhotoId && !mediaIdSet.has(v.mainPhotoId));
  if (brokenMainPhotos.length > 0) {
    warnings.push(`${brokenMainPhotos.length} veículo(s) apontam para foto principal ausente no backup.`);
  }
  const analyses = (stagedData.analyses ?? []) as unknown as AIAnalysis[];
  const brokenAnalysisMedia = analyses.some((a) => a.mediaIds?.some((id) => !mediaIdSet.has(id)));
  const chats = (stagedData.chats ?? []) as unknown as ChatThread[];
  const brokenChatMedia = chats.some((c) => c.messages?.some((m) => m.mediaIds?.some((id) => !mediaIdSet.has(id))));
  if (brokenAnalysisMedia || brokenChatMedia) {
    warnings.push('Algumas análises ou conversas citam mídias ausentes neste backup.');
  }

  const comparisons = (stagedData.mediaComparisons ?? []) as unknown as MediaComparison[];
  const brokenComparisons = comparisons.filter((c) => !mediaIdSet.has(c.beforeMediaId) || !mediaIdSet.has(c.afterMediaId));
  if (brokenComparisons.length > 0) {
    warnings.push(`${brokenComparisons.length} comparação(ões) antes/depois apontam para fotos ausentes neste backup.`);
  }

  const purchaseIds = new Set(((stagedData.purchases ?? []) as unknown as Purchase[]).map((p) => p.id));
  const prodComparisons = (stagedData.productComparisons ?? []) as unknown as ProductComparison[];
  const brokenProdCmps = prodComparisons.filter((c) => c.productIds.some((id) => !purchaseIds.has(id)));
  if (brokenProdCmps.length > 0) {
    warnings.push(`${brokenProdCmps.length} comparação(ões) de produtos referenciam produtos ausentes neste backup.`);
  }

  if (manifest.strippedSecrets?.length) {
    warnings.push('A chave de API da IA não faz parte deste backup e precisará ser informada novamente caso queira usar recursos de IA.');
  }

  const mediaTotalBytes = stagedBlobs.reduce((sum, b) => sum + b.blob.size, 0);

  return {
    fileName,
    fileSize: file.size,
    manifest,
    stagedData,
    stagedBlobs,
    stagedThumbs,
    errors,
    warnings,
    summary: {
      vehicles: stagedData.vehicles?.length ?? 0,
      inspectionCategories: stagedData.inspectionCategories?.length ?? 0,
      inspectionItems: stagedData.inspectionItems?.length ?? 0,
      projectItems: stagedData.projectItems?.length ?? 0,
      maintenance: stagedData.maintenance?.length ?? 0,
      reminders: stagedData.reminders?.length ?? 0,
      expenses: stagedData.expenses?.length ?? 0,
      purchases: stagedData.purchases?.length ?? 0,
      recommendations: stagedData.recommendations?.length ?? 0,
      analyses: stagedData.analyses?.length ?? 0,
      chats: stagedData.chats?.length ?? 0,
      activities: stagedData.activity?.length ?? 0,
      mediaCount: stagedBlobs.length,
      mediaTotalBytes,
    },
    canRestore: errors.length === 0,
  };
}

/**
 * Substitui integralmente os dados locais pelo conteúdo validado do backup
 * em UMA ÚNICA transação atômica do IndexedDB.
 * Se ocorrer qualquer erro durante a gravação, o navegador faz rollback total
 * e os dados anteriores permanecem intactos.
 */
export async function restoreFromPreview(preview: BackupPreview): Promise<RestoreResult> {
  if (!preview.canRestore) {
    throw new Error('Este backup possui erros de integridade e não pode ser restaurado.');
  }

  const db = await openDB();
  const dbStores = Array.from(db.objectStoreNames) as StoreName[];

  // Garante meta atualizada em v2/centavos
  const schemaMeta: SchemaMeta = {
    key: 'schema',
    version: DB_VERSION,
    moneyUnit: 'cents',
    migratedFrom: preview.manifest.schemaVersion,
    migratedAt: nowISO(),
    convertedRecords: preview.manifest.schemaVersion === 1 ? Object.values(preview.stagedData).reduce((a, b) => a + b.length, 0) : 0,
    warnings: [],
  };

  // Garante que settings.activeVehicleId aponte para um veículo existente
  const vehicles = (preview.stagedData.vehicles ?? []) as unknown as Vehicle[];
  const vehicleIds = new Set(vehicles.map((v) => v.id));
  const settingsRows = (preview.stagedData.settings ?? []).map((row) => {
    if (row.key !== 'app') return row;
    const s = { ...row } as unknown as AppSettings;
    if (s.activeVehicleId && !vehicleIds.has(s.activeVehicleId)) {
      s.activeVehicleId = vehicles[0]?.id ?? null;
    }
    if (s.ai) {
      s.ai = { ...s.ai, apiKey: '', rememberKey: false };
    }
    return s as unknown as Record<string, unknown>;
  });

  let restoredRecords = 0;

  await atomic(dbStores, (os) => {
    for (const storeName of dbStores) {
      const store = os(storeName);
      store.clear();

      if (storeName === 'meta') {
        store.put(schemaMeta);
        continue;
      }

      if (storeName === 'mediaBlobs') {
        for (const b of preview.stagedBlobs) store.put({ id: b.id, blob: b.blob } satisfies MediaBlob);
        continue;
      }

      if (storeName === 'mediaThumbs') {
        for (const t of preview.stagedThumbs) store.put({ id: t.id, blob: t.blob } satisfies MediaBlob);
        continue;
      }

      const rows = storeName === 'settings' ? settingsRows : (preview.stagedData[storeName] ?? []);
      for (const row of rows) {
        store.put(row);
        restoredRecords += 1;
      }
    }
  });

  // Limpa URLs de objeto antigas e notifica toda a interface para recarregar do IndexedDB
  clearMediaUrlCache();
  emitChange(dbStores);

  return {
    restoredStores: dbStores.length,
    restoredRecords,
    restoredMedia: preview.stagedBlobs.length,
    restoredThumbs: preview.stagedThumbs.length,
    warnings: preview.warnings,
  };
}
