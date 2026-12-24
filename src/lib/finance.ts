/**
 * Motor centralizado de cálculos financeiros (100% centavos inteiros BRL).
 * Nenhum cálculo financeiro deve ficar duplicado dentro de componentes de tela.
 *
 * Regras contábeis canônicas:
 * 1. Compra no cartão é contabilizada como DESPESA na data da compra (cada parcela
 *    guarda sua fração exata; soma das parcelas === valor total da compra).
 * 2. Pagamento de fatura (`kind === 'card-payment'`) liquida a fatura e debita a conta
 *    pagadora, mas NÃO é contado novamente como despesa.
 * 3. Transferência (`kind === 'transfer'`) debita a conta de origem e credita a conta
 *    de destino; nunca entra como receita ou despesa e não duplica o patrimônio.
 * 4. Ajuste de saldo (`kind === 'adjustment'`) aceita valores positivos ou negativos
 *    e altera o saldo da conta explicitamente.
 * 5. Operações pendentes nunca são marcadas como pagas só porque o vencimento passou.
 */
import { addMonths, matches, pct, sumCents, todayISO } from './utils';
import type {
  AppSettings,
  Cents,
  CreditCard,
  Expense,
  ExpenseCategory,
  FinanceAccount,
  ID,
  OperationKind,
  PaymentStatus,
} from '../types';

export function kindOfOp(op: Expense): OperationKind {
  return op.kind ?? 'expense';
}

/** Valor efetivamente liquidado (pago) de uma operação. */
export function settledAmountOfOp(op: Expense): Cents {
  if (op.paymentStatus === 'pago') return op.amount;
  if (op.paymentStatus === 'parcial') return Math.max(0, Math.min(op.amount, op.paidAmount ?? 0));
  return 0;
}

/** Saldo restante em aberto de uma operação pendente/parcial/parcelada. */
export function remainingAmountOfOp(op: Expense): Cents {
  if (op.paymentStatus === 'pago' || op.paymentStatus === 'orcamento') return 0;
  if (op.paymentStatus === 'parcial') return Math.max(0, op.amount - (op.paidAmount ?? 0));
  return op.amount;
}

/**
 * Divide um total em centavos inteiros em N parcelas exatas.
 * Qualquer resto de centavo vai deterministicamente para a primeira parcela.
 * Ex.: splitCents(1000, 3) => [334, 333, 333] (soma exata = 1000).
 */
export function splitCents(totalCents: Cents, installments: number): Cents[] {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    throw new Error('O valor total deve estar em centavos inteiros não negativos.');
  }
  const n = Math.floor(installments);
  if (n < 1) throw new Error('O número de parcelas deve ser pelo menos 1.');
  const base = Math.floor(totalCents / n);
  const remainder = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => (i === 0 ? base + remainder : base));
}

/** Calcula o mês/ano (AAAA-MM) somando `offset` meses. */
export function addCycleMonth(ym: string, offset: number): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return todayISO().slice(0, 7);
  const total = (y * 12 + (m - 1)) + offset;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

/** Retorna a fatura (AAAA-MM) na qual uma compra cai segundo o dia de fechamento. */
export function computeCardCycleMonth(purchaseDate: string, closingDay: number): string {
  const [y, m, d] = purchaseDate.split('-').map(Number);
  if (!y || !m || !d) return todayISO().slice(0, 7);
  const base = `${y}-${String(m).padStart(2, '0')}`;
  return d > closingDay ? addCycleMonth(base, 1) : base;
}

/** Retorna data de fechamento e vencimento reais (AAAA-MM-DD) de uma fatura. */
export function invoiceDates(month: string, closingDay: number, dueDay: number): { closingDate: string; dueDate: string } {
  const [y, m] = month.split('-').map(Number);
  const safeDay = (yr: number, mo: number, day: number) => {
    const last = new Date(yr, mo, 0).getDate();
    return `${yr}-${String(mo).padStart(2, '0')}-${String(Math.min(Math.max(1, day), last)).padStart(2, '0')}`;
  };
  const closingDate = safeDay(y, m, closingDay);
  // Se o dia de vencimento for menor ou igual ao fechamento, vence no mês seguinte
  const dueYm = dueDay <= closingDay ? addCycleMonth(month, 1) : month;
  const [dy, dm] = dueYm.split('-').map(Number);
  const dueDate = safeDay(dy, dm, dueDay);
  return { closingDate, dueDate };
}

/** Saldo real atual de uma conta a partir do saldo inicial + operações liquidadas. */
export function computeAccountBalance(account: FinanceAccount, ops: Expense[]): Cents {
  const deltas: Cents[] = [account.openingBalance];
  for (const op of ops) {
    const kind = kindOfOp(op);
    if (op.paymentStatus === 'orcamento') continue;

    if (kind === 'income' && op.accountId === account.id) {
      deltas.push(settledAmountOfOp(op));
    } else if (kind === 'expense' && !op.isCardPurchase && op.accountId === account.id) {
      deltas.push(-settledAmountOfOp(op));
    } else if (kind === 'card-payment' && op.accountId === account.id) {
      deltas.push(-settledAmountOfOp(op));
    } else if (kind === 'transfer') {
      const settled = settledAmountOfOp(op);
      if (op.accountId === account.id) deltas.push(-settled);
      if (op.toAccountId === account.id) deltas.push(settled);
    } else if (kind === 'adjustment' && op.accountId === account.id) {
      deltas.push(op.amount);
    }
  }
  return sumCents(deltas);
}

/** Saldo consolidado de todas as contas ativas (ou especificadas). Transferências se anulam. */
export function computeConsolidatedBalance(accounts: FinanceAccount[], ops: Expense[]): Cents {
  return sumCents(accounts.filter((a) => !a.archived).map((a) => computeAccountBalance(a, ops)));
}

export type InvoiceStatus = 'aberta' | 'fechada' | 'parcial' | 'paga' | 'vazia';

export interface InvoiceSummary {
  cardId: ID;
  month: string;
  closingDate: string;
  dueDate: string;
  items: Expense[];
  payments: Expense[];
  totalCents: Cents;
  paidCents: Cents;
  remainingCents: Cents;
  status: InvoiceStatus;
}

export function computeInvoiceSummary(
  card: CreditCard,
  month: string,
  ops: Expense[],
  todayStr = todayISO(),
): InvoiceSummary {
  const { closingDate, dueDate } = invoiceDates(month, card.closingDay, card.dueDay);
  const items = ops.filter(
    (op) => kindOfOp(op) === 'expense' && op.isCardPurchase && op.cardId === card.id && op.invoiceMonth === month,
  );
  const payments = ops.filter(
    (op) => kindOfOp(op) === 'card-payment' && op.cardId === card.id && op.invoiceMonth === month && op.paymentStatus !== 'orcamento',
  );
  const totalCents = sumCents(items.map((i) => i.amount));
  const paidCents = sumCents(payments.map((p) => settledAmountOfOp(p)));
  const remainingCents = Math.max(0, totalCents - paidCents);

  let status: InvoiceStatus = 'vazia';
  if (totalCents === 0 && paidCents === 0) status = 'vazia';
  else if (remainingCents === 0 && totalCents > 0) status = 'paga';
  else if (paidCents > 0 && remainingCents > 0) status = 'parcial';
  else if (todayStr > closingDate) status = 'fechada';
  else status = 'aberta';

  return { cardId: card.id, month, closingDate, dueDate, items, payments, totalCents, paidCents, remainingCents, status };
}

/** Limite utilizado em aberto (todas as compras no cartão - pagamentos realizados). */
export function computeCardLimitUsage(card: CreditCard, ops: Expense[]): {
  usedCents: Cents;
  availableCents: Cents;
  usagePct: number;
} {
  const purchased = sumCents(
    ops
      .filter((op) => kindOfOp(op) === 'expense' && op.isCardPurchase && op.cardId === card.id)
      .map((op) => op.amount),
  );
  const paid = sumCents(
    ops
      .filter((op) => kindOfOp(op) === 'card-payment' && op.cardId === card.id && op.paymentStatus !== 'orcamento')
      .map((op) => settledAmountOfOp(op)),
  );
  const usedCents = Math.max(0, purchased - paid);
  const availableCents = Math.max(0, card.creditLimit - usedCents);
  const usagePct = card.creditLimit > 0 ? pct(usedCents, card.creditLimit) : 0;
  return { usedCents, availableCents, usagePct };
}

export interface CategorySpend {
  category: ExpenseCategory;
  totalCents: Cents;
  sharePct: number;
}

export interface FinancialSummary {
  count: number;
  incomePaidCents: Cents;
  incomePendingCents: Cents;
  paidCents: Cents;
  pendingCents: Cents;
  installmentCents: Cents;
  quotedCents: Cents;
  cardPurchasesCents: Cents;
  transfersCents: Cents;
  adjustmentsCents: Cents;
  /** Total comprometido de despesas (exclui transferências, ajustes e pagamentos de fatura). */
  committedCents: Cents;
  monthPaidCents: Cents;
  monthIncomeCents: Cents;
  budgetTotalCents: Cents | null;
  budgetMonthlyCents: Cents | null;
  budgetTotalPct: number | null;
  budgetMonthlyPct: number | null;
  byCategory: CategorySpend[];
}

/**
 * Resumo financeiro canônico (usado tanto pelo Dashboard quanto pelo módulo Financeiro).
 * Nunca duplica compras no cartão ao pagar a fatura e nunca soma transferências como gasto.
 */
export function computeFinancialSummary(
  ops: Expense[],
  settings: Pick<AppSettings, 'budgetTotal' | 'budgetMonthly'>,
  todayStr = todayISO(),
): FinancialSummary {
  const monthPrefix = todayStr.slice(0, 7);

  let incomePaidCents = 0;
  let incomePendingCents = 0;
  let paidCents = 0;
  let pendingCents = 0;
  let installmentCents = 0;
  let quotedCents = 0;
  let cardPurchasesCents = 0;
  let transfersCents = 0;
  let adjustmentsCents = 0;
  let monthPaidCents = 0;
  let monthIncomeCents = 0;

  const byCatMap = new Map<ExpenseCategory, Cents[]>();

  for (const op of ops) {
    const kind = kindOfOp(op);

    if (kind === 'transfer') {
      if (op.paymentStatus !== 'orcamento') transfersCents = sumCents([transfersCents, settledAmountOfOp(op)]);
      continue;
    }
    if (kind === 'adjustment') {
      adjustmentsCents = sumCents([adjustmentsCents, op.amount]);
      continue;
    }
    if (kind === 'card-payment') {
      // Pagamento de fatura liquida dívida no cartão, não é nova despesa.
      continue;
    }
    if (kind === 'income') {
      if (op.paymentStatus === 'orcamento') continue;
      const settled = settledAmountOfOp(op);
      const rem = remainingAmountOfOp(op);
      incomePaidCents = sumCents([incomePaidCents, settled]);
      incomePendingCents = sumCents([incomePendingCents, rem]);
      if ((op.paidDate || op.date).startsWith(monthPrefix)) {
        monthIncomeCents = sumCents([monthIncomeCents, settled]);
      }
      continue;
    }

    // kind === 'expense'
    if (op.paymentStatus === 'orcamento') {
      quotedCents = sumCents([quotedCents, op.amount]);
      continue;
    }

    if (op.isCardPurchase) {
      // Compra no cartão entra como despesa na data da compra (cada parcela vale sua fração exata).
      cardPurchasesCents = sumCents([cardPurchasesCents, op.amount]);
      pendingCents = sumCents([pendingCents, remainingAmountOfOp(op)]);
      paidCents = sumCents([paidCents, settledAmountOfOp(op)]);
      if (op.date.startsWith(monthPrefix)) {
        monthPaidCents = sumCents([monthPaidCents, op.amount]);
      }
    } else if (op.paymentStatus === 'pago') {
      paidCents = sumCents([paidCents, op.amount]);
      if ((op.paidDate || op.date).startsWith(monthPrefix)) {
        monthPaidCents = sumCents([monthPaidCents, op.amount]);
      }
    } else if (op.paymentStatus === 'parcial') {
      const settled = settledAmountOfOp(op);
      paidCents = sumCents([paidCents, settled]);
      pendingCents = sumCents([pendingCents, remainingAmountOfOp(op)]);
      if ((op.paidDate || op.date).startsWith(monthPrefix)) {
        monthPaidCents = sumCents([monthPaidCents, settled]);
      }
    } else if (op.paymentStatus === 'parcelado') {
      installmentCents = sumCents([installmentCents, op.amount]);
    } else {
      pendingCents = sumCents([pendingCents, op.amount]);
    }

    const list = byCatMap.get(op.category) ?? [];
    list.push(op.amount);
    byCatMap.set(op.category, list);
  }

  const committedCents = sumCents([paidCents, pendingCents, installmentCents]);

  const byCategory: CategorySpend[] = [...byCatMap.entries()]
    .map(([category, amounts]) => {
      const totalCents = sumCents(amounts);
      return { category, totalCents, sharePct: pct(totalCents, committedCents) };
    })
    .sort((a, b) => b.totalCents - a.totalCents)
    .slice(0, 8);

  const budgetTotalCents = settings.budgetTotal;
  const budgetMonthlyCents = settings.budgetMonthly;

  return {
    count: ops.filter((o) => kindOfOp(o) === 'expense').length,
    incomePaidCents,
    incomePendingCents,
    paidCents,
    pendingCents,
    installmentCents,
    quotedCents,
    cardPurchasesCents,
    transfersCents,
    adjustmentsCents,
    committedCents,
    monthPaidCents,
    monthIncomeCents,
    budgetTotalCents,
    budgetMonthlyCents,
    budgetTotalPct: budgetTotalCents && budgetTotalCents > 0 ? pct(committedCents, budgetTotalCents) : null,
    budgetMonthlyPct: budgetMonthlyCents && budgetMonthlyCents > 0 ? pct(monthPaidCents, budgetMonthlyCents) : null,
    byCategory,
  };
}

export interface BudgetStatus {
  limitCents: Cents;
  spentCents: Cents;
  remainingCents: Cents;
  exceededCents: Cents;
  usagePct: number;
  isExceeded: boolean;
}

export function computeBudgetStatus(limitCents: Cents, spentCents: Cents): BudgetStatus {
  const safeLimit = Math.max(0, limitCents);
  const safeSpent = Math.max(0, spentCents);
  const isExceeded = safeSpent > safeLimit;
  return {
    limitCents: safeLimit,
    spentCents: safeSpent,
    remainingCents: isExceeded ? 0 : safeLimit - safeSpent,
    exceededCents: isExceeded ? safeSpent - safeLimit : 0,
    usagePct: safeLimit > 0 ? pct(safeSpent, safeLimit) : safeSpent > 0 ? 100 : 0,
    isExceeded,
  };
}

/**
 * Calcula o gasto REAL do mês (`AAAA-MM`) por categoria padrão e personalizada.
 * Exclui transferências, ajustes, receitas, orçamentos e pagamentos de fatura.
 * Compras no cartão entram uma única vez na data da compra.
 */
export function computeMonthlyCategorySpend(
  ops: Expense[],
  monthPrefix = todayISO().slice(0, 7),
): { byStandard: Partial<Record<ExpenseCategory, Cents>>; byCustom: Record<ID, Cents> } {
  const stdLists = new Map<ExpenseCategory, Cents[]>();
  const customLists = new Map<ID, Cents[]>();

  for (const op of ops) {
    const kind = kindOfOp(op);
    if (kind !== 'expense') continue;
    if (op.paymentStatus === 'orcamento') continue;

    let amountInMonth = 0;
    if (op.isCardPurchase) {
      if (!op.date.startsWith(monthPrefix)) continue;
      amountInMonth = op.amount;
    } else if (op.paymentStatus === 'pago') {
      if (!(op.paidDate || op.date).startsWith(monthPrefix)) continue;
      amountInMonth = op.amount;
    } else if (op.paymentStatus === 'parcial') {
      if (!(op.paidDate || op.date).startsWith(monthPrefix)) continue;
      amountInMonth = settledAmountOfOp(op);
    } else {
      continue;
    }

    if (amountInMonth <= 0) continue;

    const sList = stdLists.get(op.category) ?? [];
    sList.push(amountInMonth);
    stdLists.set(op.category, sList);

    if (op.categoryId) {
      const cList = customLists.get(op.categoryId) ?? [];
      cList.push(amountInMonth);
      customLists.set(op.categoryId, cList);
    }
  }

  const byStandard: Partial<Record<ExpenseCategory, Cents>> = {};
  for (const [k, list] of stdLists.entries()) byStandard[k] = sumCents(list);

  const byCustom: Record<ID, Cents> = {};
  for (const [k, list] of customLists.entries()) byCustom[k] = sumCents(list);

  return { byStandard, byCustom };
}

/** Avança a data da próxima recorrência conforme a frequência. */
export function nextRecurringDate(current: string, frequency: 'mensal' | 'semanal' | 'anual'): string {
  if (frequency === 'mensal') return addMonths(current, 1);
  if (frequency === 'anual') return addMonths(current, 12);
  const [y, m, d] = current.split('-').map(Number);
  const next = new Date(y, (m || 1) - 1, (d || 1) + 7);
  return todayISO(next);
}

export interface OpFilter {
  query?: string;
  kind?: OperationKind | '';
  status?: PaymentStatus | '';
  accountId?: ID | '';
  category?: ExpenseCategory | '';
  fromDate?: string;
  toDate?: string;
}

export function filterOperations(ops: Expense[], filter: OpFilter): Expense[] {
  return ops
    .filter((op) => {
      if (filter.kind && kindOfOp(op) !== filter.kind) return false;
      if (filter.status && op.paymentStatus !== filter.status) return false;
      if (filter.accountId && op.accountId !== filter.accountId && op.toAccountId !== filter.accountId) return false;
      if (filter.category && op.category !== filter.category) return false;
      if (filter.fromDate && op.date < filter.fromDate) return false;
      if (filter.toDate && op.date > filter.toDate) return false;
      if (filter.query && !matches(filter.query, op.description, op.store, op.notes)) return false;
      return true;
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : -1));
}

export interface SimpleExpensesSummary {
  /** Total efetivamente pago (em centavos inteiros BRL). Em gastos parciais, conta somente o valor pago. */
  paidCents: Cents;
  /** Total ainda em aberto (pendentes, saldo restante de parciais e parcelados). */
  pendingCents: Cents;
  /** Quantidade de gastos reais na lista. */
  count: number;
  /** Quantidade de gastos com valor em aberto (pendente, parcial ou parcelado). */
  pendingCount: number;
}

/**
 * Filtra os gastos reais do veículo (exclui receitas, transferências, ajustes,
 * pagamentos de fatura e rascunhos de orçamento) ordenados do mais recente ao mais antigo.
 */
export function listSimpleExpenses(ops: Expense[]): Expense[] {
  return ops
    .filter((op) => kindOfOp(op) === 'expense' && op.paymentStatus !== 'orcamento')
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : -1));
}

/** Calcula em centavos inteiros o total pago e o saldo pendente dos gastos reais do veículo. */
export function computeSimpleExpensesSummary(ops: Expense[]): SimpleExpensesSummary {
  const expenses = listSimpleExpenses(ops);
  const paidParts: Cents[] = [];
  const pendingParts: Cents[] = [];
  let pendingCount = 0;

  for (const op of expenses) {
    const settled = settledAmountOfOp(op);
    const remaining = remainingAmountOfOp(op);
    if (settled > 0) paidParts.push(settled);
    if (remaining > 0) {
      pendingParts.push(remaining);
      pendingCount += 1;
    }
  }

  return {
    paidCents: sumCents(paidParts),
    pendingCents: sumCents(pendingParts),
    count: expenses.length,
    pendingCount,
  };
}
