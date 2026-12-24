import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne } from '../src/db/idb';
import {
  createExpenseFromPurchase,
  createVehicle,
  deleteCreditCard,
  deleteExpense,
  deleteFinanceAccount,
  deleteFinanceCategory,
  generateFromRecurring,
  newCreditCard,
  newExpense,
  newFinanceAccount,
  newFinanceCategory,
  newPurchase,
  newRecurringOperation,
  payCardInvoice,
  saveCardPurchase,
  saveCreditCard,
  saveExpense,
  saveFinanceAccount,
  saveFinanceCategory,
  savePurchase,
  saveRecurringOperation,
  saveTransfer,
  seedDefaultFinanceCategories,
} from '../src/db/repo';
import {
  computeAccountBalance,
  computeCardCycleMonth,
  computeCardLimitUsage,
  computeConsolidatedBalance,
  computeFinancialSummary,
  computeInvoiceSummary,
  computeSimpleExpensesSummary,
  listSimpleExpenses,
  remainingAmountOfOp,
  splitCents,
} from '../src/lib/finance';
import { formatBRL, parseBRL } from '../src/lib/utils';
import type { Expense, FinanceAccount, FinanceCategory, Purchase, RecurringOperation } from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await closeDB();
  await deleteDatabase();
});

describe('Motor financeiro em centavos inteiros', () => {
  it('splitCents divide parcelas exatamente colocando o resto na 1ª parcela', () => {
    expect(splitCents(1000, 3)).toEqual([334, 333, 333]);
    expect(splitCents(1000, 3).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(splitCents(9999, 1)).toEqual([9999]);
    expect(splitCents(100, 4)).toEqual([25, 25, 25, 25]);
    expect(() => splitCents(10.5, 2)).toThrow();
    expect(() => splitCents(1000, 0)).toThrow();
  });

  it('computeCardCycleMonth respeita o dia de fechamento e virada de ano', () => {
    expect(computeCardCycleMonth('2026-12-10', 10)).toBe('2026-12');
    expect(computeCardCycleMonth('2026-12-11', 10)).toBe('2027-01');
    expect(computeCardCycleMonth('2026-05-05', 15)).toBe('2026-05');
  });
});

describe('Contas, transferências, ajustes e proteção contra exclusão', () => {
  it('calcula saldos individuais e consolidado sem duplicar transferências', async () => {
    const v = await createVehicle();
    const bank = await saveFinanceAccount(newFinanceAccount(v.id, { name: 'Banco', openingBalance: 100000 }));
    const cash = await saveFinanceAccount(newFinanceAccount(v.id, { name: 'Carteira', openingBalance: 20000 }));

    await saveExpense(newExpense(v.id, { kind: 'income', accountId: bank.id, amount: 50000, description: 'Aporte', paymentStatus: 'pago', date: '2026-12-01' }));
    await saveExpense(newExpense(v.id, { kind: 'expense', accountId: bank.id, amount: 30000, paidAmount: 10000, description: 'Funilaria parcial', paymentStatus: 'parcial', date: '2026-12-05' }));
    await saveTransfer({ vehicleId: v.id, fromAccountId: bank.id, toAccountId: cash.id, amount: 15000, date: '2026-12-10', description: 'Saque' });
    await saveExpense(newExpense(v.id, { kind: 'adjustment', accountId: cash.id, amount: -500, description: 'Diferença', paymentStatus: 'pago', date: '2026-12-11' }));
    // Pendente vencida NÃO deve entrar como paga
    const overdue = await saveExpense(newExpense(v.id, { kind: 'expense', accountId: bank.id, amount: 12000, description: 'IPVA', paymentStatus: 'pendente', date: '2026-01-10', dueDate: '2026-01-15' }));

    const ops = await getAll<Expense>('expenses');
    expect(remainingAmountOfOp(ops.find((o) => o.description === 'Funilaria parcial')!)).toBe(20000);
    expect(overdue.paymentStatus).toBe('pendente');

    // Banco: 100000 + 50000 - 10000 - 15000 = 125000
    expect(computeAccountBalance(bank, ops)).toBe(125000);
    // Carteira: 20000 + 15000 - 500 = 34500
    expect(computeAccountBalance(cash, ops)).toBe(34500);
    // Consolidado: 159500 (transferência de 15000 se anula)
    expect(computeConsolidatedBalance([bank, cash], ops)).toBe(159500);

    const summary = computeFinancialSummary(ops, { budgetTotal: 200000, budgetMonthly: null }, '2026-12-20');
    expect(summary.incomePaidCents).toBe(50000);
    expect(summary.paidCents).toBe(10000); // apenas valor liquidado
    expect(summary.pendingCents).toBe(32000); // 20000 parcial + 12000 pendente
    expect(summary.transfersCents).toBe(15000);

    // Impede excluir conta com histórico
    await expect(deleteFinanceAccount(bank.id)).rejects.toThrow(/arquivar/i);
  });
});

describe('Cartões de crédito, parcelamento e pagamento de fatura sem duplicação', () => {
  it('contabiliza compra uma única vez na data da compra e liquida fatura sem duplicar despesa', async () => {
    const v = await createVehicle();
    const bank = await saveFinanceAccount(newFinanceAccount(v.id, { name: 'Banco', openingBalance: 200000 }));
    const card = await saveCreditCard(
      newCreditCard(v.id, {
        name: 'Cartão Principal',
        lastFour: '4321',
        creditLimit: 300000,
        closingDay: 10,
        dueDay: 20,
        accountId: bank.id,
      }),
    );

    const rows = await saveCardPurchase({
      vehicleId: v.id,
      cardId: card.id,
      description: 'Jogo de pneus',
      category: 'pecas',
      purchaseDate: '2026-12-05',
      totalAmount: 100000, // R$ 1.000,00 em 3x -> 33334, 33333, 33333
      installments: 3,
    });
    expect(rows.length).toBe(3);
    expect(rows.map((r) => r.amount)).toEqual([33334, 33333, 33333]);
    expect(rows.map((r) => r.invoiceMonth)).toEqual(['2026-12', '2027-01', '2027-02']);

    let ops = await getAll<Expense>('expenses');
    let summary = computeFinancialSummary(ops, { budgetTotal: null, budgetMonthly: null }, '2026-12-20');
    expect(summary.cardPurchasesCents).toBe(100000);
    expect(summary.committedCents).toBe(100000);
    expect(computeCardLimitUsage(card, ops).usedCents).toBe(100000);

    const invDec = computeInvoiceSummary(card, '2026-12', ops, '2026-12-08');
    expect(invDec.totalCents).toBe(33334);
    expect(invDec.status).toBe('aberta');

    // Paga a fatura de dezembro
    await payCardInvoice({
      vehicleId: v.id,
      cardId: card.id,
      invoiceMonth: '2026-12',
      accountId: bank.id,
      amount: 33334,
      date: '2026-12-20',
    });

    ops = await getAll<Expense>('expenses');
    summary = computeFinancialSummary(ops, { budgetTotal: null, budgetMonthly: null }, '2026-12-20');
    // Despesa NÃO foi duplicada pelo pagamento da fatura!
    expect(summary.committedCents).toBe(100000);
    expect(computeAccountBalance(bank, ops)).toBe(200000 - 33334);
    expect(computeInvoiceSummary(card, '2026-12', ops, '2026-12-20').status).toBe('paga');
    expect(computeCardLimitUsage(card, ops).usedCents).toBe(66666);

    await expect(deleteCreditCard(card.id)).rejects.toThrow(/arquivar/i);
  });
});

describe('Categorias personalizáveis e recorrências explícitas', () => {
  it('não cria categoria genérica "Outros", impede exclusão em uso e gera recorrência explicitamente', async () => {
    const v = await createVehicle();
    const added = await seedDefaultFinanceCategories(v.id);
    expect(added).toBeGreaterThan(5);
    const cats = await getAll<FinanceCategory>('financeCategories');
    expect(cats.some((c) => c.name.toLowerCase() === 'outros')).toBe(false);

    const custom = await saveFinanceCategory(newFinanceCategory(v.id, { name: 'Rastreador', kind: 'despesa' }));
    await saveExpense(newExpense(v.id, { description: 'Mensalidade', amount: 5990, categoryId: custom.id }));
    await expect(deleteFinanceCategory(custom.id)).rejects.toThrow(/arquivar/i);

    const rec = await saveRecurringOperation(
      newRecurringOperation(v.id, { description: 'Estacionamento', amount: 25000, frequency: 'mensal', nextDate: '2026-12-10' }),
    );
    const generated = await generateFromRecurring(rec.id);
    expect(generated.paymentStatus).toBe('pendente');
    expect(generated.amount).toBe(25000);
    const updatedRec = await getOne<RecurringOperation>('financeRecurring', rec.id);
    expect(updatedRec?.nextDate).toBe('2027-01-10');
    expect(updatedRec?.lastGeneratedDate).toBe('2026-12-10');
  });
});

describe('Financeiro simplificado (centavos, pendências, vínculos e veículos)', () => {
  it('soma R$ 0,10 + R$ 0,20 = R$ 0,30 e interpreta 1.250,50 em centavos inteiros', async () => {
    const v = await createVehicle();
    const c1 = parseBRL('0,10');
    const c2 = parseBRL('0,20');
    const c3 = parseBRL('1.250,50');
    expect(c1).toBe(10);
    expect(c2).toBe(20);
    expect(c3).toBe(125050);

    const e1 = await saveExpense(newExpense(v.id, { kind: 'expense', paymentStatus: 'pago', date: '2026-12-20', paidDate: '2026-12-20', description: 'Arruela', amount: c1! }));
    const e2 = await saveExpense(newExpense(v.id, { kind: 'expense', paymentStatus: 'pago', date: '2026-12-21', paidDate: '2026-12-21', description: 'Parafuso', amount: c2! }));
    expect(e1.paidDate).toBe('2026-12-20');
    expect(e2.paidDate).toBe('2026-12-21');

    const ops = await getAll<Expense>('expenses');
    const list = listSimpleExpenses(ops);
    expect(list.map((x) => x.description)).toEqual(['Parafuso', 'Arruela']); // mais recente primeiro

    const summary = computeSimpleExpensesSummary(ops);
    expect(summary.paidCents).toBe(30);
    expect(formatBRL(summary.paidCents)).toBe('R$\u00a00,30');
  });

  it('separa gastos pendentes/parciais do total pago, marca como pago e ignora transferências/receitas', async () => {
    const v1 = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    const v2 = await createVehicle({ make: 'Fiat', model: 'Uno', year: 2010 });
    const bank = await saveFinanceAccount(newFinanceAccount(v1.id, { name: 'Banco', openingBalance: 100000 }));
    const cash = await saveFinanceAccount(newFinanceAccount(v1.id, { name: 'Carteira', openingBalance: 10000 }));

    await saveExpense(newExpense(v1.id, { kind: 'expense', paymentStatus: 'pago', date: '2026-12-10', paidDate: '2026-12-10', description: 'Óleo', amount: 15000 }));
    const partial = await saveExpense(newExpense(v1.id, { kind: 'expense', paymentStatus: 'parcial', date: '2026-12-12', description: 'Funilaria', amount: 50000, paidAmount: 20000, notes: 'Nota antiga' }));
    const pending = await saveExpense(newExpense(v1.id, { kind: 'expense', paymentStatus: 'pendente', date: '2026-12-14', description: 'Alinhamento', amount: 12000 }));
    // Não devem entrar na lista nem no total gasto
    await saveExpense(newExpense(v1.id, { kind: 'income', paymentStatus: 'pago', date: '2026-12-01', description: 'Aporte', amount: 90000 }));
    await saveTransfer({ vehicleId: v1.id, fromAccountId: bank.id, toAccountId: cash.id, amount: 10000, date: '2026-12-02', description: 'Transferência' });
    // Gasto de outro veículo
    await saveExpense(newExpense(v2.id, { kind: 'expense', paymentStatus: 'pago', date: '2026-12-15', paidDate: '2026-12-15', description: 'Filtro Uno', amount: 8000 }));

    const allOps = await getAll<Expense>('expenses');
    const opsV1 = allOps.filter((o) => o.vehicleId === v1.id);
    const opsV2 = allOps.filter((o) => o.vehicleId === v2.id);

    const sumV1 = computeSimpleExpensesSummary(opsV1);
    expect(sumV1.paidCents).toBe(35000); // 150,00 pago + 200,00 parcial pago
    expect(sumV1.pendingCents).toBe(42000); // 300,00 resta parcial + 120,00 pendente
    expect(sumV1.count).toBe(3);
    expect(sumV1.pendingCount).toBe(2);

    // Separação por veículo
    expect(computeSimpleExpensesSummary(opsV2).paidCents).toBe(8000);

    // Bater exatamente com computeFinancialSummary.paidCents
    const canonical = computeFinancialSummary(opsV1, { budgetTotal: null, budgetMonthly: null }, '2026-12-24');
    expect(sumV1.paidCents).toBe(canonical.paidCents);
    expect(sumV1.pendingCents).toBe(canonical.pendingCents + canonical.installmentCents);

    // Editar preserva campos existentes (notes, paymentStatus, paidAmount)
    await saveExpense({ ...partial, description: 'Funilaria lateral', amount: 55000 });
    const edited = await getOne<Expense>('expenses', partial.id);
    expect(edited?.notes).toBe('Nota antiga');
    expect(edited?.paidAmount).toBe(20000);

    // Marcar pendente como pago
    await saveExpense({ ...pending, paymentStatus: 'pago', paidAmount: null, paidDate: '2026-12-24' });
    const afterPaid = computeSimpleExpensesSummary((await getAll<Expense>('expenses')).filter((o) => o.vehicleId === v1.id));
    expect(afterPaid.paidCents).toBe(47000);
    expect(afterPaid.pendingCents).toBe(35000); // 55000 - 20000
  });

  it('deleteExpense limpa purchase.expenseId atomicamente sem deixar referência quebrada', async () => {
    const v = await createVehicle();
    const prod = await savePurchase(newPurchase(v.id, { name: 'Central Multimídia', price: 75000, status: 'comprado' }));
    const exp = await createExpenseFromPurchase({
      productId: prod.id,
      amount: 75000,
      date: '2026-12-20',
      accountId: '',
      category: 'acessorios',
    });

    const linkedProd = await getOne<Purchase>('purchases', prod.id);
    expect(linkedProd?.expenseId).toBe(exp.id);

    await deleteExpense(exp.id);
    expect(await getOne<Expense>('expenses', exp.id)).toBeUndefined();
    const cleanedProd = await getOne<Purchase>('purchases', prod.id);
    expect(cleanedProd).toBeDefined();
    expect(cleanedProd?.expenseId).toBe('');
  });
});
