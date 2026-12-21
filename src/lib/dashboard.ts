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
import { addMonths, daysBetween, parseISODate, pct, sumCents, todayISO } from './utils';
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
  ok: number;
  issues: number;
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

export type ReminderDueStatus = 'atrasado' | 'proximo' | 'em-dia' | 'sem-base';

export interface EvaluatedReminder {
  reminder: Reminder;
  status: ReminderDueStatus;
  nextDate: string | null;
  daysLeft: number | null;
  nextKm: number | null;
  kmLeft: number | null;
}

export interface MaintenanceSummary {
  activeCount: number;
  overdueCount: number;
  dueSoonCount: number;
  okCount: number;
  unconfiguredCount: number;
  items: EvaluatedReminder[];
}

export interface CategorySpend {
  category: ExpenseCategory;
  totalCents: Cents;
  sharePct: number;
}

export interface FinanceSummary {
  count: number;
  paidCents: Cents;
  pendingCents: Cents;
  installmentCents: Cents;
  quotedCents: Cents;
  committedCents: Cents;
  monthPaidCents: Cents;
  budgetTotalCents: Cents | null;
  budgetMonthlyCents: Cents | null;
  budgetTotalPct: number | null;
  budgetMonthlyPct: number | null;
  byCategory: CategorySpend[];
}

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
  const catGroupMap = new Map<string, AreaGroup>();
  for (const c of categories) catGroupMap.set(c.id, c.group);

  let applicable = 0;
  let evaluated = 0;
  let ok = 0;
  let issues = 0;
  let wishes = 0;
  let inProgress = 0;
  let highPriorityIssues = 0;

  const groupStats = new Map<AreaGroup, { total: number; applicable: number; evaluated: number; ok: number; issues: number; wishes: number; inProgress: number }>();
  for (const g of AREA_GROUPS) {
    groupStats.set(g.value, { total: 0, applicable: 0, evaluated: 0, ok: 0, issues: 0, wishes: 0, inProgress: 0 });
  }

  const pendingItems: InspectionItem[] = [];

  for (const item of items) {
    const group = catGroupMap.get(item.categoryId) ?? 'exterior';
    const gs = groupStats.get(group)!;
    gs.total += 1;

    if (item.status === 'nao-aplicavel') continue;

    applicable += 1;
    gs.applicable += 1;

    if (EVALUATED(item.status)) {
      evaluated += 1;
      gs.evaluated += 1;
    }

    if (OK_STATUSES.includes(item.status)) {
      ok += 1;
      gs.ok += 1;
    } else if (ISSUE_STATUSES.includes(item.status)) {
      issues += 1;
      gs.issues += 1;
      if (item.priority === 'critica' || item.priority === 'alta') highPriorityIssues += 1;
      pendingItems.push(item);
    } else if (WISH_STATUSES.includes(item.status)) {
      wishes += 1;
      gs.wishes += 1;
    } else if (item.status === 'em-andamento') {
      inProgress += 1;
      gs.inProgress += 1;
    }
  }

  pendingItems.sort((a, b) => {
    const pa = a.priority ? PRIORITY_RANK[a.priority] : 5;
    const pb = b.priority ? PRIORITY_RANK[b.priority] : 5;
    if (pa !== pb) return pa - pb;
    return a.name.localeCompare(b.name, 'pt-BR');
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
  }).filter((g) => g.total > 0);

  return {
    total: items.length,
    applicable,
    evaluated,
    uninspected: Math.max(0, applicable - evaluated),
    ok,
    issues,
    wishes,
    inProgress,
    highPriorityIssues,
    completionPct: pct(evaluated, applicable),
    byGroup,
    pendingItems: pendingItems.slice(0, 6),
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
  const todayDate = parseISODate(todayStr) ?? new Date();
  const active = reminders.filter((r) => r.active);
  const items: EvaluatedReminder[] = active.map((reminder) => {
    let nextDate: string | null = null;
    let daysLeft: number | null = null;
    let nextKm: number | null = null;
    let kmLeft: number | null = null;

    if (reminder.intervalMonths && reminder.intervalMonths > 0 && reminder.lastDate) {
      const computed = addMonths(reminder.lastDate, reminder.intervalMonths);
      if (computed) {
        nextDate = computed;
        const nextD = parseISODate(computed);
        if (nextD) daysLeft = daysBetween(todayDate, nextD);
      }
    }

    if (reminder.intervalKm && reminder.intervalKm > 0 && reminder.lastKm !== null && currentKm !== null) {
      nextKm = reminder.lastKm + reminder.intervalKm;
      kmLeft = nextKm - currentKm;
    }

    let status: ReminderDueStatus = 'sem-base';
    if (daysLeft === null && kmLeft === null) {
      status = 'sem-base';
    } else if ((daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft < 0)) {
      status = 'atrasado';
    } else if (
      (daysLeft !== null && daysLeft <= settings.reminderLeadDays) ||
      (kmLeft !== null && kmLeft <= settings.reminderLeadKm)
    ) {
      status = 'proximo';
    } else {
      status = 'em-dia';
    }

    return { reminder, status, nextDate, daysLeft, nextKm, kmLeft };
  });

  const statusOrder: Record<ReminderDueStatus, number> = {
    atrasado: 0,
    proximo: 1,
    'em-dia': 2,
    'sem-base': 3,
  };

  items.sort((a, b) => {
    if (statusOrder[a.status] !== statusOrder[b.status]) return statusOrder[a.status] - statusOrder[b.status];
    const ad = a.daysLeft ?? Number.POSITIVE_INFINITY;
    const bd = b.daysLeft ?? Number.POSITIVE_INFINITY;
    if (ad !== bd) return ad - bd;
    return (a.kmLeft ?? Number.POSITIVE_INFINITY) - (b.kmLeft ?? Number.POSITIVE_INFINITY);
  });

  return {
    activeCount: active.length,
    overdueCount: items.filter((i) => i.status === 'atrasado').length,
    dueSoonCount: items.filter((i) => i.status === 'proximo').length,
    okCount: items.filter((i) => i.status === 'em-dia').length,
    unconfiguredCount: items.filter((i) => i.status === 'sem-base').length,
    items: items.slice(0, 6),
  };
}

function computeFinance(expenses: Expense[], settings: AppSettings, todayStr: string): FinanceSummary {
  const monthPrefix = todayStr.slice(0, 7);
  const paidExpenses = expenses.filter((e) => e.paymentStatus === 'pago');
  const pendingExpenses = expenses.filter((e) => e.paymentStatus === 'pendente');
  const installmentExpenses = expenses.filter((e) => e.paymentStatus === 'parcelado');
  const quotedExpenses = expenses.filter((e) => e.paymentStatus === 'orcamento');

  const paidCents = sumCents(paidExpenses.map((e) => e.amount));
  const pendingCents = sumCents(pendingExpenses.map((e) => e.amount));
  const installmentCents = sumCents(installmentExpenses.map((e) => e.amount));
  const quotedCents = sumCents(quotedExpenses.map((e) => e.amount));
  const committedCents = sumCents([paidCents, pendingCents, installmentCents]);

  const monthPaidCents = sumCents(
    paidExpenses.filter((e) => e.date.startsWith(monthPrefix)).map((e) => e.amount),
  );

  const byCatMap = new Map<ExpenseCategory, Cents[]>();
  for (const e of expenses) {
    if (e.paymentStatus === 'orcamento') continue;
    const list = byCatMap.get(e.category) ?? [];
    list.push(e.amount);
    byCatMap.set(e.category, list);
  }

  const byCategory: CategorySpend[] = [...byCatMap.entries()]
    .map(([category, amounts]) => {
      const totalCents = sumCents(amounts);
      return { category, totalCents, sharePct: pct(totalCents, committedCents) };
    })
    .sort((a, b) => b.totalCents - a.totalCents)
    .slice(0, 5);

  const budgetTotalCents = settings.budgetTotal;
  const budgetMonthlyCents = settings.budgetMonthly;

  return {
    count: expenses.length,
    paidCents,
    pendingCents,
    installmentCents,
    quotedCents,
    committedCents,
    monthPaidCents,
    budgetTotalCents,
    budgetMonthlyCents,
    budgetTotalPct: budgetTotalCents && budgetTotalCents > 0 ? pct(committedCents, budgetTotalCents) : null,
    budgetMonthlyPct: budgetMonthlyCents && budgetMonthlyCents > 0 ? pct(monthPaidCents, budgetMonthlyCents) : null,
    byCategory,
  };
}

export function computeDashboardMetrics(input: DashboardInput): DashboardMetrics {
  const todayStr = input.today ?? todayISO();
  const vehicle = computeVehicleCompleteness(input.vehicle);
  const inspection = computeInspection(input.categories, input.items);
  const project = computeProject(input.projectItems);
  const maintenance = evaluateReminders(input.reminders, input.vehicle.mileage, input.settings, todayStr);
  const finance = computeFinance(input.expenses, input.settings, todayStr);

  const recentActivity = [...input.activities]
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, 8);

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
    isFreshStart,
  };
}
