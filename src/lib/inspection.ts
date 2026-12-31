/**
 * Lógica pura para validação de perfil do veículo, diagnósticos técnicos por item,
 * compatibilidade retroativa com registros legados, filtros de inspeção,
 * progresso por categoria e registro de histórico sem duplicação.
 */
import {
  getDiagnosticOptionsForItem,
  type DiagnosticDefinition,
} from '../data/inspectionDiagnostics';
import {
  EVALUATED,
  INSPECTION_STATUS,
  ISSUE_STATUSES,
  OK_STATUSES,
  PRIORITY,
  PRIORITY_RANK,
  WISH_STATUSES,
  labelOf,
  type Tone,
} from '../data/options';
import { matches, normalize, nowISO, pct, uid } from './utils';
import type {
  ID,
  InspectionCategory,
  InspectionHistoryEntry,
  InspectionHistoryKind,
  InspectionItem,
  InspectionStatus,
  MediaRecord,
  Priority,
  Vehicle,
} from '../types';

/* ------------------------------------------------------------------ */
/* Diagnósticos técnicos por item e compatibilidade retroativa         */
/* ------------------------------------------------------------------ */

/** Lê com segurança o array de diagnósticos selecionados (compatível com registros legados sem o campo). */
export function readItemDiagnostics(item: Pick<InspectionItem, 'diagnostics'>): string[] {
  if (!Array.isArray(item.diagnostics)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of item.diagnostics) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Remove duplicatas e impõe exclusividade mútua estrita:
 * se houver qualquer defeito/desgaste ativo, o estado íntegro (opção 1) é descartado.
 */
export function sanitizeDiagnostics(
  diagnostics: string[],
  definition: DiagnosticDefinition,
): string[] {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return [];
  const normNormal = normalize(definition.normal);
  const seen = new Set<string>();
  let hasNormal = false;
  const issueEntries: string[] = [];

  for (const raw of diagnostics) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean) continue;
    const norm = normalize(clean);
    if (seen.has(norm)) continue;
    seen.add(norm);

    if (norm === normNormal) {
      hasNormal = true;
    } else {
      issueEntries.push(clean);
    }
  }

  // Defeitos sempre prevalecem sobre o estado íntegro para eliminar dados contraditórios
  if (issueEntries.length > 0) {
    const orderMap = new Map(definition.issues.map((opt, idx) => [normalize(opt), idx]));
    return issueEntries.sort((a, b) => {
      const ia = orderMap.get(normalize(a)) ?? 999;
      const ib = orderMap.get(normalize(b)) ?? 999;
      return ia - ib;
    });
  }

  if (hasNormal) return [definition.normal];
  return [];
}

/**
 * Alterna uma opção técnica respeitando exclusividade estrita entre o estado íntegro (opção 1)
 * e a seleção múltipla de defeitos/desgastes (opções seguintes).
 */
export function toggleDiagnosticOption(
  current: string[],
  option: string,
  definition: DiagnosticDefinition,
): string[] {
  const sanitized = sanitizeDiagnostics(current, definition);
  const normOption = normalize(option);
  const normNormal = normalize(definition.normal);

  // Opção 1 (estado íntegro): limpa todos os defeitos ou desmarca se já estiver exclusivamente selecionada
  if (normOption === normNormal) {
    const onlyNormal = sanitized.length === 1 && normalize(sanitized[0]) === normNormal;
    return onlyNormal ? [] : [definition.normal];
  }

  // Opção de defeito/desgaste: remove o estado íntegro incondicionalmente e alterna apenas este defeito
  const withoutNormal = sanitized.filter((c) => normalize(c) !== normNormal);
  const exists = withoutNormal.some((c) => normalize(c) === normOption);
  const next = exists
    ? withoutNormal.filter((c) => normalize(c) !== normOption)
    : [...withoutNormal, option];

  return sanitizeDiagnostics(next, definition);
}

/** Deriva o status de pendência mais apropriado a partir dos defeitos técnicos selecionados. */
function deriveIssueStatusFromLabels(issues: string[]): InspectionStatus {
  const joined = normalize(issues.join(' | '));
  if (issues.length === 1 && joined.includes('nao equipado nesta versao')) {
    return 'nao-aplicavel';
  }
  if (/(queimad|quebrad|rasgad|careca|perfuracao|estourad|trincad|rompid|fim de vida|no fim|bolha ou corte|ausente no veiculo|faltando)/.test(joined)) {
    return /(ausente|faltando)/.test(joined) && !/(queimad|quebrad|rasgad|careca|perfuracao|estourad|trincad)/.test(joined)
      ? 'ausente'
      : 'substituir';
  }
  if (/(ausente|sem seguro|sem registro|sem comprovante|sem historico)/.test(joined)) {
    return /(sem historico|sem comprovante|sem registro)/.test(joined) ? 'manutencao' : 'ausente';
  }
  if (/(vencid|prazo|dot |polimento|protecao vencida|sem camada protetora|sem aditivo|calibragem|murchando|alinhamento|balanceamento)/.test(joined)) {
    return 'manutencao';
  }
  if (/(poeira|sujeira|encrostad|mancha|mofo|cigarro|residuo seco|limpeza)/.test(joined)) {
    return 'limpeza';
  }
  return 'reparo';
}

/**
 * Deriva automaticamente o `InspectionStatus` a partir dos diagnósticos técnicos selecionados,
 * mantendo compatibilidade total com contadores, Dashboard, Relatórios e filtros.
 */
export function deriveStatusFromDiagnostics(
  diagnostics: string[],
  definition: DiagnosticDefinition,
  fallbackWhenEmpty: InspectionStatus = 'nao-avaliado',
): InspectionStatus {
  const clean = sanitizeDiagnostics(diagnostics, definition);
  if (clean.length === 0) return fallbackWhenEmpty;
  const normNormal = normalize(definition.normal);
  if (clean.length === 1 && normalize(clean[0]) === normNormal) {
    return 'bom';
  }
  return deriveIssueStatusFromLabels(clean);
}

/** Classifica com segurança o estado de qualquer item (novo ou legado, inclusive strings desconhecidas como "ruim"/"regular"). */
export function classifyInspectionItem(item: Pick<InspectionItem, 'name' | 'status' | 'diagnostics'>, categoryKey?: string): {
  bucket: 'uninspected' | 'ok' | 'issue' | 'wish' | 'in-progress' | 'na';
  isLegacy: boolean;
  diagnostics: string[];
  issueCount: number;
  badgeLabel: string;
  badgeTone: Tone;
} {
  const { definition } = getDiagnosticOptionsForItem(item.name, categoryKey);
  const diagnostics = sanitizeDiagnostics(readItemDiagnostics(item), definition);
  const normNormal = normalize(definition.normal);

  if (diagnostics.length > 0) {
    const isNormal = diagnostics.length === 1 && normalize(diagnostics[0]) === normNormal;
    if (isNormal) {
      return {
        bucket: 'ok',
        isLegacy: false,
        diagnostics,
        issueCount: 0,
        badgeLabel: item.status === 'concluido' ? 'Concluído · Íntegro' : 'Íntegro',
        badgeTone: 'success',
      };
    }
    if (diagnostics.length === 1 && normalize(diagnostics[0]).includes('nao equipado nesta versao')) {
      return {
        bucket: 'na',
        isLegacy: false,
        diagnostics,
        issueCount: 0,
        badgeLabel: 'Não se aplica',
        badgeTone: 'muted',
      };
    }
    const derivedBucket = item.status === 'em-andamento' ? 'in-progress' : 'issue';
    const derivedStatus = deriveIssueStatusFromLabels(diagnostics);
    return {
      bucket: derivedBucket,
      isLegacy: false,
      diagnostics,
      issueCount: diagnostics.length,
      badgeLabel:
        item.status === 'em-andamento'
          ? `Em andamento · ${diagnostics.length} apontamento(s)`
          : diagnostics.length === 1
            ? '1 condição registrada'
            : `${diagnostics.length} condições registradas`,
      badgeTone:
        item.status === 'em-andamento'
          ? 'accent'
          : diagnostics.length >= 2 ||
              derivedStatus === 'substituir' ||
              derivedStatus === 'ausente' ||
              item.status === 'substituir' ||
              item.status === 'ausente'
            ? 'danger'
            : 'warning',
    };
  }

  // Sem diagnósticos técnicos selecionados: tratamento seguro para novos itens e registros legados
  const rawStatus = String(item.status || 'nao-avaliado');
  if (rawStatus === 'nao-avaliado') {
    return { bucket: 'uninspected', isLegacy: false, diagnostics: [], issueCount: 0, badgeLabel: 'Não avaliado', badgeTone: 'muted' };
  }
  if (rawStatus === 'nao-aplicavel') {
    return { bucket: 'na', isLegacy: false, diagnostics: [], issueCount: 0, badgeLabel: 'Não se aplica', badgeTone: 'muted' };
  }
  if (WISH_STATUSES.includes(rawStatus as InspectionStatus)) {
    return {
      bucket: 'wish',
      isLegacy: false,
      diagnostics: [],
      issueCount: 0,
      badgeLabel: labelOf(INSPECTION_STATUS, rawStatus as InspectionStatus),
      badgeTone: 'purple',
    };
  }
  if (rawStatus === 'em-andamento') {
    return { bucket: 'in-progress', isLegacy: false, diagnostics: [], issueCount: 0, badgeLabel: 'Em andamento', badgeTone: 'accent' };
  }
  if (OK_STATUSES.includes(rawStatus as InspectionStatus) || rawStatus === 'excelente') {
    return {
      bucket: 'ok',
      isLegacy: true,
      diagnostics: [],
      issueCount: 0,
      badgeLabel: rawStatus === 'concluido' ? 'Concluído' : 'Íntegro (registro anterior)',
      badgeTone: 'success',
    };
  }
  // Qualquer status de problema conhecido ou string legada arbitrária (ex.: "ruim", "regular", "critico")
  const known = INSPECTION_STATUS.find((s) => s.value === rawStatus);
  return {
    bucket: 'issue',
    isLegacy: true,
    diagnostics: [],
    issueCount: 1,
    badgeLabel: known ? `${known.label} (anterior)` : `Registro anterior: ${rawStatus}`,
    badgeTone: known?.tone ?? 'warning',
  };
}

/**
 * Retorna texto legível com os diagnósticos técnicos específicos escolhidos para o item.
 * Em registros legados sem `diagnostics`, retorna descrição segura sem causar erro.
 */
export function formatItemDiagnosisSummary(
  item: Pick<InspectionItem, 'name' | 'status' | 'diagnostics'>,
  categoryKey?: string,
): string {
  const { definition } = getDiagnosticOptionsForItem(item.name, categoryKey);
  const diagnostics = sanitizeDiagnostics(readItemDiagnostics(item), definition);
  if (diagnostics.length > 0) {
    return diagnostics.join(' · ');
  }
  const raw = String(item.status || 'nao-avaliado');
  const known = INSPECTION_STATUS.find((s) => s.value === raw);
  if (known) return known.label;
  return `Registro anterior (${raw})`;
}

export interface InspectionProgress {
  total: number;
  applicable: number;
  evaluated: number;
  uninspected: number;
  ok: number;
  issues: number;
  wishes: number;
  inProgress: number;
  criticalOrHigh: number;
  completionPct: number;
}

export type CategoryProgress = InspectionProgress;

/**
 * Fonte única e centralizada do cálculo de progresso de inspeção
 * (usada por Dashboard, Meu veículo, Inspeções e relatórios).
 * Itens marcados como "não se aplica" são excluídos do total aplicável.
 */
export function computeInspectionProgress(
  items: InspectionItem[],
  categories?: Pick<InspectionCategory, 'id' | 'key'>[],
): InspectionProgress {
  const catKeyMap = new Map<string, string>();
  if (categories) {
    for (const c of categories) catKeyMap.set(c.id, c.key);
  }

  let applicable = 0;
  let evaluated = 0;
  let ok = 0;
  let issues = 0;
  let wishes = 0;
  let inProgress = 0;
  let criticalOrHigh = 0;

  for (const item of items) {
    const cls = classifyInspectionItem(item, catKeyMap.get(item.categoryId));
    if (cls.bucket === 'na') continue;
    applicable += 1;
    if (cls.bucket !== 'uninspected') evaluated += 1;
    if (cls.bucket === 'ok') ok += 1;
    else if (cls.bucket === 'issue') {
      issues += 1;
      if (item.priority === 'critica' || item.priority === 'alta') criticalOrHigh += 1;
    } else if (cls.bucket === 'wish') wishes += 1;
    else if (cls.bucket === 'in-progress') inProgress += 1;
  }

  return {
    total: items.length,
    applicable,
    evaluated,
    uninspected: Math.max(0, applicable - evaluated),
    ok,
    issues,
    wishes,
    inProgress,
    criticalOrHigh,
    completionPct: pct(evaluated, applicable),
  };
}

/** Calcula o progresso real de uma categoria delegando para a função centralizada. */
export function computeCategoryProgress(
  items: InspectionItem[],
  categoryKey?: string,
): CategoryProgress {
  if (!categoryKey || items.length === 0) {
    return computeInspectionProgress(items);
  }
  const uniqueIds = Array.from(new Set(items.map((it) => it.categoryId)));
  const syntheticCats = uniqueIds.map((id) => ({ id, key: categoryKey }));
  return computeInspectionProgress(items, syntheticCats);
}

export type InspectionHealthFilter = '' | 'ok' | 'issue' | 'uninspected' | 'wish' | 'in-progress' | 'na';

export interface InspectionFilter {
  query?: string;
  status?: InspectionStatus | '';
  health?: InspectionHealthFilter;
  priority?: Priority | '';
  categoryId?: ID | '';
  onlyPending?: boolean;
}

export function filterInspectionItems(items: InspectionItem[], filter: InspectionFilter): InspectionItem[] {
  return items
    .filter((item) => {
      const cls = classifyInspectionItem(item);
      if (filter.categoryId && item.categoryId !== filter.categoryId) return false;
      if (filter.status && item.status !== filter.status) return false;
      if (filter.health && cls.bucket !== filter.health) return false;
      if (filter.priority && item.priority !== filter.priority) return false;
      if (filter.onlyPending && cls.bucket !== 'issue') return false;
      if (
        filter.query &&
        !matches(
          filter.query,
          item.name,
          item.hint,
          item.description,
          item.notes,
          ...cls.diagnostics,
        )
      ) {
        return false;
      }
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

/**
 * Curated safety & essential items for Quick Check-up mode (~26 canonical names matching
 * `src/data/inspectionCatalog.ts`). Maps directly to existing checklist items — zero duplicates.
 */
export const QUICK_CHECKUP_CANONICAL_NAMES: readonly string[] = [
  'Pastilhas de freio',
  'Discos de freio',
  'Fluido de freio',
  'Freio de mão (funcionamento)',
  'Eficiência de frenagem',
  'Estado dos pneus',
  'Calibragem',
  'Desgaste dos pneus',
  'Estepe',
  'Faróis',
  'Farol baixo',
  'Luzes de freio',
  'Setas (piscas)',
  'Óleo do motor',
  'Sistema de arrefecimento',
  'Correias',
  'Mangueiras',
  'Vazamentos',
  'Folga na direção',
  'Amortecedores',
  'Ruídos na suspensão',
  'Bateria',
  'Luzes de alerta do painel',
  'Palhetas do limpador',
  'Buzina',
  'Cintos de segurança',
];

const QUICK_CHECKUP_NORM_SET = new Set(QUICK_CHECKUP_CANONICAL_NAMES.map((n) => normalize(n)));

export function isQuickCheckupItem(item: Pick<InspectionItem, 'name'>): boolean {
  return QUICK_CHECKUP_NORM_SET.has(normalize(item.name));
}

export function selectQuickCheckupItems(
  items: InspectionItem[],
  categories?: Pick<InspectionCategory, 'id' | 'key'>[],
): InspectionItem[] {
  const catKeyMap = new Map<string, string>();
  if (categories) {
    for (const c of categories) catKeyMap.set(c.id, c.key);
  }
  const orderIndex = new Map(QUICK_CHECKUP_CANONICAL_NAMES.map((n, idx) => [normalize(n), idx]));
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const norm = normalize(item.name);
      if (!QUICK_CHECKUP_NORM_SET.has(norm) || seen.has(norm)) return false;
      const cls = classifyInspectionItem(item, catKeyMap.get(item.categoryId));
      if (cls.bucket === 'na') return false;
      seen.add(norm);
      return true;
    })
    .sort((a, b) => (orderIndex.get(normalize(a.name)) ?? 999) - (orderIndex.get(normalize(b.name)) ?? 999));
}

export function filterByUnevaluated(
  items: InspectionItem[],
  categories?: Pick<InspectionCategory, 'id' | 'key'>[],
): InspectionItem[] {
  const catKeyMap = new Map<string, string>();
  if (categories) {
    for (const c of categories) catKeyMap.set(c.id, c.key);
  }
  return items.filter((item) => classifyInspectionItem(item, catKeyMap.get(item.categoryId)).bucket === 'uninspected');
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

  const prevDiag = readItemDiagnostics(prev);
  const nextDiag = readItemDiagnostics(next);
  const diagChanged =
    prevDiag.length !== nextDiag.length || prevDiag.some((d, idx) => d !== nextDiag[idx]);

  if (diagChanged) {
    if (nextDiag.length === 0) {
      entries.push(makeHistoryEntry('diagnostico', 'Diagnóstico técnico limpo.', at));
    } else {
      entries.push(
        makeHistoryEntry('diagnostico', `Diagnóstico atualizado: "${nextDiag.join('; ')}".`, at),
      );
    }
  } else if (prev.status !== next.status) {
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

// Re-exporta helpers úteis para consumidores
export { EVALUATED, ISSUE_STATUSES, OK_STATUSES, WISH_STATUSES };
