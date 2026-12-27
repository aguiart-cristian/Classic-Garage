/**
 * Pure domain logic for the closed-loop automotive workflow:
 * Inspection -> Report -> Analysis Center -> Action Plan -> Maintenance History.
 *
 * All identifiers and comments are in English; all user-facing strings,
 * prompts, and validation errors are strictly in Brazilian Portuguese (pt-BR).
 */
import { formatVehicleTitle, summarizeVehicleProfileTags, vehicleToProfile } from './catalog-filter';
import { classifyInspectionItem, formatItemDiagnosisSummary, readItemDiagnostics } from './inspection';
import {
  formatBRL,
  formatDate,
  formatKm,
  normalize,
  nowISO,
  reaisToCents,
  sumCents,
  todayISO,
  uid,
} from './utils';
import type {
  ActionItem,
  ActionPriority,
  ActionSource,
  ActionStatus,
  AnalysisRecommendation,
  AnalysisScope,
  AnalysisSeverityFilter,
  Cents,
  ID,
  InspectionCategory,
  InspectionItem,
  InspectionSnapshot,
  Vehicle,
  WorkflowSeverity,
} from '../types';

/* ------------------------------------------------------------------ */
/* pt-BR UI labels & constants                                         */
/* ------------------------------------------------------------------ */

export const ANALYSIS_SCOPE_OPTIONS: { value: AnalysisScope; label: string; hint: string }[] = [
  { value: 'complete', label: 'Completa', hint: 'Todas as áreas avaliadas do veículo.' },
  { value: 'mechanical', label: 'Mecânica', hint: 'Motor, freios, suspensão, direção, pneus e arrefecimento.' },
  { value: 'electrical', label: 'Elétrica', hint: 'Bateria, alternador, iluminação, painel e chicotes.' },
  { value: 'audio', label: 'Áudio', hint: 'Som, multimídia, alto-falantes e conectividade.' },
  { value: 'aesthetics', label: 'Estética', hint: 'Carroceria, pintura, vidros, interior e acabamento.' },
];

export const ANALYSIS_SEVERITY_OPTIONS: { value: AnalysisSeverityFilter; label: string }[] = [
  { value: 'critical_and_attention', label: 'Críticos e Atenção (recomendado)' },
  { value: 'critical_only', label: 'Somente Críticos' },
];

export const ACTION_PRIORITY_OPTIONS: {
  value: ActionPriority;
  label: string;
  tone: 'danger' | 'warning' | 'info' | 'purple';
  rank: number;
}[] = [
  { value: 'safety', label: 'Segurança', tone: 'danger', rank: 0 },
  { value: 'mechanical', label: 'Mecânica', tone: 'warning', rank: 1 },
  { value: 'preventive', label: 'Preventiva', tone: 'info', rank: 2 },
  { value: 'upgrade', label: 'Upgrade', tone: 'purple', rank: 3 },
];

export const ACTION_STATUS_OPTIONS: {
  value: ActionStatus;
  label: string;
  tone: 'warning' | 'info' | 'accent' | 'success';
}[] = [
  { value: 'pending', label: 'Pendente', tone: 'warning' },
  { value: 'quoting', label: 'Orçando', tone: 'info' },
  { value: 'purchased', label: 'Comprado', tone: 'accent' },
  { value: 'done', label: 'Concluído', tone: 'success' },
];

export const ACTION_SOURCE_LABELS: Record<ActionSource, string> = {
  manual: 'Cadastro manual',
  report_shortcut: 'Atalho do Relatório',
  analysis: 'Central de Análise',
};

export const ACTION_PRIORITY_RANK: Record<ActionPriority, number> = {
  safety: 0,
  mechanical: 1,
  preventive: 2,
  upgrade: 3,
};

export function getScopeLabel(scope: AnalysisScope): string {
  return ANALYSIS_SCOPE_OPTIONS.find((o) => o.value === scope)?.label ?? 'Completa';
}

export function getActionPriorityMeta(priority: ActionPriority) {
  return ACTION_PRIORITY_OPTIONS.find((o) => o.value === priority) ?? ACTION_PRIORITY_OPTIONS[2];
}

export function getActionStatusMeta(status: ActionStatus) {
  return ACTION_STATUS_OPTIONS.find((o) => o.value === status) ?? ACTION_STATUS_OPTIONS[0];
}

/* ------------------------------------------------------------------ */
/* Severity triage mapping (compatible with legacy & multi-defect data)*/
/* ------------------------------------------------------------------ */

const SAFETY_CATEGORY_KEYS = new Set([
  'freios',
  'direcao',
  'suspensao',
  'pneus-rodas',
  'iluminacao',
  'seguranca',
  'motor',
  'vidros',
]);

const CRITICAL_DIAGNOSTIC_RE =
  /(vazamento|estourad|careca|bolha ou corte|quebrad|queimad|rompid|travando|sem freio|pedal baixo|esponjos|folga excessiva|superaquec|curto|trincad|nao funciona|nao acende|fim de vida|no fim|lona no fim|pastilha no fim|puxando forte|barulho metalico|fumaca|falhando|sem cinto|airbag|abs)/;

/**
 * Maps an existing InspectionItem (legacy string status or multi-defect diagnostics)
 * into a clean triage severity without mutating saved records.
 */
export function classifyForTriage(
  item: Pick<InspectionItem, 'name' | 'status' | 'priority' | 'diagnostics'>,
  categoryKey?: string,
): WorkflowSeverity {
  const cls = classifyInspectionItem(item, categoryKey);
  if (cls.bucket === 'ok') return 'ok';
  if (cls.bucket === 'na') return 'na';
  if (cls.bucket === 'uninspected') return 'uninspected';
  if (cls.bucket === 'wish') return 'attention';

  // Issue or in-progress
  if (item.priority === 'critica') return 'critical';

  const catNorm = normalize(categoryKey || '');
  const diagText = normalize(readItemDiagnostics(item).join(' | '));
  const isSafetyArea = SAFETY_CATEGORY_KEYS.has(catNorm);

  if (CRITICAL_DIAGNOSTIC_RE.test(diagText)) {
    return 'critical';
  }

  if (
    isSafetyArea &&
    (item.status === 'substituir' || item.status === 'reparo' || item.status === 'ausente')
  ) {
    return 'critical';
  }

  if (item.status === 'substituir' && item.priority === 'alta') {
    return 'critical';
  }

  return 'attention';
}

export interface TriageItemView {
  item: InspectionItem;
  category?: InspectionCategory;
  severity: WorkflowSeverity;
  diagnosisSummary: string;
  defects: string[];
}

export interface TriageSummary {
  critical: TriageItemView[];
  attention: TriageItemView[];
  approved: TriageItemView[];
  approvedByCategory: { category: InspectionCategory; items: TriageItemView[] }[];
  uninspectedCount: number;
  lastInspectionDate: string;
}

export function buildTriageSummary(
  categories: InspectionCategory[],
  items: InspectionItem[],
): TriageSummary {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const critical: TriageItemView[] = [];
  const attention: TriageItemView[] = [];
  const approved: TriageItemView[] = [];
  let uninspectedCount = 0;
  let lastInspectionDate = '';

  for (const item of items) {
    const category = catMap.get(item.categoryId);
    const severity = classifyForTriage(item, category?.key);
    if (item.inspectedAt && item.inspectedAt > lastInspectionDate) {
      lastInspectionDate = item.inspectedAt;
    }
    if (severity === 'na') continue;
    if (severity === 'uninspected') {
      uninspectedCount++;
      continue;
    }

    const view: TriageItemView = {
      item,
      category,
      severity,
      diagnosisSummary: formatItemDiagnosisSummary(item, category?.key),
      defects: readItemDiagnostics(item),
    };

    if (severity === 'critical') critical.push(view);
    else if (severity === 'attention') attention.push(view);
    else if (severity === 'ok') approved.push(view);
  }

  const byCatOrder = (a: TriageItemView, b: TriageItemView) => {
    const ca = a.category?.order ?? 999;
    const cb = b.category?.order ?? 999;
    if (ca !== cb) return ca - cb;
    return a.item.order - b.item.order || a.item.name.localeCompare(b.item.name, 'pt-BR');
  };

  critical.sort(byCatOrder);
  attention.sort(byCatOrder);
  approved.sort(byCatOrder);

  const groupedMap = new Map<ID, { category: InspectionCategory; items: TriageItemView[] }>();
  for (const entry of approved) {
    if (!entry.category) continue;
    let group = groupedMap.get(entry.category.id);
    if (!group) {
      group = { category: entry.category, items: [] };
      groupedMap.set(entry.category.id, group);
    }
    group.items.push(entry);
  }
  const approvedByCategory = Array.from(groupedMap.values()).sort(
    (a, b) => a.category.order - b.category.order || a.category.name.localeCompare(b.category.name, 'pt-BR'),
  );

  return {
    critical,
    attention,
    approved,
    approvedByCategory,
    uninspectedCount,
    lastInspectionDate,
  };
}

/** Infers an ActionPriority when sending a flagged inspection item directly from the Report. */
export function inferActionPriorityFromTriage(
  entry: Pick<TriageItemView, 'item' | 'category' | 'severity'>,
): ActionPriority {
  const catNorm = normalize(entry.category?.key || '');
  const group = entry.category?.group;
  if (entry.severity === 'critical') {
    if (group === 'seguranca' || SAFETY_CATEGORY_KEYS.has(catNorm)) return 'safety';
    return 'mechanical';
  }
  if (entry.item.status === 'personalizar' || entry.item.status === 'instalar') return 'upgrade';
  if (group === 'mecanica' || group === 'eletrica') return 'mechanical';
  return 'preventive';
}

/* ------------------------------------------------------------------ */
/* Scope filtering for Analysis Center                                 */
/* ------------------------------------------------------------------ */

const SCOPE_CATEGORY_KEYS: Record<Exclude<AnalysisScope, 'complete'>, Set<string>> = {
  mechanical: new Set([
    'motor',
    'freios',
    'suspensao',
    'direcao',
    'pneus-rodas',
    'ar-condicionado',
    'transmissao',
    'arrefecimento',
  ]),
  electrical: new Set([
    'eletrica',
    'iluminacao',
    'painel',
    'ar-condicionado',
    'conforto',
    'seguranca',
  ]),
  audio: new Set(['som', 'audio', 'multimidia', 'conforto', 'painel', 'interior']),
  aesthetics: new Set(['carroceria', 'vidros', 'interior', 'porta-malas', 'pintura', 'estetica']),
};

const AUDIO_ITEM_RE = /(som|radio|multimidia|alto-falante|falante|tweeter|subwoofer|usb|bluetooth|antena|camera|sensor)/;

export function matchesAnalysisScope(
  entry: Pick<TriageItemView, 'item' | 'category'>,
  scope: AnalysisScope,
): boolean {
  if (scope === 'complete') return true;
  const catKey = normalize(entry.category?.key || '');
  const catName = normalize(entry.category?.name || '');
  const itemName = normalize(entry.item.name);
  const group = entry.category?.group;

  if (scope === 'audio') {
    return AUDIO_ITEM_RE.test(itemName) || AUDIO_ITEM_RE.test(catName) || SCOPE_CATEGORY_KEYS.audio.has(catKey);
  }

  if (scope === 'mechanical') {
    return group === 'mecanica' || group === 'seguranca' || SCOPE_CATEGORY_KEYS.mechanical.has(catKey);
  }
  if (scope === 'electrical') {
    return group === 'eletrica' || SCOPE_CATEGORY_KEYS.electrical.has(catKey);
  }
  if (scope === 'aesthetics') {
    return group === 'exterior' || group === 'interior' || SCOPE_CATEGORY_KEYS.aesthetics.has(catKey);
  }
  return true;
}

export function filterTriageItemsForAnalysis(
  triage: TriageSummary,
  scope: AnalysisScope,
  severityFilter: AnalysisSeverityFilter,
): TriageItemView[] {
  const base =
    severityFilter === 'critical_only'
      ? triage.critical
      : [...triage.critical, ...triage.attention];
  return base.filter((entry) => matchesAnalysisScope(entry, scope));
}

/* ------------------------------------------------------------------ */
/* Snapshot & plain-text dossier generator (CG-YYYYMMDD-XXXX)          */
/* ------------------------------------------------------------------ */

export function generateDossierCode(dateISO = todayISO()): string {
  const stamp = dateISO.replace(/-/g, '').slice(0, 8);
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `CG-${stamp}-${suffix}`;
}

export function buildRawDossierText(
  vehicle: Vehicle,
  triage: TriageSummary,
  dossierCode: string,
  generatedAtISO = nowISO(),
): string {
  const title = formatVehicleTitle(vehicle);
  const profile = vehicleToProfile(vehicle);
  const tags = summarizeVehicleProfileTags(profile);
  const lines: string[] = [];

  lines.push(`====================================================================`);
  lines.push(`CLASSIC GARAGE — DOSSIÊ TÉCNICO DE VISTORIA (${dossierCode})`);
  lines.push(`====================================================================`);
  lines.push(`Gerado em: ${formatDate(generatedAtISO.slice(0, 10))}`);
  lines.push(`Veículo: ${title}`);
  if (vehicle.engine) lines.push(`Motorização: ${vehicle.engine}`);
  if (vehicle.fuel) lines.push(`Combustível: ${vehicle.fuel}`);
  if (vehicle.transmission) lines.push(`Câmbio: ${vehicle.transmission}`);
  lines.push(`Quilometragem atual: ${vehicle.mileage !== null ? formatKm(vehicle.mileage) : 'Não informada'}`);
  if (tags.length > 0) lines.push(`Configuração confirmada: ${tags.join(' | ')}`);
  lines.push('');
  lines.push(`RESUMO DA TRIAGEM`);
  lines.push(`- Críticos: ${triage.critical.length}`);
  lines.push(`- Atenção: ${triage.attention.length}`);
  lines.push(`- Aprovados: ${triage.approved.length}`);
  lines.push(`- Não avaliados: ${triage.uninspectedCount}`);
  if (triage.lastInspectionDate) {
    lines.push(`- Última avaliação registrada: ${formatDate(triage.lastInspectionDate)}`);
  }
  lines.push('');

  const pushGroup = (heading: string, list: TriageItemView[]) => {
    lines.push(`--------------------------------------------------------------------`);
    lines.push(`${heading} (${list.length})`);
    lines.push(`--------------------------------------------------------------------`);
    if (list.length === 0) {
      lines.push('Nenhum item registrado neste grupo.');
      lines.push('');
      return;
    }
    for (const entry of list) {
      const catLabel = entry.category?.name || 'Geral';
      lines.push(`• [${catLabel}] ${entry.item.name} (ID: ${entry.item.id})`);
      lines.push(`  Diagnóstico: ${entry.diagnosisSummary}`);
      if (entry.item.notes.trim()) {
        lines.push(`  Observações: ${entry.item.notes.trim()}`);
      }
      if (entry.item.estimatedCost !== null) {
        lines.push(`  Custo estimado registrado: ${formatBRL(entry.item.estimatedCost)}`);
      }
    }
    lines.push('');
  };

  pushGroup('ITENS CRÍTICOS', triage.critical);
  pushGroup('ITENS DE ATENÇÃO', triage.attention);

  lines.push(`--------------------------------------------------------------------`);
  lines.push(`ITENS APROVADOS (${triage.approved.length})`);
  lines.push(`--------------------------------------------------------------------`);
  if (triage.approvedByCategory.length === 0) {
    lines.push('Nenhum item aprovado registrado até o momento.');
  } else {
    for (const grp of triage.approvedByCategory) {
      lines.push(`[${grp.category.name}] (${grp.items.length}): ${grp.items.map((x) => x.item.name).join(', ')}`);
    }
  }
  lines.push('');
  lines.push(`Observação de privacidade: placa, chassi (VIN) e RENAVAM são omitidos deste dossiê.`);

  return lines.join('\n');
}

export function createInspectionSnapshotPayload(
  vehicle: Vehicle,
  triage: TriageSummary,
): InspectionSnapshot {
  const createdAt = nowISO();
  const dossierCode = generateDossierCode(createdAt.slice(0, 10));
  const flaggedItemIds = [...triage.critical, ...triage.attention].map((x) => x.item.id);
  const rawDossierText = buildRawDossierText(vehicle, triage, dossierCode, createdAt);
  return {
    id: uid(),
    vehicleId: vehicle.id,
    dossierCode,
    createdAt,
    mileageKm: vehicle.mileage,
    counts: {
      critical: triage.critical.length,
      attention: triage.attention.length,
      ok: triage.approved.length,
    },
    flaggedItemIds,
    rawDossierText,
  };
}

/* ------------------------------------------------------------------ */
/* pt-BR Hybrid AI Prompt Generator & Strict JSON Contract Validator   */
/* ------------------------------------------------------------------ */

export interface AnalysisPromptInput {
  vehicle: Vehicle;
  scope: AnalysisScope;
  severityFilter: AnalysisSeverityFilter;
  flaggedItems: TriageItemView[];
  budgetLimit?: Cents | null;
  includeObdData: boolean;
  obdNotes?: string;
}

export function buildAnalysisPrompt(input: AnalysisPromptInput): string {
  const { vehicle, scope, severityFilter, flaggedItems, budgetLimit, includeObdData, obdNotes } = input;
  const title = formatVehicleTitle(vehicle);
  const profile = vehicleToProfile(vehicle);
  const tags = summarizeVehicleProfileTags(profile);

  const lines: string[] = [];
  lines.push('Você é um consultor técnico automotivo especialista no mercado brasileiro.');
  lines.push(
    'Responda EXCLUSIVAMENTE em português do Brasil (pt-BR), usando preços realistas do mercado brasileiro em Reais (R$) e citando normas de trânsito brasileiras (CTB / CONTRAN) sempre que houver risco legal ou de reprovação em vistoria.',
  );
  lines.push('');
  lines.push('## DADOS DO VEÍCULO');
  lines.push(`- Modelo: ${title}`);
  if (vehicle.engine) lines.push(`- Motor: ${vehicle.engine}`);
  if (vehicle.fuel) lines.push(`- Combustível: ${vehicle.fuel}`);
  if (vehicle.transmission) lines.push(`- Câmbio: ${vehicle.transmission}`);
  lines.push(`- Quilometragem atual: ${vehicle.mileage !== null ? formatKm(vehicle.mileage) : 'Não informada'}`);
  if (tags.length > 0) lines.push(`- Equipamentos confirmados: ${tags.join(', ')}`);
  lines.push(`- Escopo solicitado: ${getScopeLabel(scope)}`);
  lines.push(
    `- Filtro de severidade: ${severityFilter === 'critical_only' ? 'Somente itens críticos' : 'Itens críticos e de atenção'}`,
  );
  if (budgetLimit !== null && budgetLimit !== undefined && budgetLimit > 0) {
    lines.push(`- Teto de orçamento informado pelo proprietário: ${formatBRL(budgetLimit)}`);
  }
  if (includeObdData) {
    lines.push(
      `- Leituras / códigos OBD-II: ${obdNotes?.trim() ? obdNotes.trim() : 'Nenhuma leitura OBD-II registrada até o momento.'}`,
    );
  }
  lines.push('');
  lines.push('## ITENS SINALIZADOS NA VISTORIA (USE OS IDs EXATOS EM linkedInspectionItemIds)');
  if (flaggedItems.length === 0) {
    lines.push(
      'Nenhum item com defeito foi encontrado neste escopo. Sugira verificações preventivas realistas para a quilometragem e modelo informados, deixando linkedInspectionItemIds como lista vazia [].',
    );
  } else {
    for (const entry of flaggedItems) {
      const sevLabel = entry.severity === 'critical' ? 'CRÍTICO' : 'ATENÇÃO';
      const catLabel = entry.category?.name || 'Geral';
      lines.push(
        `- [ID: ${entry.item.id}] (${sevLabel} | ${catLabel}) ${entry.item.name} -> Diagnóstico: ${entry.diagnosisSummary}${
          entry.item.notes.trim() ? ` | Observações: ${entry.item.notes.trim()}` : ''
        }`,
      );
    }
  }
  lines.push('');
  lines.push('## CONTRATO DE SAÍDA OBRIGATÓRIO (JSON)');
  lines.push(
    'Retorne UM bloco ```json ... ``` válido seguindo EXATAMENTE a estrutura abaixo. Valores de custo devem ser números em Reais (ex.: 280 para R$ 280,00).',
  );
  lines.push(
    'Valores permitidos para "priority": "safety" (Segurança), "mechanical" (Mecânica), "preventive" (Preventiva), "upgrade" (Upgrade).',
  );
  lines.push('```json');
  lines.push(
    JSON.stringify(
      {
        summary: 'Resumo técnico curto da rodada em português do Brasil',
        recommendations: [
          {
            title: 'Troca do kit de pastilhas e discos dianteiros',
            category: 'Freios',
            priority: 'safety',
            linkedInspectionItemIds: [flaggedItems[0]?.item.id || 'item_id_1'],
            diagnosis: 'Explicação objetiva do problema e risco em português do Brasil',
            legalNote: 'Opcional: observação de CTB/CONTRAN quando aplicável',
            estimatedPartsCost: 280,
            estimatedLaborCost: 150,
          },
        ],
      },
      null,
      2,
    ),
  );
  lines.push('```');
  lines.push('');
  lines.push('Regras importantes:');
  lines.push('1. Agrupe defeitos correlatos na mesma recomendação quando fizer sentido técnico, preservando todos os IDs em linkedInspectionItemIds.');
  lines.push('2. Priorize sempre itens de segurança ("safety") no topo da lista.');
  lines.push('3. Não invente defeitos que não estejam listados acima; se algo depender de inspeção presencial, explique no campo "diagnosis".');
  lines.push('4. Escreva 100% em português do Brasil.');

  return lines.join('\n');
}

function normalizePriorityValue(raw: unknown): ActionPriority | null {
  if (typeof raw !== 'string') return null;
  const v = normalize(raw);
  if (v === 'safety' || v === 'seguranca' || v === 'critico' || v === 'critica') return 'safety';
  if (v === 'mechanical' || v === 'mecanica' || v === 'mecanico') return 'mechanical';
  if (v === 'preventive' || v === 'preventiva' || v === 'preventivo' || v === 'manutencao') return 'preventive';
  if (v === 'upgrade' || v === 'melhoria' || v === 'estetica' || v === 'personalizacao') return 'upgrade';
  return null;
}

function parseNonNegativeReaisToCents(raw: unknown): Cents | null {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return reaisToCents(raw);
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[R$\s]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const n = Number(cleaned);
    if (!Number.isFinite(n) || n < 0) return null;
    return reaisToCents(n);
  }
  return null;
}

/** Extracts the JSON object from raw JSON, fenced markdown blocks, or mixed prose responses. */
export function extractJsonCandidate(rawText: string): string | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Try fenced ```json ... ``` or ``` ... ``` blocks first
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const inside = match[1].trim();
    if (inside.startsWith('{') && inside.endsWith('}')) {
      return inside;
    }
  }

  // 2. Try raw string directly if it starts with {
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }

  // 3. Extract outermost balanced JSON object from prose
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return null;
}

export type ParseAnalysisJsonResult =
  | {
      ok: true;
      summary: string;
      recommendations: AnalysisRecommendation[];
      warnings: string[];
    }
  | {
      ok: false;
      errors: string[];
    };

/**
 * Extracts and strictly validates an AI response against the unified JSON contract,
 * returning user-friendly Brazilian Portuguese validation errors if malformed.
 */
export function parseAndValidateAnalysisJson(
  rawText: string,
  validInspectionItemIds?: Set<ID>,
): ParseAnalysisJsonResult {
  const candidate = extractJsonCandidate(rawText);
  if (!candidate) {
    return {
      ok: false,
      errors: [
        'Nenhum bloco JSON válido foi encontrado no texto colado. Certifique-se de colar a resposta completa contendo o objeto { "summary": ..., "recommendations": [...] }.',
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return {
      ok: false,
      errors: [
        'O bloco JSON encontrado possui erro de sintaxe (aspas, vírgulas ou chaves inválidas). Verifique se a resposta da IA não foi cortada no final.',
      ],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      errors: ['O JSON precisa ser um objeto com os campos "summary" e "recommendations".'],
    };
  }

  const obj = parsed as Record<string, unknown>;
  const errors: string[] = [];
  const warnings: string[] = [];

  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summary) {
    errors.push('O campo "summary" (resumo técnico da rodada) está ausente ou vazio.');
  }

  if (!Array.isArray(obj.recommendations) || obj.recommendations.length === 0) {
    errors.push('O campo "recommendations" precisa ser uma lista com pelo menos uma recomendação.');
    return { ok: false, errors };
  }

  const recommendations: AnalysisRecommendation[] = [];

  obj.recommendations.forEach((entry, idx) => {
    const pos = idx + 1;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`A recomendação #${pos} não é um objeto válido.`);
      return;
    }
    const r = entry as Record<string, unknown>;
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    const category = typeof r.category === 'string' ? r.category.trim() : '';
    const diagnosis = typeof r.diagnosis === 'string' ? r.diagnosis.trim() : '';
    const priority = normalizePriorityValue(r.priority);
    const partsCents = parseNonNegativeReaisToCents(r.estimatedPartsCost);
    const laborCents = parseNonNegativeReaisToCents(r.estimatedLaborCost);

    if (!title) errors.push(`A recomendação #${pos} está sem título ("title").`);
    if (!category) errors.push(`A recomendação #${pos} está sem categoria ("category").`);
    if (!diagnosis) errors.push(`A recomendação #${pos} está sem diagnóstico ("diagnosis").`);
    if (!priority) {
      errors.push(
        `A recomendação #${pos} tem prioridade inválida ("${String(r.priority ?? '')}"). Use: safety, mechanical, preventive ou upgrade.`,
      );
    }
    if (partsCents === null) {
      errors.push(`A recomendação #${pos} tem "estimatedPartsCost" inválido (use número >= 0 em reais).`);
    }
    if (laborCents === null) {
      errors.push(`A recomendação #${pos} tem "estimatedLaborCost" inválido (use número >= 0 em reais).`);
    }

    const rawLinked = Array.isArray(r.linkedInspectionItemIds) ? r.linkedInspectionItemIds : [];
    const cleanedLinked = Array.from(
      new Set(
        rawLinked
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim()),
      ),
    );
    const matchedLinked = validInspectionItemIds
      ? cleanedLinked.filter((id) => validInspectionItemIds.has(id))
      : cleanedLinked;

    if (validInspectionItemIds && cleanedLinked.length > matchedLinked.length) {
      warnings.push(
        `A recomendação "${title || `#${pos}`}" citou ID(s) de vistoria não encontrados neste veículo; apenas os vínculos válidos foram mantidos.`,
      );
    }

    const legalNote =
      typeof r.legalNote === 'string' && r.legalNote.trim() ? r.legalNote.trim() : undefined;

    if (title && category && diagnosis && priority && partsCents !== null && laborCents !== null) {
      recommendations.push({
        id: uid(),
        title,
        category,
        priority,
        linkedInspectionItemIds: matchedLinked,
        diagnosis,
        legalNote,
        estimatedPartsCost: partsCents,
        estimatedLaborCost: laborCents,
      });
    }
  });

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Always sort recommendations pinning safety first
  recommendations.sort(
    (a, b) => ACTION_PRIORITY_RANK[a.priority] - ACTION_PRIORITY_RANK[b.priority],
  );

  return {
    ok: true,
    summary,
    recommendations,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* Action Plan calculations, deduplication & sorting                   */
/* ------------------------------------------------------------------ */

export function sortActionItems(items: ActionItem[]): ActionItem[] {
  return [...items].sort((a, b) => {
    const rankDiff = ACTION_PRIORITY_RANK[a.priority] - ACTION_PRIORITY_RANK[b.priority];
    if (rankDiff !== 0) return rankDiff;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.title.localeCompare(b.title, 'pt-BR');
  });
}

export function actionTotalCents(item: Pick<ActionItem, 'partsCost' | 'laborCost'>): Cents {
  return sumCents([item.partsCost, item.laborCost]);
}

export interface ActionPlanFinancialTotals {
  /** Sum of pending items ("Falta gastar"). */
  toSpend: Cents;
  /** Sum of quoting + purchased items ("Comprometido"). */
  committed: Cents;
  /** Sum of done items ("Total pago"). */
  totalPaid: Cents;
  pendingCount: number;
  inProgressCount: number;
  doneCount: number;
}

export function computeActionPlanTotals(items: ActionItem[]): ActionPlanFinancialTotals {
  const pendingVals: Cents[] = [];
  const committedVals: Cents[] = [];
  const paidVals: Cents[] = [];
  let pendingCount = 0;
  let inProgressCount = 0;
  let doneCount = 0;

  for (const item of items) {
    const total = actionTotalCents(item);
    if (item.status === 'pending') {
      pendingVals.push(total);
      pendingCount++;
    } else if (item.status === 'quoting' || item.status === 'purchased') {
      committedVals.push(total);
      inProgressCount++;
    } else if (item.status === 'done') {
      paidVals.push(total);
      doneCount++;
    }
  }

  return {
    toSpend: sumCents(pendingVals),
    committed: sumCents(committedVals),
    totalPaid: sumCents(paidVals),
    pendingCount,
    inProgressCount,
    doneCount,
  };
}

/** Finds an active (non-done) ActionItem already linked to the given inspection item ID. */
export function findActiveActionForInspectionItem(
  actions: ActionItem[],
  inspectionItemId: ID,
): ActionItem | undefined {
  return actions.find(
    (a) => a.status !== 'done' && a.linkedInspectionItemIds.includes(inspectionItemId),
  );
}
