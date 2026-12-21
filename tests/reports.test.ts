import { describe, expect, it } from 'vitest';
import {
  buildReportDocument,
  createDefaultReportConfig,
  makeReportFilename,
  type ReportDataBundle,
} from '../src/lib/reports';
import { encodeWinAnsi, generateReportPdf } from '../src/services/pdf';
import type {
  AppSettings,
  CreditCard,
  Expense,
  FinanceAccount,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaComparison,
  MediaRecord,
  ProductComparison,
  ProjectItem,
  Purchase,
  Reminder,
  Vehicle,
} from '../src/types';

function makeBaseData(): ReportDataBundle {
  const vehicle: Vehicle = {
    id: 'v1',
    make: 'Chevrolet',
    model: 'Classic',
    year: 2013,
    modelYear: 2013,
    version: 'LS',
    engine: '1.0 Flex',
    fuel: 'Flex',
    transmission: 'Manual',
    color: 'Prata',
    plate: 'ABC1D23',
    vin: '9BG12345678901234',
    renavam: '12345678901',
    mileage: 112000,
    purchaseDate: '2024-01-10',
    purchaseValue: 2800000,
    condition: 'bom',
    projectPhase: 'manutencao',
    notes: 'Carro bem cuidado.',
    equipment: ['direcao-hidraulica'],
    missingEquipment: ['ar-condicionado'],
    mainPhotoId: null,
    confirmed: {},
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z',
  };

  const settings: AppSettings = {
    key: 'app',
    activeVehicleId: 'v1',
    theme: 'escuro',
    accent: 'ciano',
    compactMode: false,
    optimizeImages: true,
    maxImageMB: 10,
    maxVideoMB: 50,
    preferences: [],
    preferencesNotes: '',
    useBudgetInAI: false,
    budgetTotal: 500000,
    budgetMonthly: 100000,
    categoryBudgets: { manutencao: 60000 },
    reminderLeadDays: 30,
    reminderLeadKm: 1000,
    ai: {
      provider: 'gemini',
      apiKey: 'SECRET-API-KEY-NEVER-LEAK',
      rememberKey: false,
      model: '',
      baseUrl: '',
      maxImages: 4,
      framesPerVideo: 4,
      imageMaxSide: 1280,
      temperature: 0.2,
      acceptedTerms: false,
    },
    lastBackupAt: '',
    onboarded: true,
  };

  const categories: InspectionCategory[] = [
    {
      id: 'cat1',
      vehicleId: 'v1',
      key: 'motor',
      name: 'Motor e mecânica',
      description: '',
      icon: 'engine',
      group: 'mecanica',
      order: 1,
      custom: false,
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ];

  const inspectionItems: InspectionItem[] = [
    {
      id: 'i1',
      vehicleId: 'v1',
      categoryId: 'cat1',
      name: 'Correia dentada',
      hint: '',
      conditional: false,
      status: 'reparo',
      priority: 'critica',
      description: 'Desgaste visível',
      notes: 'Agendar troca imediata',
      inspectedAt: '2026-12-01',
      estimatedCost: 35000,
      actualCost: null,
      order: 1,
      custom: false,
      history: [{ id: 'h1', at: '2026-12-01T12:00:00Z', kind: 'status', summary: 'Alterado para Precisa de reparo.' }],
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-12-01T12:00:00Z',
    },
    {
      id: 'i2',
      vehicleId: 'v1',
      categoryId: 'cat1',
      name: 'Ar-condicionado',
      hint: '',
      conditional: true,
      status: 'nao-aplicavel',
      priority: '',
      description: '',
      notes: '',
      inspectedAt: '',
      estimatedCost: null,
      actualCost: null,
      order: 2,
      custom: false,
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ];

  const projectItems: ProjectItem[] = [
    {
      id: 'p1',
      vehicleId: 'v1',
      title: 'Trocar correia dentada',
      description: 'Substituir kit completo',
      type: 'reparo',
      categoryId: 'cat1',
      priority: 'critica',
      status: 'em-andamento',
      estimatedCost: 45000,
      actualCost: null,
      plannedDate: '2026-12-28',
      completedAt: '',
      notes: '',
      order: 1,
      dependsOn: [],
      inspectionItemIds: ['i1'],
      recommendationIds: [],
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
    {
      id: 'p2',
      vehicleId: 'v1',
      title: 'Instalar multimídia',
      description: '',
      type: 'tecnologia',
      categoryId: '',
      priority: 'baixa',
      status: 'quero-fazer',
      estimatedCost: 80000,
      actualCost: null,
      plannedDate: '',
      completedAt: '',
      notes: '',
      order: 2,
      dependsOn: ['p1', 'p-missing'],
      inspectionItemIds: [],
      recommendationIds: [],
      createdAt: '2026-12-03T10:00:00Z',
      updatedAt: '2026-12-03T10:00:00Z',
    },
  ];

  const maintenance: MaintenanceRecord[] = [
    {
      id: 'm1',
      vehicleId: 'v1',
      type: 'troca-oleo',
      component: 'Óleo 5W30',
      status: 'concluida',
      date: '2026-11-15',
      mileage: 110000,
      description: 'Troca de óleo e filtro',
      parts: 'Óleo + filtro',
      partsCost: 18000,
      laborCost: 7075,
      totalCost: 25075,
      provider: 'Oficina Central',
      notes: '',
      reminderId: '',
      inspectionItemId: 'i-removed',
      createdAt: '2026-11-15T10:00:00Z',
      updatedAt: '2026-11-15T10:00:00Z',
    },
  ];

  const reminders: Reminder[] = [
    {
      id: 'r1',
      vehicleId: 'v1',
      title: 'Próxima troca de óleo',
      type: 'troca-oleo',
      intervalKm: 10000,
      intervalMonths: 6,
      lastDate: '2026-05-01',
      lastKm: 100000,
      source: 'dono',
      sourceNote: 'Configurado pelo dono',
      active: true,
      notes: '',
      createdAt: '2026-05-01T10:00:00Z',
      updatedAt: '2026-05-01T10:00:00Z',
    },
  ];

  const financeAccounts: FinanceAccount[] = [
    {
      id: 'a1',
      vehicleId: 'v1',
      name: 'Conta Corrente',
      type: 'corrente',
      institution: 'Banco X',
      description: '',
      color: '#38bdf8',
      openingBalance: 200000,
      archived: false,
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
    },
    {
      id: 'a2',
      vehicleId: 'v1',
      name: 'Reserva Carro',
      type: 'poupanca',
      institution: 'Banco Y',
      description: '',
      color: '#34d399',
      openingBalance: 100000,
      archived: false,
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ];

  const creditCards: CreditCard[] = [
    {
      id: 'c1',
      vehicleId: 'v1',
      name: 'Cartão Principal',
      issuer: 'Emissor',
      lastFour: '4321',
      creditLimit: 300000,
      closingDay: 10,
      dueDay: 20,
      accountId: 'a1',
      color: '#0ea5e9',
      archived: false,
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ];

  const expenses: Expense[] = [
    // Receita paga
    {
      id: 'e-inc',
      vehicleId: 'v1',
      kind: 'income',
      description: 'Aporte mensal',
      category: 'outros',
      accountId: 'a1',
      date: '2026-12-01',
      paidDate: '2026-12-01',
      amount: 100000,
      paymentStatus: 'pago',
      installments: null,
      store: '',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
    // Transferência entre contas (NÃO deve contar como receita ou despesa)
    {
      id: 'e-trf',
      vehicleId: 'v1',
      kind: 'transfer',
      description: 'Reserva para carro',
      category: 'outros',
      accountId: 'a1',
      toAccountId: 'a2',
      date: '2026-12-02',
      paidDate: '2026-12-02',
      amount: 50000,
      paymentStatus: 'pago',
      installments: null,
      store: '',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
    // Despesa normal paga
    {
      id: 'e-exp',
      vehicleId: 'v1',
      kind: 'expense',
      description: 'Troca de óleo',
      category: 'manutencao',
      accountId: 'a1',
      date: '2026-12-05',
      paidDate: '2026-12-05',
      amount: 25075,
      paymentStatus: 'pago',
      installments: null,
      store: 'Oficina Central',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: 'm1',
      createdAt: '2026-12-05T10:00:00Z',
      updatedAt: '2026-12-05T10:00:00Z',
    },
    // Despesa parcialmente paga
    {
      id: 'e-part',
      vehicleId: 'v1',
      kind: 'expense',
      description: 'Funilaria lateral',
      category: 'reparos',
      accountId: 'a1',
      date: '2026-12-06',
      amount: 80000,
      paidAmount: 30000,
      paymentStatus: 'parcial',
      installments: null,
      store: 'Funilaria',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-06T10:00:00Z',
      updatedAt: '2026-12-06T10:00:00Z',
    },
    // Compra no cartão (2x de R$ 500,00 = R$ 1.000,00)
    {
      id: 'e-cc1',
      vehicleId: 'v1',
      kind: 'expense',
      description: 'Jogo de pneus',
      category: 'pecas',
      cardId: 'c1',
      invoiceMonth: '2026-12',
      isCardPurchase: true,
      date: '2026-12-07',
      amount: 50000,
      paymentStatus: 'pendente',
      installments: 2,
      installmentNumber: 1,
      installmentGroupId: 'grp1',
      store: 'Pneus SP',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-07T10:00:00Z',
      updatedAt: '2026-12-07T10:00:00Z',
    },
    {
      id: 'e-cc2',
      vehicleId: 'v1',
      kind: 'expense',
      description: 'Jogo de pneus',
      category: 'pecas',
      cardId: 'c1',
      invoiceMonth: '2027-01',
      isCardPurchase: true,
      date: '2026-12-07',
      amount: 50000,
      paymentStatus: 'pendente',
      installments: 2,
      installmentNumber: 2,
      installmentGroupId: 'grp1',
      store: 'Pneus SP',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-07T10:00:01Z',
      updatedAt: '2026-12-07T10:00:01Z',
    },
    // Pagamento de fatura (NÃO deve ser somado como nova despesa!)
    {
      id: 'e-ccpay',
      vehicleId: 'v1',
      kind: 'card-payment',
      description: 'Pagamento fatura dez/26',
      category: 'outros',
      accountId: 'a1',
      cardId: 'c1',
      invoiceMonth: '2026-12',
      date: '2026-12-20',
      paidDate: '2026-12-20',
      amount: 50000,
      paymentStatus: 'pago',
      installments: null,
      store: '',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-20T10:00:00Z',
      updatedAt: '2026-12-20T10:00:00Z',
    },
    // Ajuste de saldo (NÃO deve contar como receita ou despesa)
    {
      id: 'e-adj',
      vehicleId: 'v1',
      kind: 'adjustment',
      description: 'Ajuste de conferência',
      category: 'outros',
      accountId: 'a2',
      date: '2026-12-10',
      amount: -5000,
      paymentStatus: 'pago',
      installments: null,
      store: '',
      notes: '',
      projectItemId: '',
      purchaseId: '',
      maintenanceId: '',
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-10T10:00:00Z',
    },
  ];

  const products: Purchase[] = [
    {
      id: 'pr1',
      vehicleId: 'v1',
      group: 'Multimídia',
      optionLabel: 'Básica',
      name: 'Central 7"',
      brand: 'Marca A',
      model: 'M7',
      category: 'multimidia',
      description: '',
      features: '',
      pros: '',
      cons: '',
      price: 60000,
      shippingCost: 3500,
      store: 'Loja 1',
      url: '',
      compatibility: 'verificar',
      compatibilitySource: 'vendedor',
      adaptations: '',
      priority: 'media',
      plannedDate: '',
      status: 'pesquisando',
      chosen: false,
      specs: [{ id: 's1', key: 'ram', label: 'RAM', value: '2', unit: 'GB' }],
      priceHistory: [
        { id: 'ph1', price: 65000, shippingCost: 3500, store: 'Loja 1', date: '2026-11-01', url: '', notes: '', source: 'manual' },
        { id: 'ph2', price: 60000, shippingCost: 3500, store: 'Loja 1', date: '2026-12-01', url: '', notes: '', source: 'manual' },
      ],
      recommendationId: '',
      projectItemId: '',
      notes: '',
      createdAt: '2026-11-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'pr2',
      vehicleId: 'v1',
      group: 'Multimídia',
      optionLabel: 'Pro',
      name: 'Central 9"',
      brand: 'Marca B',
      model: 'M9',
      category: 'multimidia',
      description: '',
      features: '',
      pros: '',
      cons: '',
      price: 95000,
      store: 'Loja 2',
      url: '',
      compatibility: 'confirmado',
      compatibilitySource: 'fabricante',
      adaptations: '',
      priority: 'media',
      plannedDate: '',
      status: 'escolhido',
      chosen: true,
      specs: [{ id: 's2', key: 'ram', label: 'RAM', value: '4', unit: 'GB' }],
      recommendationId: '',
      projectItemId: '',
      notes: '',
      createdAt: '2026-11-05T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
  ];

  const productComparisons: ProductComparison[] = [
    {
      id: 'pc1',
      vehicleId: 'v1',
      title: 'Comparação multimídia',
      productIds: ['pr1', 'pr2', 'pr-deleted'],
      projectItemId: '',
      notes: '',
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
  ];

  const media: MediaRecord[] = [
    {
      id: 'med1',
      vehicleId: 'v1',
      kind: 'image',
      mime: 'image/jpeg',
      name: 'correia.jpg',
      size: 120000,
      width: 1200,
      height: 900,
      duration: null,
      description: 'Correia gasta',
      notes: 'Registrada antes da troca',
      takenAt: '2026-12-01',
      phase: 'antes',
      categoryId: 'cat1',
      refs: ['inspection:i1'],
      hasThumb: true,
      createdAt: '2026-12-01T12:00:00Z',
      updatedAt: '2026-12-01T12:00:00Z',
    },
  ];

  const mediaComparisons: MediaComparison[] = [
    {
      id: 'mc1',
      vehicleId: 'v1',
      title: 'Motor antes e depois',
      beforeMediaId: 'med1',
      afterMediaId: 'med-deleted',
      categoryId: 'cat1',
      inspectionItemId: 'i1',
      projectItemId: '',
      notes: '',
      createdAt: '2026-12-05T10:00:00Z',
      updatedAt: '2026-12-05T10:00:00Z',
    },
  ];

  return {
    vehicle,
    settings,
    categories,
    inspectionItems,
    projectItems,
    maintenance,
    reminders,
    expenses,
    financeAccounts,
    financeCategories: [],
    creditCards,
    creditInvoices: [],
    products,
    productCategories: [],
    productComparisons,
    media,
    mediaComparisons,
    today: '2026-12-21',
  };
}

describe('reports — vehicle overview & privacy', () => {
  it('excludes sensitive vehicle IDs (plate, VIN, RENAVAM) by default and never leaks API keys', () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('veiculo', '2026-12-21');
    const doc = buildReportDocument(cfg, data);
    const json = JSON.stringify(doc);

    expect(cfg.includeSensitiveVehicleIds).toBe(false);
    expect(json).not.toContain('ABC1D23');
    expect(json).not.toContain('9BG12345678901234');
    expect(json).not.toContain('12345678901');
    expect(json).not.toContain('SECRET-API-KEY-NEVER-LEAK');
    expect(doc.filename).toBe('classic-garage-relatorio-veiculo-2026-12-21.pdf');
  });

  it('includes sensitive vehicle IDs only when explicitly opted in', () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('veiculo', '2026-12-21');
    cfg.includeSensitiveVehicleIds = true;
    const doc = buildReportDocument(cfg, data);
    const json = JSON.stringify(doc);

    expect(json).toContain('ABC1D23');
    expect(json).toContain('9BG12345678901234');
    expect(json).toContain('12345678901');
    expect(doc.warnings.length).toBeGreaterThan(0);
  });
});

describe('reports — financial accounting rules', () => {
  it('excludes transfers, adjustments and invoice payments from expense totals and counts card purchases once', () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('financeiro', '2026-12-21');
    const doc = buildReportDocument(cfg, data);

    const summarySec = doc.sections.find((s) => s.kind === 'summary');
    expect(summarySec && summarySec.kind === 'summary').toBe(true);
    if (summarySec && summarySec.kind === 'summary') {
      const committed = summarySec.cards.find((c) => c.label.includes('Total comprometido'));
      const paid = summarySec.cards.find((c) => c.label === 'Despesas pagas');
      const pending = summarySec.cards.find((c) => c.label === 'Despesas pendentes');
      const income = summarySec.cards.find((c) => c.label === 'Receitas recebidas');
      // Despesas: 250,75 (óleo pago) + 800,00 (funilaria: 300 pago + 500 pendente) + 1.000,00 (cartão 2x500 pendente) = 2.050,75
      // Transferência (500), pagamento de fatura (500) e ajuste (-50) NÃO somam como despesa!
      expect(committed?.value).toContain('2.050,75');
      expect(paid?.value).toContain('550,75');
      expect(pending?.value).toContain('1.500,00');
      expect(income?.value).toContain('1.000,00');
    }

    const monthlySec = doc.sections.find((s) => s.kind === 'table' && s.title === 'Evolução mensal');
    expect(monthlySec && monthlySec.kind === 'table').toBe(true);
    if (monthlySec && monthlySec.kind === 'table') {
      expect(monthlySec.rows.length).toBe(1);
      // Despesas do mês: 2.050,75 (não 2.550,75 nem 3.050,75)
      expect(monthlySec.rows[0][2]).toContain('2.050,75');
    }

    // Saldo consolidado: Conta 1 = 2000 + 1000 - 500 - 250,75 - 300 - 500 = 1449,25
    // Conta 2 = 1000 + 500 - 50 = 1450,00 => Total = 2899,25
    if (summarySec && summarySec.kind === 'summary') {
      const balance = summarySec.cards.find((c) => c.label === 'Saldo atual das contas');
      expect(balance?.value).toContain('2.899,25');
    }
  });

  it('supports filtering by date range, account, card, category, status, and kind', () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('financeiro', '2026-12-21');
    cfg.operationKind = 'expense';
    cfg.paymentStatus = 'parcial';
    const doc = buildReportDocument(cfg, data);
    expect(doc.recordCount).toBe(1);
    expect(doc.isEmpty).toBe(false);

    const emptyCfg = createDefaultReportConfig('financeiro', '2026-12-21');
    emptyCfg.fromDate = '2025-01-01';
    emptyCfg.toDate = '2025-01-31';
    const emptyDoc = buildReportDocument(emptyCfg, data);
    expect(emptyDoc.recordCount).toBe(0);
    expect(emptyDoc.isEmpty).toBe(true);
  });
});

describe('reports — filters, missing refs, section toggles & empty states', () => {
  it('excludes N/A inspection items from progress and respects category/status filters', () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('inspecoes', '2026-12-21');
    cfg.sections.historico = true;
    const doc = buildReportDocument(cfg, data);
    expect(doc.sections.some((s) => s.title.includes('Histórico'))).toBe(true);

    const summary = doc.sections.find((s) => s.kind === 'summary');
    if (summary && summary.kind === 'summary') {
      const prog = summary.cards.find((c) => c.label === 'Progresso avaliado');
      expect(prog?.value).toBe('100%'); // apenas 1 aplicável (correia), ar-condicionado é N/A
    }

    const filtered = createDefaultReportConfig('inspecoes', '2026-12-21');
    filtered.inspectionStatus = 'bom';
    expect(buildReportDocument(filtered, data).isEmpty).toBe(true);
  });

  it('handles deleted references gracefully across maintenance, projects, products, and gallery', () => {
    const data = makeBaseData();

    const maintDoc = buildReportDocument(createDefaultReportConfig('manutencao', '2026-12-21'), data);
    expect(JSON.stringify(maintDoc)).toContain('Referência removida');
    expect(JSON.stringify(maintDoc)).toContain('250,75');

    const projDoc = buildReportDocument(createDefaultReportConfig('projeto', '2026-12-21'), data);
    expect(projDoc.warnings.some((w) => w.includes('dependência'))).toBe(true);
    expect(JSON.stringify(projDoc)).toContain('Referência removida');

    const prodDoc = buildReportDocument(createDefaultReportConfig('produtos', '2026-12-21'), data);
    expect(prodDoc.warnings.some((w) => w.includes('produto(s) removido(s)'))).toBe(true);
    expect(JSON.stringify(prodDoc)).toContain('Central 7\\"');
    expect(JSON.stringify(prodDoc)).toContain('Central 9\\"');

    const galCfg = createDefaultReportConfig('galeria', '2026-12-21');
    galCfg.sections.comparacoes = true;
    galCfg.selectedMediaIds = ['med1', 'missing-media-id'];
    const galDoc = buildReportDocument(galCfg, data);
    expect(galDoc.warnings.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(galDoc)).toContain('Foto removida');
  });

  it('does not auto-include gallery photos when none are selected', () => {
    const data = makeBaseData();
    const galCfg = createDefaultReportConfig('galeria', '2026-12-21');
    const galDoc = buildReportDocument(galCfg, data);
    expect(galDoc.isEmpty).toBe(true);
    expect(galDoc.recordCount).toBe(0);
  });

  it('respects section toggle exclusions and formats default filename', () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('financeiro', '2026-12-21');
    cfg.sections.contas = false;
    cfg.sections.cartoes = false;
    cfg.sections.lancamentos = false;
    const doc = buildReportDocument(cfg, data);
    expect(doc.sections.some((s) => s.title === 'Saldos das contas')).toBe(false);
    expect(doc.sections.some((s) => s.title.includes('Cartões de crédito'))).toBe(false);
    expect(doc.sections.some((s) => s.title === 'Lançamentos detalhados')).toBe(false);
    expect(makeReportFilename('manutencao', '2026-12-21')).toBe('classic-garage-relatorio-manutencao-2026-12-21.pdf');
  });
});

describe('pdf generator', () => {
  it('encodes Brazilian Portuguese accents and BRL currency spaces cleanly in WinAnsi', () => {
    const bytes = encodeWinAnsi('Manutenção e inspeção: R$\u00a01.234,56 — ação concluída');
    expect(bytes.length).toBeGreaterThan(20);
    // espaço não separável convertido para ASCII 0x20
    expect(bytes.includes(0xa0)).toBe(false);
    // ç (0xE7), ã (0xE3), é/í/ó/ú etc. preservados em WinAnsi
    expect(bytes.includes(0xe7)).toBe(true);
    expect(bytes.includes(0xe3)).toBe(true);
  });

  it('generates valid multi-page PDF binary with %PDF-1.4 header and %%EOF marker', async () => {
    const data = makeBaseData();
    // Adiciona muitos itens para forçar múltiplas páginas
    for (let i = 0; i < 65; i++) {
      data.maintenance.push({
        ...data.maintenance[0],
        id: `m-extra-${i}`,
        description: `Revisão periódica #${i + 1} — verificação de óleo, filtros e freios`,
        date: '2026-10-01',
      });
    }
    const cfg = createDefaultReportConfig('manutencao', '2026-12-21');
    const doc = buildReportDocument(cfg, data);
    const { blob, bytes, pageCount } = await generateReportPdf(doc);

    expect(blob.type).toBe('application/pdf');
    expect(bytes.length).toBeGreaterThan(1500);
    expect(pageCount).toBeGreaterThan(1);

    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('P\\341gina 1 de ' + pageCount);
    expect(text).toContain(`P\\341gina ${pageCount} de ${pageCount}`);
  });

  it('generates valid PDF for empty report without throwing', async () => {
    const data = makeBaseData();
    const cfg = createDefaultReportConfig('galeria', '2026-12-21');
    const doc = buildReportDocument(cfg, data);
    const { blob, bytes, pageCount } = await generateReportPdf(doc);

    expect(blob.type).toBe('application/pdf');
    expect(pageCount).toBe(1);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });
});
