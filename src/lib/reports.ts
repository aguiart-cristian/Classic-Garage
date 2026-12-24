/**
 * Construtores puros de relatórios do Classic Garage.
 *
 * Regras obrigatórias:
 * - Zero acesso direto ao IndexedDB (recebe os registros já carregados).
 * - Reutiliza os cálculos oficiais de dashboard, inspeção, projeto, manutenção,
 *   financeiro (centavos inteiros BRL), produtos e galeria.
 * - Dados sensíveis do veículo (placa, chassi/VIN, RENAVAM) ficam EXCLUÍDOS por padrão.
 * - Chaves de API e configurações secretas nunca são incluídas.
 * - Referências ausentes ou excluídas são tratadas de forma segura (sem quebrar).
 */
import {
  COMPATIBILITY,
  CONDITION,
  EQUIPMENT,
  EXPENSE_CATEGORY,
  INSPECTION_STATUS,
  INSTALLMENT_INTERVAL,
  INSTALLMENT_STATUS,
  ISSUE_STATUSES,
  MAINTENANCE_TYPE,
  MEDIA_PHASE,
  OK_STATUSES,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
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
import {
  computeInstallmentSchedule,
  computeVehicleFinanceSummary,
  filterExpenses,
  filterInstallments,
} from './finance';
import { parseMediaRefs, uniqueMediaById } from './gallery';
import { computeCategoryProgress, filterInspectionItems } from './inspection';
import {
  buildComparisonMatrix,
  computePriceHistoryStats,
  filterAndSortProducts,
  findLinkedExpense,
  totalEstimatedProductCents,
} from './products';
import {
  evaluateReminder,
  filterAndSortMaintenance,
  filterAndSortProjects,
  getIncompleteDependencies,
  sortEvaluatedReminders,
} from './project-maintenance';
import {
  formatBRL,
  formatDate,
  formatKm,
  formatMonth,
  formatNumber,
  maintenanceTotalCents,
  pct,
  sumCents,
  todayISO,
} from './utils';
import type {
  AppSettings,
  Cents,
  Compatibility,
  Expense,
  ExpenseCategory,
  ID,
  InspectionCategory,
  InspectionItem,
  InspectionStatus,
  InstallmentPurchase,
  InstallmentStatus,
  MaintenanceRecord,
  MaintenanceStatus,
  MaintenanceType,
  MediaComparison,
  MediaRecord,
  PaymentMethod,
  PaymentStatus,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  ProjectStatus,
  Purchase,
  PurchaseStatus,
  Reminder,
  Vehicle,
} from '../types';

export type ReportType =
  | 'veiculo'
  | 'inspecoes'
  | 'manutencao'
  | 'projeto'
  | 'financeiro'
  | 'produtos'
  | 'galeria';

export interface ReportTypeMeta {
  id: ReportType;
  slug: string;
  label: string;
  shortLabel: string;
  description: string;
  icon: string;
  defaultTitle: string;
  sections: { key: string; label: string; defaultEnabled: boolean }[];
}

export const REPORT_TYPES: ReportTypeMeta[] = [
  {
    id: 'veiculo',
    slug: 'veiculo',
    label: 'Visão geral do veículo',
    shortLabel: 'Veículo',
    description: 'Perfil, quilometragem, equipamentos, resumo de inspeções, manutenções e projetos ativos.',
    icon: 'car',
    defaultTitle: 'Visão geral do veículo',
    sections: [
      { key: 'perfil', label: 'Dados principais do veículo', defaultEnabled: true },
      { key: 'equipamentos', label: 'Equipamentos confirmados', defaultEnabled: true },
      { key: 'inspecao', label: 'Resumo das inspeções', defaultEnabled: true },
      { key: 'manutencao', label: 'Resumo de manutenção e lembretes', defaultEnabled: true },
      { key: 'projetos', label: 'Resumo dos projetos ativos', defaultEnabled: true },
    ],
  },
  {
    id: 'inspecoes',
    slug: 'inspecoes',
    label: 'Inspeções',
    shortLabel: 'Inspeções',
    description: 'Categorias, itens avaliados, aprovados, pendentes, observações e fotos selecionadas.',
    icon: 'checkCircle',
    defaultTitle: 'Relatório de inspeções',
    sections: [
      { key: 'resumo', label: 'Resumo e progresso por categoria', defaultEnabled: true },
      { key: 'itens', label: 'Itens avaliados e pendências', defaultEnabled: true },
      { key: 'historico', label: 'Histórico recente de alterações', defaultEnabled: false },
      { key: 'fotos', label: 'Fotos selecionadas', defaultEnabled: false },
    ],
  },
  {
    id: 'manutencao',
    slug: 'manutencao',
    label: 'Manutenção e lembretes',
    shortLabel: 'Manutenção',
    description: 'Histórico de serviços, custos de peças e mão de obra, despesas vinculadas e lembretes.',
    icon: 'oil',
    defaultTitle: 'Relatório de manutenção',
    sections: [
      { key: 'resumo', label: 'Resumo de custos e serviços', defaultEnabled: true },
      { key: 'historico', label: 'Histórico de manutenções', defaultEnabled: true },
      { key: 'lembretes', label: 'Lembretes e vencimentos', defaultEnabled: true },
    ],
  },
  {
    id: 'projeto',
    slug: 'projeto',
    label: 'Projetos e tarefas',
    shortLabel: 'Projetos',
    description: 'Progresso, tarefas pendentes e concluídas, subtarefas, dependências e custos.',
    icon: 'roadmap',
    defaultTitle: 'Relatório de projetos',
    sections: [
      { key: 'resumo', label: 'Resumo e progresso geral', defaultEnabled: true },
      { key: 'tarefas', label: 'Detalhamento das tarefas', defaultEnabled: true },
      { key: 'dependencias', label: 'Dependências e subtarefas', defaultEnabled: true },
    ],
  },
  {
    id: 'financeiro',
    slug: 'financeiro',
    label: 'Relatório financeiro',
    shortLabel: 'Financeiro',
    description: 'Total gasto no veículo, despesas pagas e pendentes, compras parceladas, categorias e evolução mensal.',
    icon: 'money',
    defaultTitle: 'Relatório financeiro do veículo',
    sections: [
      { key: 'resumo', label: 'Visão geral e indicadores', defaultEnabled: true },
      { key: 'areas', label: 'Manutenção vs. restauração e personalização', defaultEnabled: true },
      { key: 'categorias', label: 'Gastos por categoria', defaultEnabled: true },
      { key: 'mensal', label: 'Gastos por mês e evolução acumulada', defaultEnabled: true },
      { key: 'parcelamentos', label: 'Compras parceladas', defaultEnabled: true },
      { key: 'lancamentos', label: 'Histórico detalhado de despesas', defaultEnabled: true },
    ],
  },
  {
    id: 'produtos',
    slug: 'produtos',
    label: 'Pesquisa e comparação de produtos',
    shortLabel: 'Produtos',
    description: 'Produtos cadastrados, especificações, histórico de preços, compatibilidade e comparações.',
    icon: 'compare',
    defaultTitle: 'Pesquisa e comparação de produtos',
    sections: [
      { key: 'resumo', label: 'Resumo da pesquisa', defaultEnabled: true },
      { key: 'produtos', label: 'Produtos cadastrados e compatibilidade', defaultEnabled: true },
      { key: 'especificacoes', label: 'Especificações técnicas', defaultEnabled: true },
      { key: 'precos', label: 'Histórico de preços registrado', defaultEnabled: true },
      { key: 'comparacoes', label: 'Comparações salvas', defaultEnabled: true },
    ],
  },
  {
    id: 'galeria',
    slug: 'galeria',
    label: 'Galeria e histórico visual',
    shortLabel: 'Galeria',
    description: 'Relatório fotográfico com imagens selecionadas manualmente, datas, descrições e notas.',
    icon: 'image',
    defaultTitle: 'Histórico visual do veículo',
    sections: [
      { key: 'fotos', label: 'Fotos selecionadas', defaultEnabled: true },
      { key: 'comparacoes', label: 'Comparações antes e depois', defaultEnabled: false },
    ],
  },
];

export function getReportTypeMeta(type: ReportType): ReportTypeMeta {
  return REPORT_TYPES.find((r) => r.id === type) ?? REPORT_TYPES[0];
}

export interface ReportConfig {
  type: ReportType;
  title: string;
  subtitle: string;
  notes: string;
  generatedDate: string; // 'AAAA-MM-DD'
  fromDate: string;
  toDate: string;
  sections: Record<string, boolean>;
  // Veículo
  includeSensitiveVehicleIds: boolean; // placa, chassi/VIN, RENAVAM — FALSE por padrão
  // Inspeções
  inspectionCategoryId: ID | '';
  inspectionStatus: InspectionStatus | '';
  // Manutenção
  maintenanceType: MaintenanceType | '';
  maintenanceStatus: MaintenanceStatus | '';
  // Projeto
  projectId: ID | '';
  projectStatus: ProjectStatus | '';
  // Financeiro
  expenseCategory: ExpenseCategory | '';
  paymentStatus: PaymentStatus | '';
  paymentMethod: PaymentMethod | '';
  installmentStatus: InstallmentStatus | '';
  // Produtos
  productCategory: string;
  purchaseStatus: PurchaseStatus | '';
  // Fotos selecionadas explicitamente (Inspeções / Galeria)
  selectedMediaIds: ID[];
}

export function createDefaultReportConfig(type: ReportType, todayStr = todayISO()): ReportConfig {
  const meta = getReportTypeMeta(type);
  const sections: Record<string, boolean> = {};
  for (const s of meta.sections) sections[s.key] = s.defaultEnabled;
  return {
    type,
    title: meta.defaultTitle,
    subtitle: '',
    notes: '',
    generatedDate: todayStr,
    fromDate: '',
    toDate: '',
    sections,
    includeSensitiveVehicleIds: false,
    inspectionCategoryId: '',
    inspectionStatus: '',
    maintenanceType: '',
    maintenanceStatus: '',
    projectId: '',
    projectStatus: '',
    expenseCategory: '',
    paymentStatus: '',
    paymentMethod: '',
    installmentStatus: '',
    productCategory: '',
    purchaseStatus: '',
    selectedMediaIds: [],
  };
}

export function makeReportFilename(type: ReportType, dateStr = todayISO()): string {
  const meta = getReportTypeMeta(type);
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : todayISO();
  return `classic-garage-relatorio-${meta.slug}-${safeDate}.pdf`;
}

export interface ReportDataBundle {
  vehicle: Vehicle;
  settings: AppSettings;
  categories: InspectionCategory[];
  inspectionItems: InspectionItem[];
  projectItems: ProjectItem[];
  maintenance: MaintenanceRecord[];
  reminders: Reminder[];
  expenses: Expense[];
  installmentPurchases: InstallmentPurchase[];
  products: Purchase[];
  productCategories: ProductCategory[];
  productComparisons: ProductComparison[];
  media: MediaRecord[];
  mediaComparisons: MediaComparison[];
  today?: string;
}

export type ReportTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'accent';

export interface ReportSummaryCard {
  label: string;
  value: string;
  hint?: string;
  tone?: ReportTone;
}

export interface ReportTableColumn {
  label: string;
  /** Peso relativo de largura (ex.: 1, 2, 1.5). */
  weight: number;
  align?: 'left' | 'right' | 'center';
}

export interface ReportPhotoEntry {
  mediaId: ID;
  title: string;
  meta: string;
  notes: string;
  mime: string;
  width: number | null;
  height: number | null;
  phaseLabel: string;
}

export type ReportSection =
  | { kind: 'summary'; title: string; cards: ReportSummaryCard[]; note?: string }
  | { kind: 'kv'; title: string; rows: [string, string][]; note?: string }
  | { kind: 'table'; title: string; columns: ReportTableColumn[]; rows: string[][]; emptyText?: string; note?: string }
  | { kind: 'photos'; title: string; photos: ReportPhotoEntry[]; note?: string }
  | { kind: 'note'; title: string; text: string };

export interface ReportDocument {
  type: ReportType;
  title: string;
  subtitle: string;
  vehicleLabel: string;
  generatedDate: string;
  periodLabel: string;
  filename: string;
  notes: string;
  sections: ReportSection[];
  estimatedPages: number;
  isEmpty: boolean;
  warnings: string[];
  /** Quantidade de registros principais incluídos (para diagnóstico). */
  recordCount: number;
}

function periodLabelOf(fromDate: string, toDate: string): string {
  if (fromDate && toDate) return `${formatDate(fromDate)} a ${formatDate(toDate)}`;
  if (fromDate) return `A partir de ${formatDate(fromDate)}`;
  if (toDate) return `Até ${formatDate(toDate)}`;
  return 'Todo o período registrado';
}

function safeRefText(id: ID | '' | undefined, map: Map<ID, string>, fallback = 'Referência removida'): string {
  if (!id) return '—';
  return map.get(id) ?? fallback;
}

function inDateRange(date: string | undefined, fromDate: string, toDate: string): boolean {
  if (!fromDate && !toDate) return true;
  if (!date) return false;
  if (fromDate && date < fromDate) return false;
  if (toDate && date > toDate) return false;
  return true;
}

function productCategoryLabel(catValue: string | undefined, custom: ProductCategory[]): string {
  if (!catValue) return 'Sem categoria';
  const preset = PRODUCT_CATEGORIES.find((c) => c.value === catValue);
  if (preset) return preset.label;
  const userCat = custom.find((c) => c.id === catValue || c.name === catValue);
  return userCat?.name ?? catValue;
}

function estimatePages(sections: ReportSection[], notes: string): number {
  let units = 14; // cabeçalho + título
  for (const s of sections) {
    units += 5; // título da seção
    if (s.kind === 'summary') {
      units += Math.ceil(s.cards.length / 3) * 8;
    } else if (s.kind === 'kv') {
      units += s.rows.length * 2.2;
    } else if (s.kind === 'table') {
      units += 3 + s.rows.length * 2.4;
    } else if (s.kind === 'photos') {
      units += Math.ceil(s.photos.length / 2) * 26;
    } else if (s.kind === 'note') {
      units += Math.max(4, Math.ceil(s.text.length / 80) * 1.8);
    }
    if (s.kind !== 'note' && s.note) units += 2.5;
  }
  if (notes.trim()) units += 6 + Math.ceil(notes.length / 90) * 1.8;
  return Math.max(1, Math.ceil(units / 62));
}

function buildPhotoEntries(
  mediaList: MediaRecord[],
  selectedIds: ID[],
  catMap: Map<ID, string>,
  inspMap: Map<ID, string>,
  projMap: Map<ID, string>,
  maintMap: Map<ID, string>,
): { entries: ReportPhotoEntry[]; missingCount: number } {
  const unique = uniqueMediaById(mediaList);
  const byId = new Map(unique.map((m) => [m.id, m]));
  const entries: ReportPhotoEntry[] = [];
  let missingCount = 0;

  for (const id of selectedIds) {
    const m = byId.get(id);
    if (!m) {
      missingCount += 1;
      continue;
    }
    if (m.kind !== 'image') continue;
    const refs = parseMediaRefs(m.refs);
    const refLabels: string[] = [];
    if (m.categoryId && catMap.has(m.categoryId)) refLabels.push(catMap.get(m.categoryId)!);
    for (const iid of refs.inspectionIds) if (inspMap.has(iid)) refLabels.push(inspMap.get(iid)!);
    for (const pid of refs.projectIds) if (projMap.has(pid)) refLabels.push(projMap.get(pid)!);
    for (const mid of refs.maintenanceIds) if (maintMap.has(mid)) refLabels.push(maintMap.get(mid)!);
    const metaParts = [formatDate(m.takenAt), labelOf(MEDIA_PHASE, m.phase)];
    if (refLabels.length > 0) metaParts.push(refLabels.slice(0, 2).join(' · '));
    entries.push({
      mediaId: m.id,
      title: m.description.trim() || m.name || 'Foto sem título',
      meta: metaParts.join(' · '),
      notes: (m.notes || '').trim(),
      mime: m.mime,
      width: m.width,
      height: m.height,
      phaseLabel: labelOf(MEDIA_PHASE, m.phase),
    });
  }

  return { entries, missingCount };
}

function vehicleDisplayLabel(v: Vehicle): string {
  const parts = [v.make, v.model].filter(Boolean);
  if (v.year) parts.push(v.modelYear && v.modelYear !== v.year ? `${v.year}/${v.modelYear}` : String(v.year));
  return parts.join(' ').trim() || 'Veículo sem identificação';
}

/* ------------------------------------------------------------------ */
/* A. Visão geral do veículo                                           */
/* ------------------------------------------------------------------ */

function buildVehicleReport(config: ReportConfig, data: ReportDataBundle, todayStr: string): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];
  const v = data.vehicle;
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

  let recordCount = 1;

  if (config.sections.perfil) {
    const rows: [string, string][] = [
      ['Marca', v.make || 'Não informada'],
      ['Modelo', v.model || 'Não informado'],
      ['Ano / Modelo', v.year ? (v.modelYear && v.modelYear !== v.year ? `${v.year}/${v.modelYear}` : String(v.year)) : 'Não informado'],
      ['Versão', v.version || 'Não informada'],
      ['Motor', v.engine || 'Não informado'],
      ['Combustível', v.fuel || 'Não informado'],
      ['Câmbio', v.transmission || 'Não informado'],
      ['Cor', v.color || 'Não informada'],
      ['Quilometragem atual', v.mileage !== null ? formatKm(v.mileage) : 'Não informada'],
      ['Data de aquisição', v.purchaseDate ? formatDate(v.purchaseDate) : 'Não informada'],
      ['Valor de aquisição', v.purchaseValue !== null ? formatBRL(v.purchaseValue) : 'Não informado'],
      ['Estado geral', labelOf(CONDITION, v.condition)],
      ['Fase do projeto', labelOf(PROJECT_PHASE, v.projectPhase)],
    ];

    if (config.includeSensitiveVehicleIds) {
      rows.push(
        ['Placa', v.plate || 'Não informada'],
        ['Chassi (VIN)', v.vin || 'Não informado'],
        ['RENAVAM', v.renavam || 'Não informado'],
      );
      warnings.push('Este relatório inclui identificadores sensíveis do veículo (placa, chassi e/ou RENAVAM) por escolha explícita.');
    }

    sections.push({
      kind: 'kv',
      title: 'Identificação e ficha do veículo',
      rows,
      note: config.includeSensitiveVehicleIds
        ? 'Evite compartilhar publicamente arquivos contendo placa, chassi ou RENAVAM.'
        : 'Placa, chassi (VIN) e RENAVAM foram omitidos por padrão para proteger sua privacidade.',
    });

    if (v.notes.trim()) {
      sections.push({ kind: 'note', title: 'Observações gerais do veículo', text: v.notes.trim() });
    }
  }

  if (config.sections.equipamentos) {
    const present = v.equipment.map((id) => labelOf(EQUIPMENT, id)).filter((l) => l !== '—');
    const missing = v.missingEquipment.map((id) => labelOf(EQUIPMENT, id)).filter((l) => l !== '—');
    const rows: [string, string][] = [
      ['Confirmados no veículo', present.length ? present.join(', ') : 'Nenhum equipamento confirmado'],
      ['Confirmados como ausentes', missing.length ? missing.join(', ') : 'Nenhum equipamento marcado como ausente'],
    ];
    sections.push({
      kind: 'kv',
      title: 'Equipamentos informados pelo proprietário',
      rows,
    });
  }

  if (config.sections.inspecao) {
    recordCount += metrics.inspection.evaluated;
    sections.push({
      kind: 'summary',
      title: 'Resumo das inspeções',
      cards: [
        { label: 'Progresso', value: `${metrics.inspection.completionPct}%`, hint: `${metrics.inspection.evaluated} de ${metrics.inspection.applicable} aplicáveis`, tone: 'accent' },
        { label: 'Em bom estado / concluídos', value: formatNumber(metrics.inspection.ok), tone: 'success' },
        { label: 'Pendências / reparos', value: formatNumber(metrics.inspection.issues), hint: `${metrics.inspection.highPriorityIssues} crítica(s) ou alta(s)`, tone: metrics.inspection.issues > 0 ? 'warning' : 'success' },
        { label: 'Desejos de melhoria', value: formatNumber(metrics.inspection.wishes), tone: 'info' },
        { label: 'Em andamento', value: formatNumber(metrics.inspection.inProgress) },
        { label: 'Não avaliados', value: formatNumber(metrics.inspection.uninspected) },
      ],
      note: 'Itens marcados como "Não se aplica" não entram no cálculo de progresso.',
    });
  }

  if (config.sections.manutencao) {
    recordCount += data.maintenance.length;
    const completedMaint = data.maintenance.filter((m) => (m.status ?? 'concluida') === 'concluida');
    const latest = [...completedMaint].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    sections.push({
      kind: 'summary',
      title: 'Resumo de manutenção e lembretes',
      cards: [
        { label: 'Serviços registrados', value: formatNumber(completedMaint.length) },
        { label: 'Última manutenção', value: latest ? formatDate(latest.date) : 'Nenhuma', hint: latest ? latest.description || labelOf(MAINTENANCE_TYPE, latest.type) : undefined },
        { label: 'Lembretes atrasados', value: formatNumber(metrics.maintenance.overdueCount), tone: metrics.maintenance.overdueCount > 0 ? 'danger' : 'success' },
        { label: 'Próximos do prazo', value: formatNumber(metrics.maintenance.dueSoonCount), tone: metrics.maintenance.dueSoonCount > 0 ? 'warning' : 'neutral' },
        { label: 'Em dia', value: formatNumber(metrics.maintenance.okCount), tone: 'success' },
      ],
    });
  }

  if (config.sections.projetos) {
    recordCount += metrics.project.active;
    sections.push({
      kind: 'summary',
      title: 'Resumo dos projetos ativos',
      cards: [
        { label: 'Progresso geral', value: `${metrics.project.completionPct}%`, hint: `${metrics.project.completed} de ${metrics.project.active} concluídos`, tone: 'accent' },
        { label: 'Reparos / manutenção abertos', value: formatNumber(metrics.project.pendingRestoration) },
        { label: 'Melhorias planejadas', value: formatNumber(metrics.project.plannedUpgrades) },
        { label: 'Custo estimado (em aberto)', value: formatBRL(metrics.project.estimatedActiveCents) },
      ],
    });
    if (metrics.project.topPending.length > 0) {
      sections.push({
        kind: 'table',
        title: 'Principais tarefas pendentes do projeto',
        columns: [
          { label: 'Tarefa', weight: 2.6 },
          { label: 'Tipo', weight: 1.2 },
          { label: 'Prioridade', weight: 0.9 },
          { label: 'Status', weight: 1.3 },
          { label: 'Estimativa', weight: 1.1, align: 'right' },
        ],
        rows: metrics.project.topPending.map((p) => [
          p.title,
          labelOf(PROJECT_TYPE, p.type),
          labelOf(PRIORITY, p.priority),
          labelOf(PROJECT_STATUS, p.status),
          formatBRL(p.estimatedCost),
        ]),
      });
    }
  }

  return { sections, recordCount, warnings };
}

/* ------------------------------------------------------------------ */
/* B. Inspeções                                                        */
/* ------------------------------------------------------------------ */

function buildInspectionsReport(config: ReportConfig, data: ReportDataBundle): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];
  const catMap = new Map(data.categories.map((c) => [c.id, c.name]));
  const inspMap = new Map(data.inspectionItems.map((i) => [i.id, i.name]));
  const projMap = new Map(data.projectItems.map((p) => [p.id, p.title]));
  const maintMap = new Map(data.maintenance.map((m) => [m.id, m.description || labelOf(MAINTENANCE_TYPE, m.type)]));

  const filteredByFacet = filterInspectionItems(data.inspectionItems, {
    categoryId: config.inspectionCategoryId,
    status: config.inspectionStatus,
  });

  const filtered = filteredByFacet.filter((item) => {
    if (!config.fromDate && !config.toDate) return true;
    return inDateRange(item.inspectedAt || item.completedAt || '', config.fromDate, config.toDate);
  });

  const progress = computeCategoryProgress(filtered);

  if (config.sections.resumo) {
    sections.push({
      kind: 'summary',
      title: 'Resumo da inspeção',
      cards: [
        { label: 'Itens no recorte', value: formatNumber(filtered.length) },
        { label: 'Progresso avaliado', value: `${progress.completionPct}%`, hint: `${progress.evaluated} de ${progress.applicable} aplicáveis`, tone: 'accent' },
        { label: 'Aprovados / concluídos', value: formatNumber(progress.ok), tone: 'success' },
        { label: 'Atenção / reparos', value: formatNumber(progress.issues), hint: `${progress.criticalOrHigh} crítica(s) ou alta(s)`, tone: progress.issues > 0 ? 'warning' : 'success' },
        { label: 'Desejos de melhoria', value: formatNumber(progress.wishes), tone: 'info' },
        { label: 'Quilometragem atual', value: data.vehicle.mileage !== null ? formatKm(data.vehicle.mileage) : 'Não informada' },
      ],
      note: 'Itens marcados como "Não se aplica" não afetam o percentual de conclusão.',
    });

    const catRows = data.categories
      .filter((c) => !config.inspectionCategoryId || c.id === config.inspectionCategoryId)
      .sort((a, b) => a.order - b.order)
      .map((c) => {
        const cItems = filtered.filter((i) => i.categoryId === c.id);
        const cp = computeCategoryProgress(cItems);
        return [
          c.name,
          String(cp.applicable),
          `${cp.evaluated} (${cp.completionPct}%)`,
          String(cp.ok),
          String(cp.issues),
          String(cp.wishes),
        ];
      })
      .filter((row) => row[1] !== '0' || config.inspectionCategoryId !== '');

    if (catRows.length > 0) {
      sections.push({
        kind: 'table',
        title: 'Situação por categoria',
        columns: [
          { label: 'Categoria', weight: 2.4 },
          { label: 'Aplicáveis', weight: 0.9, align: 'right' },
          { label: 'Avaliados', weight: 1.2, align: 'right' },
          { label: 'OK', weight: 0.7, align: 'right' },
          { label: 'Atenção', weight: 0.8, align: 'right' },
          { label: 'Melhorias', weight: 0.9, align: 'right' },
        ],
        rows: catRows,
      });
    }
  }

  if (config.sections.itens) {
    // Separa: atenção, desejos/andamento e aprovados/pendentes
    const ordered = [...filtered].sort((a, b) => {
      const groupRank = (s: InspectionStatus) =>
        ISSUE_STATUSES.includes(s) ? 0 : s === 'em-andamento' ? 1 : WISH_STATUSES.includes(s) ? 2 : OK_STATUSES.includes(s) ? 3 : 4;
      const gr = groupRank(a.status) - groupRank(b.status);
      if (gr !== 0) return gr;
      const ca = catMap.get(a.categoryId) ?? '';
      const cb = catMap.get(b.categoryId) ?? '';
      return ca.localeCompare(cb, 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR');
    });

    sections.push({
      kind: 'table',
      title: 'Itens de inspeção',
      columns: [
        { label: 'Item / Categoria', weight: 2.2 },
        { label: 'Status', weight: 1.5 },
        { label: 'Prioridade', weight: 0.9 },
        { label: 'Data', weight: 0.95 },
        { label: 'Observações', weight: 2.0 },
      ],
      rows: ordered.map((i) => [
        `${i.name}\n(${catMap.get(i.categoryId) ?? 'Categoria removida'})`,
        labelOf(INSPECTION_STATUS, i.status),
        i.priority ? labelOf(PRIORITY, i.priority) : '—',
        i.inspectedAt ? formatDate(i.inspectedAt) : '—',
        i.notes.trim() || i.description.trim() || '—',
      ]),
      emptyText: 'Nenhum item de inspeção encontrado para os filtros selecionados.',
    });
  }

  if (config.sections.historico) {
    const historyRows: { at: string; row: string[] }[] = [];
    for (const item of filtered) {
      for (const h of item.history ?? []) {
        if (!inDateRange(h.at.slice(0, 10), config.fromDate, config.toDate)) continue;
        historyRows.push({
          at: h.at,
          row: [formatDate(h.at), item.name, h.summary],
        });
      }
    }
    historyRows.sort((a, b) => (a.at < b.at ? 1 : -1));
    sections.push({
      kind: 'table',
      title: 'Histórico de alterações das inspeções',
      columns: [
        { label: 'Data', weight: 1.0 },
        { label: 'Item', weight: 1.8 },
        { label: 'Registro', weight: 3.2 },
      ],
      rows: historyRows.slice(0, 80).map((h) => h.row),
      emptyText: 'Nenhuma alteração registrada no histórico para o filtro atual.',
    });
  }

  if (config.sections.fotos && config.selectedMediaIds.length > 0) {
    const { entries, missingCount } = buildPhotoEntries(
      data.media,
      config.selectedMediaIds,
      catMap,
      inspMap,
      projMap,
      maintMap,
    );
    if (missingCount > 0) {
      warnings.push(`${missingCount} foto(s) selecionada(s) não foram encontradas no banco local e foram ignoradas.`);
    }
    if (entries.length > 0) {
      sections.push({
        kind: 'photos',
        title: 'Fotos selecionadas da inspeção',
        photos: entries,
      });
    }
  }

  return { sections, recordCount: filtered.length, warnings };
}

/* ------------------------------------------------------------------ */
/* C. Manutenção e lembretes                                           */
/* ------------------------------------------------------------------ */

function buildMaintenanceReport(config: ReportConfig, data: ReportDataBundle, todayStr: string): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];
  const inspMap = new Map(data.inspectionItems.map((i) => [i.id, i.name]));

  const filtered = filterAndSortMaintenance(data.maintenance, {
    type: config.maintenanceType,
    status: config.maintenanceStatus,
    fromDate: config.fromDate,
    toDate: config.toDate,
  });

  const partsSum = sumCents(filtered.map((m) => m.partsCost));
  const laborSum = sumCents(filtered.map((m) => m.laborCost));
  const totalSum = sumCents(filtered.map((m) => maintenanceTotalCents(m)));

  const linkedExpenseByMaint = new Map<ID, Expense[]>();
  for (const e of data.expenses) {
    if (!e.maintenanceId) continue;
    const list = linkedExpenseByMaint.get(e.maintenanceId) ?? [];
    list.push(e);
    linkedExpenseByMaint.set(e.maintenanceId, list);
  }

  const evaluatedReminders = sortEvaluatedReminders(
    data.reminders
      .filter((r) => r.active && (!config.maintenanceType || r.type === config.maintenanceType))
      .map((r) => evaluateReminder(r, data.vehicle.mileage, data.settings, todayStr)),
  );

  if (config.sections.resumo) {
    const overdue = evaluatedReminders.filter((r) => r.status === 'atrasado').length;
    const dueSoon = evaluatedReminders.filter((r) => r.status === 'proximo').length;
    const completedCount = filtered.filter((m) => (m.status ?? 'concluida') === 'concluida').length;
    const plannedCount = filtered.filter((m) => m.status === 'planejada').length;
    sections.push({
      kind: 'summary',
      title: 'Resumo de manutenção',
      cards: [
        { label: 'Serviços concluídos', value: formatNumber(completedCount), tone: 'success' },
        { label: 'Serviços planejados', value: formatNumber(plannedCount), tone: 'info' },
        { label: 'Total em peças', value: formatBRL(partsSum) },
        { label: 'Total em mão de obra', value: formatBRL(laborSum) },
        { label: 'Total de manutenção', value: formatBRL(totalSum), tone: 'accent' },
        { label: 'Lembretes atrasados / próximos', value: `${overdue} / ${dueSoon}`, tone: overdue > 0 ? 'danger' : dueSoon > 0 ? 'warning' : 'success' },
      ],
      note: 'Os totais acima derivam dos registros de manutenção (peças + mão de obra). Despesas lançadas no módulo Financeiro são exibidas apenas como vínculo de referência.',
    });
  }

  if (config.sections.historico) {
    sections.push({
      kind: 'table',
      title: 'Histórico de manutenções',
      columns: [
        { label: 'Data / km', weight: 1.15 },
        { label: 'Serviço / Área', weight: 2.0 },
        { label: 'Status', weight: 0.9 },
        { label: 'Peças', weight: 0.95, align: 'right' },
        { label: 'Mão de obra', weight: 0.95, align: 'right' },
        { label: 'Total', weight: 1.0, align: 'right' },
        { label: 'Desp. vinc.', weight: 1.0, align: 'right' },
      ],
      rows: filtered.map((m) => {
        const linked = linkedExpenseByMaint.get(m.id) ?? [];
        const linkedTotal = linked.length ? sumCents(linked.map((e) => e.amount)) : null;
        const area = m.component?.trim() || labelOf(MAINTENANCE_TYPE, m.type);
        const inspNote = m.inspectionItemId ? `\nInsp.: ${safeRefText(m.inspectionItemId, inspMap)}` : '';
        return [
          `${formatDate(m.date)}\n${m.mileage !== null ? formatKm(m.mileage) : 'km n/i'}`,
          `${m.description || area}\n(${area}${m.provider ? ' · ' + m.provider : ''})${inspNote}`,
          (m.status ?? 'concluida') === 'planejada' ? 'Planejada' : 'Concluída',
          formatBRL(m.partsCost),
          formatBRL(m.laborCost),
          formatBRL(maintenanceTotalCents(m)),
          linkedTotal !== null ? formatBRL(linkedTotal) : '—',
        ];
      }),
      emptyText: 'Nenhum registro de manutenção encontrado para os filtros selecionados.',
    });
  }

  if (config.sections.lembretes) {
    const statusLabel: Record<string, string> = {
      atrasado: 'Atrasado',
      proximo: 'Próximo',
      'em-dia': 'Em dia',
      'sem-base': 'Sem base',
    };
    sections.push({
      kind: 'table',
      title: 'Lembretes de manutenção',
      columns: [
        { label: 'Lembrete / Origem', weight: 2.1 },
        { label: 'Situação', weight: 0.95 },
        { label: 'Próx. data', weight: 1.1 },
        { label: 'Próx. km', weight: 1.1 },
        { label: 'Observação', weight: 1.75 },
      ],
      rows: evaluatedReminders.map((er) => [
        `${er.reminder.title}\n(${labelOf(REMINDER_SOURCE, er.reminder.source)})`,
        statusLabel[er.status] ?? er.status,
        er.nextDate
          ? `${formatDate(er.nextDate)}${er.daysLeft !== null ? ` (${er.daysLeft < 0 ? `${Math.abs(er.daysLeft)}d atraso` : `${er.daysLeft}d`})` : ''}`
          : '—',
        er.nextKm !== null
          ? `${formatKm(er.nextKm)}${er.kmLeft !== null ? ` (${er.kmLeft < 0 ? `${formatNumber(Math.abs(er.kmLeft))} km atraso` : `${formatNumber(er.kmLeft)} km`})` : ''}`
          : '—',
        er.reminder.sourceNote || er.reminder.notes || '—',
      ]),
      emptyText: 'Nenhum lembrete ativo encontrado.',
      note: 'Intervalos de manutenção refletem apenas o que foi configurado pelo proprietário, mecânico ou manual.',
    });
  }

  return {
    sections,
    recordCount: filtered.length + (config.sections.lembretes ? evaluatedReminders.length : 0),
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* D. Projetos e tarefas                                               */
/* ------------------------------------------------------------------ */

function buildProjectsReport(config: ReportConfig, data: ReportDataBundle): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];
  const projMap = new Map(data.projectItems.map((p) => [p.id, p.title]));

  let baseList = filterAndSortProjects(data.projectItems, {
    status: config.projectStatus,
  });

  if (config.projectId) {
    baseList = baseList.filter((p) => p.id === config.projectId || p.parentId === config.projectId);
  }

  const active = baseList.filter((p) => p.status !== 'desisti');
  const completed = active.filter((p) => p.status === 'concluido');
  const pending = active.filter((p) => p.status !== 'concluido');
  const estTotal = sumCents(active.map((p) => p.estimatedCost));
  const actTotal = sumCents(active.map((p) => p.actualCost));

  if (config.sections.resumo) {
    sections.push({
      kind: 'summary',
      title: 'Resumo dos projetos',
      cards: [
        { label: 'Tarefas no recorte', value: formatNumber(baseList.length) },
        { label: 'Progresso', value: `${pct(completed.length, active.length)}%`, hint: `${completed.length} de ${active.length} ativas concluídas`, tone: 'accent' },
        { label: 'Pendentes', value: formatNumber(pending.length), tone: pending.length > 0 ? 'warning' : 'success' },
        { label: 'Concluídas', value: formatNumber(completed.length), tone: 'success' },
        { label: 'Custo estimado', value: formatBRL(estTotal) },
        { label: 'Custo real informado', value: formatBRL(actTotal) },
      ],
    });
  }

  if (config.sections.tarefas) {
    sections.push({
      kind: 'table',
      title: 'Tarefas do projeto',
      columns: [
        { label: 'Tarefa / Descrição', weight: 2.4 },
        { label: 'Tipo', weight: 1.15 },
        { label: 'Prioridade', weight: 0.85 },
        { label: 'Status', weight: 1.25 },
        { label: 'Estimado', weight: 0.95, align: 'right' },
        { label: 'Real', weight: 0.95, align: 'right' },
      ],
      rows: baseList.map((p) => {
        const parentNote = p.parentId ? `\nSubtarefa de: ${safeRefText(p.parentId, projMap)}` : '';
        const desc = p.description.trim() ? `\n${p.description.trim()}` : '';
        return [
          `${p.title}${parentNote}${desc}`,
          labelOf(PROJECT_TYPE, p.type),
          labelOf(PRIORITY, p.priority),
          labelOf(PROJECT_STATUS, p.status),
          formatBRL(p.estimatedCost),
          formatBRL(p.actualCost),
        ];
      }),
      emptyText: 'Nenhuma tarefa de projeto encontrada para os filtros selecionados.',
    });
  }

  if (config.sections.dependencias) {
    const depRows: string[][] = [];
    for (const p of baseList) {
      const hasDeps = p.dependsOn.length > 0;
      const children = data.projectItems.filter((c) => c.parentId === p.id);
      if (!hasDeps && children.length === 0) continue;

      const missingDeps = p.dependsOn.filter((id) => !projMap.has(id)).length;
      if (missingDeps > 0) {
        warnings.push(`A tarefa "${p.title}" possui ${missingDeps} dependência(s) removida(s).`);
      }

      const depNames = p.dependsOn.map((id) => safeRefText(id, projMap));
      const blocked = getIncompleteDependencies(data.projectItems, p);
      const childNames = children.map((c) => `${c.title} (${labelOf(PROJECT_STATUS, c.status)})`);
      depRows.push([
        p.title,
        depNames.length ? depNames.join('; ') : 'Nenhuma',
        blocked.length ? `Pendente: ${blocked.map((b) => b.title).join(', ')}` : hasDeps ? 'Liberada' : '—',
        childNames.length ? childNames.join('; ') : 'Nenhuma',
      ]);
    }
    sections.push({
      kind: 'table',
      title: 'Dependências e subtarefas',
      columns: [
        { label: 'Tarefa', weight: 1.8 },
        { label: 'Depende de', weight: 1.8 },
        { label: 'Situação da dependência', weight: 1.5 },
        { label: 'Subtarefas vinculadas', weight: 1.9 },
      ],
      rows: depRows,
      emptyText: 'Nenhuma dependência ou subtarefa cadastrada neste recorte.',
    });
  }

  return { sections, recordCount: baseList.length, warnings };
}

/* ------------------------------------------------------------------ */
/* E. Financeiro                                                       */
/* ------------------------------------------------------------------ */

function buildFinancialReport(config: ReportConfig, data: ReportDataBundle, todayStr: string): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];

  const filteredExpenses = filterExpenses(data.expenses, {
    fromDate: config.fromDate,
    toDate: config.toDate,
    category: config.expenseCategory,
    paymentStatus: config.paymentStatus,
    paymentMethod: config.paymentMethod,
  });

  const filteredInstallments = filterInstallments(data.installmentPurchases, {
    category: config.expenseCategory,
    status: config.installmentStatus,
  }).filter((ip) => {
    if (config.paymentMethod && ip.paymentMethod !== config.paymentMethod) return false;
    return true;
  });

  const summary = computeVehicleFinanceSummary(
    filteredExpenses,
    filteredInstallments,
    data.projectItems,
    todayStr,
  );

  const projectMap = new Map(data.projectItems.map((p) => [p.id, p.title]));
  const maintMap = new Map(data.maintenance.map((m) => [m.id, m.description || m.component || 'Serviço']));

  if (config.sections.resumo) {
    sections.push({
      kind: 'summary',
      title: 'Visão geral financeira do veículo',
      cards: [
        { label: 'Total gasto no veículo', value: formatBRL(summary.totalSpentCents), tone: 'accent' },
        { label: 'Total pago', value: formatBRL(summary.paidTotalCents), tone: 'success' },
        {
          label: 'Total pendente',
          value: formatBRL(summary.pendingTotalCents),
          tone: summary.pendingTotalCents > 0 ? 'warning' : 'neutral',
        },
        { label: 'Gastos no mês atual', value: formatBRL(summary.currentMonthCents), tone: 'info' },
        { label: 'Investido no projeto', value: formatBRL(summary.projectInvestedCents), tone: 'neutral' },
        {
          label: 'Parcelamentos em andamento',
          value: formatNumber(summary.activeInstallmentCount),
          hint: `${formatNumber(summary.expenseCount)} despesa(s) avulsa(s)`,
        },
      ],
      note: 'Cada despesa e cada parcela válida (não cancelada) é contabilizada exatamente uma vez, sem duplicar o valor total de compras parceladas.',
    });
  }

  if (config.sections.areas) {
    sections.push({
      kind: 'table',
      title: 'Manutenção vs. restauração e personalização',
      columns: [
        { label: 'Grupo', weight: 2.4 },
        { label: 'Total', weight: 1.2, align: 'right' },
        { label: 'Participação', weight: 1.0, align: 'right' },
      ],
      rows: [
        [
          'Manutenção',
          formatBRL(summary.maintenanceSpentCents),
          `${pct(summary.maintenanceSpentCents, summary.totalSpentCents)}%`,
        ],
        [
          'Restauração e personalização',
          formatBRL(summary.restorationSpentCents),
          `${pct(summary.restorationSpentCents, summary.totalSpentCents)}%`,
        ],
      ],
      emptyText: 'Sem gastos suficientes para agrupamento por área.',
    });
  }

  if (config.sections.categorias) {
    sections.push({
      kind: 'table',
      title: 'Gastos por categoria',
      columns: [
        { label: 'Categoria', weight: 2.4 },
        { label: 'Qtd.', weight: 0.6, align: 'right' },
        { label: 'Pago', weight: 1.0, align: 'right' },
        { label: 'Pendente', weight: 1.0, align: 'right' },
        { label: 'Total', weight: 1.1, align: 'right' },
        { label: 'Parte', weight: 0.7, align: 'right' },
      ],
      rows: summary.byCategory.map((c) => [
        labelOf(EXPENSE_CATEGORY, c.category),
        String(c.count),
        formatBRL(c.paidCents),
        formatBRL(c.pendingCents),
        formatBRL(c.totalCents),
        `${c.sharePct}%`,
      ]),
      emptyText: 'Nenhuma despesa ou compra parcelada encontrada para agrupar por categoria.',
    });
  }

  if (config.sections.mensal) {
    sections.push({
      kind: 'table',
      title: 'Gastos por mês e evolução acumulada',
      columns: [
        { label: 'Mês', weight: 1.2 },
        { label: 'Pago', weight: 1.1, align: 'right' },
        { label: 'Pendente', weight: 1.1, align: 'right' },
        { label: 'Total do mês', weight: 1.15, align: 'right' },
        { label: 'Acumulado', weight: 1.15, align: 'right' },
      ],
      rows: summary.byMonth.map((m) => [
        formatMonth(m.month),
        formatBRL(m.paidCents),
        formatBRL(m.pendingCents),
        formatBRL(m.totalCents),
        formatBRL(m.cumulativeCents),
      ]),
      emptyText: 'Sem movimentação suficiente para evolução mensal.',
      note: 'Compras parceladas são distribuídas nos meses dos respectivos vencimentos para evitar dupla contagem.',
    });
  }

  if (config.sections.parcelamentos) {
    sections.push({
      kind: 'table',
      title: 'Compras parceladas',
      columns: [
        { label: 'Descrição', weight: 2.1 },
        { label: 'Categoria', weight: 1.3 },
        { label: 'Parcelas', weight: 1.0 },
        { label: 'Pago', weight: 1.0, align: 'right' },
        { label: 'Restante', weight: 1.0, align: 'right' },
        { label: 'Total', weight: 1.0, align: 'right' },
        { label: 'Situação', weight: 0.95 },
      ],
      rows: filteredInstallments.map((ip) => {
        const sched = computeInstallmentSchedule(ip, todayStr);
        return [
          `${ip.description}\n${labelOf(INSTALLMENT_INTERVAL, ip.interval)} · ${labelOf(PAYMENT_METHOD, ip.paymentMethod)}`,
          labelOf(EXPENSE_CATEGORY, ip.category),
          `${sched.paidCount}/${ip.installmentCount}\nPróx.: ${sched.nextDueParcel ? formatDate(sched.nextDueParcel.dueDate) : '—'}`,
          formatBRL(sched.paidAmountCents),
          formatBRL(sched.remainingAmountCents),
          formatBRL(ip.totalAmount),
          labelOf(INSTALLMENT_STATUS, ip.status),
        ];
      }),
      emptyText: 'Nenhuma compra parcelada cadastrada para os filtros selecionados.',
    });
  }

  if (config.sections.lancamentos) {
    sections.push({
      kind: 'table',
      title: 'Histórico detalhado de despesas',
      columns: [
        { label: 'Data', weight: 0.9 },
        { label: 'Descrição / Vínculo', weight: 2.4 },
        { label: 'Categoria', weight: 1.3 },
        { label: 'Pagamento', weight: 1.0 },
        { label: 'Situação', weight: 0.9 },
        { label: 'Valor', weight: 1.05, align: 'right' },
      ],
      rows: filteredExpenses.map((e) => {
        const linkParts: string[] = [];
        if (e.projectItemId) linkParts.push(`Projeto: ${safeRefText(e.projectItemId, projectMap, 'removido')}`);
        if (e.maintenanceId) linkParts.push(`Manutenção: ${safeRefText(e.maintenanceId, maintMap, 'removida')}`);
        return [
          formatDate(e.date),
          linkParts.length ? `${e.description}\n${linkParts.join(' · ')}` : e.description,
          labelOf(EXPENSE_CATEGORY, e.category),
          labelOf(PAYMENT_METHOD, e.paymentMethod),
          labelOf(PAYMENT_STATUS, e.paymentStatus),
          formatBRL(e.amount),
        ];
      }),
      emptyText: 'Nenhuma despesa avulsa encontrada para os filtros selecionados.',
    });
  }

  return { sections, recordCount: summary.recordCount, warnings };
}

/* ------------------------------------------------------------------ */
/* F. Pesquisa e comparação de produtos                                */
/* ------------------------------------------------------------------ */

function buildProductsReport(config: ReportConfig, data: ReportDataBundle): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];
  const prodMap = new Map(data.products.map((p) => [p.id, p]));

  const filtered = filterAndSortProducts(data.products, {
    category: config.productCategory,
    status: config.purchaseStatus,
  });

  if (config.sections.resumo) {
    const selected = filtered.filter((p) => p.chosen || p.status === 'escolhido').length;
    const purchased = filtered.filter((p) => p.status === 'comprado' || p.status === 'instalado').length;
    const discarded = filtered.filter((p) => p.status === 'desistido').length;
    const verify = filtered.filter((p) => p.compatibility === 'verificar').length;
    sections.push({
      kind: 'summary',
      title: 'Resumo da pesquisa de produtos',
      cards: [
        { label: 'Produtos no recorte', value: formatNumber(filtered.length) },
        { label: 'Selecionados', value: formatNumber(selected), tone: 'accent' },
        { label: 'Comprados / instalados', value: formatNumber(purchased), tone: 'success' },
        { label: 'Descartados', value: formatNumber(discarded) },
        { label: 'Requerem verificação', value: formatNumber(verify), tone: verify > 0 ? 'warning' : 'success' },
      ],
      note: 'Os status de compatibilidade refletem exclusivamente os registros e fontes informados pelo proprietário.',
    });
  }

  if (config.sections.produtos) {
    sections.push({
      kind: 'table',
      title: 'Produtos cadastrados',
      columns: [
        { label: 'Produto / Marca', weight: 2.1 },
        { label: 'Categoria', weight: 1.2 },
        { label: 'Compatibilidade', weight: 1.35 },
        { label: 'Status', weight: 1.1 },
        { label: 'Custo est.', weight: 1.0, align: 'right' },
        { label: 'Observação / Decisão', weight: 1.55 },
      ],
      rows: filtered.map((p) => {
        const linkedExp = findLinkedExpense(p, data.expenses);
        const totalEst = totalEstimatedProductCents(p);
        const brandModel = [p.brand, p.model].filter(Boolean).join(' ');
        const compatSrc = p.compatibilitySource ? `\nFonte: ${p.compatibilitySource}` : '';
        const notes = [
          p.chosen ? 'Preferido.' : '',
          p.decisionReason || '',
          linkedExp ? `Despesa vinculada: ${formatBRL(linkedExp.amount)}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        return [
          `${p.name}${brandModel ? `\n${brandModel}` : ''}`,
          productCategoryLabel(p.category, data.productCategories),
          `${labelOf(COMPATIBILITY, p.compatibility)}${compatSrc}`,
          labelOf(PURCHASE_STATUS, p.status),
          formatBRL(totalEst),
          notes || p.notes || '—',
        ];
      }),
      emptyText: 'Nenhum produto encontrado para os filtros selecionados.',
    });
  }

  if (config.sections.especificacoes) {
    const specRows: string[][] = [];
    for (const p of filtered) {
      const filledSpecs = (p.specs ?? []).filter((s) => s.value.trim().length > 0);
      if (filledSpecs.length === 0) continue;
      specRows.push([
        p.name,
        filledSpecs.map((s) => `${s.label}: ${s.value}${s.unit ? ' ' + s.unit : ''}`).join(' | '),
      ]);
    }
    sections.push({
      kind: 'table',
      title: 'Especificações técnicas informadas',
      columns: [
        { label: 'Produto', weight: 1.8 },
        { label: 'Especificações', weight: 4.2 },
      ],
      rows: specRows,
      emptyText: 'Nenhuma especificação técnica preenchida para os produtos selecionados.',
      note: 'Campos não preenchidos não são estimados nem completados automaticamente.',
    });
  }

  if (config.sections.precos) {
    const priceRows: string[][] = [];
    for (const p of filtered) {
      const stats = computePriceHistoryStats(p.priceHistory);
      if (stats.count === 0) continue;
      priceRows.push([
        p.name,
        String(stats.count),
        formatBRL(stats.lowestCents),
        formatBRL(stats.highestCents),
        formatBRL(stats.latestCents),
        formatBRL(stats.diffCents),
      ]);
    }
    sections.push({
      kind: 'table',
      title: 'Histórico de preços registrado pelo proprietário',
      columns: [
        { label: 'Produto', weight: 2.2 },
        { label: 'Registros', weight: 0.75, align: 'right' },
        { label: 'Menor', weight: 1.0, align: 'right' },
        { label: 'Maior', weight: 1.0, align: 'right' },
        { label: 'Mais recente', weight: 1.05, align: 'right' },
        { label: 'Variação', weight: 1.0, align: 'right' },
      ],
      rows: priceRows,
      emptyText: 'Nenhum histórico de preços registrado ainda.',
      note: 'Valores correspondem às pesquisas salvas localmente — não representam cotação em tempo real.',
    });
  }

  if (config.sections.comparacoes) {
    const validComparisons = data.productComparisons.filter((cmp) =>
      cmp.productIds.some((id) => filtered.some((p) => p.id === id)),
    );
    for (const cmp of validComparisons) {
      const prods = cmp.productIds.map((id) => prodMap.get(id)).filter((p): p is Purchase => !!p);
      if (prods.length < cmp.productIds.length) {
        warnings.push(`A comparação "${cmp.title}" contém referência(s) a produto(s) removido(s).`);
      }
      if (prods.length === 0) continue;
      const matrix = buildComparisonMatrix(prods);
      const colWeight = Number((4.5 / prods.length).toFixed(2));
      const baseRows: string[][] = [
        ['Compatibilidade', ...prods.map((p) => labelOf(COMPATIBILITY, p.compatibility))],
        ['Status', ...prods.map((p) => labelOf(PURCHASE_STATUS, p.status))],
        ['Custo est. total', ...prods.map((p) => formatBRL(totalEstimatedProductCents(p)))],
        ...matrix.map((row) => [
          row.unitMismatch ? `${row.label} (unidades distintas)` : row.label,
          ...row.cells.map((c) => c.display),
        ]),
      ];
      sections.push({
        kind: 'table',
        title: `Comparação: ${cmp.title}`,
        columns: [
          { label: 'Critério', weight: 1.7 },
          ...prods.map((p) => ({ label: p.name, weight: colWeight })),
        ],
        rows: baseRows,
        note: cmp.notes || 'Diferenças apresentadas sem escolha automática de vencedor.',
      });
    }
    if (validComparisons.length === 0) {
      sections.push({
        kind: 'table',
        title: 'Comparações salvas',
        columns: [{ label: 'Comparação', weight: 1 }],
        rows: [],
        emptyText: 'Nenhuma comparação salva encontrada para os produtos deste recorte.',
      });
    }
  }

  return { sections, recordCount: filtered.length, warnings };
}

/* ------------------------------------------------------------------ */
/* G. Galeria e histórico visual                                       */
/* ------------------------------------------------------------------ */

function buildGalleryReport(config: ReportConfig, data: ReportDataBundle): {
  sections: ReportSection[];
  recordCount: number;
  warnings: string[];
} {
  const sections: ReportSection[] = [];
  const warnings: string[] = [];
  const catMap = new Map(data.categories.map((c) => [c.id, c.name]));
  const inspMap = new Map(data.inspectionItems.map((i) => [i.id, i.name]));
  const projMap = new Map(data.projectItems.map((p) => [p.id, p.title]));
  const maintMap = new Map(data.maintenance.map((m) => [m.id, m.description || labelOf(MAINTENANCE_TYPE, m.type)]));
  const mediaMap = new Map(uniqueMediaById(data.media).map((m) => [m.id, m]));

  let recordCount = 0;

  if (config.sections.fotos) {
    const { entries, missingCount } = buildPhotoEntries(
      data.media,
      config.selectedMediaIds,
      catMap,
      inspMap,
      projMap,
      maintMap,
    );
    if (missingCount > 0) {
      warnings.push(`${missingCount} foto(s) selecionada(s) não foram encontradas e foram ignoradas.`);
    }
    recordCount += entries.length;
    sections.push({
      kind: 'photos',
      title: 'Fotos selecionadas para o relatório',
      photos: entries,
      note:
        entries.length === 0
          ? 'Selecione manualmente as fotos que deseja incluir na configuração. Nenhuma imagem é adicionada automaticamente.'
          : 'As imagens são redimensionadas em memória apenas na exportação do PDF, sem duplicar arquivos no banco local.',
    });
  }

  if (config.sections.comparacoes) {
    const rows: string[][] = [];
    for (const cmp of data.mediaComparisons) {
      const b = mediaMap.get(cmp.beforeMediaId);
      const a = mediaMap.get(cmp.afterMediaId);
      if (!b || !a) {
        warnings.push(`A comparação visual "${cmp.title}" referencia mídia ausente.`);
      }
      rows.push([
        cmp.title,
        b ? `${b.description || b.name} (${formatDate(b.takenAt)})` : 'Foto removida',
        a ? `${a.description || a.name} (${formatDate(a.takenAt)})` : 'Foto removida',
        cmp.notes || '—',
      ]);
    }
    recordCount += rows.length;
    sections.push({
      kind: 'table',
      title: 'Comparações antes e depois registradas',
      columns: [
        { label: 'Título', weight: 1.6 },
        { label: 'Antes', weight: 1.6 },
        { label: 'Depois', weight: 1.6 },
        { label: 'Observações', weight: 1.6 },
      ],
      rows,
      emptyText: 'Nenhuma comparação antes/depois cadastrada.',
      note: 'Diferenças visuais não substituem diagnóstico técnico ou verificação mecânica profissional.',
    });
  }

  return { sections, recordCount, warnings };
}

/* ------------------------------------------------------------------ */
/* Função principal                                                    */
/* ------------------------------------------------------------------ */

export function buildReportDocument(config: ReportConfig, data: ReportDataBundle): ReportDocument {
  const todayStr = data.today ?? todayISO();
  const meta = getReportTypeMeta(config.type);
  let result: { sections: ReportSection[]; recordCount: number; warnings: string[] };

  switch (config.type) {
    case 'veiculo':
      result = buildVehicleReport(config, data, todayStr);
      break;
    case 'inspecoes':
      result = buildInspectionsReport(config, data);
      break;
    case 'manutencao':
      result = buildMaintenanceReport(config, data, todayStr);
      break;
    case 'projeto':
      result = buildProjectsReport(config, data);
      break;
    case 'financeiro':
      result = buildFinancialReport(config, data, todayStr);
      break;
    case 'produtos':
      result = buildProductsReport(config, data);
      break;
    case 'galeria':
      result = buildGalleryReport(config, data);
      break;
  }

  const sections = [...result.sections];
  if (config.notes.trim()) {
    sections.push({
      kind: 'note',
      title: 'Observações adicionais',
      text: config.notes.trim(),
    });
  }

  const generatedDate = config.generatedDate || todayStr;

  return {
    type: config.type,
    title: config.title.trim() || meta.defaultTitle,
    subtitle: config.subtitle.trim(),
    vehicleLabel: vehicleDisplayLabel(data.vehicle),
    generatedDate,
    periodLabel: periodLabelOf(config.fromDate, config.toDate),
    filename: makeReportFilename(config.type, generatedDate),
    notes: config.notes.trim(),
    sections,
    estimatedPages: estimatePages(sections, config.notes),
    isEmpty: result.recordCount === 0,
    warnings: result.warnings,
    recordCount: result.recordCount,
  };
}
