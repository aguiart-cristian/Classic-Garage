import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, DB_VERSION, closeDB, getByVehicle, getOne, openDB } from '../src/db/idb';
import {
  advanceInstallmentPayment,
  createExpenseFromPurchase,
  createVehicle,
  deleteExpense,
  deleteInstallmentPurchase,
  deleteMaintenance,
  deleteProjectItem,
  newExpense,
  newInstallmentPurchase,
  newMaintenance,
  newProjectItem,
  newPurchase,
  saveExpense,
  saveInstallmentPurchase,
  saveMaintenance,
  saveProjectItem,
  savePurchase,
} from '../src/db/repo';
import {
  computeInstallmentSchedule,
  computeVehicleFinanceSummary,
  filterExpenses,
  filterInstallments,
  findLinkedFinancialRecords,
  splitCents,
} from '../src/lib/finance';
import { buildReportDocument, createDefaultReportConfig } from '../src/lib/reports';
import { createZipBlob } from '../src/lib/zip';
import { formatBRL, parseBRL, sumCents } from '../src/lib/utils';
import {
  BACKUP_APP_ID,
  BACKUP_FORMAT_VERSION,
  exportBackup,
  inspectBackupZip,
  restoreFromPreview,
} from '../src/services/backup';
import type { Expense, InstallmentPurchase } from '../src/types';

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

describe('Financeiro do veículo — arquitetura v7 e regras de cálculo', () => {
  it('1. cadastra, edita, exclui despesas e rejeita valores inválidos', async () => {
    const v = await createVehicle();

    const created = await saveExpense(
      newExpense(v.id, {
        description: 'Troca de óleo e filtro',
        amount: parseBRL('185,50')!,
        date: '2026-12-10',
        category: 'manutencao-mecanica',
        paymentMethod: 'pix',
        paymentStatus: 'pago',
        notes: 'Óleo 5W30 sintético',
      }),
    );

    expect(created.amount).toBe(18550);
    expect(created.paidDate).toBe('2026-12-10');

    const edited = await saveExpense({ ...created, description: 'Troca de óleo + filtros', amount: 22000 });
    expect((await getOne<Expense>('expenses', created.id))?.description).toBe('Troca de óleo + filtros');
    expect((await getOne<Expense>('expenses', created.id))?.amount).toBe(22000);

    await expect(saveExpense({ ...edited, description: '   ' })).rejects.toThrow(/descrição/i);
    await expect(saveExpense({ ...edited, amount: 0 })).rejects.toThrow(/maior que zero/i);
    await expect(saveExpense({ ...edited, amount: 12.34 })).rejects.toThrow(/centavos/i);
    await expect(saveExpense({ ...edited, amount: -500 })).rejects.toThrow(/negativo/i);

    await deleteExpense(edited.id);
    expect(await getOne<Expense>('expenses', edited.id)).toBeUndefined();
  });

  it('2. calcula totais exatos em centavos inteiros (0,10 + 0,20 = 0,30) e KPIs da Visão Geral', () => {
    const a = newExpense('v1', {
      description: 'Arruela',
      amount: parseBRL('0,10')!,
      date: '2026-12-05',
      category: 'manutencao-mecanica',
      paymentStatus: 'pago',
    });
    const b = newExpense('v1', {
      description: 'Porca',
      amount: parseBRL('0,20')!,
      date: '2026-12-06',
      category: 'manutencao-mecanica',
      paymentStatus: 'pago',
    });
    const c = newExpense('v1', {
      description: 'Alinhamento',
      amount: 12000,
      date: '2026-11-15',
      category: 'pneus-rodas',
      paymentStatus: 'pendente',
    });
    const d = newExpense('v1', {
      description: 'Polimento',
      amount: 35000,
      date: '2026-12-10',
      category: 'funilaria-pintura',
      paymentStatus: 'pago',
    });

    expect(a.amount + b.amount).toBe(30);
    expect(formatBRL(a.amount + b.amount)).toBe('R$\u00a00,30');

    const summary = computeVehicleFinanceSummary([a, b, c, d], [], [], '2026-12-24');
    expect(summary.paidTotalCents).toBe(35030);
    expect(summary.pendingTotalCents).toBe(12000);
    expect(summary.totalSpentCents).toBe(47030);
    expect(summary.currentMonthCents).toBe(35030);
    expect(summary.projectInvestedCents).toBe(35000);
    expect(summary.maintenanceSpentCents).toBe(12030);
    expect(summary.restorationSpentCents).toBe(35000);
  });

  it('3. agrupa corretamente por categoria e por mês com evolução acumulada', () => {
    const expenses = [
      newExpense('v1', { description: 'Gasolina', amount: 20000, date: '2026-10-10', category: 'combustivel', paymentStatus: 'pago' }),
      newExpense('v1', { description: 'IPVA', amount: 50000, date: '2026-11-05', category: 'documentacao-impostos', paymentStatus: 'pago' }),
      newExpense('v1', { description: 'Lavagem', amount: 8000, date: '2026-11-20', category: 'lavagem-estetica', paymentStatus: 'pago' }),
      newExpense('v1', { description: 'Elétrica', amount: 15000, date: '2026-12-01', category: 'eletrica-eletronica', paymentStatus: 'pendente' }),
    ];

    const summary = computeVehicleFinanceSummary(expenses, [], [], '2026-12-24');
    expect(summary.byCategory.map((c) => c.category)).toEqual([
      'documentacao-impostos',
      'combustivel',
      'eletrica-eletronica',
      'lavagem-estetica',
    ]);
    expect(sumCents(summary.byCategory.map((c) => c.totalCents))).toBe(summary.totalSpentCents);

    expect(summary.byMonth).toEqual([
      { month: '2026-10', paidCents: 20000, pendingCents: 0, totalCents: 20000, cumulativeCents: 20000 },
      { month: '2026-11', paidCents: 58000, pendingCents: 0, totalCents: 58000, cumulativeCents: 78000 },
      { month: '2026-12', paidCents: 0, pendingCents: 15000, totalCents: 15000, cumulativeCents: 93000 },
    ]);
  });

  it('4. gerencia compras parceladas simplificadas (exemplo R$ 600 em 6x, 2 pagas -> R$ 400 restantes)', async () => {
    const v = await createVehicle();
    const speakers = await saveInstallmentPurchase(
      newInstallmentPurchase(v.id, {
        description: 'Conjunto de alto-falantes',
        totalAmount: 60000,
        installmentCount: 6,
        firstDueDate: '2026-11-10',
        interval: 'mensal',
        paidInstallments: 2,
        category: 'acessorios-personalizacao',
        paymentMethod: 'credito',
      }),
    );

    expect(speakers.installmentAmount).toBe(10000);
    expect(speakers.status).toBe('em-andamento');

    const sched = computeInstallmentSchedule(speakers, '2026-12-24');
    expect(sched.paidAmountCents).toBe(20000);
    expect(sched.remainingAmountCents).toBe(40000);
    expect(sched.effectiveTotalCents).toBe(60000);
    expect(sched.paidCount).toBe(2);
    expect(sched.remainingCount).toBe(4);
    expect(sched.nextDueParcel?.number).toBe(3);
    expect(sched.nextDueParcel?.dueDate).toBe('2027-01-10');

    // Divisão exata com resto de centavo: R$ 100 em 3x
    expect(splitCents(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(sumCents(splitCents(10000, 3))).toBe(10000);

    // Avança até quitar
    const after3 = await advanceInstallmentPayment(speakers.id, 3);
    expect(after3.paidInstallments).toBe(3);
    expect(after3.status).toBe('em-andamento');

    const quitada = await advanceInstallmentPayment(speakers.id, 6);
    expect(quitada.status).toBe('quitada');
    expect(computeInstallmentSchedule(quitada, '2026-12-24').remainingAmountCents).toBe(0);

    // Compra cancelada não soma parcelas não pagas como pendência
    const cancelada = await saveInstallmentPurchase(
      newInstallmentPurchase(v.id, {
        description: 'Kit LED cancelado',
        totalAmount: 40000,
        installmentCount: 4,
        firstDueDate: '2026-12-01',
        paidInstallments: 1,
        status: 'cancelada',
        category: 'eletrica-eletronica',
      }),
    );
    const cancSched = computeInstallmentSchedule(cancelada, '2026-12-24');
    expect(cancSched.paidAmountCents).toBe(10000);
    expect(cancSched.remainingAmountCents).toBe(0);
    expect(cancSched.effectiveTotalCents).toBe(10000);
  });

  it('5 e 6. garante pago + pendente exato e zero duplicação em resumos e relatórios', () => {
    const expenses = [
      newExpense('v1', { description: 'Óleo', amount: 18550, date: '2026-12-05', category: 'manutencao-mecanica', paymentStatus: 'pago' }),
      newExpense('v1', { description: 'Geometria', amount: 12000, date: '2026-12-12', category: 'pneus-rodas', paymentStatus: 'pendente' }),
    ];
    const installments = [
      newInstallmentPurchase('v1', {
        description: 'Alto-falantes',
        totalAmount: 60000,
        installmentCount: 6,
        installmentAmount: 10000,
        firstDueDate: '2026-11-10',
        interval: 'mensal',
        paidInstallments: 2,
        status: 'em-andamento',
        category: 'acessorios-personalizacao',
      }),
    ];

    const s = computeVehicleFinanceSummary(expenses, installments, [], '2026-12-24');
    expect(s.paidTotalCents).toBe(38550);
    expect(s.pendingTotalCents).toBe(52000);
    expect(s.totalSpentCents).toBe(90550);
    expect(s.totalSpentCents).toBe(s.paidTotalCents + s.pendingTotalCents);
    expect(sumCents(s.byCategory.map((c) => c.totalCents))).toBe(s.totalSpentCents);
    expect(sumCents(s.byMonth.map((m) => m.totalCents))).toBe(s.totalSpentCents);

    const cfg = createDefaultReportConfig('financeiro', '2026-12-24');
    const doc = buildReportDocument(cfg, {
      vehicle: {
        id: 'v1', make: 'Chevrolet', model: 'Classic', year: 2013, modelYear: 2013,
        version: 'LS', engine: '', fuel: '', transmission: '', color: '', plate: '', vin: '', renavam: '',
        mileage: null, purchaseDate: '', purchaseValue: null, condition: '', projectPhase: '', notes: '',
        equipment: [], missingEquipment: [], mainPhotoId: null, confirmed: {}, createdAt: '', updatedAt: '',
      },
      settings: {
        key: 'app', activeVehicleId: 'v1', theme: 'escuro', accent: 'ciano', compactMode: false,
        optimizeImages: true, maxImageMB: 10, maxVideoMB: 50, preferences: [], preferencesNotes: '',
        reminderLeadDays: 30, reminderLeadKm: 1000,
        ai: { provider: 'nenhum', apiKey: '', rememberKey: false, model: '', baseUrl: '', maxImages: 4, framesPerVideo: 4, imageMaxSide: 1280, temperature: 0.3, acceptedTerms: false },
        lastBackupAt: '', onboarded: false,
      },
      categories: [], inspectionItems: [], projectItems: [], maintenance: [], reminders: [],
      expenses, installmentPurchases: installments,
      products: [], productCategories: [], productComparisons: [], media: [], mediaComparisons: [],
      today: '2026-12-24',
    });
    expect(JSON.stringify(doc)).toContain('905,50');
    expect(JSON.stringify(doc)).toContain('385,50');
    expect(JSON.stringify(doc)).toContain('520,00');
  });

  it('7. integra com manutenção, projeto e produtos sem duplicar lançamentos', async () => {
    const v = await createVehicle();
    const proj = await saveProjectItem(newProjectItem(v.id, { title: 'Som automotivo', type: 'personalizacao' }));
    const maint = await saveMaintenance(newMaintenance(v.id, { description: 'Revisão freios', partsCost: 15000, laborCost: 10000 }));
    const prod = await savePurchase(newPurchase(v.id, { name: 'Alto-falante 6 pol', price: 30000, projectItemId: proj.id }));

    const exp = await createExpenseFromPurchase({
      productId: prod.id,
      amount: 30000,
      date: '2026-12-15',
      paymentMethod: 'pix',
      category: 'acessorios-personalizacao',
    });
    const mExp = await saveExpense(
      newExpense(v.id, { description: 'Revisão freios', amount: 25000, date: '2026-12-10', category: 'manutencao-mecanica', maintenanceId: maint.id }),
    );

    const linked = findLinkedFinancialRecords({ maintenanceId: maint.id, purchaseId: prod.id }, [exp, mExp], []);
    expect(linked.expenses.length).toBe(2);

    await expect(
      createExpenseFromPurchase({ productId: prod.id, amount: 30000, date: '2026-12-15', paymentMethod: 'pix', category: 'acessorios-personalizacao' }),
    ).rejects.toThrow(/já existe/i);

    await deleteProjectItem(proj.id);
    expect((await getOne<Expense>('expenses', exp.id))?.projectItemId).toBe('');

    await deleteMaintenance(maint.id);
    expect((await getOne<Expense>('expenses', mExp.id))?.maintenanceId).toBe('');
  });

  it('8. persiste no IndexedDB v7, remove stores obsoletas e separa dados por veículo', async () => {
    const db = await openDB();
    expect(db.version).toBe(DB_VERSION);
    expect(db.objectStoreNames.contains('expenses')).toBe(true);
    expect(db.objectStoreNames.contains('installmentPurchases')).toBe(true);
    for (const removed of ['financeAccounts', 'financeCategories', 'creditCards', 'creditInvoices', 'financeRecurring']) {
      expect(db.objectStoreNames.contains(removed)).toBe(false);
    }

    const v1 = await createVehicle({ model: 'Classic' });
    const v2 = await createVehicle({ model: 'Gol' });
    await saveExpense(newExpense(v1.id, { description: 'Óleo Classic', amount: 15000 }));
    await saveExpense(newExpense(v2.id, { description: 'Óleo Gol', amount: 18000 }));
    await saveInstallmentPurchase(newInstallmentPurchase(v1.id, { description: 'Som Classic', totalAmount: 60000, installmentCount: 6 }));

    await closeDB();
    expect((await getByVehicle<Expense>('expenses', v1.id)).map((e) => e.description)).toEqual(['Óleo Classic']);
    expect((await getByVehicle<Expense>('expenses', v2.id)).map((e) => e.description)).toEqual(['Óleo Gol']);
    expect((await getByVehicle<InstallmentPurchase>('installmentPurchases', v1.id)).length).toBe(1);
    expect((await getByVehicle<InstallmentPurchase>('installmentPurchases', v2.id)).length).toBe(0);
  });

  it('9. exporta e restaura despesas e compras parceladas no backup ZIP e rejeita floats inválidos', async () => {
    const v = await createVehicle();
    const exp = await saveExpense(newExpense(v.id, { description: 'Pastilhas', amount: 14590, category: 'manutencao-mecanica', paymentMethod: 'debito' }));
    const ip = await saveInstallmentPurchase(
      newInstallmentPurchase(v.id, { description: 'Pneus', totalAmount: 120000, installmentCount: 4, paidInstallments: 1, category: 'pneus-rodas' }),
    );

    const exported = await exportBackup();
    await closeDB();
    await deleteDatabase();

    const preview = await inspectBackupZip(exported.blob, exported.filename);
    expect(preview.canRestore).toBe(true);
    expect(preview.summary.expenses).toBe(1);
    expect(preview.summary.installmentPurchases).toBe(1);

    await restoreFromPreview(preview);
    expect((await getOne<Expense>('expenses', exp.id))?.amount).toBe(14590);
    expect((await getOne<InstallmentPurchase>('installmentPurchases', ip.id))?.totalAmount).toBe(120000);

    // Rejeita backup com float inválido em installmentPurchases
    const enc = new TextEncoder();
    const badZip = await createZipBlob([
      {
        name: 'manifest.json',
        data: enc.encode(
          JSON.stringify({
            app: BACKUP_APP_ID,
            formatVersion: BACKUP_FORMAT_VERSION,
            appVersion: '1.0.0',
            schemaVersion: DB_VERSION,
            moneyUnit: 'cents',
            createdAt: new Date().toISOString(),
            stores: ['installmentPurchases'],
            recordCounts: { installmentPurchases: 1 },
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
        name: 'data/installmentPurchases.json',
        data: enc.encode(
          JSON.stringify([{ id: 'ip-bad', vehicleId: v.id, description: 'Inválido', totalAmount: 599.99, installmentAmount: 100 }]),
        ),
      },
    ]);
    const badPreview = await inspectBackupZip(badZip, 'bad.zip');
    expect(badPreview.canRestore).toBe(false);
    expect(badPreview.errors.some((e) => e.includes('centavos inteiros'))).toBe(true);
  });

  it('10. filtra e ordena despesas e parcelamentos corretamente', async () => {
    const e1 = newExpense('v1', { description: 'Gasolina aditivada', amount: 15000, date: '2026-12-01', category: 'combustivel', paymentStatus: 'pago' });
    const e2 = newExpense('v1', { description: 'Troca de palheta', amount: 7500, date: '2026-12-20', category: 'lavagem-estetica', paymentStatus: 'pendente' });
    expect(filterExpenses([e1, e2]).map((e) => e.id)).toEqual([e2.id, e1.id]);
    expect(filterExpenses([e1, e2], { paymentStatus: 'pendente' }).map((e) => e.id)).toEqual([e2.id]);
    expect(filterExpenses([e1, e2], { query: 'gasolina' }).map((e) => e.id)).toEqual([e1.id]);

    const ip1 = newInstallmentPurchase('v1', { description: 'Quitada', totalAmount: 20000, installmentCount: 2, status: 'quitada', firstDueDate: '2026-12-01' });
    const ip2 = newInstallmentPurchase('v1', { description: 'Ativa', totalAmount: 60000, installmentCount: 6, status: 'em-andamento', firstDueDate: '2026-10-01' });
    expect(filterInstallments([ip1, ip2]).map((i) => i.id)).toEqual([ip2.id, ip1.id]);

    // Garante limpeza de vínculo em compra parcelada
    const v = await createVehicle();
    const savedIp = await saveInstallmentPurchase(newInstallmentPurchase(v.id, { description: 'Teste del', totalAmount: 10000, installmentCount: 2 }));
    await deleteInstallmentPurchase(savedIp.id);
    expect(await getOne<InstallmentPurchase>('installmentPurchases', savedIp.id)).toBeUndefined();
  });
});
