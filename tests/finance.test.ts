import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne } from '../src/db/idb';
import {
  createVehicle,
  deleteCreditCard,
  deleteFinanceAccount,
  deleteFinanceCategory,
  generateFromRecurring,
  newCreditCard,
  newExpense,
  newFinanceAccount,
  newFinanceCategory,
  newRecurringOperation,
  payCardInvoice,
  saveCardPurchase,
  saveCreditCard,
  saveExpense,
  saveFinanceAccount,
  saveFinanceCategory,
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
  remainingAmountOfOp,
  splitCents,
} from '../src/lib/finance';
import type { Expense, FinanceAccount, FinanceCategory, RecurringOperation } from '../src/types';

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
