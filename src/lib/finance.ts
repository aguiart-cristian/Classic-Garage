/**
 * Motor centralizado de cálculos financeiros do veículo (100% centavos inteiros BRL).
 * Nenhum cálculo financeiro deve ficar duplicado dentro de componentes de tela.
 *
 * Princípios:
 * 1. Valores monetários são sempre inteiros em centavos de BRL (`Cents`).
 * 2. Cada despesa avulsa (`Expense`) entra exatamente uma vez nos totais, categorias e meses.
 * 3. Cada compra parcelada simplificada (`InstallmentPurchase`) é decomposta nas suas
 *    parcelas exatas via `splitCents`. A soma das parcelas válidas (não canceladas)
 *    é igual ao `effectiveTotalCents` — nunca duplicando `totalAmount` com as parcelas.
 * 4. Compras parceladas com status `cancelada` preservam apenas as parcelas já pagas
 *    (parcelas canceladas não entram como despesa nem como pendência).
 */
import { addMonths, matches, pct, sumCents, todayISO } from './utils';
import type {
  Cents,
  Expense,
  ExpenseCategory,
  ID,
  ISODate,
  InstallmentInterval,
  InstallmentPurchase,
  InstallmentStatus,
  PaymentMethod,
  PaymentStatus,
  ProjectItem,
} from '../types';

export const MAINTENANCE_CATEGORIES: ExpenseCategory[] = [
  'manutencao-mecanica',
  'eletrica-eletronica',
  'pneus-rodas',
];

export const RESTORATION_CUSTOMIZATION_CATEGORIES: ExpenseCategory[] = [
  'funilaria-pintura',
  'interior-acabamento',
  'acessorios-personalizacao',
];

const RESTORATION_PROJECT_TYPES = new Set<ProjectItem['type']>([
  'reparo',
  'substituicao',
  'personalizacao',
  'acessorio',
  'interior',
  'exterior',
  'tecnologia',
]);

/**
 * Divide um total em centavos inteiros em N parcelas exatas.
 * Qualquer resto de centavo vai deterministicamente para a primeira parcela.
 * Ex.: splitCents(60000, 6) => [10000, 10000, 10000, 10000, 10000, 10000].
 * Ex.: splitCents(10000, 3) => [3334, 3333, 3333].
 */
export function splitCents(totalCents: Cents, installments: number): Cents[] {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    throw new Error('O valor total deve estar em centavos inteiros não negativos.');
  }
  const n = Math.floor(installments);
  if (n < 1) throw new Error('A quantidade de parcelas deve ser pelo menos 1.');
  const base = Math.floor(totalCents / n);
  const remainder = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => (i === 0 ? base + remainder : base));
}

/** Calcula a data de vencimento de uma parcela (índice base 0) conforme o intervalo. */
export function computeInstallmentDueDate(
  firstDueDate: string,
  index: number,
  interval: InstallmentInterval = 'mensal',
): ISODate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDueDate)) return todayISO();
  if (index <= 0) return firstDueDate;
  if (interval === 'mensal') return addMonths(firstDueDate, index);
  const [y, m, d] = firstDueDate.split('-').map(Number);
  const daysToAdd = interval === 'quinzenal' ? index * 15 : index * 7;
  const next = new Date(y, (m || 1) - 1, (d || 1) + daysToAdd);
  return todayISO(next);
}

export interface InstallmentParcel {
  number: number; // 1..N
  totalCount: number; // N
  amountCents: Cents;
  dueDate: ISODate;
  state: 'paga' | 'pendente' | 'atrasada' | 'cancelada';
}

export interface InstallmentComputedSummary {
  totalAmountCents: Cents;
  /** Valor efetivo válido da compra: totalAmount se em-andamento/quitada; apenas paidAmountCents se cancelada. */
  effectiveTotalCents: Cents;
  paidAmountCents: Cents;
  remainingAmountCents: Cents;
  paidCount: number;
  remainingCount: number;
  completionPct: number;
  nextDueParcel: InstallmentParcel | null;
  upcomingParcels: InstallmentParcel[];
  parcels: InstallmentParcel[];
}

/** Calcula o cronograma completo, valores pagos e saldo restante de uma compra parcelada. */
export function computeInstallmentSchedule(
  purchase: InstallmentPurchase,
  todayStr = todayISO(),
): InstallmentComputedSummary {
  const safeCount = Math.max(1, Math.floor(purchase.installmentCount || 1));
  const parts = splitCents(Math.max(0, purchase.totalAmount), safeCount);
  const effectivePaidCount =
    purchase.status === 'quitada'
      ? safeCount
      : Math.max(0, Math.min(safeCount, Math.floor(purchase.paidInstallments || 0)));

  const parcels: InstallmentParcel[] = parts.map((amountCents, idx) => {
    const dueDate = computeInstallmentDueDate(purchase.firstDueDate, idx, purchase.interval);
    let state: InstallmentParcel['state'];
    if (idx < effectivePaidCount) {
      state = 'paga';
    } else if (purchase.status === 'cancelada') {
      state = 'cancelada';
    } else if (dueDate < todayStr) {
      state = 'atrasada';
    } else {
      state = 'pendente';
    }
    return { number: idx + 1, totalCount: safeCount, amountCents, dueDate, state };
  });

  const paidAmountCents = sumCents(parcels.filter((p) => p.state === 'paga').map((p) => p.amountCents));
  const openParcels = parcels.filter((p) => p.state === 'pendente' || p.state === 'atrasada');
  const remainingAmountCents = sumCents(openParcels.map((p) => p.amountCents));
  const effectiveTotalCents = sumCents([paidAmountCents, remainingAmountCents]);

  return {
    totalAmountCents: purchase.totalAmount,
    effectiveTotalCents,
    paidAmountCents,
    remainingAmountCents,
    paidCount: effectivePaidCount,
    remainingCount: openParcels.length,
    completionPct: pct(effectivePaidCount, safeCount),
    nextDueParcel: openParcels[0] ?? null,
    upcomingParcels: openParcels,
    parcels,
  };
}

/** Verifica se um registro está relacionado à manutenção do veículo. */
export function isMaintenanceRelated(
  item: Pick<Expense, 'category' | 'maintenanceId' | 'projectItemId'>,
  projectTypeMap?: Map<ID, ProjectItem['type']>,
): boolean {
  if (item.maintenanceId) return true;
  if (MAINTENANCE_CATEGORIES.includes(item.category)) return true;
  if (item.projectItemId && projectTypeMap?.get(item.projectItemId) === 'manutencao') return true;
  return false;
}

/** Verifica se um registro está relacionado à restauração ou personalização. */
export function isRestorationOrCustomizationRelated(
  item: Pick<Expense, 'category' | 'projectItemId'>,
  projectTypeMap?: Map<ID, ProjectItem['type']>,
): boolean {
  if (RESTORATION_CUSTOMIZATION_CATEGORIES.includes(item.category)) return true;
  const pType = item.projectItemId ? projectTypeMap?.get(item.projectItemId) : undefined;
  return Boolean(pType && RESTORATION_PROJECT_TYPES.has(pType));
}

/** Verifica se um registro compõe o indicador "Total investido no projeto". */
export function isProjectInvestment(item: Pick<Expense, 'category' | 'projectItemId'>): boolean {
  return Boolean(item.projectItemId) || RESTORATION_CUSTOMIZATION_CATEGORIES.includes(item.category);
}

export interface MonthlySpendPoint {
  month: string; // 'AAAA-MM'
  paidCents: Cents;
  pendingCents: Cents;
  totalCents: Cents;
  /** Evolução acumulada ao longo do tempo até este mês (inclusive). */
  cumulativeCents: Cents;
}

export interface CategorySpend {
  category: ExpenseCategory;
  paidCents: Cents;
  pendingCents: Cents;
  totalCents: Cents;
  sharePct: number;
  count: number;
}

export interface VehicleFinanceSummary {
  /** Quantidade total de registros financeiros (despesas + compras parceladas). */
  recordCount: number;
  expenseCount: number;
  installmentCount: number;
  activeInstallmentCount: number;
  pendingExpenseCount: number;
  /** A. Visão geral (4 indicadores principais). */
  totalSpentCents: Cents;
  currentMonthCents: Cents;
  projectInvestedCents: Cents;
  pendingTotalCents: Cents;
  /** D. Totais de relatórios. */
  paidTotalCents: Cents;
  maintenanceSpentCents: Cents;
  restorationSpentCents: Cents;
  byCategory: CategorySpend[];
  byMonth: MonthlySpendPoint[];
}

/**
 * Resumo financeiro canônico do veículo (usado por Financeiro, Dashboard, Meu veículo,
 * Relatórios PDF e Assistente IA).
 *
 * Invariantes garantidas:
 * - totalSpentCents === paidTotalCents + pendingTotalCents
 * - soma(byCategory.totalCents) === totalSpentCents
 * - soma(byMonth.totalCents) === totalSpentCents
 * - Compras parceladas nunca são duplicadas (cada parcela válida conta uma única vez no seu vencimento).
 */
export function computeVehicleFinanceSummary(
  expenses: Expense[],
  installments: InstallmentPurchase[] = [],
  projectItems: ProjectItem[] = [],
  todayStr = todayISO(),
): VehicleFinanceSummary {
  const monthPrefix = todayStr.slice(0, 7);
  const projectTypeMap = new Map<ID, ProjectItem['type']>();
  for (const p of projectItems) projectTypeMap.set(p.id, p.type);

  const paidParts: Cents[] = [];
  const pendingParts: Cents[] = [];
  const monthParts: Cents[] = [];
  const projectParts: Cents[] = [];
  const maintenanceParts: Cents[] = [];
  const restorationParts: Cents[] = [];

  const catBuckets = new Map<
    ExpenseCategory,
    { paid: Cents[]; pending: Cents[]; count: number }
  >();
  const monthBuckets = new Map<string, { paid: Cents[]; pending: Cents[] }>();

  const pushCat = (cat: ExpenseCategory, paid: Cents, pending: Cents) => {
    const b = catBuckets.get(cat) ?? { paid: [], pending: [], count: 0 };
    if (paid > 0) b.paid.push(paid);
    if (pending > 0) b.pending.push(pending);
    b.count += 1;
    catBuckets.set(cat, b);
  };

  const pushMonth = (dateOrYm: string, paid: Cents, pending: Cents) => {
    const ym = dateOrYm.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) return;
    const b = monthBuckets.get(ym) ?? { paid: [], pending: [] };
    if (paid > 0) b.paid.push(paid);
    if (pending > 0) b.pending.push(pending);
    monthBuckets.set(ym, b);
    if (ym === monthPrefix) {
      if (paid > 0) monthParts.push(paid);
      if (pending > 0) monthParts.push(pending);
    }
  };

  let pendingExpenseCount = 0;

  // 1. Despesas avulsas (cada uma contabilizada exatamente 1x)
  for (const e of expenses) {
    const paid = e.paymentStatus === 'pago' ? e.amount : 0;
    const pending = e.paymentStatus === 'pendente' ? e.amount : 0;
    if (e.paymentStatus === 'pendente') pendingExpenseCount += 1;

    if (paid > 0) paidParts.push(paid);
    if (pending > 0) pendingParts.push(pending);

    const total = e.amount;
    if (isProjectInvestment(e)) projectParts.push(total);
    if (isMaintenanceRelated(e, projectTypeMap)) maintenanceParts.push(total);
    if (isRestorationOrCustomizationRelated(e, projectTypeMap)) restorationParts.push(total);

    pushCat(e.category, paid, pending);
    pushMonth(e.date, paid, pending);
  }

  // 2. Compras parceladas simplificadas (cada parcela válida contabilizada exatamente 1x no mês do vencimento)
  let activeInstallmentCount = 0;
  for (const ip of installments) {
    const sched = computeInstallmentSchedule(ip, todayStr);
    if (ip.status === 'em-andamento' && sched.remainingCount > 0) activeInstallmentCount += 1;

    if (sched.paidAmountCents > 0) paidParts.push(sched.paidAmountCents);
    if (sched.remainingAmountCents > 0) pendingParts.push(sched.remainingAmountCents);

    const effective = sched.effectiveTotalCents;
    if (effective > 0) {
      if (isProjectInvestment(ip)) projectParts.push(effective);
      if (isMaintenanceRelated(ip, projectTypeMap)) maintenanceParts.push(effective);
      if (isRestorationOrCustomizationRelated(ip, projectTypeMap)) restorationParts.push(effective);
      pushCat(ip.category, sched.paidAmountCents, sched.remainingAmountCents);
    }

    for (const parcel of sched.parcels) {
      if (parcel.state === 'cancelada') continue;
      if (parcel.state === 'paga') {
        pushMonth(parcel.dueDate, parcel.amountCents, 0);
      } else {
        pushMonth(parcel.dueDate, 0, parcel.amountCents);
      }
    }
  }

  const paidTotalCents = sumCents(paidParts);
  const pendingTotalCents = sumCents(pendingParts);
  const totalSpentCents = sumCents([paidTotalCents, pendingTotalCents]);

  const byCategory: CategorySpend[] = [...catBuckets.entries()]
    .map(([category, b]) => {
      const catPaid = sumCents(b.paid);
      const catPending = sumCents(b.pending);
      const catTotal = sumCents([catPaid, catPending]);
      return {
        category,
        paidCents: catPaid,
        pendingCents: catPending,
        totalCents: catTotal,
        sharePct: pct(catTotal, totalSpentCents),
        count: b.count,
      };
    })
    .filter((c) => c.totalCents > 0)
    .sort((a, b) => b.totalCents - a.totalCents);

  let cumulative = 0;
  const byMonth: MonthlySpendPoint[] = [...monthBuckets.keys()]
    .sort()
    .map((month) => {
      const b = monthBuckets.get(month)!;
      const mPaid = sumCents(b.paid);
      const mPending = sumCents(b.pending);
      const mTotal = sumCents([mPaid, mPending]);
      cumulative = sumCents([cumulative, mTotal]);
      return {
        month,
        paidCents: mPaid,
        pendingCents: mPending,
        totalCents: mTotal,
        cumulativeCents: cumulative,
      };
    });

  return {
    recordCount: expenses.length + installments.length,
    expenseCount: expenses.length,
    installmentCount: installments.length,
    activeInstallmentCount,
    pendingExpenseCount,
    totalSpentCents,
    currentMonthCents: sumCents(monthParts),
    projectInvestedCents: sumCents(projectParts),
    pendingTotalCents,
    paidTotalCents,
    maintenanceSpentCents: sumCents(maintenanceParts),
    restorationSpentCents: sumCents(restorationParts),
    byCategory,
    byMonth,
  };
}

export interface ExpenseFilter {
  query?: string;
  category?: ExpenseCategory | '';
  paymentStatus?: PaymentStatus | '';
  paymentMethod?: PaymentMethod | '';
  fromDate?: string;
  toDate?: string;
  linkedOnly?: boolean;
}

/** Filtra despesas avulsas e ordena da mais recente para a mais antiga. */
export function filterExpenses(expenses: Expense[], filter: ExpenseFilter = {}): Expense[] {
  return expenses
    .filter((e) => {
      if (filter.category && e.category !== filter.category) return false;
      if (filter.paymentStatus && e.paymentStatus !== filter.paymentStatus) return false;
      if (filter.paymentMethod && e.paymentMethod !== filter.paymentMethod) return false;
      if (filter.fromDate && e.date < filter.fromDate) return false;
      if (filter.toDate && e.date > filter.toDate) return false;
      if (filter.linkedOnly && !e.projectItemId && !e.maintenanceId && !e.inspectionItemId && !e.purchaseId) {
        return false;
      }
      if (filter.query && !matches(filter.query, e.description, e.notes)) return false;
      return true;
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : -1));
}

export interface InstallmentFilter {
  query?: string;
  category?: ExpenseCategory | '';
  status?: InstallmentStatus | '';
}

const INSTALLMENT_STATUS_RANK: Record<InstallmentStatus, number> = {
  'em-andamento': 0,
  quitada: 1,
  cancelada: 2,
};

/** Filtra compras parceladas priorizando compras em andamento. */
export function filterInstallments(
  installments: InstallmentPurchase[],
  filter: InstallmentFilter = {},
): InstallmentPurchase[] {
  return installments
    .filter((ip) => {
      if (filter.category && ip.category !== filter.category) return false;
      if (filter.status && ip.status !== filter.status) return false;
      if (filter.query && !matches(filter.query, ip.description, ip.notes)) return false;
      return true;
    })
    .sort((a, b) => {
      const ra = INSTALLMENT_STATUS_RANK[a.status];
      const rb = INSTALLMENT_STATUS_RANK[b.status];
      if (ra !== rb) return ra - rb;
      return a.firstDueDate < b.firstDueDate ? 1 : a.firstDueDate > b.firstDueDate ? -1 : 0;
    });
}

/** Verifica se já existe despesa ou compra parcelada vinculada a um registro de origem. */
export function findLinkedFinancialRecords(
  opts: { maintenanceId?: ID; projectItemId?: ID; purchaseId?: ID; inspectionItemId?: ID },
  expenses: Expense[],
  installments: InstallmentPurchase[],
): { expenses: Expense[]; installments: InstallmentPurchase[] } {
  const matchExpense = (e: Expense) =>
    Boolean(
      (opts.maintenanceId && e.maintenanceId === opts.maintenanceId) ||
      (opts.projectItemId && e.projectItemId === opts.projectItemId) ||
      (opts.purchaseId && e.purchaseId === opts.purchaseId) ||
      (opts.inspectionItemId && e.inspectionItemId === opts.inspectionItemId),
    );
  const matchInstallment = (ip: InstallmentPurchase) =>
    Boolean(
      (opts.maintenanceId && ip.maintenanceId === opts.maintenanceId) ||
      (opts.projectItemId && ip.projectItemId === opts.projectItemId) ||
      (opts.purchaseId && ip.purchaseId === opts.purchaseId) ||
      (opts.inspectionItemId && ip.inspectionItemId === opts.inspectionItemId),
    );
  return {
    expenses: expenses.filter(matchExpense),
    installments: installments.filter(matchInstallment),
  };
}
