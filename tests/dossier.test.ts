import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll } from '../src/db/idb';
import {
  createVehicle,
  deleteAnalysisDossier,
  getSettings,
  newAnalysisDossier,
  saveAnalysisDossier,
  saveSettings,
} from '../src/db/repo';
import {
  buildAnalysisDossier,
  createDefaultDossierConfig,
  makeDossierFilename,
  type DossierDataBundle,
} from '../src/lib/dossier';
import { exportBackup, inspectBackupZip, restoreFromPreview } from '../src/services/backup';
import type {
  AnalysisDossierRecord,
  AppSettings,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaComparison,
  MediaRecord,
  ProjectItem,
  Purchase,
  Reminder,
  Vehicle,
} from '../src/types';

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

function makeSyntheticData(): DossierDataBundle {
  const vehicle: Vehicle = {
    id: 'v1',
    make: 'Chevrolet',
    model: 'Classic',
    year: 2013,
    modelYear: 2013,
    version: '',
    engine: '',
    fuel: 'Flex',
    transmission: 'Manual',
    color: 'Prata',
    plate: 'XYZ9A99',
    vin: '9BG00000000000001',
    renavam: '98765432100',
    mileage: 112000,
    purchaseDate: '',
    purchaseValue: null,
    condition: 'bom',
    projectPhase: 'manutencao',
    notes: 'Uso diário urbano.',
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
    budgetTotal: 300000,
    budgetMonthly: 50000,
    categoryBudgets: {},
    reminderLeadDays: 30,
    reminderLeadKm: 1000,
    ai: {
      provider: 'nenhum',
      apiKey: 'SECRET-KEY-DO-NOT-EXPORT',
      rememberKey: false,
      model: '',
      baseUrl: '',
      maxImages: 4,
      framesPerVideo: 4,
      imageMaxSide: 1280,
      temperature: 0.3,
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
      name: 'Motor',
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
      description: '',
      notes: 'Avaliar desgaste',
      inspectedAt: '2026-12-10',
      estimatedCost: 40000,
      actualCost: null,
      order: 1,
      custom: false,
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-12-10T10:00:00Z',
    },
  ];

  const maintenance: MaintenanceRecord[] = [
    {
      id: 'm1',
      vehicleId: 'v1',
      type: 'troca-oleo',
      status: 'concluida',
      date: '2026-11-15',
      mileage: 110000,
      description: 'Troca de óleo 5W30',
      parts: 'Óleo + filtro',
      partsCost: 18000,
      laborCost: 7075,
      totalCost: 25075,
      provider: 'Oficina Central',
      notes: '',
      reminderId: '',
      createdAt: '2026-11-15T10:00:00Z',
      updatedAt: '2026-11-15T10:00:00Z',
    },
  ];

  const reminders: Reminder[] = [
    {
      id: 'r1',
      vehicleId: 'v1',
      title: 'Revisão periódica de óleo',
      type: 'troca-oleo',
      intervalKm: 10000,
      intervalMonths: 6,
      lastDate: '2026-05-01',
      lastKm: 100000,
      source: 'dono',
      sourceNote: '',
      active: true,
      notes: '',
      createdAt: '2026-05-01T10:00:00Z',
      updatedAt: '2026-05-01T10:00:00Z',
    },
  ];

  const projectItems: ProjectItem[] = [
    {
      id: 'p1',
      vehicleId: 'v1',
      title: 'Instalar multimídia 7 polegadas',
      description: 'Com Android Auto',
      type: 'tecnologia',
      categoryId: '',
      priority: 'baixa',
      status: 'pesquisando',
      estimatedCost: 95000,
      actualCost: null,
      plannedDate: '',
      completedAt: '',
      notes: '',
      order: 1,
      dependsOn: [],
      inspectionItemIds: [],
      recommendationIds: [],
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
  ];

  const products: Purchase[] = [
    {
      id: 'pr1',
      vehicleId: 'v1',
      group: 'Multimídia',
      optionLabel: 'Básica',
      name: 'Central Multimídia 7"',
      brand: 'Marca X',
      model: 'M7',
      category: 'multimidia',
      description: '',
      features: '',
      pros: '',
      cons: '',
      price: 65000,
      shippingCost: 3500,
      store: 'Loja Online',
      url: '',
      compatibility: 'verificar',
      compatibilitySource: 'vendedor',
      adaptations: '',
      priority: 'media',
      plannedDate: '',
      status: 'pesquisando',
      chosen: false,
      specs: [{ id: 's1', key: 'ram', label: 'RAM', value: '2', unit: 'GB' }],
      recommendationId: '',
      projectItemId: '',
      notes: '',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
  ];

  const media: MediaRecord[] = [
    {
      id: 'med1',
      vehicleId: 'v1',
      kind: 'image',
      mime: 'image/jpeg',
      name: 'motor-correia.jpg',
      size: 123456,
      width: 1200,
      height: 900,
      duration: null,
      description: 'Vista da correia dentada',
      notes: 'Foto antes da troca',
      takenAt: '2026-12-10',
      phase: 'antes',
      categoryId: 'cat1',
      refs: ['inspection:i1'],
      hasThumb: true,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-10T10:00:00Z',
    },
  ];

  const mediaComparisons: MediaComparison[] = [
    {
      id: 'mc1',
      vehicleId: 'v1',
      title: 'Cofre antes/depois',
      beforeMediaId: 'med1',
      afterMediaId: 'med2',
      categoryId: 'cat1',
      inspectionItemId: 'i1',
      projectItemId: '',
      notes: '',
      createdAt: '2026-12-12T10:00:00Z',
      updatedAt: '2026-12-12T10:00:00Z',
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
    expenses: [],
    products,
    productCategories: [],
    productComparisons: [],
    media,
    mediaComparisons,
    today: '2026-12-21',
  };
}

describe('Markdown Analysis Dossier generator', () => {
  it('generates complete offline Markdown with privacy exclusions, missing info, and pt-BR prompt', () => {
    const data = makeSyntheticData();
    const cfg = createDefaultDossierConfig();
    const res = buildAnalysisDossier(cfg, data);

    expect(res.filename).toBe('classic-garage-analise-completa-2026-12-21.md');
    expect(res.markdown).toContain('# Dossiê de Análise Completa — Chevrolet Classic 2013');
    expect(res.markdown).toContain('2026-12-21');
    expect(res.markdown).toContain('PARTE A — DADOS DO VEÍCULO');
    expect(res.markdown).toContain('PARTE B — INSTRUÇÕES PARA A IA EXTERNA');
    expect(res.markdown).toContain('ETAPA 1 — AVALIAÇÃO DO VEÍCULO');
    expect(res.markdown).toContain('ETAPA 2 — PESQUISA E RECOMENDAÇÕES');
    expect(res.markdown).toContain('ETAPA 3 — PLANO DE EXECUÇÃO');
    expect(res.markdown).toContain('REGRAS ANTI-SUPERFICIALIDADE');
    expect(res.markdown).toContain('Compare 2 alternativas reais somente quando ambas puderem ser verificadas');
    expect(res.markdown).toContain('ESPECIFICAÇÕES TÉCNICAS OFICIAIS PRIMEIRO');
    expect(res.markdown).toContain('manual do proprietário');
    expect(res.markdown).toContain('HISTÓRICO AUSENTE NÃO SIGNIFICA TROCA AUTOMÁTICA');
    expect(res.markdown).toContain('Inspeção necessária:');
    expect(res.markdown).toContain('Substituição recomendada:');
    expect(res.markdown).toContain('Substituição preventiva por precaução:');
    expect(res.markdown).toContain('Melhoria opcional:');
    expect(res.markdown).toContain('página direta do produto');
    expect(res.markdown).toContain('data de acesso');
    expect(res.markdown).toContain('apenas coincidência de modelo/ano NÃO basta');
    expect(res.markdown).toContain('Nunca invente multas');
    expect(res.markdown).toContain('CONSISTÊNCIA FINANCEIRA');
    expect(res.markdown).toContain('NÃO inclua melhorias opcionais dentro do orçamento de manutenção essencial');
    expect(res.markdown).toContain('VERIFICAÇÃO FINAL OBRIGATÓRIA DE CONSISTÊNCIA');
    expect(res.markdown).toContain('nunca trate falta de registro como defeito');
    expect(res.markdown).toContain('Nunca apresente compatibilidade "Provável" como "Confirmada"');
    expect(res.markdown).toContain('Se o acesso à web não estiver disponível');
    expect(res.markdown).toContain('17. Fontes e referências');
    expect(res.markdown).toContain('Prompt completo pronto para IA externa');
    expect(res.markdown).toContain('CONTRAN');
    expect(res.markdown).toContain('Não assuma orçamento ilimitado');
    expect(res.markdown).toContain('Pesquisa na internet: ATIVADA');

    // Privacidade: exclui placa, chassi, RENAVAM e API key por padrão
    expect(res.markdown).not.toContain('XYZ9A99');
    expect(res.markdown).not.toContain('9BG00000000000001');
    expect(res.markdown).not.toContain('98765432100');
    expect(res.markdown).not.toContain('SECRET-KEY-DO-NOT-EXPORT');

    // Custos não autorizados por padrão
    expect(res.markdown).not.toContain('250,75');
    expect(res.markdown).not.toContain('950,00');
    expect(res.markdown).not.toContain('685,00');

    // Lacunas explícitas
    expect(res.missingInfo.some((m) => m.includes('Versão'))).toBe(true);
    expect(res.missingInfo.some((m) => m.includes('Motorização'))).toBe(true);
  });

  it('includes financial values in BRL only when explicitly authorized', () => {
    const data = makeSyntheticData();
    const cfg = createDefaultDossierConfig();
    cfg.budgetMode = 'faixa';
    cfg.budgetMin = 100000;
    cfg.budgetMax = 250000;
    cfg.budgetIncludesLabor = true;
    cfg.includeMaintenanceCosts = true;
    cfg.includeProjectCosts = true;
    cfg.includeProductPrices = true;
    cfg.internetResearch = false;

    const res = buildAnalysisDossier(cfg, data);
    expect(res.markdown).toContain('1.000,00');
    expect(res.markdown).toContain('2.500,00');
    expect(res.markdown).toContain('250,75');
    expect(res.markdown).toContain('950,00');
    expect(res.markdown).toContain('685,00');
    expect(res.markdown).toContain('incluindo instalação e mão de obra');
    expect(res.markdown).toContain('Pesquisa na internet: DESATIVADA');
  });

  it('references selected gallery media without broken markdown image links', () => {
    const data = makeSyntheticData();
    const cfg = createDefaultDossierConfig();
    cfg.selectedMediaIds = ['med1'];
    const res = buildAnalysisDossier(cfg, data);

    expect(res.selectedMediaCount).toBe(1);
    expect(res.markdown).toContain('motor-correia.jpg');
    expect(res.markdown).toContain('anexe manualmente');
    expect(res.markdown).toContain('Cofre antes/depois');
    expect(res.markdown).not.toMatch(/!\[[^\]]*\]\(/); // sem links ![...](...) quebrados
  });

  it('generates safe filenames and handles category subsets & large histories', () => {
    expect(makeDossierFilename({ categories: ['completa'], title: '' }, '2026-12-21')).toBe(
      'classic-garage-analise-completa-2026-12-21.md',
    );
    expect(makeDossierFilename({ categories: ['mecanica-manutencao'], title: '' }, '2026-12-21')).toBe(
      'classic-garage-manutencao-2026-12-21.md',
    );
    expect(makeDossierFilename({ categories: ['personalizacao'], title: '' }, '2026-12-21')).toBe(
      'classic-garage-personalizacao-2026-12-21.md',
    );
    expect(
      makeDossierFilename({ categories: ['personalizacao', 'audio-tecnologia'], title: 'Som:/*?<>| Top!' }, '2026-12-21'),
    ).not.toMatch(/[/:*?<>|]/);

    const data = makeSyntheticData();
    for (let i = 0; i < 80; i++) {
      data.maintenance.push({
        ...data.maintenance[0],
        id: `m-extra-${i}`,
        description: `Serviço #${i + 1}`,
        date: '2026-10-01',
      });
    }
    const cfg = createDefaultDossierConfig();
    cfg.categories = ['mecanica-manutencao'];
    const res = buildAnalysisDossier(cfg, data);
    expect(res.markdown).toContain('exibindo 20 de 81');
    expect(res.markdown.length).toBeLessThan(20000);
  });
});

describe('IndexedDB v6 persistence & ZIP backup compatibility', () => {
  it('persists, backs up, restores, and deletes analysisDossiers records cleanly', async () => {
    const v = await createVehicle({ make: 'Chevrolet', model: 'Classic', year: 2013 });
    await saveSettings({ ...(await getSettings()), activeVehicleId: v.id });

    const cfg = createDefaultDossierConfig();
    cfg.title = 'Revisão Geral 2026';
    cfg.budgetMode = 'maximo';
    cfg.budgetMax = 180000;
    const saved = await saveAnalysisDossier(
      newAnalysisDossier(v.id, {
        title: cfg.title,
        generatedDate: '2026-12-21',
        filename: 'classic-garage-analise-completa-2026-12-21.md',
        config: cfg,
        charCount: 4200,
        mediaCount: 0,
      }),
    );

    const list = await getAll<AnalysisDossierRecord>('analysisDossiers');
    expect(list.length).toBe(1);
    expect(list[0].config.budgetMax).toBe(180000);

    // Backup export + restore roundtrip
    const exp = await exportBackup();
    expect(exp.manifest.schemaVersion).toBe(11);
    expect(exp.manifest.stores).toContain('analysisDossiers');

    await deleteAnalysisDossier(saved.id);
    expect((await getAll<AnalysisDossierRecord>('analysisDossiers')).length).toBe(0);

    const preview = await inspectBackupZip(exp.blob, exp.filename);
    expect(preview.canRestore).toBe(true);
    await restoreFromPreview(preview);

    const restored = await getAll<AnalysisDossierRecord>('analysisDossiers');
    expect(restored.length).toBe(1);
    expect(restored[0].title).toBe('Revisão Geral 2026');
    expect(restored[0].config.budgetMax).toBe(180000);
  });
});
