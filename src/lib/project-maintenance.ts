/**
 * Lógica pura para Meu Projeto e Manutenção/Lembretes.
 * Sem acesso direto ao IndexedDB — totalmente testável em isolamento.
 */
import { PRIORITY_RANK, RESTORATION_TYPES, UPGRADE_TYPES } from '../data/options';
import { vehicleToProfile } from './catalog-filter';
import { addMonths, daysBetween, matches, normalize, parseISODate, todayISO } from './utils';
import type {
  AppSettings,
  ID,
  MaintenanceRecord,
  MaintenanceStatus,
  MaintenanceType,
  Priority,
  ProjectItem,
  ProjectStatus,
  ProjectType,
  Reminder,
  Vehicle,
} from '../types';

/* ------------------------------------------------------------------ */
/* Meu Projeto — dependências, filtros e validações                    */
/* ------------------------------------------------------------------ */

/**
 * Verifica se adicionar `depId` como dependência de `itemId` criaria
 * um ciclo (ex.: A -> A ou A -> B -> C -> A).
 */
export function wouldCreateCycle(items: ProjectItem[], itemId: ID, depId: ID): boolean {
  if (!itemId || !depId) return false;
  if (itemId === depId) return true;

  const byId = new Map(items.map((p) => [p.id, p]));
  const visited = new Set<ID>();
  const stack: ID[] = [depId];

  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === itemId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = byId.get(cur);
    if (!node) continue;
    for (const next of node.dependsOn) stack.push(next);
  }
  return false;
}

/** Retorna as dependências ainda não concluídas de um item de projeto. */
export function getIncompleteDependencies(items: ProjectItem[], item: Pick<ProjectItem, 'dependsOn'>): ProjectItem[] {
  const byId = new Map(items.map((p) => [p.id, p]));
  return item.dependsOn
    .map((id) => byId.get(id))
    .filter((dep): dep is ProjectItem => !!dep && dep.status !== 'concluido');
}

/** Encontra um item de projeto ativo já vinculado a um item de inspeção (evita duplicatas). */
export function findDuplicateInspectionProject(
  projects: ProjectItem[],
  inspectionItemId: ID,
  excludeId?: ID,
): ProjectItem | undefined {
  return projects.find(
    (p) =>
      p.id !== excludeId &&
      p.status !== 'desisti' &&
      p.inspectionItemIds.includes(inspectionItemId),
  );
}

export interface ProjectValidationErrors {
  title?: string;
  estimatedCost?: string;
  actualCost?: string;
  dependsOn?: string;
}

export function validateProjectItem(
  item: Partial<ProjectItem>,
  allItems: ProjectItem[] = [],
): ProjectValidationErrors {
  const errors: ProjectValidationErrors = {};
  if (!item.title || !item.title.trim()) {
    errors.title = 'Informe o título da tarefa ou melhoria.';
  }
  if (item.estimatedCost !== null && item.estimatedCost !== undefined) {
    if (!Number.isSafeInteger(item.estimatedCost) || item.estimatedCost < 0) {
      errors.estimatedCost = 'O custo estimado deve estar em centavos inteiros não negativos.';
    }
  }
  if (item.actualCost !== null && item.actualCost !== undefined) {
    if (!Number.isSafeInteger(item.actualCost) || item.actualCost < 0) {
      errors.actualCost = 'O custo real deve estar em centavos inteiros não negativos.';
    }
  }
  if (item.id && item.dependsOn) {
    for (const depId of item.dependsOn) {
      if (wouldCreateCycle(allItems, item.id, depId)) {
        errors.dependsOn = 'Esta dependência criaria um ciclo entre tarefas.';
        break;
      }
    }
  }
  return errors;
}

export type ProjectTab = 'todos' | 'reparos' | 'melhorias' | 'concluidos';
export type ProjectSort = 'prioridade' | 'ordem' | 'data' | 'atualizacao';

export interface ProjectFilter {
  tab?: ProjectTab;
  query?: string;
  status?: ProjectStatus | '';
  type?: ProjectType | '';
  priority?: Priority | '';
}

export function filterAndSortProjects(
  items: ProjectItem[],
  filter: ProjectFilter,
  sort: ProjectSort = 'prioridade',
): ProjectItem[] {
  const filtered = items.filter((p) => {
    if (filter.tab === 'reparos') {
      if (p.status === 'concluido' || p.status === 'desisti') return false;
      if (!RESTORATION_TYPES.includes(p.type)) return false;
    } else if (filter.tab === 'melhorias') {
      if (p.status === 'concluido' || p.status === 'desisti') return false;
      if (!UPGRADE_TYPES.includes(p.type)) return false;
    } else if (filter.tab === 'concluidos') {
      if (p.status !== 'concluido') return false;
    }

    if (filter.status && p.status !== filter.status) return false;
    if (filter.type && p.type !== filter.type) return false;
    if (filter.priority && p.priority !== filter.priority) return false;
    if (filter.query && !matches(filter.query, p.title, p.description, p.notes, p.supplier)) return false;
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sort === 'ordem') return a.order - b.order;
    if (sort === 'data') {
      const ad = a.plannedDate || '9999-12-31';
      const bd = b.plannedDate || '9999-12-31';
      return ad < bd ? -1 : ad > bd ? 1 : PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    }
    if (sort === 'atualizacao') {
      return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
    }
    // prioridade (padrão)
    const aDone = a.status === 'concluido' || a.status === 'desisti' ? 1 : 0;
    const bDone = b.status === 'concluido' || b.status === 'desisti' ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pr !== 0) return pr;
    return a.order - b.order;
  });
}

/* ------------------------------------------------------------------ */
/* Manutenção — validações e filtros                                   */
/* ------------------------------------------------------------------ */

export interface MaintenanceValidationErrors {
  description?: string;
  date?: string;
  mileage?: string;
  partsCost?: string;
  laborCost?: string;
  totalCost?: string;
}

export function validateMaintenance(m: Partial<MaintenanceRecord>): MaintenanceValidationErrors {
  const errors: MaintenanceValidationErrors = {};
  if (!m.description?.trim() && !m.component?.trim()) {
    errors.description = 'Informe o serviço realizado ou o componente.';
  }
  if (!m.date) {
    errors.date = 'Informe a data da manutenção.';
  }
  if (m.mileage !== null && m.mileage !== undefined) {
    if (!Number.isInteger(m.mileage) || m.mileage < 0) {
      errors.mileage = 'A quilometragem deve ser um número inteiro maior ou igual a zero.';
    }
  }
  const checkMoney = (val: number | null | undefined, key: 'partsCost' | 'laborCost' | 'totalCost') => {
    if (val !== null && val !== undefined) {
      if (!Number.isSafeInteger(val) || val < 0) {
        errors[key] = 'O valor deve estar em centavos inteiros não negativos.';
      }
    }
  };
  checkMoney(m.partsCost, 'partsCost');
  checkMoney(m.laborCost, 'laborCost');
  checkMoney(m.totalCost, 'totalCost');
  return errors;
}

export interface MaintenanceFilter {
  query?: string;
  type?: MaintenanceType | '';
  status?: MaintenanceStatus | '';
  fromDate?: string;
  toDate?: string;
}

export function filterAndSortMaintenance(
  records: MaintenanceRecord[],
  filter: MaintenanceFilter,
): MaintenanceRecord[] {
  return records
    .filter((m) => {
      const status: MaintenanceStatus = m.status ?? 'concluida';
      if (filter.status && status !== filter.status) return false;
      if (filter.type && m.type !== filter.type) return false;
      if (filter.fromDate && m.date < filter.fromDate) return false;
      if (filter.toDate && m.date > filter.toDate) return false;
      if (
        filter.query &&
        !matches(filter.query, m.description, m.component, m.parts, m.provider, m.responsible, m.notes)
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : -1));
}

/* ------------------------------------------------------------------ */
/* Lembretes — cálculo por data, km e detecção de duplicata            */
/* ------------------------------------------------------------------ */

export type ReminderDueStatus = 'atrasado' | 'proximo' | 'em-dia' | 'sem-base';

export interface EvaluatedReminder {
  reminder: Reminder;
  status: ReminderDueStatus;
  nextDate: string | null;
  daysLeft: number | null;
  nextKm: number | null;
  kmLeft: number | null;
}

/**
 * Avalia um lembrete sem inventar intervalos do fabricante.
 * Respeita `nextDueDate` / `nextDueKm` manuais (reagendamento) quando presentes.
 */
export function evaluateReminder(
  reminder: Reminder,
  currentKm: number | null,
  settings: Pick<AppSettings, 'reminderLeadDays' | 'reminderLeadKm'>,
  todayStr = todayISO(),
): EvaluatedReminder {
  const todayDate = parseISODate(todayStr) ?? new Date();
  let nextDate: string | null = null;
  let daysLeft: number | null = null;
  let nextKm: number | null = null;
  let kmLeft: number | null = null;

  if (reminder.nextDueDate) {
    nextDate = reminder.nextDueDate;
  } else if (reminder.intervalMonths && reminder.intervalMonths > 0 && reminder.lastDate) {
    nextDate = addMonths(reminder.lastDate, reminder.intervalMonths) || null;
  }

  if (nextDate) {
    const nextD = parseISODate(nextDate);
    if (nextD) daysLeft = daysBetween(todayDate, nextD);
  }

  if (reminder.nextDueKm !== null && reminder.nextDueKm !== undefined) {
    nextKm = reminder.nextDueKm;
  } else if (reminder.intervalKm && reminder.intervalKm > 0 && reminder.lastKm !== null) {
    nextKm = reminder.lastKm + reminder.intervalKm;
  }

  if (nextKm !== null && currentKm !== null) {
    kmLeft = nextKm - currentKm;
  }

  let status: ReminderDueStatus = 'sem-base';
  const hasAnyBase =
    daysLeft !== null ||
    kmLeft !== null ||
    Boolean(reminder.nextDueDate) ||
    (reminder.nextDueKm !== null && reminder.nextDueKm !== undefined);

  if (!hasAnyBase && reminder.unknownHistory) {
    // Unknown history stays immediately active until the first service is logged
    status = 'atrasado';
  } else if (daysLeft === null && kmLeft === null) {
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
}

export interface PreventiveStarterDraft {
  key: string;
  title: string;
  type: MaintenanceType;
  component: string;
  intervalKm: number | null;
  intervalMonths: number | null;
  lastDate: string;
  lastKm: number | null;
  unknownHistory: boolean;
  included: boolean;
  notes: string;
}

/**
 * Generates the 6-item preventive maintenance starter pack tailored to the active vehicle's
 * engine timing system (belt vs chain). Users may fill last service date/km or keep
 * "Desconheço o histórico" so alerts remain active immediately until the first service is logged.
 */
export function buildPreventiveStarterPack(vehicle: Vehicle): PreventiveStarterDraft[] {
  const profile = vehicleToProfile(vehicle);
  const isChain = profile.timingSystem === 'chain';

  return [
    {
      key: 'engine-oil',
      title: 'Óleo do motor',
      type: 'troca-oleo',
      component: 'Óleo do motor',
      intervalKm: 10000,
      intervalMonths: 6,
      lastDate: '',
      lastKm: null,
      unknownHistory: true,
      included: true,
      notes: 'Confira viscosidade, especificação e capacidade no manual do proprietário.',
    },
    {
      key: 'filters',
      title: 'Filtros (óleo, ar, combustível e cabine)',
      type: 'filtros',
      component: 'Conjunto de filtros',
      intervalKm: 10000,
      intervalMonths: 12,
      lastDate: '',
      lastKm: null,
      unknownHistory: true,
      included: true,
      notes: 'Revise filtros de óleo, ar do motor, combustível e ar-condicionado (se equipado).',
    },
    isChain
      ? {
          key: 'timing-system',
          title: 'Corrente de comando',
          type: 'motor',
          component: 'Corrente de comando',
          intervalKm: 60000,
          intervalMonths: 48,
          lastDate: '',
          lastKm: null,
          unknownHistory: true,
          included: true,
          notes: 'Verificação de ruídos a frio, tensão e guias da corrente de comando.',
        }
      : {
          key: 'timing-system',
          title: 'Correia dentada e tensor',
          type: 'motor',
          component: 'Correia dentada',
          intervalKm: 50000,
          intervalMonths: 36,
          lastDate: '',
          lastKm: null,
          unknownHistory: true,
          included: true,
          notes: 'Troca preventiva essencial para evitar danos graves ao motor; confirme o intervalo no manual.',
        },
    {
      key: 'brake-fluid',
      title: 'Fluido de freio',
      type: 'freios',
      component: 'Fluido de freio',
      intervalKm: 30000,
      intervalMonths: 24,
      lastDate: '',
      lastKm: null,
      unknownHistory: true,
      included: true,
      notes: 'O fluido absorve umidade com o tempo. Confirme a especificação (ex.: DOT 4) no manual.',
    },
    {
      key: 'coolant',
      title: 'Líquido de arrefecimento',
      type: 'arrefecimento',
      component: 'Arrefecimento',
      intervalKm: 30000,
      intervalMonths: 24,
      lastDate: '',
      lastKm: null,
      unknownHistory: true,
      included: true,
      notes: 'Verifique cor, nível e concentração do aditivo com água desmineralizada.',
    },
    {
      key: 'tire-rotation',
      title: 'Rodízio de pneus',
      type: 'pneus',
      component: 'Pneus',
      intervalKm: 10000,
      intervalMonths: 6,
      lastDate: '',
      lastKm: null,
      unknownHistory: true,
      included: true,
      notes: 'Inclua checagem de desgaste irregular, calibragem e alinhamento/balanceamento se necessário.',
    },
  ];
}

export function sortEvaluatedReminders(list: EvaluatedReminder[]): EvaluatedReminder[] {
  const order: Record<ReminderDueStatus, number> = {
    atrasado: 0,
    proximo: 1,
    'em-dia': 2,
    'sem-base': 3,
  };
  return [...list].sort((a, b) => {
    if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
    const ad = a.daysLeft ?? Number.POSITIVE_INFINITY;
    const bd = b.daysLeft ?? Number.POSITIVE_INFINITY;
    if (ad !== bd) return ad - bd;
    return (a.kmLeft ?? Number.POSITIVE_INFINITY) - (b.kmLeft ?? Number.POSITIVE_INFINITY);
  });
}

/** Evita lembretes ativos duplicados para o mesmo tipo + título/componente. */
export function findDuplicateReminder(
  existing: Reminder[],
  candidate: Pick<Reminder, 'id' | 'type' | 'title' | 'component'>,
): Reminder | undefined {
  const normTitle = normalize(candidate.title.trim());
  const normComp = normalize((candidate.component || '').trim());
  return existing.find((r) => {
    if (r.id === candidate.id || !r.active) return false;
    if (r.type !== candidate.type) return false;
    const rt = normalize(r.title.trim());
    const rc = normalize((r.component || '').trim());
    if (normComp && rc && normComp === rc) return true;
    return !!normTitle && rt === normTitle;
  });
}
