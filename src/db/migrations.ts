/**
 * Funções puras de migração de dados do Classic Garage.
 * Reutilizadas pelo upgrade do IndexedDB (v1 -> v2) e por futuras importações de backup.
 */
import { reaisToCents } from '../lib/utils';

export type MoneyStoreName =
  | 'vehicles'
  | 'inspectionItems'
  | 'projectItems'
  | 'recommendations'
  | 'purchases'
  | 'expenses'
  | 'installmentPurchases'
  | 'maintenance';

export const MONEY_STORES: MoneyStoreName[] = [
  'vehicles',
  'inspectionItems',
  'projectItems',
  'recommendations',
  'purchases',
  'expenses',
  'installmentPurchases',
  'maintenance',
];

const SIMPLE_MONEY_FIELDS: Record<MoneyStoreName, string[]> = {
  vehicles: ['purchaseValue'],
  inspectionItems: ['estimatedCost', 'actualCost'],
  projectItems: ['estimatedCost', 'actualCost'],
  recommendations: ['estimatedCostMin', 'estimatedCostMax'],
  purchases: ['price'],
  expenses: ['amount'],
  installmentPurchases: ['totalAmount', 'installmentAmount'],
  maintenance: ['partsCost', 'laborCost', 'totalCost'],
};

export interface MigrationResult<T = Record<string, unknown>> {
  record: T;
  changed: boolean;
  warnings: string[];
}

function convertField(
  obj: Record<string, unknown>,
  field: string,
  context: string,
  warnings: string[],
): { value: unknown; changed: boolean } {
  const raw = obj[field];
  if (raw === null || raw === undefined) return { value: raw, changed: false };
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    warnings.push(`${context}.${field}: valor não numérico preservado sem conversão.`);
    return { value: raw, changed: false };
  }
  try {
    const cents = reaisToCents(raw);
    return { value: cents, changed: cents !== raw };
  } catch (err) {
    warnings.push(`${context}.${field}: ${(err as Error).message}`);
    return { value: raw, changed: false };
  }
}

/**
 * Converte os campos monetários de um registro v1 (em reais) para v2 (em centavos inteiros).
 * Não modifica o objeto original. Preserva campos desconhecidos e nulos.
 */
export function convertRecordMoneyToCents<T extends Record<string, unknown>>(
  store: MoneyStoreName,
  record: T,
): MigrationResult<T> {
  const warnings: string[] = [];
  const next: Record<string, unknown> = { ...record };
  let changed = false;
  const id = String(record.id ?? record.key ?? 'sem-id');
  const ctx = `${store}[${id}]`;

  for (const field of SIMPLE_MONEY_FIELDS[store]) {
    const r = convertField(next, field, ctx, warnings);
    if (r.changed) {
      next[field] = r.value;
      changed = true;
    }
  }

  if (store === 'recommendations' && Array.isArray(record.products)) {
    let prodChanged = false;
    const nextProducts = record.products.map((p, idx) => {
      if (!p || typeof p !== 'object') return p;
      const prod = { ...(p as Record<string, unknown>) };
      const r = convertField(prod, 'estimatedPrice', `${ctx}.products[${idx}]`, warnings);
      if (r.changed) {
        prod.estimatedPrice = r.value;
        prodChanged = true;
      }
      return prod;
    });
    if (prodChanged) {
      next.products = nextProducts;
      changed = true;
    }
  }

  return { record: next as T, changed, warnings };
}
