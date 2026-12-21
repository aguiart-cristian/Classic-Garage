/**
 * Sugestões estruturadas da IA com fluxo obrigatório de revisão e aprovação manual.
 * Nenhuma resposta da IA pode alterar ou criar registros automaticamente.
 */
import {
  newInspectionItem,
  newMaintenance,
  newProjectItem,
  newPurchase,
  newReminder,
  saveInspectionItem,
  saveMaintenance,
  saveProjectItem,
  savePurchase,
  saveReminder,
} from '../db/repo';
import { findDuplicateReminder } from './project-maintenance';
import { normalize, todayISO, uid } from './utils';
import type {
  ID,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  Priority,
  ProjectItem,
  Purchase,
  Reminder,
} from '../types';

export type SuggestionKind = 'lembrete' | 'projeto' | 'manutencao' | 'produto' | 'inspecao';

export type SuggestionDecision = 'pendente' | 'aprovada' | 'rejeitada';

export interface AISuggestion {
  id: ID;
  kind: SuggestionKind;
  title: string;
  description: string;
  priority: Priority;
  decision: SuggestionDecision;
  appliedRecordId?: ID;
  error?: string;
}

const VALID_KINDS = new Set<SuggestionKind>(['lembrete', 'projeto', 'manutencao', 'produto', 'inspecao']);
const VALID_PRIORITIES = new Set<Priority>(['critica', 'alta', 'media', 'baixa', 'futura']);

export const SUGGESTION_KIND_LABEL: Record<SuggestionKind, string> = {
  lembrete: 'Lembrete de manutenção',
  projeto: 'Tarefa de projeto',
  manutencao: 'Manutenção planejada',
  produto: 'Produto para pesquisa',
  inspecao: 'Item de inspeção',
};

/** Extrai e valida sugestões estruturadas de uma resposta de texto da IA. */
export function parseAISuggestions(rawText: string): {
  cleanText: string;
  suggestions: AISuggestion[];
} {
  const regex = /```classic-garage-suggestions\s*([\s\S]*?)```/gi;
  const suggestions: AISuggestion[] = [];
  const seenKeys = new Set<string>();

  const cleanText = rawText.replace(regex, (_, jsonBody: string) => {
    try {
      const parsed = JSON.parse(jsonBody.trim());
      if (!Array.isArray(parsed)) return '';
      for (const item of parsed.slice(0, 8)) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const rawKind = String(rec.kind ?? '').toLowerCase().trim() as SuggestionKind;
        const title = String(rec.title ?? '').trim().slice(0, 120);
        if (!VALID_KINDS.has(rawKind) || !title) continue;
        const dedupeKey = `${rawKind}:${normalize(title)}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        const description = String(rec.description ?? '').trim().slice(0, 500);
        const rawPrio = String(rec.priority ?? 'media').toLowerCase().trim() as Priority;
        const priority: Priority = VALID_PRIORITIES.has(rawPrio) ? rawPrio : 'media';
        suggestions.push({
          id: uid(),
          kind: rawKind,
          title,
          description,
          priority,
          decision: 'pendente',
        });
      }
    } catch {
      // Bloco malformado é descartado com segurança sem quebrar a mensagem
    }
    return '';
  }).trim();

  return { cleanText: cleanText || rawText.trim(), suggestions };
}

export interface DuplicateCheckContext {
  reminders: Reminder[];
  projectItems: ProjectItem[];
  maintenance: MaintenanceRecord[];
  products: Purchase[];
  inspectionItems: InspectionItem[];
}

/** Verifica se já existe registro equivalente antes de aplicar uma sugestão. */
export function findDuplicateForSuggestion(
  suggestion: Pick<AISuggestion, 'kind' | 'title'>,
  ctx: DuplicateCheckContext,
): string | null {
  const norm = normalize(suggestion.title.trim());
  if (!norm) return 'Informe um título antes de aprovar.';

  if (suggestion.kind === 'lembrete') {
    const dup = findDuplicateReminder(ctx.reminders, {
      id: '__new__',
      type: 'revisao',
      title: suggestion.title,
      component: '',
    });
    if (dup) return `Já existe um lembrete ativo parecido: "${dup.title}".`;
  } else if (suggestion.kind === 'projeto') {
    const dup = ctx.projectItems.find(
      (p) => p.status !== 'desisti' && normalize(p.title.trim()) === norm,
    );
    if (dup) return `Já existe uma tarefa de projeto com este título: "${dup.title}".`;
  } else if (suggestion.kind === 'manutencao') {
    const dup = ctx.maintenance.find(
      (m) => (m.status ?? 'concluida') === 'planejada' && normalize((m.description || '').trim()) === norm,
    );
    if (dup) return `Já existe uma manutenção planejada com este título: "${dup.description}".`;
  } else if (suggestion.kind === 'produto') {
    const dup = ctx.products.find(
      (p) => p.status !== 'desistido' && normalize(p.name.trim()) === norm,
    );
    if (dup) return `Já existe um produto cadastrado com este nome: "${dup.name}".`;
  } else if (suggestion.kind === 'inspecao') {
    const dup = ctx.inspectionItems.find((i) => normalize(i.name.trim()) === norm);
    if (dup) return `Já existe um item de inspeção com este nome: "${dup.name}".`;
  }
  return null;
}

/**
 * Aplica uma sugestão SOMENTE após aprovação explícita do usuário,
 * usando as funções e validações oficiais do repositório.
 */
export async function applyApprovedSuggestion(
  suggestion: AISuggestion,
  vehicleId: ID,
  ctx: DuplicateCheckContext & { categories: InspectionCategory[] },
): Promise<{ recordId: ID; link: string }> {
  const title = suggestion.title.trim();
  if (!title) throw new Error('Informe um título válido antes de salvar.');

  const duplicateMsg = findDuplicateForSuggestion(suggestion, ctx);
  if (duplicateMsg) throw new Error(duplicateMsg);

  switch (suggestion.kind) {
    case 'lembrete': {
      const r = newReminder(vehicleId, {
        title,
        type: 'revisao',
        source: 'dono',
        sourceNote: suggestion.description || 'Criado a partir de sugestão revisada da IA.',
        notes: suggestion.description,
      });
      await saveReminder(r);
      return { recordId: r.id, link: '#/manutencao' };
    }
    case 'projeto': {
      const p = newProjectItem(vehicleId, {
        title,
        description: suggestion.description,
        priority: suggestion.priority,
        type: suggestion.priority === 'critica' || suggestion.priority === 'alta' ? 'reparo' : 'acessorio',
        status: 'quero-fazer',
        notes: 'Origem: sugestão revisada pelo proprietário.',
      });
      await saveProjectItem(p);
      return { recordId: p.id, link: `#/projeto/${p.id}` };
    }
    case 'manutencao': {
      // Nunca fabrica manutenção concluída: cria apenas como planejada para confirmação posterior.
      const m = newMaintenance(vehicleId, {
        type: 'revisao',
        status: 'planejada',
        date: todayISO(),
        description: title,
        notes: suggestion.description,
      });
      await saveMaintenance(m);
      return { recordId: m.id, link: `#/manutencao/${m.id}` };
    }
    case 'produto': {
      // Nunca confirma compatibilidade automaticamente.
      const pr = newPurchase(vehicleId, {
        name: title,
        description: suggestion.description,
        priority: suggestion.priority,
        compatibility: 'verificar',
        compatibilitySource: '',
        status: 'pesquisando',
        notes: 'Origem: sugestão de pesquisa revisada pelo proprietário. Confirme especificações e compatibilidade.',
      });
      await savePurchase(pr);
      return { recordId: pr.id, link: `#/comparar/${pr.id}` };
    }
    case 'inspecao': {
      const targetCat = ctx.categories[0];
      if (!targetCat) throw new Error('Nenhuma categoria de inspeção disponível para vincular o item.');
      const item = newInspectionItem(vehicleId, targetCat.id, {
        name: title,
        description: suggestion.description,
        status: 'inspecionar',
        priority: suggestion.priority,
        notes: 'Sugerido para verificação mais detalhada (revisado pelo proprietário).',
        custom: true,
      });
      await saveInspectionItem(item);
      return { recordId: item.id, link: `#/inspecao/item/${item.id}` };
    }
  }
}
