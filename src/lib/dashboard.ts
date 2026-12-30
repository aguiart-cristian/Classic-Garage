/**
 * Cálculos puros do painel principal (Dashboard).
 * Toda lógica de agregação fica fora dos componentes visuais.
 * Nenhum valor é inventado: apenas dados reais armazenados no IndexedDB.
 */
import {
  AREA_GROUPS,
  EVALUATED,
  ISSUE_STATUSES,
  OK_STATUSES,
  PRIORITY_RANK,
  RESTORATION_TYPES,
  UPGRADE_TYPES,
  WISH_STATUSES,
} from '../data/options';
import { computeFinancialSummary, type CategorySpend, type FinancialSummary } from './finance';
import { classifyInspectionItem, computeInspectionProgress, formatItemDiagnosisSummary, readItemDiagnostics } from './inspection';
import { evaluateReminder, sortEvaluatedReminders, type EvaluatedReminder, type ReminderDueStatus } from './project-maintenance';
import { pct, sumCents, toLocalISODate, todayISO } from './utils';
import { classifyForTriage, type TriageItemView } from './workflow';
import type {
  Activity,
  AppSettings,
  AreaGroup,
  Cents,
  Expense,
  ExpenseCategory,
  InspectionCategory,
  InspectionItem,
  ProjectItem,
  Reminder,
  Vehicle,
} from '../types';

export interface GroupProgress {
  group: AreaGroup;
  label: string;
  icon: string;
  total: number;
  applicable: number;
  evaluated: number;
  uninspected: number;
  ok: number;
  issues: number;
  critical: number;
  attention: number;
  wishes: number;
  inProgress: number;
  percentEvaluated: number;
}

export interface InspectionSummary {
  total: number;
  applicable: number;
  evaluated: number;
  uninspected: number;
  ok: number;
  issues: number;
  wishes: number;
  inProgress: number;
  highPriorityIssues: number;
  completionPct: number;
  byGroup: GroupProgress[];
  pendingItems: InspectionItem[];
  pendingTriage: TriageItemView[];
}

export interface GroupedActivity {
  id: string;
  icon: string;
  title: string;
  subtitle?: string;
  count: number;
  latestAt: string;
  dayISO: string;
  items: Activity[];
}

export interface ProjectSummary {
  total: number;
  active: number;
  completed: number;
  inProgress: number;
  abandoned: number;
  completionPct: number;
  pendingRestoration: number;
  plannedUpgrades: number;
  completedUpgrades: number;
  estimatedActiveCents: Cents;
  topPending: ProjectItem[];
}

export type { EvaluatedReminder, ReminderDueStatus };

export interface MaintenanceSummary {
  activeCount: number;
  overdueCount: number;
  dueSoonCount: number;
  okCount: number;
  unconfiguredCount: number;
  items: EvaluatedReminder[];
}

export type { CategorySpend };
export type FinanceSummary = FinancialSummary;

export interface VehicleCompleteness {
  filled: number;
  total: number;
  missingLabels: string[];
}

export interface DashboardMetrics {
  vehicle: VehicleCompleteness;
  inspection: InspectionSummary;
  project: ProjectSummary;
  maintenance: MaintenanceSummary;
  finance: FinanceSummary;
  recentActivity: Activity[];
  groupedActivity: GroupedActivity[];
  isFreshStart: boolean;
}

export interface DashboardInput {
  vehicle: Vehicle;
  categories: InspectionCategory[];
  items: InspectionItem[];
  projectItems: ProjectItem[];
  expenses: Expense[];
  reminders: Reminder[];
  activities: Activity[];
  settings: AppSettings;
  today?: string; // 'AAAA-MM-DD' (permite testes determinísticos)
}

function computeVehicleCompleteness(v: Vehicle): VehicleCompleteness {
  const checks: [string, boolean][] = [
    ['Versão', v.version.trim().length > 0],
    ['Motor', v.engine.trim().length > 0],
    ['Combustível', v.fuel.trim().length > 0],
    ['Câmbio', v.transmission.trim().length > 0],
    ['Cor', v.color.trim().length > 0],
    ['Quilometragem', v.mileage !== null && v.mileage >= 0],
  ];
  const missingLabels = checks.filter(([, ok]) => !ok).map(([label]) => label);
  return { filled: checks.length - missingLabels.length, total: checks.length, missingLabels };
}

function computeInspection(categories: InspectionCategory[], items: InspectionItem[]): InspectionSummary {
  const progress = computeInspectionProgress(items, categories);
  const catMap = new Map<string, InspectionCategory>();
  const catGroupMap = new Map<string, AreaGroup>();
  const catKeyMap = new Map<string, string>();
  for (const c of categories) {
    catMap.set(c.id, c);
    catGroupMap.set(c.id, c.group);
    catKeyMap.set(c.id, c.key);
  }

  const groupStats = new Map<
    AreaGroup,
    {
      total: number;
      applicable: number;
      evaluated: number;
      uninspected: number;
      ok: number;
      issues: number;
      critical: number;
      attention: number;
      wishes: number;
      inProgress: number;
    }
  >();
  for (const g of AREA_GROUPS) {
    groupStats.set(g.value, {
      total: 0,
      applicable: 0,
      evaluated: 0,
      uninspected: 0,
      ok: 0,
      issues: 0,
      critical: 0,
      attention: 0,
      wishes: 0,
      inProgress: 0,
    });
  }

  const pendingTriageList: TriageItemView[] = [];

  for (const item of items) {
    const group = catGroupMap.get(item.categoryId) ?? 'exterior';
    const catKey = catKeyMap.get(item.categoryId);
    const gs = groupStats.get(group)!;
    gs.total += 1;

    const cls = classifyInspectionItem(item, catKey);
    if (cls.bucket === 'na') continue;

    gs.applicable += 1;

    if (cls.bucket !== 'uninspected') {
      gs.evaluated += 1;
    } else {
      gs.uninspected += 1;
    }

    if (cls.bucket === 'ok') {
      gs.ok += 1;
    } else if (cls.bucket === 'issue') {
      const severity = classifyForTriage(item, catKey);
      gs.issues += 1;
      if (severity === 'critical') {
        gs.critical += 1;
      } else {
        gs.attention += 1;
      }
      pendingTriageList.push({
        item,
        category: catMap.get(item.categoryId),
        severity: severity === 'critical' ? 'critical' : 'attention',
        diagnosisSummary: formatItemDiagnosisSummary(item, catKey),
        defects: readItemDiagnostics(item),
      });
    } else if (cls.bucket === 'wish') {
      gs.wishes += 1;
    } else if (cls.bucket === 'in-progress') {
      gs.inProgress += 1;
    }
  }

  pendingTriageList.sort((a, b) => {
    const sa = a.severity === 'critical' ? 0 : 1;
    const sb = b.severity === 'critical' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    const pa = a.item.priority ? PRIORITY_RANK[a.item.priority] : 5;
    const pb = b.item.priority ? PRIORITY_RANK[b.item.priority] : 5;
    if (pa !== pb) return pa - pb;
    return a.item.name.localeCompare(b.item.name, 'pt-BR');
  });

  const byGroup: GroupProgress[] = AREA_GROUPS.map((g) => {
    const gs = groupStats.get(g.value)!;
    return {
      group: g.value,
      label: g.label,
      icon: g.icon || 'folder',
      ...gs,
      percentEvaluated: pct(gs.evaluated, gs.applicable),
    };
  })
    .filter((g) => g.total > 0)
    .sort((a, b) => {
      if (b.critical !== a.critical) return b.critical - a.critical;
      if (b.attention !== a.attention) return b.attention - a.attention;
      if (b.issues !== a.issues) return b.issues - a.issues;
      return a.label.localeCompare(b.label, 'pt-BR');
    });

  const topTriage = pendingTriageList.slice(0, 6);

  return {
    total: progress.total,
    applicable: progress.applicable,
    evaluated: progress.evaluated,
    uninspected: progress.uninspected,
    ok: progress.ok,
    issues: progress.issues,
    wishes: progress.wishes,
    inProgress: progress.inProgress,
    highPriorityIssues: progress.criticalOrHigh,
    completionPct: progress.completionPct,
    byGroup,
    pendingItems: topTriage.map((t) => t.item),
    pendingTriage: topTriage,
  };
}

function computeProject(projectItems: ProjectItem[]): ProjectSummary {
  const abandoned = projectItems.filter((p) => p.status === 'desisti').length;
  const activeItems = projectItems.filter((p) => p.status !== 'desisti');
  const completed = activeItems.filter((p) => p.status === 'concluido').length;
  const inProgress = activeItems.filter((p) => p.status === 'em-andamento').length;
  const openItems = activeItems.filter((p) => p.status !== 'concluido');

  const pendingRestoration = openItems.filter((p) => RESTORATION_TYPES.includes(p.type)).length;
  const plannedUpgrades = openItems.filter((p) => UPGRADE_TYPES.includes(p.type)).length;
  const completedUpgrades = activeItems.filter((p) => p.status === 'concluido' && UPGRADE_TYPES.includes(p.type)).length;

  const estimatedActiveCents = sumCents(openItems.map((p) => p.estimatedCost));

  const topPending = [...openItems]
    .sort((a, b) => {
      const aRun = a.status === 'em-andamento' ? 0 : 1;
      const bRun = b.status === 'em-andamento' ? 0 : 1;
      if (aRun !== bRun) return aRun - bRun;
      const pa = PRIORITY_RANK[a.priority];
      const pb = PRIORITY_RANK[b.priority];
      if (pa !== pb) return pa - pb;
      return a.order - b.order;
    })
    .slice(0, 6);

  return {
    total: projectItems.length,
    active: activeItems.length,
    completed,
    inProgress,
    abandoned,
    completionPct: pct(completed, activeItems.length),
    pendingRestoration,
    plannedUpgrades,
    completedUpgrades,
    estimatedActiveCents,
    topPending,
  };
}

function evaluateReminders(
  reminders: Reminder[],
  currentKm: number | null,
  settings: AppSettings,
  todayStr: string,
): MaintenanceSummary {
  const active = reminders.filter((r) => r.active);
  const items = sortEvaluatedReminders(
    active.map((r) => evaluateReminder(r, currentKm, settings, todayStr)),
  );

  return {
    activeCount: active.length,
    overdueCount: items.filter((i) => i.status === 'atrasado').length,
    dueSoonCount: items.filter((i) => i.status === 'proximo').length,
    okCount: items.filter((i) => i.status === 'em-dia').length,
    unconfiguredCount: items.filter((i) => i.status === 'sem-base').length,
    items: items.slice(0, 6),
  };
}

function computeFinance(expenses: Expense[], settings: AppSettings, todayStr: string): FinancialSummary {
  return computeFinancialSummary(expenses, settings, todayStr);
}

function extractActivityPrefix(text: string): { prefix: string; detail: string } {
  const idx = text.indexOf(':');
  if (idx > 0 && idx <= 28) {
    return {
      prefix: text.slice(0, idx).trim(),
      detail: text.slice(idx + 1).trim(),
    };
  }
  return { prefix: '', detail: text.trim() };
}

/**
 * Consolidates sequential activity entries of the same type/context on the same BRT day
 * into concise summary rows so repetitive inspection updates do not flood the Dashboard feed.
 */
export function groupRecentActivities(activities: Activity[], limit = 8): GroupedActivity[] {
  const sorted = [...activities].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const groups: GroupedActivity[] = [];

  for (const act of sorted) {
    const dayISO = toLocalISODate(act.at) || act.at.slice(0, 10);
    const { prefix, detail } = extractActivityPrefix(act.text);
    const contextKey = `${dayISO}|${act.icon}|${prefix.toLowerCase()}`;
    const last = groups[groups.length - 1];
    const lastPrefix = last ? extractActivityPrefix(last.items[0].text).prefix.toLowerCase() : '';
    const lastKey = last ? `${last.dayISO}|${last.icon}|${lastPrefix}` : '';

    if (last && prefix && contextKey === lastKey) {
      last.items.push(act);
      last.count = last.items.length;
      const latestDetail = extractActivityPrefix(last.items[0].text).detail;
      if (prefix.toLowerCase() === 'inspeção' || prefix.toLowerCase() === 'inspecao') {
        last.title = `Inspeção: ${last.count} itens atualizados`;
      } else {
        last.title = `${prefix}: ${last.count} atualizações`;
      }
      if (latestDetail) {
        last.subtitle = `Mais recente: ${latestDetail}`;
      }
    } else {
      if (groups.length >= limit) break;
      groups.push({
        id: act.id,
        icon: act.icon,
        title: act.text,
        count: 1,
        latestAt: act.at,
        dayISO,
        items: [act],
      });
      // Prevent unused warning when single item
      void detail;
    }
  }

  return groups;
}

export function computeDashboardMetrics(input: DashboardInput): DashboardMetrics {
  const todayStr = input.today ?? todayISO();
  const vehicle = computeVehicleCompleteness(input.vehicle);
  const inspection = computeInspection(input.categories, input.items);
  const project = computeProject(input.projectItems);
  const maintenance = evaluateReminders(input.reminders, input.vehicle.mileage, input.settings, todayStr);
  const finance = computeFinance(input.expenses, input.settings, todayStr);

  const sortedActivities = [...input.activities].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const recentActivity = sortedActivities.slice(0, 8);
  const groupedActivity = groupRecentActivities(sortedActivities, 8);

  const isFreshStart =
    inspection.evaluated === 0 &&
    project.total === 0 &&
    finance.count === 0 &&
    maintenance.activeCount === 0;

  return {
    vehicle,
    inspection,
    project,
    maintenance,
    finance,
    recentActivity,
    groupedActivity,
    isFreshStart,
  };
}
