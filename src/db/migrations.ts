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
  | 'maintenance'
  | 'settings';

export const MONEY_STORES: MoneyStoreName[] = [
  'vehicles',
  'inspectionItems',
  'projectItems',
  'recommendations',
  'purchases',
  'expenses',
  'maintenance',
  'settings',
];

const SIMPLE_MONEY_FIELDS: Record<Exclude<MoneyStoreName, 'settings'>, string[]> = {
  vehicles: ['purchaseValue'],
  inspectionItems: ['estimatedCost', 'actualCost'],
  projectItems: ['estimatedCost', 'actualCost'],
  recommendations: ['estimatedCostMin', 'estimatedCostMax'],
  purchases: ['price'],
  expenses: ['amount'],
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

  if (store === 'settings') {
    if (record.key !== 'app') return { record, changed: false, warnings };
    for (const field of ['budgetTotal', 'budgetMonthly']) {
      const r = convertField(next, field, ctx, warnings);
      if (r.changed) {
        next[field] = r.value;
        changed = true;
      }
    }
    const catBudgets = record.categoryBudgets;
    if (catBudgets && typeof catBudgets === 'object' && !Array.isArray(catBudgets)) {
      const nextCats: Record<string, unknown> = { ...(catBudgets as Record<string, unknown>) };
      let catChanged = false;
      for (const [k, v] of Object.entries(nextCats)) {
        if (v === null || v === undefined) continue;
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          warnings.push(`${ctx}.categoryBudgets.${k}: valor não numérico preservado sem conversão.`);
          continue;
        }
        try {
          const cents = reaisToCents(v);
          if (cents !== v) {
            nextCats[k] = cents;
            catChanged = true;
          }
        } catch (err) {
          warnings.push(`${ctx}.categoryBudgets.${k}: ${(err as Error).message}`);
        }
      }
      if (catChanged) {
        next.categoryBudgets = nextCats;
        changed = true;
      }
    }
    return { record: next as T, changed, warnings };
  }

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
