/**
 * Lógica pura para pesquisa, comparação, especificações e histórico de preços de produtos.
 * Todos os valores monetários em centavos inteiros BRL.
 */
import { matches, normalize, sumCents } from './utils';
import type { Cents, Compatibility, Expense, ID, InstallmentPurchase, PriceObservation, Purchase, PurchaseStatus } from '../types';

/** Custo total estimado em centavos (preço + frete + custos extras). Retorna null se tudo vazio. */
export function totalEstimatedProductCents(p: Pick<Purchase, 'price' | 'shippingCost' | 'extraCost'>): Cents | null {
  const hasAny =
    (p.price !== null && p.price !== undefined) ||
    (p.shippingCost !== null && p.shippingCost !== undefined) ||
    (p.extraCost !== null && p.extraCost !== undefined);
  if (!hasAny) return null;
  return sumCents([p.price, p.shippingCost, p.extraCost]);
}

export interface PriceHistoryStats {
  count: number;
  lowestCents: Cents | null;
  highestCents: Cents | null;
  latestCents: Cents | null;
  diffCents: Cents | null;
  sorted: PriceObservation[];
}

/** Calcula evolução dos preços registrados pelo próprio usuário (não são preços de mercado ao vivo). */
export function computePriceHistoryStats(history: PriceObservation[] = []): PriceHistoryStats {
  if (history.length === 0) {
    return { count: 0, lowestCents: null, highestCents: null, latestCents: null, diffCents: null, sorted: [] };
  }
  const sorted = [...history].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const totals = sorted.map((h) => sumCents([h.price, h.shippingCost]));
  const lowestCents = Math.min(...totals);
  const highestCents = Math.max(...totals);
  const latestCents = totals[0];
  return {
    count: sorted.length,
    lowestCents,
    highestCents,
    latestCents,
    diffCents: highestCents - lowestCents,
    sorted,
  };
}

export interface ComparisonSpecCell {
  raw: string;
  unit: string;
  display: string;
  missing: boolean;
}

export interface ComparisonSpecRow {
  key: string;
  label: string;
  cells: ComparisonSpecCell[];
  hasDifference: boolean;
  unitMismatch: boolean;
}

/**
 * Monta matriz de comparação para 1 a 3 produtos.
 * - Especificações ausentes aparecem como "Não informado" (nunca estimadas).
 * - Detecta unidades incompatíveis e não compara valores como equivalentes.
 * - Destaca diferenças sem declarar automaticamente um "vencedor".
 */
export function buildComparisonMatrix(products: Purchase[]): ComparisonSpecRow[] {
  const rowMap = new Map<string, { label: string; byProduct: Map<ID, ComparisonSpecCell> }>();

  for (const p of products) {
    for (const s of p.specs ?? []) {
      const val = s.value.trim();
      const unit = s.unit.trim();
      if (!val) continue;
      const normKey = normalize(s.label || s.key);
      if (!normKey) continue;
      if (!rowMap.has(normKey)) {
        rowMap.set(normKey, { label: s.label || s.key, byProduct: new Map() });
      }
      rowMap.get(normKey)!.byProduct.set(p.id, {
        raw: val,
        unit,
        display: unit ? `${val} ${unit}` : val,
        missing: false,
      });
    }
  }

  const rows: ComparisonSpecRow[] = [];
  for (const [key, entry] of rowMap.entries()) {
    const cells: ComparisonSpecCell[] = products.map(
      (p) =>
        entry.byProduct.get(p.id) ?? {
          raw: '',
          unit: '',
          display: 'Não informado',
          missing: true,
        },
    );
    const present = cells.filter((c) => !c.missing);
    const units = new Set(present.map((c) => normalize(c.unit)).filter(Boolean));
    const unitMismatch = units.size > 1;
    const distinctValues = new Set(present.map((c) => normalize(c.display)));
    const hasDifference = present.length > 0 && (distinctValues.size > 1 || present.length < products.length);
    rows.push({ key, label: entry.label, cells, hasDifference, unitMismatch });
  }

  return rows.sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
}

export type ProductSort = 'recent' | 'updated' | 'price-asc' | 'price-desc' | 'name';

export interface ProductFilter {
  query?: string;
  category?: string;
  status?: PurchaseStatus | '';
  compatibility?: Compatibility | '';
  seller?: string;
  projectItemId?: ID | '';
  minPriceCents?: Cents | null;
  maxPriceCents?: Cents | null;
}

export function filterAndSortProducts(
  products: Purchase[],
  filter: ProductFilter,
  sort: ProductSort = 'recent',
): Purchase[] {
  const filtered = products.filter((p) => {
    if (filter.category && p.category !== filter.category) return false;
    if (filter.status && p.status !== filter.status) return false;
    if (filter.compatibility && p.compatibility !== filter.compatibility) return false;
    if (filter.projectItemId && p.projectItemId !== filter.projectItemId) return false;
    if (filter.seller && !matches(filter.seller, p.store)) return false;

    const total = totalEstimatedProductCents(p);
    if (filter.minPriceCents !== null && filter.minPriceCents !== undefined) {
      if (total === null || total < filter.minPriceCents) return false;
    }
    if (filter.maxPriceCents !== null && filter.maxPriceCents !== undefined) {
      if (total === null || total > filter.maxPriceCents) return false;
    }

    if (filter.query) {
      const specText = (p.specs ?? []).map((s) => `${s.label} ${s.value} ${s.unit}`).join(' ');
      if (!matches(filter.query, p.name, p.brand, p.model, p.sku, p.store, p.notes, p.description, specText)) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name, 'pt-BR');
    if (sort === 'updated') return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
    if (sort === 'price-asc' || sort === 'price-desc') {
      const ta = totalEstimatedProductCents(a);
      const tb = totalEstimatedProductCents(b);
      if (ta === null && tb === null) return 0;
      if (ta === null) return 1;
      if (tb === null) return -1;
      return sort === 'price-asc' ? ta - tb : tb - ta;
    }
    return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;
  });
}

/** Verifica se já existe uma despesa vinculada a este produto (evita duplicidade). */
export function findLinkedExpense(product: Purchase, expenses: Expense[]): Expense | undefined {
  return expenses.find((e) => e.purchaseId === product.id || (product.expenseId && e.id === product.expenseId));
}

/** Verifica se já existe uma compra parcelada vinculada a este produto (evita duplicidade). */
export function findLinkedInstallment(
  product: Purchase,
  installments: InstallmentPurchase[],
): InstallmentPurchase | undefined {
  return installments.find((ip) => ip.purchaseId === product.id || (product.expenseId && ip.id === product.expenseId));
}
