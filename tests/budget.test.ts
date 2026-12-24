import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne } from '../src/db/idb';
import {
  createVehicle,
  getSettings,
  newCreditCard,
  newExpense,
  newFinanceAccount,
  newFinanceCategory,
  payCardInvoice,
  saveCardPurchase,
  saveCreditCard,
  saveExpense,
  saveFinanceAccount,
  saveFinanceCategory,
  saveSettings,
  saveTransfer,
} from '../src/db/repo';
import {
  computeBudgetStatus,
  computeFinancialSummary,
  computeMonthlyCategorySpend,
} from '../src/lib/finance';
import { createZipBlob } from '../src/lib/zip';
import {
  BACKUP_APP_ID,
  exportBackup,
  inspectBackupZip,
  restoreFromPreview,
} from '../src/services/backup';
import type { Expense, FinanceCategory } from '../src/types';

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

describe('Orçamentos: persistência, cálculos e backup', () => {
  it('calcula saldo restante e excesso corretamente em centavos inteiros', () => {
    const under = computeBudgetStatus(100000, 65000);
    expect(under.isExceeded).toBe(false);
    expect(under.remainingCents).toBe(35000);
    expect(under.exceededCents).toBe(0);
    expect(under.usagePct).toBe(65);

    const exact = computeBudgetStatus(100000, 100000);
    expect(exact.isExceeded).toBe(false);
    expect(exact.remainingCents).toBe(0);
    expect(exact.exceededCents).toBe(0);
    expect(exact.usagePct).toBe(100);

    const over = computeBudgetStatus(100000, 125050);
    expect(over.isExceeded).toBe(true);
    expect(over.remainingCents).toBe(0);
    expect(over.exceededCents).toBe(25050);
    expect(over.usagePct).toBe(125);
  });

  it('persiste orçamentos mensal e por categoria após fechar e reabrir o IndexedDB', async () => {
    const v = await createVehicle();
    await saveSettings({
      budgetTotal: 500000,
      budgetMonthly: 80000,
      categoryBudgets: { pecas: 30000, manutencao: 25000 },
    });
    const customCat = await saveFinanceCategory(
      newFinanceCategory(v.id, { name: 'Detalhamento', kind: 'despesa', budgetMonthly: 15000 }),
    );

    // Simula reload do aplicativo
    await closeDB();

    const reloadedSettings = await getSettings();
    expect(reloadedSettings.budgetTotal).toBe(500000);
    expect(reloadedSettings.budgetMonthly).toBe(80000);
    expect(reloadedSettings.categoryBudgets).toEqual({ pecas: 30000, manutencao: 25000 });

    const reloadedCat = await getOne<FinanceCategory>('financeCategories', customCat.id);
    expect(reloadedCat?.budgetMonthly).toBe(15000);

    // Edição de orçamento
    await saveSettings({ budgetMonthly: 95000, categoryBudgets: { pecas: 40000, manutencao: 25000 } });
    await saveFinanceCategory({ ...customCat, budgetMonthly: 20000 });

    await closeDB();
    expect((await getSettings()).budgetMonthly).toBe(95000);
    expect((await getSettings()).categoryBudgets.pecas).toBe(40000);
    expect((await getOne<FinanceCategory>('financeCategories', customCat.id))?.budgetMonthly).toBe(20000);
  });

  it('exclui transferências, ajustes e pagamento de fatura e conta compra no cartão uma única vez', async () => {
    const v = await createVehicle();
    const bank = await saveFinanceAccount(newFinanceAccount(v.id, { name: 'Banco', openingBalance: 300000 }));
    const reserve = await saveFinanceAccount(newFinanceAccount(v.id, { name: 'Reserva', openingBalance: 50000 }));
    const card = await saveCreditCard(
      newCreditCard(v.id, { name: 'Cartão', creditLimit: 200000, closingDay: 10, dueDay: 20, accountId: bank.id }),
    );
    const customCat = await saveFinanceCategory(
      newFinanceCategory(v.id, { name: 'Peças importadas', kind: 'despesa', budgetMonthly: 50000 }),
    );

    await saveSettings({
      budgetMonthly: 100000,
      categoryBudgets: { pecas: 60000, manutencao: 30000 },
    });

    // Operações que NÃO devem contar no gasto do mês
    await saveExpense(newExpense(v.id, { kind: 'income', accountId: bank.id, amount: 200000, date: '2026-12-01', description: 'Aporte' }));
    await saveTransfer({ vehicleId: v.id, fromAccountId: bank.id, toAccountId: reserve.id, amount: 50000, date: '2026-12-02', description: 'Reserva' });
    await saveExpense(newExpense(v.id, { kind: 'adjustment', accountId: bank.id, amount: -2000, date: '2026-12-03', description: 'Ajuste' }));
    await saveExpense(newExpense(v.id, { kind: 'expense', category: 'manutencao', amount: 80000, date: '2026-12-04', paymentStatus: 'orcamento', description: 'Cotação' }));

    // Compra no cartão parcelada em 2x (total R$ 700,00 = 70000 centavos)
    await saveCardPurchase({
      vehicleId: v.id,
      cardId: card.id,
      description: 'Amortecedores',
      category: 'pecas',
      categoryId: customCat.id,
      purchaseDate: '2026-12-05',
      totalAmount: 70000,
      installments: 2,
    });

    // Pagamento da fatura de dezembro (NÃO deve duplicar gasto!)
    await payCardInvoice({
      vehicleId: v.id,
      cardId: card.id,
      invoiceMonth: '2026-12',
      accountId: bank.id,
      amount: 35000,
      date: '2026-12-20',
    });

    // Despesa paga em dinheiro (R$ 150,00) + parcial (R$ 200,00, pago R$ 80,00)
    await saveExpense(newExpense(v.id, { category: 'manutencao', amount: 15000, date: '2026-12-10', paymentStatus: 'pago', description: 'Alinhamento' }));
    await saveExpense(newExpense(v.id, { category: 'manutencao', amount: 20000, paidAmount: 8000, date: '2026-12-12', paymentStatus: 'parcial', description: 'Revisão' }));

    const ops = await getAll<Expense>('expenses');
    const settings = await getSettings();
    const summary = computeFinancialSummary(ops, settings, '2026-12-20');
    const monthly = computeMonthlyCategorySpend(ops, '2026-12');

    // Total do mês: 70000 (cartão 1x) + 15000 (pago) + 8000 (parcial pago) = 93000
    expect(summary.monthPaidCents).toBe(93000);
    expect(computeBudgetStatus(settings.budgetMonthly!, summary.monthPaidCents).remainingCents).toBe(7000);

    // Categoria 'pecas' (limite 60000, gasto 70000 -> excedido em 10000)
    expect(monthly.byStandard.pecas).toBe(70000);
    const pecasBudget = computeBudgetStatus(settings.categoryBudgets.pecas!, monthly.byStandard.pecas!);
    expect(pecasBudget.isExceeded).toBe(true);
    expect(pecasBudget.exceededCents).toBe(10000);

    // Categoria personalizada (limite 50000, gasto 70000 -> excedido em 20000)
    expect(monthly.byCustom[customCat.id]).toBe(70000);
    expect(computeBudgetStatus(customCat.budgetMonthly!, monthly.byCustom[customCat.id]).exceededCents).toBe(20000);

    // Categoria 'manutencao' (limite 30000, gasto 15000 + 8000 = 23000 -> restam 7000)
    expect(monthly.byStandard.manutencao).toBe(23000);
    expect(computeBudgetStatus(settings.categoryBudgets.manutencao!, monthly.byStandard.manutencao!).remainingCents).toBe(7000);
  });

  it('inclui orçamentos no backup/restauração e rejeita centavos inválidos em financeCategories', async () => {
    const v = await createVehicle();
    await saveSettings({
      budgetTotal: 450000,
      budgetMonthly: 90000,
      categoryBudgets: { pecas: 40000, limpeza: 10000 },
    });
    const customCat = await saveFinanceCategory(
      newFinanceCategory(v.id, { name: 'Lavagem técnica', kind: 'despesa', budgetMonthly: 18000 }),
    );

    const exported = await exportBackup();
    await closeDB();
    await deleteDatabase();

    const preview = await inspectBackupZip(exported.blob, exported.filename);
    expect(preview.canRestore).toBe(true);
    await restoreFromPreview(preview);

    const restoredSettings = await getSettings();
    expect(restoredSettings.budgetTotal).toBe(450000);
    expect(restoredSettings.budgetMonthly).toBe(90000);
    expect(restoredSettings.categoryBudgets).toEqual({ pecas: 40000, limpeza: 10000 });
    expect((await getOne<FinanceCategory>('financeCategories', customCat.id))?.budgetMonthly).toBe(18000);

    // Rejeita float inválido em financeCategories.budgetMonthly
    const badZip = await createZipBlob([
      {
        name: 'manifest.json',
        data: new TextEncoder().encode(
          JSON.stringify({
            app: BACKUP_APP_ID,
            formatVersion: 1,
            appVersion: '1.0.0',
            schemaVersion: 3,
            moneyUnit: 'cents',
            createdAt: new Date().toISOString(),
            stores: ['financeCategories'],
            recordCounts: { financeCategories: 1 },
            mediaCount: 0,
            mediaTotalBytes: 0,
            thumbCount: 0,
            missingMediaIds: [],
            orphanBlobIds: [],
            strippedSecrets: [],
            warnings: [],
          }),
        ),
      },
      {
        name: 'data/financeCategories.json',
        data: new TextEncoder().encode(
          JSON.stringify([{ id: 'fc-bad', vehicleId: 'v1', name: 'Teste', kind: 'despesa', budgetMonthly: 123.45 }]),
        ),
      },
    ]);
    const badPreview = await inspectBackupZip(badZip, 'bad-cat.zip');
    expect(badPreview.canRestore).toBe(false);
    expect(badPreview.errors.some((e) => /centavos inteiros/i.test(e))).toBe(true);
  });
});
