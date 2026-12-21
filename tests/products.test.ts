import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSpecsFromTemplate, PRODUCT_CATEGORIES } from '../src/data/productTemplates';
import { DB_NAME, closeDB, getAll, getOne, putOne } from '../src/db/idb';
import {
  createExpenseFromPurchase,
  createVehicle,
  deleteProductCategory,
  deletePurchase,
  newFinanceAccount,
  newProductCategory,
  newProductComparison,
  newProjectItem,
  newPurchase,
  saveFinanceAccount,
  saveProductCategory,
  saveProductComparison,
  saveProjectItem,
  savePurchase,
} from '../src/db/repo';
import {
  buildComparisonMatrix,
  computePriceHistoryStats,
  filterAndSortProducts,
  totalEstimatedProductCents,
} from '../src/lib/products';
import { exportBackup, inspectBackupZip, restoreFromPreview } from '../src/services/backup';
import type { Expense, MediaRecord, ProductCategory, ProductComparison, Purchase } from '../src/types';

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

describe('Pesquisa e Comparação de Produtos', () => {
  it('não cria categoria genérica "Outros", persiste categorias customizadas e protege exclusão em uso', async () => {
    expect(PRODUCT_CATEGORIES.some((c) => c.label.toLowerCase() === 'outros')).toBe(false);
    const v = await createVehicle();
    const cat = await saveProductCategory(newProductCategory(v.id, 'Som vintage'));
    await savePurchase(newPurchase(v.id, { name: 'Rádio retrô', category: cat.id }));
    await expect(deleteProductCategory(cat.id)).rejects.toThrow(/em uso/i);
    expect((await getOne<ProductCategory>('productCategories', cat.id))?.name).toBe('Som vintage');
  });

  it('modelos de especificação criam apenas campos vazios (sem inventar valores)', () => {
    const specs = createSpecsFromTemplate('alto-falantes');
    expect(specs.length).toBeGreaterThan(3);
    expect(specs.every((s) => s.value === '')).toBe(true);
  });

  it('compara 1, 2 e 3 produtos, marca ausentes como "Não informado" e detecta unidades incompatíveis', () => {
    const p1 = newPurchase('v1', {
      name: 'Opção A',
      price: 30000,
      shippingCost: 3000,
      extraCost: 500,
      specs: [
        { id: 's1', key: 'power', label: 'Potência', value: '50', unit: 'W RMS' },
        { id: 's2', key: 'diam', label: 'Diâmetro', value: '6', unit: 'pol' },
      ],
    });
    const p2 = newPurchase('v1', {
      name: 'Opção B',
      price: 45000,
      specs: [
        { id: 's3', key: 'power', label: 'Potência', value: '120', unit: 'W' },
      ],
    });
    const p3 = newPurchase('v1', { name: 'Opção C', price: 25000, specs: [] });

    expect(totalEstimatedProductCents(p1)).toBe(33500);
    expect(buildComparisonMatrix([p1]).length).toBe(2);

    const matrix = buildComparisonMatrix([p1, p2, p3]);
    const powerRow = matrix.find((r) => r.key === 'potencia')!;
    expect(powerRow.unitMismatch).toBe(true);
    expect(powerRow.hasDifference).toBe(true);
    expect(powerRow.cells[2].display).toBe('Não informado');

    const diamRow = matrix.find((r) => r.key === 'diametro')!;
    expect(diamRow.cells[0].display).toBe('6 pol');
    expect(diamRow.cells[1].display).toBe('Não informado');

    // Mescla spec de modelo e spec customizada com mesmo rótulo
    const tpl = newPurchase('v1', { name: 'A', specs: [{ id: 'a', key: 'screen_size', label: 'Tamanho da tela', value: '7', unit: 'pol' }] });
    const cst = newPurchase('v1', { name: 'B', specs: [{ id: 'b', key: 'tamanho_da_tela', label: 'Tamanho da tela', value: '9', unit: 'pol' }] });
    const merged = buildComparisonMatrix([tpl, cst]);
    expect(merged.length).toBe(1);
    expect(merged[0].cells.map((c) => c.display)).toEqual(['7 pol', '9 pol']);
  });

  it('calcula histórico local de preços e filtra/ordena produtos', () => {
    const p = newPurchase('v1', {
      name: 'Alto-falante 6 pol',
      brand: 'Marca X',
      category: 'alto-falantes',
      compatibility: 'nao-aplicavel',
      price: 20000,
      priceHistory: [
        { id: 'h1', price: 22000, shippingCost: 2000, store: 'Loja A', date: '2026-11-01', url: '', notes: '', source: 'manual' },
        { id: 'h2', price: 18000, shippingCost: 1500, store: 'Loja B', date: '2026-12-01', url: '', notes: '', source: 'manual' },
        { id: 'h3', price: 25000, shippingCost: null, store: 'Loja C', date: '2026-10-01', url: '', notes: '', source: 'online' },
      ],
    });

    const stats = computePriceHistoryStats(p.priceHistory);
    expect(stats.count).toBe(3);
    expect(stats.lowestCents).toBe(19500);
    expect(stats.highestCents).toBe(25000);
    expect(stats.latestCents).toBe(19500);
    expect(stats.diffCents).toBe(5500);

    const p2 = newPurchase('v1', { name: 'Pneu', price: 50000, compatibility: 'verificar' });
    expect(filterAndSortProducts([p, p2], { compatibility: 'nao-aplicavel' }).map((x) => x.id)).toEqual([p.id]);
    expect(filterAndSortProducts([p, p2], { minPriceCents: 30000 }).map((x) => x.id)).toEqual([p2.id]);
    expect(filterAndSortProducts([p, p2], {}, 'price-asc').map((x) => x.id)).toEqual([p.id, p2.id]);
  });

  it('cria despesa apenas com confirmação explícita, bloqueia duplicatas e integra com backup/exclusão', async () => {
    const v = await createVehicle();
    const acct = await saveFinanceAccount(newFinanceAccount(v.id, { name: 'Banco', openingBalance: 100000 }));
    const proj = await saveProjectItem(newProjectItem(v.id, { title: 'Som interno' }));
    const p1 = await savePurchase(
      newPurchase(v.id, {
        name: 'Central 2DIN',
        price: 75000,
        shippingCost: 5000,
        status: 'comprado',
        projectItemId: proj.id,
        specs: [{ id: 'sp1', key: 'tela', label: 'Tela', value: '7', unit: 'pol' }],
        priceHistory: [{ id: 'ph1', price: 75000, shippingCost: 5000, store: 'Loja', date: '2026-12-10', url: '', notes: '', source: 'manual' }],
      }),
    );
    const p2 = await savePurchase(newPurchase(v.id, { name: 'Central B', price: 90000 }));
    const cmp = await saveProductComparison(newProductComparison(v.id, { title: 'Multimídias', productIds: [p1.id, p2.id], projectItemId: proj.id }));

    // Nenhuma despesa criada automaticamente apenas por marcar como 'comprado'
    expect((await getAll<Expense>('expenses')).length).toBe(0);

    // Criação explícita
    const exp = await createExpenseFromPurchase({
      productId: p1.id,
      amount: 80000,
      date: '2026-12-20',
      accountId: acct.id,
      category: 'acessorios',
    });
    expect(exp.purchaseId).toBe(p1.id);
    expect(exp.amount).toBe(80000);

    // Segunda tentativa deve ser bloqueada (prevenção de duplicata!)
    await expect(
      createExpenseFromPurchase({ productId: p1.id, amount: 80000, date: '2026-12-20', accountId: acct.id, category: 'acessorios' }),
    ).rejects.toThrow(/já existe/i);

    // Mídia vinculada
    await putOne('media', {
      id: 'pm1',
      vehicleId: v.id,
      kind: 'image',
      mime: 'image/jpeg',
      name: 'prod.jpg',
      size: 10,
      width: 1,
      height: 1,
      duration: null,
      description: '',
      takenAt: '2026-12-20',
      phase: 'geral',
      categoryId: '',
      refs: [`purchase:${p1.id}`],
      hasThumb: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies MediaRecord);
    await putOne('mediaBlobs', { id: 'pm1', blob: new Blob(['img'], { type: 'image/jpeg' }) });

    // Backup e restauração preservam tudo
    const exported = await exportBackup();
    await closeDB();
    await deleteDatabase();
    const preview = await inspectBackupZip(exported.blob, exported.filename);
    expect(preview.canRestore).toBe(true);
    await restoreFromPreview(preview);

    const restoredP1 = await getOne<Purchase>('purchases', p1.id);
    expect(restoredP1?.shippingCost).toBe(5000);
    expect(restoredP1?.priceHistory?.length).toBe(1);
    expect(restoredP1?.specs?.[0].value).toBe('7');
    expect((await getOne<ProductComparison>('productComparisons', cmp.id))?.productIds).toEqual([p1.id, p2.id]);

    // Excluir produto limpa comparações, despesas e refs de mídia atomicamente
    await deletePurchase(p1.id);
    expect((await getOne<ProductComparison>('productComparisons', cmp.id))?.productIds).toEqual([p2.id]);
    expect((await getOne<Expense>('expenses', exp.id))?.purchaseId).toBe('');
    expect((await getOne<MediaRecord>('media', 'pm1'))?.refs).toEqual([]);
  });
});
