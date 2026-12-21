/**
 * Lógica pura para validação de perfil do veículo, filtros de inspeção,
 * progresso por categoria e registro de histórico sem duplicação.
 */
import { EVALUATED, INSPECTION_STATUS, ISSUE_STATUSES, OK_STATUSES, PRIORITY, PRIORITY_RANK, WISH_STATUSES, labelOf } from '../data/options';
import { matches, nowISO, pct, uid } from './utils';
import type {
  ID,
  InspectionHistoryEntry,
  InspectionHistoryKind,
  InspectionItem,
  InspectionStatus,
  MediaRecord,
  Priority,
  Vehicle,
} from '../types';

export interface CategoryProgress {
  total: number;
  applicable: number;
  evaluated: number;
  ok: number;
  issues: number;
  wishes: number;
  inProgress: number;
  criticalOrHigh: number;
  completionPct: number;
}

/** Calcula o progresso real excluindo itens marcados como "não se aplica". */
export function computeCategoryProgress(items: InspectionItem[]): CategoryProgress {
  let applicable = 0;
  let evaluated = 0;
  let ok = 0;
  let issues = 0;
  let wishes = 0;
  let inProgress = 0;
  let criticalOrHigh = 0;

  for (const item of items) {
    if (item.status === 'nao-aplicavel') continue;
    applicable += 1;
    if (EVALUATED(item.status)) evaluated += 1;
    if (OK_STATUSES.includes(item.status)) ok += 1;
    else if (ISSUE_STATUSES.includes(item.status)) {
      issues += 1;
      if (item.priority === 'critica' || item.priority === 'alta') criticalOrHigh += 1;
    } else if (WISH_STATUSES.includes(item.status)) wishes += 1;
    else if (item.status === 'em-andamento') inProgress += 1;
  }

  return {
    total: items.length,
    applicable,
    evaluated,
    ok,
    issues,
    wishes,
    inProgress,
    criticalOrHigh,
    completionPct: pct(evaluated, applicable),
  };
}

export interface InspectionFilter {
  query?: string;
  status?: InspectionStatus | '';
  priority?: Priority | '';
  categoryId?: ID | '';
  onlyPending?: boolean;
}

export function filterInspectionItems(items: InspectionItem[], filter: InspectionFilter): InspectionItem[] {
  return items
    .filter((item) => {
      if (filter.categoryId && item.categoryId !== filter.categoryId) return false;
      if (filter.status && item.status !== filter.status) return false;
      if (filter.priority && item.priority !== filter.priority) return false;
      if (filter.onlyPending && !ISSUE_STATUSES.includes(item.status)) return false;
      if (filter.query && !matches(filter.query, item.name, item.hint, item.description, item.notes)) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.categoryId === b.categoryId) return a.order - b.order || a.name.localeCompare(b.name, 'pt-BR');
      const pa = a.priority ? PRIORITY_RANK[a.priority] : 5;
      const pb = b.priority ? PRIORITY_RANK[b.priority] : 5;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name, 'pt-BR');
    });
}

export function makeHistoryEntry(kind: InspectionHistoryKind, summary: string, at = nowISO()): InspectionHistoryEntry {
  return { id: uid(), at, kind, summary };
}

/**
 * Compara o item anterior e o novo, gerando entradas de histórico APENAS
 * para mudanças reais e relevantes.
 */
export function diffInspectionHistory(
  prev: InspectionItem,
  next: InspectionItem,
  at = nowISO(),
): InspectionHistoryEntry[] {
  const entries: InspectionHistoryEntry[] = [];

  if (prev.status !== next.status) {
    entries.push(
      makeHistoryEntry(
        next.status === 'concluido' ? 'conclusao' : 'status',
        `Status alterado de "${labelOf(INSPECTION_STATUS, prev.status)}" para "${labelOf(INSPECTION_STATUS, next.status)}".`,
        at,
      ),
    );
  }

  if (prev.priority !== next.priority) {
    const fromLabel = prev.priority ? labelOf(PRIORITY, prev.priority) : 'Sem prioridade';
    const toLabel = next.priority ? labelOf(PRIORITY, next.priority) : 'Sem prioridade';
    entries.push(makeHistoryEntry('prioridade', `Prioridade alterada de "${fromLabel}" para "${toLabel}".`, at));
  }

  if (prev.notes.trim() !== next.notes.trim()) {
    entries.push(
      makeHistoryEntry(
        'observacao',
        next.notes.trim() ? 'Observações atualizadas.' : 'Observações removidas.',
        at,
      ),
    );
  }

  if (prev.description.trim() !== next.description.trim()) {
    entries.push(
      makeHistoryEntry(
        'descricao',
        next.description.trim() ? 'Descrição do item atualizada.' : 'Descrição removida.',
        at,
      ),
    );
  }

  if ((prev.completedAt || '') !== (next.completedAt || '') && next.completedAt && next.status !== 'concluido') {
    entries.push(makeHistoryEntry('conclusao', `Data de conclusão registrada: ${next.completedAt}.`, at));
  }

  return entries;
}

export interface VehicleValidationErrors {
  make?: string;
  model?: string;
  year?: string;
  modelYear?: string;
  mileage?: string;
  purchaseValue?: string;
}

export function validateVehicle(v: Partial<Vehicle>): VehicleValidationErrors {
  const errors: VehicleValidationErrors = {};
  if (!v.make || !v.make.trim()) errors.make = 'Informe a marca do veículo.';
  if (!v.model || !v.model.trim()) errors.model = 'Informe o modelo do veículo.';
  const maxYear = new Date().getFullYear() + 2;
  if (v.year !== null && v.year !== undefined) {
    if (!Number.isInteger(v.year) || v.year < 1900 || v.year > maxYear) {
      errors.year = `Informe um ano válido entre 1900 e ${maxYear}.`;
    }
  }
  if (v.modelYear !== null && v.modelYear !== undefined) {
    if (!Number.isInteger(v.modelYear) || v.modelYear < 1900 || v.modelYear > maxYear) {
      errors.modelYear = `Informe um ano-modelo válido entre 1900 e ${maxYear}.`;
    }
  }
  if (v.mileage !== null && v.mileage !== undefined) {
    if (!Number.isFinite(v.mileage) || v.mileage < 0 || !Number.isInteger(v.mileage)) {
      errors.mileage = 'A quilometragem deve ser um número inteiro maior ou igual a zero.';
    }
  }
  if (v.purchaseValue !== null && v.purchaseValue !== undefined) {
    if (!Number.isSafeInteger(v.purchaseValue) || v.purchaseValue < 0) {
      errors.purchaseValue = 'O valor de aquisição deve estar em centavos inteiros não negativos.';
    }
  }
  return errors;
}

/** Separa fotos para comparação lado a lado (anterior vs. atual). */
export function getComparablePhotos(media: MediaRecord[]): {
  before: MediaRecord[];
  after: MediaRecord[];
} {
  const images = media
    .filter((m) => m.kind === 'image')
    .sort((a, b) => (a.takenAt + a.createdAt < b.takenAt + b.createdAt ? -1 : 1));
  const before = images.filter((m) => m.phase === 'original' || m.phase === 'antes');
  const after = images.filter((m) => m.phase === 'depois');
  return { before, after };
}
