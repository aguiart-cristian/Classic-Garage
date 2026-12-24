/**
 * Gerador puro e 100% offline do Dossiê de Análise em Markdown (.md).
 *
 * - Não faz chamadas externas nem exige chave de API.
 * - Não duplica Blobs de imagem (referencia apenas metadados/descrições e explica o anexo separado).
 * - Exclui placa, chassi (VIN) e RENAVAM por padrão.
 * - Inclui dados financeiros SOMENTE quando explicitamente autorizado pelo proprietário.
 * - Nunca inventa especificações técnicas, compatibilidade, preços ou intervalos do fabricante.
 * - Gera um prompt completo em pt-BR pronto para ChatGPT, Gemini, Claude ou outras IAs externas.
 */
import {
  COMPATIBILITY,
  CONDITION,
  EQUIPMENT,
  INSPECTION_STATUS,
  ISSUE_STATUSES,
  MAINTENANCE_TYPE,
  MEDIA_PHASE,
  PRIORITY,
  PROJECT_PHASE,
  PROJECT_STATUS,
  PROJECT_TYPE,
  PURCHASE_STATUS,
  REMINDER_SOURCE,
  WISH_STATUSES,
  labelOf,
} from '../data/options';
import { PRODUCT_CATEGORIES } from '../data/productTemplates';
import { computeDashboardMetrics } from './dashboard';
import { classifyInspectionItem, formatItemDiagnosisSummary } from './inspection';
import { computePriceHistoryStats, totalEstimatedProductCents } from './products';
import { evaluateReminder, sortEvaluatedReminders } from './project-maintenance';
import {
  formatBRL,
  formatDate,
  formatKm,
  formatNumber,
  maintenanceTotalCents,
  slug,
  sumCents,
  todayISO,
} from './utils';
import type {
  AnalysisBudgetMode,
  AnalysisDepth,
  AnalysisDossierCategory,
  AnalysisDossierConfig,
  AnalysisInstallPref,
  AnalysisObjective,
  AnalysisPartsPref,
  AnalysisPriorityKey,
  AnalysisStyleKey,
  AppSettings,
  Expense,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaComparison,
  MediaRecord,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  Purchase,
  Reminder,
  Vehicle,
} from '../types';

export interface DossierOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

export const DOSSIER_CATEGORIES: DossierOption<AnalysisDossierCategory>[] = [
  {
    value: 'mecanica-manutencao',
    label: 'Mecânica e manutenção',
    description: 'Preventiva, corretiva, motor, arrefecimento, lubrificação, freios, suspensão, direção, pneus, elétrica e confiabilidade.',
  },
  {
    value: 'personalizacao',
    label: 'Personalização',
    description: 'Interior, exterior, bancos, painel, rodas, iluminação, pintura e estilos (original, discreto, esportivo, moderno).',
  },
  {
    value: 'audio-tecnologia',
    label: 'Áudio e tecnologia',
    description: 'Multimídia, alto-falantes, amplificadores, subwoofers, câmeras, sensores, conectividade e conveniência.',
  },
  {
    value: 'desempenho-dirigibilidade',
    label: 'Desempenho e dirigibilidade',
    description: 'Desempenho do motor, estabilidade, suspensão, frenagem, pneus e melhorias seguras/legais de condução.',
  },
  {
    value: 'produtos-acessorios',
    label: 'Produtos e acessórios',
    description: 'Peças originais vs. paralelas de qualidade, compatibilidade, fabricantes, preços e garantia.',
  },
  {
    value: 'projetos-melhorias',
    label: 'Projetos e melhorias',
    description: 'Priorização de tarefas, sequência de execução, dependências, peças, mão de obra e custo total.',
  },
  {
    value: 'completa',
    label: 'Análise completa do veículo',
    description: 'Avalia todas as categorias em conjunto, cruzando manutenção, segurança, conforto, tecnologia, estética e orçamento.',
  },
];

export const DOSSIER_OBJECTIVES: DossierOption<AnalysisObjective>[] = [
  { value: 'avaliacao-completa', label: 'Realizar avaliação completa do veículo' },
  { value: 'resolver-problema', label: 'Resolver um problema específico' },
  { value: 'melhorar-recurso', label: 'Melhorar um recurso existente' },
  { value: 'personalizar', label: 'Personalizar o veículo' },
  { value: 'planejar-futuro', label: 'Planejar melhorias futuras' },
  { value: 'comparar-alternativas', label: 'Comparar alternativas e produtos' },
];

export const DOSSIER_BUDGET_MODES: DossierOption<AnalysisBudgetMode>[] = [
  { value: 'nao-definido', label: 'Sem orçamento definido' },
  { value: 'maximo', label: 'Orçamento máximo total (R$)' },
  { value: 'faixa', label: 'Faixa de orçamento preferida (R$)' },
];

export const DOSSIER_PRIORITIES: DossierOption<AnalysisPriorityKey>[] = [
  { value: 'seguranca', label: 'Segurança' },
  { value: 'confiabilidade', label: 'Confiabilidade' },
  { value: 'manutencao', label: 'Manutenção' },
  { value: 'conforto', label: 'Conforto' },
  { value: 'tecnologia', label: 'Tecnologia' },
  { value: 'aparencia', label: 'Aparência' },
  { value: 'desempenho', label: 'Desempenho' },
  { value: 'custo-beneficio', label: 'Custo-benefício' },
];

export const DOSSIER_STYLES: DossierOption<AnalysisStyleKey>[] = [
  { value: 'original', label: 'Original / aparência de fábrica' },
  { value: 'discreto', label: 'Discreto' },
  { value: 'esportivo', label: 'Esportivo' },
  { value: 'moderno', label: 'Moderno' },
  { value: 'personalizado', label: 'Personalizado' },
  { value: 'sem-preferencia', label: 'Sem preferência' },
];

export const DOSSIER_PARTS_PREFS: DossierOption<AnalysisPartsPref>[] = [
  { value: 'originais', label: 'Peças originais do fabricante' },
  { value: 'paralelas-qualidade', label: 'Alternativas paralelas de qualidade' },
  { value: 'comparar-ambas', label: 'Ambas, com comparação' },
];

export const DOSSIER_INSTALL_PREFS: DossierOption<AnalysisInstallPref>[] = [
  { value: 'profissional', label: 'Instalação profissional' },
  { value: 'faca-voce-mesmo', label: 'Faça você mesmo quando tecnicamente adequado' },
  { value: 'comparar-ambas', label: 'Comparar ambas as opções' },
];

export const DOSSIER_DEPTHS: DossierOption<AnalysisDepth>[] = [
  { value: 'concisa', label: 'Concisa' },
  { value: 'detalhada', label: 'Detalhada' },
  { value: 'abrangente', label: 'Abrangente' },
];

export function createDefaultDossierConfig(): AnalysisDossierConfig {
  return {
    title: '',
    categories: ['completa'],
    objective: 'avaliacao-completa',
    budgetMode: 'nao-definido',
    budgetMax: null,
    budgetMin: null,
    budgetIncludesLabor: true,
    priorities: ['seguranca', 'confiabilidade', 'custo-beneficio'],
    style: 'sem-preferencia',
    partsPreference: 'comparar-ambas',
    installPreference: 'comparar-ambas',
    depth: 'detalhada',
    internetResearch: true,
    additionalInstructions: '',
    includeBudget: true,
    includeProjectCosts: false,
    includeMaintenanceCosts: false,
    includeProductPrices: false,
    includeSensitiveVehicleIds: false,
    selectedMediaIds: [],
  };
}

export interface DossierDataBundle {
  vehicle: Vehicle;
  settings: AppSettings;
  categories: InspectionCategory[];
  inspectionItems: InspectionItem[];
  projectItems: ProjectItem[];
  maintenance: MaintenanceRecord[];
  reminders: Reminder[];
  expenses: Expense[];
  products: Purchase[];
  productCategories: ProductCategory[];
  productComparisons: ProductComparison[];
  media: MediaRecord[];
  mediaComparisons: MediaComparison[];
  today?: string;
}

export interface GeneratedDossier {
  title: string;
  filename: string;
  generatedDate: string;
  markdown: string;
  charCount: number;
  selectedMediaCount: number;
  missingInfo: string[];
  sectionsIncluded: string[];
}

function optionLabel<T extends string>(list: DossierOption<T>[], value: T): string {
  return list.find((o) => o.value === value)?.label ?? value;
}

function productCatLabel(val: string | undefined, custom: ProductCategory[]): string {
  if (!val) return 'Sem categoria';
  return (
    PRODUCT_CATEGORIES.find((c) => c.value === val)?.label ??
    custom.find((c) => c.id === val || c.name === val)?.name ??
    val
  );
}

/** Gera nome de arquivo seguro e legível em português. */
export function makeDossierFilename(config: Pick<AnalysisDossierConfig, 'categories' | 'title'>, dateStr = todayISO()): string {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : todayISO();
  let topic = 'analise-completa';

  if (config.categories.includes('completa')) {
    topic = 'analise-completa';
  } else if (config.categories.length === 1) {
    const map: Record<AnalysisDossierCategory, string> = {
      'mecanica-manutencao': 'manutencao',
      personalizacao: 'personalizacao',
      'audio-tecnologia': 'audio-tecnologia',
      'desempenho-dirigibilidade': 'desempenho',
      'produtos-acessorios': 'produtos',
      'projetos-melhorias': 'projetos',
      completa: 'analise-completa',
    };
    topic = map[config.categories[0]] ?? 'analise';
  } else if (config.categories.length > 1) {
    const customSlug = slug(config.title || '').slice(0, 32);
    topic = customSlug || 'analise-personalizada';
  }

  const safeTopic = slug(topic).slice(0, 48) || 'analise';
  return `classic-garage-${safeTopic}-${safeDate}.md`;
}

function hasCategory(config: AnalysisDossierConfig, target: AnalysisDossierCategory): boolean {
  return config.categories.includes('completa') || config.categories.includes(target);
}

function formatBudgetSummary(config: AnalysisDossierConfig): string {
  if (config.budgetMode === 'maximo' && config.budgetMax !== null) {
    return `Orçamento máximo total: **${formatBRL(config.budgetMax)}** (${config.budgetIncludesLabor ? 'incluindo instalação e mão de obra' : 'apenas peças/produtos, sem mão de obra'}).`;
  }
  if (config.budgetMode === 'faixa' && (config.budgetMin !== null || config.budgetMax !== null)) {
    const min = config.budgetMin !== null ? formatBRL(config.budgetMin) : 'não informado';
    const max = config.budgetMax !== null ? formatBRL(config.budgetMax) : 'não informado';
    return `Faixa de orçamento preferida: **${min} a ${max}** (${config.budgetIncludesLabor ? 'incluindo instalação e mão de obra' : 'apenas peças/produtos, sem mão de obra'}).`;
  }
  return 'Orçamento **não definido**. **Não assuma orçamento ilimitado** — priorize custo-benefício e apresente faixas de investimento quando possível.';
}

/** Constrói o dossiê completo em Markdown (.md) 100% offline. */
export function buildAnalysisDossier(
  config: AnalysisDossierConfig,
  data: DossierDataBundle,
): GeneratedDossier {
  const todayStr = data.today ?? todayISO();
  const v = data.vehicle;
  const activeCats = config.categories.length > 0 ? config.categories : (['completa'] as AnalysisDossierCategory[]);
  const isComplete = activeCats.includes('completa');
  const title =
    config.title.trim() ||
    (isComplete
      ? `Dossiê de Análise Completa — ${v.make} ${v.model}${v.year ? ` ${v.year}` : ''}`
      : `Dossiê de Análise (${activeCats.map((c) => optionLabel(DOSSIER_CATEGORIES, c)).join(', ')}) — ${v.make} ${v.model}${v.year ? ` ${v.year}` : ''}`);
  const filename = makeDossierFilename({ ...config, categories: activeCats }, todayStr);
  const analysisId = `CG-${todayStr.replace(/-/g, '')}-${slug(activeCats[0] || 'completa').slice(0, 8).toUpperCase()}`;

  const sections: string[] = [];
  const sectionsIncluded: string[] = [];
  const missingInfo: string[] = [];
  const needsProVerification: string[] = [];

  const metrics = computeDashboardMetrics({
    vehicle: v,
    categories: data.categories,
    items: data.inspectionItems,
    projectItems: data.projectItems,
    expenses: data.expenses,
    reminders: data.reminders,
    activities: [],
    settings: data.settings,
    today: todayStr,
  });

  const catMap = new Map(data.categories.map((c) => [c.id, c.name]));

  // 1–3. Cabeçalho, data de geração e identificação
  sections.push(
    [
      `# ${title}`,
      '',
      `- **Data de geração:** ${formatDate(todayStr)} (\`${todayStr}\`)`,
      `- **Identificação da análise:** \`${analysisId}\``,
      `- **Aplicativo:** Classic Garage (mercado e legislação brasileiros — pt-BR)`,
      `- **Aviso temporal:** As informações abaixo refletem exclusivamente os registros locais do aplicativo na data de geração. Confirme disponibilidade, preços e normas vigentes antes de agir.`,
    ].join('\n'),
  );
  sectionsIncluded.push('Identificação');

  // 4. Objetivo
  sections.push(
    [
      '## 1. Objetivo da análise',
      '',
      `- **Objetivo principal:** ${optionLabel(DOSSIER_OBJECTIVES, config.objective)}`,
      config.additionalInstructions.trim()
        ? `- **Instruções e dúvidas específicas do proprietário:**\n  ${config.additionalInstructions.trim().replace(/\n/g, '\n  ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
  sectionsIncluded.push('Objetivo');

  // 5. Categorias selecionadas
  sections.push(
    [
      '## 2. Categorias selecionadas',
      '',
      ...activeCats.map((c) => {
        const opt = DOSSIER_CATEGORIES.find((o) => o.value === c);
        return `- **${opt?.label ?? c}:** ${opt?.description ?? ''}`;
      }),
    ].join('\n'),
  );
  sectionsIncluded.push('Categorias');

  // 6. Preferências do proprietário
  sections.push(
    [
      '## 3. Preferências do proprietário',
      '',
      `- **Prioridades:** ${config.priorities.length ? config.priorities.map((p) => optionLabel(DOSSIER_PRIORITIES, p)).join(', ') : 'Não especificadas'}`,
      `- **Estilo preferido:** ${optionLabel(DOSSIER_STYLES, config.style)}`,
      `- **Preferência de peças:** ${optionLabel(DOSSIER_PARTS_PREFS, config.partsPreference)}`,
      `- **Preferência de instalação:** ${optionLabel(DOSSIER_INSTALL_PREFS, config.installPreference)}`,
      `- **Profundidade da análise:** ${optionLabel(DOSSIER_DEPTHS, config.depth)}`,
      `- **Pesquisa na internet:** ${config.internetResearch ? 'ATIVADA (pesquisar fontes brasileiras, documentação oficial e preços atuais com links)' : 'DESATIVADA (analisar apenas com base no contexto local e conhecimento técnico geral, sem alegar preços ou URLs atuais)'}`,
    ].join('\n'),
  );
  sectionsIncluded.push('Preferências');

  // 7. Orçamento e restrições financeiras
  if (config.includeBudget || config.budgetMode !== 'nao-definido') {
    sections.push(
      [
        '## 4. Orçamento e restrições financeiras',
        '',
        formatBudgetSummary(config),
      ].join('\n'),
    );
    sectionsIncluded.push('Orçamento');
  }

  // 8. Perfil do veículo (distinguindo confirmado vs ausente)
  const confirmedLines: string[] = [];
  const addProfileField = (label: string, value: string | null | undefined, requiredHint?: string) => {
    if (value && value.trim()) confirmedLines.push(`- **${label}:** ${value.trim()}`);
    else {
      confirmedLines.push(`- **${label}:** *Não informado*`);
      if (requiredHint) missingInfo.push(requiredHint);
    }
  };

  addProfileField('Marca', v.make, 'Marca do veículo não informada.');
  addProfileField('Modelo', v.model, 'Modelo do veículo não informado.');
  addProfileField(
    'Ano / Modelo',
    v.year ? (v.modelYear && v.modelYear !== v.year ? `${v.year}/${v.modelYear}` : String(v.year)) : '',
    'Ano de fabricação/modelo não informado.',
  );
  addProfileField('Versão', v.version, 'Versão do veículo não confirmada (não assumir equipamentos de fábrica).');
  addProfileField('Motorização', v.engine, 'Motorização não confirmada (essencial para peças e intervalos de manutenção).');
  addProfileField('Combustível', v.fuel, 'Tipo de combustível não confirmado.');
  addProfileField('Câmbio', v.transmission, 'Câmbio não confirmado.');
  addProfileField('Cor', v.color);
  addProfileField(
    'Quilometragem atual (relatada pelo proprietário)',
    v.mileage !== null ? formatKm(v.mileage) : '',
    'Quilometragem atual não informada.',
  );

  if (config.includeSensitiveVehicleIds) {
    confirmedLines.push(`- **Placa (incluída por opção explícita):** ${v.plate || 'Não informada'}`);
    confirmedLines.push(`- **Chassi / VIN (incluído por opção explícita):** ${v.vin || 'Não informado'}`);
    confirmedLines.push(`- **RENAVAM (incluído por opção explícita):** ${v.renavam || 'Não informado'}`);
  }

  const presentEq = v.equipment.map((id) => labelOf(EQUIPMENT, id)).filter((l) => l !== '—');
  const missingEq = v.missingEquipment.map((id) => labelOf(EQUIPMENT, id)).filter((l) => l !== '—');

  const profileBlock = [
    '# PARTE A — DADOS DO VEÍCULO (Contexto Local Registrado)',
    '',
    '## 5. Perfil do veículo',
    '',
    '### Informações registradas localmente',
    ...confirmedLines,
  ];
  if (presentEq.length) {
    profileBlock.push('', '### Equipamentos confirmados no veículo', ...presentEq.map((e) => `- ${e}`));
  }
  if (missingEq.length) {
    profileBlock.push('', '### Equipamentos confirmados como ausentes', ...missingEq.map((e) => `- ${e}`));
  }
  if (v.notes.trim()) {
    profileBlock.push('', '### Observações relatadas pelo proprietário', v.notes.trim());
  }
  sections.push(profileBlock.join('\n'));
  sectionsIncluded.push('Perfil do veículo');

  // 9. Condição atual
  const condLines: string[] = [];
  if (v.condition) condLines.push(`- **Estado geral (relatado):** ${labelOf(CONDITION, v.condition)}`);
  if (v.projectPhase) condLines.push(`- **Fase atual do projeto:** ${labelOf(PROJECT_PHASE, v.projectPhase)}`);
  if (metrics.inspection.total > 0) {
    condLines.push(
      `- **Progresso das inspeções:** ${metrics.inspection.evaluated} de ${metrics.inspection.applicable} itens aplicáveis avaliados (${metrics.inspection.completionPct}%).`,
      `- **Situação resumida:** ${metrics.inspection.ok} em bom estado/concluídos · ${metrics.inspection.issues} pendência(s)/reparo(s) (${metrics.inspection.highPriorityIssues} crítica(s) ou alta(s)) · ${metrics.inspection.wishes} desejo(s) de melhoria.`,
    );
  }
  if (condLines.length > 0) {
    sections.push(['## 6. Condição atual do veículo', '', ...condLines].join('\n'));
    sectionsIncluded.push('Condição atual');
  }

  // 10. Histórico de manutenção e lembretes
  const wantMaint =
    isComplete ||
    hasCategory(config, 'mecanica-manutencao') ||
    hasCategory(config, 'desempenho-dirigibilidade') ||
    hasCategory(config, 'projetos-melhorias');

  if (wantMaint && (data.maintenance.length > 0 || data.reminders.length > 0)) {
    const maintLines: string[] = ['## 7. Histórico de manutenção e lembretes', ''];
    const completed = [...data.maintenance]
      .filter((m) => (m.status ?? 'concluida') === 'concluida')
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    const planned = [...data.maintenance]
      .filter((m) => m.status === 'planejada')
      .sort((a, b) => (a.date < b.date ? 1 : -1));

    if (completed.length > 0) {
      maintLines.push(`### Serviços realizados (histórico registrado — exibindo ${Math.min(20, completed.length)} de ${completed.length})`);
      for (const m of completed.slice(0, 20)) {
        const total = maintenanceTotalCents(m);
        const costParts: string[] = [];
        if (config.includeMaintenanceCosts) {
          if (m.partsCost !== null) costParts.push(`Peças: ${formatBRL(m.partsCost)}`);
          if (m.laborCost !== null) costParts.push(`M.O.: ${formatBRL(m.laborCost)}`);
          if (total !== null) costParts.push(`Total: ${formatBRL(total)}`);
        }
        maintLines.push(
          `- **${formatDate(m.date)}** (${m.mileage !== null ? formatKm(m.mileage) : 'km não informado'}): ${m.description || labelOf(MAINTENANCE_TYPE, m.type)}${m.parts ? ` | Peças: ${m.parts}` : ''}${m.provider ? ` | Local: ${m.provider}` : ''}${m.warranty ? ` | Garantia: ${m.warranty}` : ''}${costParts.length ? ` | ${costParts.join(' · ')}` : ''}${m.notes?.trim() ? ` — *${m.notes.trim()}*` : ''}`,
        );
      }
      maintLines.push('');
    } else {
      missingInfo.push('Nenhum serviço de manutenção concluído registrado no histórico.');
    }

    if (planned.length > 0) {
      maintLines.push('### Manutenções planejadas / pendentes');
      for (const m of planned.slice(0, 15)) {
        maintLines.push(
          `- ${m.description || labelOf(MAINTENANCE_TYPE, m.type)} (previsto para ${formatDate(m.date)})${m.notes ? ` — ${m.notes}` : ''}`,
        );
      }
      maintLines.push('');
    }

    const activeReminders = sortEvaluatedReminders(
      data.reminders
        .filter((r) => r.active)
        .map((r) => evaluateReminder(r, v.mileage, data.settings, todayStr)),
    );
    if (activeReminders.length > 0) {
      const statusText: Record<string, string> = {
        atrasado: 'ATRASADO',
        proximo: 'PRÓXIMO',
        'em-dia': 'Em dia',
        'sem-base': 'Sem base suficiente',
      };
      maintLines.push('### Lembretes configurados');
      for (const er of activeReminders.slice(0, 20)) {
        maintLines.push(
          `- **${er.reminder.title}** [${statusText[er.status] ?? er.status}] — origem: ${labelOf(REMINDER_SOURCE, er.reminder.source)}${er.nextDate ? ` · próx. data: ${formatDate(er.nextDate)}` : ''}${er.nextKm !== null ? ` · próx. km: ${formatKm(er.nextKm)}` : ''}${er.reminder.sourceNote ? ` (${er.reminder.sourceNote})` : ''}`,
        );
        if (er.status === 'atrasado') {
          needsProVerification.push(`Lembrete atrasado: "${er.reminder.title}" (avaliar em oficina).`);
        }
      }
    }

    sections.push(maintLines.join('\n').trim());
    sectionsIncluded.push('Manutenção e lembretes');
  } else if (wantMaint) {
    missingInfo.push('Nenhum registro de manutenção ou lembrete cadastrado localmente.');
  }

  // 11. Achados de inspeção (apenas avaliados com relevância)
  const catKeyMap = new Map(data.categories.map((c) => [c.id, c.key]));
  const relevantItems = data.inspectionItems.filter((i) => {
    const b = classifyInspectionItem(i, catKeyMap.get(i.categoryId)).bucket;
    return b === 'issue' || b === 'wish' || b === 'in-progress';
  });
  if (relevantItems.length > 0) {
    const issues = relevantItems.filter((i) => classifyInspectionItem(i, catKeyMap.get(i.categoryId)).bucket === 'issue');
    const wishes = relevantItems.filter((i) => classifyInspectionItem(i, catKeyMap.get(i.categoryId)).bucket === 'wish');
    const running = relevantItems.filter((i) => classifyInspectionItem(i, catKeyMap.get(i.categoryId)).bucket === 'in-progress');

    const inspLines: string[] = ['## 8. Achados de inspeção', ''];
    if (issues.length > 0) {
      inspLines.push(`### Pendências / reparos relatados (${issues.length} registro(s))`);
      for (const i of issues.slice(0, 30)) {
        const prio = i.priority ? ` | Prioridade: ${labelOf(PRIORITY, i.priority)}` : '';
        const detail = [i.description.trim(), i.notes.trim()].filter(Boolean).join(' — ');
        const diag = formatItemDiagnosisSummary(i, catKeyMap.get(i.categoryId));
        inspLines.push(
          `- **${i.name}** (${catMap.get(i.categoryId) ?? 'Área'}): ${diag}${prio}${i.inspectedAt ? ` | Data: ${formatDate(i.inspectedAt)}` : ''}${detail ? ` — *${detail}*` : ''}`,
        );
        if (i.priority === 'critica' || i.priority === 'alta' || i.status === 'inspecionar') {
          needsProVerification.push(`Item de inspeção "${i.name}": ${diag}.`);
        }
      }
      inspLines.push('');
    }
    if (running.length > 0) {
      inspLines.push(`### Itens em andamento (${running.length})`);
      for (const i of running.slice(0, 15)) {
        inspLines.push(`- **${i.name}** (${catMap.get(i.categoryId) ?? 'Área'})${i.notes ? ` — ${i.notes.trim()}` : ''}`);
      }
      inspLines.push('');
    }
    if (wishes.length > 0 && (isComplete || hasCategory(config, 'personalizacao') || hasCategory(config, 'audio-tecnologia'))) {
      inspLines.push(`### Desejos de personalização / instalação (${wishes.length})`);
      for (const i of wishes.slice(0, 20)) {
        inspLines.push(`- **${i.name}** (${catMap.get(i.categoryId) ?? 'Área'}): ${labelOf(INSPECTION_STATUS, i.status)}${i.notes ? ` — ${i.notes.trim()}` : ''}`);
      }
    }
    sections.push(inspLines.join('\n').trim());
    sectionsIncluded.push('Inspeções');
  } else if (metrics.inspection.evaluated === 0) {
    missingInfo.push('Nenhum item de inspeção foi avaliado ainda (falta de registro não indica defeito nem boa condição).');
  }

  // 12. Projetos existentes
  const wantProjects =
    isComplete ||
    hasCategory(config, 'projetos-melhorias') ||
    hasCategory(config, 'personalizacao') ||
    hasCategory(config, 'mecanica-manutencao');

  if (wantProjects && data.projectItems.length > 0) {
    const projLines: string[] = ['## 9. Projetos e tarefas existentes', ''];
    const projMap = new Map(data.projectItems.map((p) => [p.id, p.title]));
    for (const p of data.projectItems.slice(0, 30)) {
      const costInfo =
        config.includeProjectCosts && (p.estimatedCost !== null || p.actualCost !== null)
          ? ` | Est.: ${formatBRL(p.estimatedCost)} / Real: ${formatBRL(p.actualCost)}`
          : '';
      const deps = p.dependsOn.length
        ? ` | Depende de: ${p.dependsOn.map((id) => projMap.get(id) ?? 'tarefa removida').join(', ')}`
        : '';
      const extraMeta = [
        p.plannedDate ? `Prazo: ${formatDate(p.plannedDate)}` : '',
        p.supplier?.trim() ? `Fornecedor/Oficina: ${p.supplier.trim()}` : '',
      ].filter(Boolean);
      projLines.push(
        `- **${p.title}** (${labelOf(PROJECT_TYPE, p.type)} · ${labelOf(PROJECT_STATUS, p.status)} · Prioridade: ${labelOf(PRIORITY, p.priority)})${extraMeta.length ? ` | ${extraMeta.join(' · ')}` : ''}${costInfo}${deps}${p.description ? ` — ${p.description.trim()}` : ''}${p.notes?.trim() ? ` | Notas: ${p.notes.trim()}` : ''}`,
      );
    }
    sections.push(projLines.join('\n'));
    sectionsIncluded.push('Projetos');
  }

  // 13. Produtos pesquisados e comparações
  const wantProducts =
    isComplete ||
    hasCategory(config, 'produtos-acessorios') ||
    hasCategory(config, 'audio-tecnologia') ||
    hasCategory(config, 'personalizacao');

  if (wantProducts && data.products.length > 0) {
    const prodLines: string[] = ['## 10. Pesquisa e comparação de produtos', ''];
    const prodMap = new Map(data.products.map((p) => [p.id, p]));
    for (const p of data.products.slice(0, 25)) {
      const est = totalEstimatedProductCents(p);
      const pricePart = config.includeProductPrices && est !== null ? ` | Custo est.: ${formatBRL(est)}` : '';
      const compatPart = `${labelOf(COMPATIBILITY, p.compatibility)}${p.compatibilitySource ? ` (fonte: ${p.compatibilitySource})` : ''}`;
      prodLines.push(
        `- **${p.name}**${p.brand || p.model ? ` (${[p.brand, p.model].filter(Boolean).join(' ')})` : ''} — ${productCatLabel(p.category, data.productCategories)} | Status: ${labelOf(PURCHASE_STATUS, p.status)} | Compatibilidade: ${compatPart}${p.store ? ` | Loja: ${p.store}` : ''}${p.warranty ? ` | Garantia: ${p.warranty}` : ''}${pricePart}${p.chosen ? ' | **Selecionado**' : ''}`,
      );
      const filledSpecs = (p.specs ?? []).filter((s) => s.value.trim());
      if (filledSpecs.length > 0) {
        prodLines.push(`  - Especificações informadas: ${filledSpecs.map((s) => `${s.label}: ${s.value}${s.unit ? ' ' + s.unit : ''}`).join('; ')}`);
      }
      if (p.adaptations?.trim() || p.requiredModifications?.trim() || p.limitations?.trim()) {
        const reqs = [
          p.adaptations?.trim() ? `Adaptações: ${p.adaptations.trim()}` : '',
          p.requiredModifications?.trim() ? `Modificações: ${p.requiredModifications.trim()}` : '',
          p.limitations?.trim() ? `Limitações: ${p.limitations.trim()}` : '',
        ].filter(Boolean);
        prodLines.push(`  - Instalação/limitações: ${reqs.join(' | ')}`);
      }
      if (p.pros?.trim() || p.cons?.trim()) {
        const pc = [
          p.pros?.trim() ? `Prós: ${p.pros.trim()}` : '',
          p.cons?.trim() ? `Contras: ${p.cons.trim()}` : '',
        ].filter(Boolean);
        prodLines.push(`  - Avaliação do dono: ${pc.join(' | ')}`);
      }
      if (config.includeProductPrices && (p.priceHistory?.length ?? 0) > 0) {
        const stats = computePriceHistoryStats(p.priceHistory);
        prodLines.push(
          `  - Histórico de preços registrado (${stats.count}): menor ${formatBRL(stats.lowestCents)}, maior ${formatBRL(stats.highestCents)}, mais recente ${formatBRL(stats.latestCents)}.`,
        );
      }
    }
    if (data.productComparisons.length > 0) {
      prodLines.push('', '### Comparações salvas');
      for (const cmp of data.productComparisons.slice(0, 10)) {
        const names = cmp.productIds.map((id) => prodMap.get(id)?.name ?? 'produto removido').join(' vs. ');
        prodLines.push(`- **${cmp.title}:** ${names}${cmp.notes ? ` — ${cmp.notes}` : ''}`);
      }
    }
    sections.push(prodLines.join('\n'));
    sectionsIncluded.push('Produtos e comparações');
  }

  // 14. Contexto financeiro relevante (SOMENTE se explicitamente autorizado)
  const financeAuthorized =
    config.includeBudget || config.includeMaintenanceCosts || config.includeProjectCosts || config.includeProductPrices;

  if (financeAuthorized) {
    const finLines: string[] = [
      '## 11. Contexto financeiro autorizado',
      '',
      '*Nota de privacidade: dados de contas bancárias, números de cartão e lançamentos sem relação direta não são incluídos neste dossiê.*',
    ];
    if (config.includeBudget && data.settings.budgetTotal !== null) {
      finLines.push(`- **Orçamento total configurado no app:** ${formatBRL(data.settings.budgetTotal)}`);
    }
    if (config.includeBudget && data.settings.budgetMonthly !== null) {
      finLines.push(`- **Orçamento mensal configurado no app:** ${formatBRL(data.settings.budgetMonthly)}`);
    }
    if (config.includeMaintenanceCosts && data.maintenance.length > 0) {
      const mTotal = sumCents(data.maintenance.map((m) => maintenanceTotalCents(m)));
      finLines.push(`- **Total registrado em manutenções:** ${formatBRL(mTotal)} (${formatNumber(data.maintenance.length)} registro(s))`);
    }
    if (config.includeProjectCosts && data.projectItems.length > 0) {
      const pOpen = data.projectItems.filter((p) => p.status !== 'concluido' && p.status !== 'desisti');
      finLines.push(`- **Estimativa total de projetos em aberto:** ${formatBRL(sumCents(pOpen.map((p) => p.estimatedCost)))}`);
    }
    if (config.includeProductPrices && data.products.length > 0) {
      finLines.push(`- **Total de produtos pesquisados no recorte:** ${formatNumber(data.products.length)} item(ns) com valores individuais listados acima.`);
    }
    if (finLines.length > 3) {
      sections.push(finLines.join('\n'));
      sectionsIncluded.push('Contexto financeiro');
    }
  }

  // 15. Mídia selecionada (sem links quebrados — aviso de anexo separado)
  const mediaById = new Map(data.media.map((m) => [m.id, m]));
  const selectedMedia = config.selectedMediaIds
    .map((id) => mediaById.get(id))
    .filter((m): m is MediaRecord => Boolean(m));

  if (selectedMedia.length > 0) {
    const mediaLines: string[] = [
      '## 12. Imagens selecionadas para anexo separado',
      '',
      '> **Importante:** Arquivos Markdown não embutem imagens locais do IndexedDB. Ao enviar este arquivo `.md` para a IA externa, **anexe manualmente** as imagens correspondentes abaixo.',
      '',
    ];
    selectedMedia.forEach((m, idx) => {
      const desc = m.description.trim() || m.name || 'Sem descrição';
      const cmp = data.mediaComparisons.find((c) => c.beforeMediaId === m.id || c.afterMediaId === m.id);
      mediaLines.push(
        `${idx + 1}. **${m.name}** — ${desc} | Data: ${formatDate(m.takenAt)} | Etapa: ${labelOf(MEDIA_PHASE, m.phase)}${m.notes ? ` | Notas: ${m.notes.trim()}` : ''}${cmp ? ` | Comparação: "${cmp.title}"` : ''}`,
      );
    });
    sections.push(mediaLines.join('\n'));
    sectionsIncluded.push('Mídia selecionada');
  }

  // 16. Limitações e informações ausentes
  const uniqueMissing = [...new Set(missingInfo)];
  const uniquePro = [...new Set(needsProVerification)];
  if (uniqueMissing.length > 0 || uniquePro.length > 0) {
    const limLines: string[] = ['## 13. Limitações conhecidas e informações ausentes', ''];
    if (uniqueMissing.length > 0) {
      limLines.push('### Informações ausentes localmente');
      for (const m of uniqueMissing) limLines.push(`- ${m}`);
      limLines.push('');
    }
    if (uniquePro.length > 0) {
      limLines.push('### Pontos que exigem verificação profissional presencial');
      for (const p of uniquePro) limLines.push(`- ${p}`);
    }
    sections.push(limLines.join('\n').trim());
    sectionsIncluded.push('Limitações e pendências');
  }

  // PARTE B — INSTRUÇÕES PARA A IA EXTERNA (Metodologia em 3 etapas + Prompt)
  const vehicleHeading = [v.make, v.model, v.version || '', v.year ? String(v.year) : '']
    .filter(Boolean)
    .join(' ')
    .trim();

  // 17. Requisitos de pesquisa
  sections.push(
    [
      '# PARTE B — INSTRUÇÕES PARA A IA EXTERNA',
      '',
      '## 14. Requisitos de pesquisa e verificação de fontes',
      '',
      config.internetResearch
        ? [
            '- **Pesquisa na internet: ATIVADA.** Utilize suas ferramentas de busca na web disponíveis antes de redigir as recomendações.',
            '- **Especificações técnicas oficiais primeiro:** consulte o **manual do proprietário** e a documentação oficial Chevrolet/GM antes de recomendar manutenção. Sempre que aplicável, verifique: viscosidade, norma API/ACEA e capacidade exata de óleo (**incluindo filtro**); intervalos por tempo e quilometragem; especificação e intervalo do fluido de freio; especificação, concentração e intervalo do fluido de arrefecimento; especificações e intervalo da correia dentada e tensor; medida dos pneus e índices de carga/velocidade; especificação de velas e componentes de ignição. Nunca assuma valores com base apenas em anúncio de loja ou listagem genérica.',
            '- **Verificação de produtos e preços:** informe fabricante, nome exato e código da peça (*part number*) quando disponível. Use **página direta do produto** (não apenas página de busca ou categoria) e confirme que a página corresponde ao item descrito. Diferencie **preço verificado** de **estimativa**, inclua a **data de acesso** e rotule preços não confirmados como *indisponível* ou *estimado*.',
            '- **Alternativas reais:** compare duas alternativas somente quando ambas puderem ser verificadas; caso contrário, apresente uma opção verificada e explique a limitação.',
            '- **Ordem de prioridade das fontes:** (1) manual do proprietário / documentação oficial Chevrolet/GM, (2) documentação técnica dos fabricantes de peças/produtos, (3) fornecedores automotivos brasileiros confiáveis, (4) fabricantes estabelecidos de autopeças, (5) publicações automotivas respeitáveis e (6) referências técnicas relevantes.',
            '- **Compatibilidade conservadora:** apenas coincidência de modelo/ano não basta para classificar peça mecânica como **Confirmada**. Quando a fonte não comprovar aplicação exata, declare isso explicitamente.',
            '- **Nunca invente** URLs, códigos de peça, preços, especificações, disponibilidade comercial ou avaliações.',
            '- **Se não houver acesso à web neste ambiente:** divulgue a limitação com clareza logo no início e **prossiga com a análise técnica útil** usando apenas o dossiê e conhecimento consolidado — nunca finja ter pesquisado e nunca use o bloqueio de pesquisa como desculpa para abandonar recomendações técnicas.',
          ].join('\n')
        : [
            '- **Pesquisa na internet: DESATIVADA pelo proprietário.**',
            '- Trabalhe com base neste dossiê e em conhecimento técnico consolidado, sem afirmar preços atuais, links ou disponibilidade comercial.',
            '- Divulgue claramente quais itens dependem de pesquisa externa (código de peça, preço de mercado, norma atualizada).',
          ].join('\n'),
    ].join('\n'),
  );
  sectionsIncluded.push('Requisitos de pesquisa');

  // 18. Segurança e legislação brasileira
  sections.push(
    [
      '## 15. Requisitos de segurança e legislação brasileira',
      '',
      '- Priorize sempre **segurança, confiabilidade, legalidade e compatibilidade** acima de estética ou desempenho.',
      '- **Nunca** recomende desativar sistemas de segurança, remover equipamentos obrigatórios ou realizar modificações ilegais/inseguras.',
      '- Para qualquer afirmação legal ou regulatória, priorize **fontes oficiais atuais**: **CTB**, resoluções vigentes do **CONTRAN**, orientações da **SENATRAN** e normas do **DETRAN** estadual (autorização prévia, inspeção, CSV, atualização documental).',
      '- Verifique se a resolução ou artigo citado realmente sustenta a afirmação. **Nunca invente multas, pontos na carteira, exigências administrativas ou exceções legais.**',
      '- Quando a regra vigente não puder ser verificada com segurança, declare isso explicitamente e evite apresentar informação legal incerta como fato.',
      '- Indique com clareza todos os serviços que exigem **mecânico qualificado ou instalador especializado**.',
      '- Em análises de imagem, **descreva apenas o que é visível**, nunca diagnostique falhas mecânicas internas por foto e nunca garanta segurança veicular apenas por imagem.',
    ].join('\n'),
  );
  sectionsIncluded.push('Segurança e legislação');

  // 19. Estrutura esperada da resposta (17 seções, adaptadas às categorias selecionadas)
  sections.push(
    [
      '## 16. Estrutura esperada do relatório final',
      '',
      'Adapte a profundidade às categorias selecionadas na Seção 2 (**não force seções irrelevantes** apenas para preencher espaço):',
      '',
      '1. Resumo executivo',
      '2. Informações do veículo e limitações conhecidas',
      '3. Avaliação da condição atual',
      '4. Avaliação de segurança',
      '5. Recomendações de manutenção',
      '6. Melhorias de confiabilidade',
      '7. Conforto e personalização',
      '8. Tecnologia e áudio',
      '9. Desempenho e dirigibilidade',
      '10. Comparações de produtos',
      '11. Avaliação de compatibilidade',
      '12. Custos estimados (peças e mão de obra separados)',
      '13. Plano de ação imediato e de curto prazo',
      '14. Plano de ação de médio prazo',
      '15. Projetos de longo prazo',
      '16. Informações ausentes e perguntas para esclarecimento',
      '17. Fontes e referências (URLs diretas)',
    ].join('\n'),
  );
  sectionsIncluded.push('Estrutura esperada');

  // 20. Prompt completo pronto para colar/enviar à IA externa (Metodologia em 3 etapas)
  const selectedCatNames = activeCats.map((c) => optionLabel(DOSSIER_CATEGORIES, c)).join(', ');
  const promptText = [
    '## 17. Prompt completo pronto para IA externa',
    '',
    '```text',
    `Atue como um consultor técnico automotivo sênior e pesquisador especializado no mercado brasileiro e na legislação de trânsito do Brasil.`,
    '',
    `Sua tarefa é gerar uma análise ${optionLabel(DOSSIER_DEPTHS, config.depth).toLowerCase()}, baseada em evidências e altamente acionável, para o meu ${vehicleHeading || 'veículo'} (dossiê gerado em ${formatDate(todayStr)}), cobrindo as categorias: ${selectedCatNames}.`,
    '',
    `=== DISTINÇÃO OBRIGATÓRIA DE EVIDÊNCIAS ===`,
    `Em toda a resposta, diferencie claramente:`,
    `- Informação confirmada no veículo`,
    `- Informação relatada pelo proprietário`,
    `- Registro histórico (manutenções/inspeções anteriores)`,
    `- Informação ausente (nunca trate falta de registro como defeito ou bom estado)`,
    `- Suposição técnica que ainda exige verificação`,
    `- Achado de pesquisa externa (com fonte)`,
    `A condição do veículo só pode ser inferida a partir dos registros reais da Parte A. Nunca invente defeitos, histórico, quilometragem, motor, câmbio ou equipamentos de fábrica.`,
    '',
    `=== ESPECIFICAÇÕES TÉCNICAS OFICIAIS PRIMEIRO ===`,
    `- Antes de recomendar manutenção, consulte o manual do proprietário e a documentação oficial do fabricante.`,
    `- Sempre que aplicável, verifique: viscosidade, especificação API/ACEA e capacidade exata de óleo (incluindo filtro); intervalos por tempo e quilometragem; especificação e intervalo do fluido de freio; especificação, concentração e intervalo do fluido de arrefecimento; especificações e intervalo da correia dentada e tensor; medida de pneus e índices de carga/velocidade; especificação de velas e componentes de ignição.`,
    `- Nunca assuma especificação apenas por listagem genérica de modelo ou anúncio de loja.`,
    `- Se não conseguir acessar a documentação oficial, declare explicitamente que a especificação não pôde ser confirmada e NÃO invente valores.`,
    '',
    `=== HISTÓRICO AUSENTE NÃO SIGNIFICA TROCA AUTOMÁTICA ===`,
    `Classifique obrigatoriamente cada item de manutenção em uma das quatro categorias abaixo:`,
    `- Inspeção necessária: condição ou status de manutenção desconhecido.`,
    `- Substituição recomendada: há evidência de desgaste, falha, contaminação ou intervalo vencido.`,
    `- Substituição preventiva por precaução: não há registro confiável e o intervalo ou limite por tempo pode ter sido excedido (explique o motivo e a incerteza).`,
    `- Melhoria opcional: item não necessário para restaurar segurança ou confiabilidade.`,
    `- NUNCA trate histórico vazio como prova de que todos os componentes estão gastos, defeituosos ou vencidos.`,
    `- NUNCA recomende trocar peças apenas por idade ou falta de registro: explique primeiro o que deve ser inspecionado e qual evidência justifica a troca.`,
    '',
    `=== METODOLOGIA EM 3 ETAPAS ===`,
    '',
    `ETAPA 1 — AVALIAÇÃO DO VEÍCULO`,
    `- Analise todos os registros disponíveis na Parte A.`,
    `- Identifique incertezas ligadas à segurança e lacunas técnicas relevantes.`,
    `- Avalie registros de inspeção e manutenção, separando problemas confirmados de possíveis pontos de atenção.`,
    `- Explique claramente o que já pode ser recomendado agora e o que depende de informação adicional ou inspeção física.`,
    `- NÃO interrompa a análise inteira por causa de dados ausentes.`,
    '',
    `ETAPA 2 — PESQUISA E RECOMENDAÇÕES`,
    config.internetResearch
      ? `- USE ativamente sua capacidade de busca na web para pesquisar soluções aplicáveis no mercado brasileiro (priorizando documentação oficial Chevrolet/GM, documentação técnica de fabricantes, fabricantes consolidados de autopeças, fornecedores brasileiros confiáveis e publicações especializadas).`
      : `- A pesquisa na internet está desativada pelo proprietário. Baseie-se no dossiê e em conhecimento técnico consolidado, indicando com clareza tudo o que depende de cotação ou confirmação externa.`,
    `- Para cada recomendação relevante dentro das categorias selecionadas, forneça TODOS os 16 pontos abaixo:`,
    `  1. Nome da recomendação`,
    `  2. Aplicação exata ou problema abordado`,
    `  3. Justificativa técnica`,
    `  4. Benefício esperado`,
    `  5. Prioridade (Crítica, Alta, Média ou Baixa)`,
    `  6. Alternativas original e paralela de qualidade (quando disponíveis e verificadas)`,
    `  7. Fabricante, nome do produto e código/part number exato (quando verificado)`,
    `  8. Status de compatibilidade (Confirmada, Provável, Desconhecida ou Incompatível) e evidência`,
    `  9. Custo estimado de peças/produto (informe se é verificado com data de acesso ou estimado/indisponível)`,
    `  10. Custo estimado de instalação/mão de obra`,
    `  11. Complexidade de instalação (e se exige profissional qualificado)`,
    `  12. Riscos e desvantagens`,
    `  13. Requisitos legais aplicáveis (fontes oficiais: CTB, CONTRAN, SENATRAN, DETRAN/CSV)`,
    `  14. Fontes verificadas e URL direta da página do produto/documento (com data de acesso)`,
    `  15. Informações faltantes`,
    `  16. Próxima ação recomendada`,
    `- VERIFICAÇÃO DE PRODUTOS E PREÇOS: forneça link direto para a página do produto (NUNCA apenas página de busca ou listagem de categoria) e confirme que o link corresponde exatamente ao item descrito. Se não houver fonte direta verificada, mencione o produto apenas como referência não verificada (nunca como opção de compra confirmada). Nunca fabrique disponibilidade, preços, códigos, URLs ou alegações de vendedor.`,
    `- Compare 2 alternativas reais somente quando ambas puderem ser verificadas; caso contrário, apresente 1 opção verificada e explique a limitação.`,
    `- COMPATIBILIDADE CONSERVADORA: apenas coincidência de modelo/ano NÃO basta para classificar peça mecânica como "Confirmada". Quando faltar motor, câmbio, ABS, opcionais, aro ou outro dado relevante, diga exatamente o que conferir antes da compra. Nunca reutilize uma motorização suposta como fato confirmado em outra seção do relatório. Nunca apresente compatibilidade "Provável" como "Confirmada".`,
    '',
    `ETAPA 3 — PLANO DE EXECUÇÃO`,
    `- Organize as recomendações em: (a) Ações imediatas de segurança, (b) Curto prazo, (c) Médio prazo, (d) Projetos de longo prazo e (e) Melhorias opcionais.`,
    `- Para cada ação, informe prioridade, faixa de custo estimada (quando houver base confiável), dependências (o que precisa ser feito antes) e se exige instalação/oficina especializada.`,
    '',
    `=== REGRAS ANTI-SUPERFICIALIDADE (OBRIGATÓRIAS) ===`,
    `- PROIBIDO dar conselhos genéricos como "melhore a suspensão", "faça manutenção preventiva" ou "atualize o som" sem especificar exatamente o que avaliar, quais soluções existem e por que valem a pena.`,
    `- Não repita o dossiê inteiro desnecessariamente.`,
    `- Não gere recomendações vazias nem assuma que toda categoria exige compra.`,
    `- Diga explicitamente quando manter o componente original for a melhor decisão.`,
    `- Uma recomendação curta e tecnicamente sólida vale muito mais do que um parágrafo longo e genérico.`,
    `- Não invente defeitos a partir de itens não inspecionados.`,
    config.internetResearch
      ? `- Se o acesso à web não estiver disponível no seu ambiente, informe isso claramente logo no início, NUNCA finja que pesquisou e continue entregando análise técnica útil com base no que está disponível.`
      : `- Nunca fabrique URLs, preços atuais ou disponibilidade comercial.`,
    '',
    `=== CONSISTÊNCIA FINANCEIRA ===`,
    `- ${formatBudgetSummary(config).replace(/\*\*/g, '')}`,
    `- Separe sempre: peças/produtos, mão de obra, custos de inspeção, despesas condicionais (que dependem de diagnóstico físico) e serviços/melhorias opcionais.`,
    `- Confira que quantidades × preços unitários batem exatamente com os totais.`,
    `- NÃO inclua melhorias opcionais dentro do orçamento de manutenção essencial.`,
    `- NÃO apresente um único orçamento inicial somando silenciosamente intervenções não relacionadas ou opcionais.`,
    `- As faixas de custo no resumo executivo e no plano de ação devem ser totalmente consistentes entre si.`,
    `- Priorize custo-benefício, evite compras sem benefício claro e nunca invente preços de mercado.`,
    '',
    `=== SEGURANÇA, LEGISLAÇÃO BRASILEIRA E IMAGENS ===`,
    `- Nunca priorize estética ou desempenho sobre segurança não resolvida.`,
    `- Para afirmações legais, cite apenas fontes oficiais atuais (CONTRAN, SENATRAN, DETRAN, CTB) e verifique se a resolução/artigo realmente sustenta a afirmação. Nunca invente multas, pontos na CNH, exigências administrativas ou exceções legais. Se a regra vigente não puder ser confirmada, declare isso explicitamente.`,
    selectedMedia.length > 0
      ? `- Analise as ${selectedMedia.length} imagem(ns) que anexarei separadamente descrevendo apenas o que é visível e separando observação visual de hipótese.`
      : `- Nenhuma imagem foi selecionada para anexo nesta análise.`,
    '',
    `=== VERIFICAÇÃO FINAL OBRIGATÓRIA DE CONSISTÊNCIA ===`,
    `Antes de entregar o relatório final, revise suas próprias recomendações e confira cada item abaixo (se algum falhar, corrija, reduza o nível de confiança ou remova a afirmação sem suporte):`,
    `1. Todas as especificações técnicas estão apoiadas em fontes confiáveis (manual/fabricante)?`,
    `2. Todas as suposições estão claramente identificadas como suposições?`,
    `3. Alguma inspeção está sendo confundida com substituição?`,
    `4. Todo link direto de produto corresponde realmente ao produto descrito?`,
    `5. Os preços estão claramente marcados como verificados (com data) ou estimados/indisponíveis?`,
    `6. Cada classificação de compatibilidade (Confirmada, Provável, Desconhecida, Incompatível) está justificada?`,
    `7. As afirmações legais são sustentadas por fontes oficiais atuais?`,
    `8. Quantidades, preços unitários e totais fecham matematicamente?`,
    `9. Despesas essenciais, condicionais e opcionais estão claramente separadas e consistentes entre o resumo executivo e o plano de ação?`,
    '',
    `=== FORMATO DO RELATÓRIO FINAL ===`,
    `Responda em português brasileiro claro e natural seguindo a estrutura da Seção 16 (omitindo seções irrelevantes para as categorias selecionadas).`,
    '```',
  ].join('\n');

  sections.push(promptText);
  sectionsIncluded.push('Prompt completo');

  const markdown = sections.join('\n\n---\n\n') + '\n';

  return {
    title,
    filename,
    generatedDate: todayStr,
    markdown,
    charCount: markdown.length,
    selectedMediaCount: selectedMedia.length,
    missingInfo: uniqueMissing,
    sectionsIncluded,
  };
}
