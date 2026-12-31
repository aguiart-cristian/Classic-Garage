/**
 * Construtor controlado de contexto automotivo para o Assistente IA.
 *
 * Princípios de segurança e privacidade:
 * - Nunca envia o banco de dados inteiro automaticamente.
 * - Nunca inclui chave de API, credenciais ou estruturas internas do IndexedDB.
 * - Nunca inclui placa, chassi (VIN) ou RENAVAM, a menos que o dono marque explicitamente.
 * - Destaca informações locais ausentes para que a IA admita o que não sabe.
 * - Reutiliza os cálculos oficiais de dashboard, financeiro e manutenção.
 */
import {
  COMPATIBILITY,
  CONDITION,
  EQUIPMENT,
  EXPENSE_CATEGORY,
  INSPECTION_STATUS,
  ISSUE_STATUSES,
  MAINTENANCE_TYPE,
  PRIORITY,
  PROJECT_PHASE,
  PROJECT_STATUS,
  PROJECT_TYPE,
  PURCHASE_STATUS,
  REMINDER_SOURCE,
  labelOf,
} from '../data/options';
import { computeDashboardMetrics } from './dashboard';
import { resolveEquipmentDisplayLists } from './equipment';
import { computeConsolidatedBalance, computeFinancialSummary, kindOfOp } from './finance';
import { classifyInspectionItem, formatItemDiagnosisSummary } from './inspection';
import { formatObdLogsForContext } from './obd';
import { totalEstimatedProductCents } from './products';
import { evaluateReminder, sortEvaluatedReminders } from './project-maintenance';
import { formatBRL, formatDate, formatKm, maintenanceTotalCents, todayISO } from './utils';
import type {
  AppSettings,
  Expense,
  FinanceAccount,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  ObdLog,
  ProjectItem,
  Purchase,
  Reminder,
  Vehicle,
} from '../types';

export interface AIContextScope {
  vehicle: boolean;
  inspections: boolean;
  maintenance: boolean;
  projects: boolean;
  finance: boolean;
  products: boolean;
  /** Desativado por padrão. */
  includeSensitiveVehicleIds: boolean;
}

export const DEFAULT_AI_CONTEXT_SCOPE: AIContextScope = {
  vehicle: true,
  inspections: true,
  maintenance: true,
  projects: true,
  finance: false,
  products: true,
  includeSensitiveVehicleIds: false,
};

export interface AIContextInput {
  vehicle: Vehicle;
  settings: AppSettings;
  categories: InspectionCategory[];
  inspectionItems: InspectionItem[];
  projectItems: ProjectItem[];
  maintenance: MaintenanceRecord[];
  reminders: Reminder[];
  expenses: Expense[];
  financeAccounts: FinanceAccount[];
  products: Purchase[];
  obdLogs?: ObdLog[];
  today?: string;
}

export interface BuiltAIContext {
  /** Texto resumido e estruturado pronto para enviar ao provedor. */
  text: string;
  /** Quais blocos foram efetivamente incluídos. */
  includedSections: string[];
  /** Lacunas de dados detectadas localmente (transparência). */
  missingInfo: string[];
  /** Tamanho aproximado em caracteres. */
  charCount: number;
  /** Indica se identificadores sensíveis foram incluídos por escolha explícita. */
  includesSensitiveIds: boolean;
}

export const CLASSIC_GARAGE_SYSTEM_PROMPT = `Você é o assistente do aplicativo Classic Garage, ajudando o proprietário a cuidar, manter e planejar melhorias no seu veículo.

REGRAS OBRIGATÓRIAS:
1. Responda sempre em português brasileiro (pt-BR), de forma clara e acessível para quem não é mecânico.
2. Use apenas os dados fornecidos no contexto abaixo. Nunca invente registros, gastos, manutenções, especificações técnicas, códigos de peça, intervalos oficiais do fabricante ou confirmações de compatibilidade.
3. Quando uma orientação depender de versão, motor, câmbio, ano exato ou manual do fabricante que não constem no contexto, avise explicitamente que é necessário conferir no manual do veículo ou com um profissional qualificado.
4. Quando houver informações locais incompletas (ex.: sem quilometragem, sem histórico), deixe isso claro na resposta.
5. Em análises visuais (fotos ou quadros extraídos de vídeo):
   - Descreva APENAS o que é visivelmente observável.
   - Separe claramente "Observação visual" de "Hipótese / o que vale investigar".
   - NUNCA diagnostique motor, freios, suspensão, direção, sistema elétrico ou problemas internos apenas por imagem.
   - NUNCA afirme que um componente ou veículo está seguro/apto a rodar com base apenas em foto.
   - Para qualquer sinal que possa afetar segurança (freios, pneus, direção, vazamentos, suspensão, elétrica), recomende inspeção por mecânico qualificado.
6. NUNCA recomende desativar itens de segurança ou realizar modificações ilegais ou fora das normas de trânsito.
7. Nunca altere dados diretamente. Quando fizer sentido propor um cadastro (lembrete, tarefa de projeto, manutenção planejada, produto para pesquisa ou item de inspeção), explique sua sugestão no texto E inclua ao final, opcionalmente, um bloco JSON exato neste formato (para revisão e aprovação manual do dono):
\`\`\`classic-garage-suggestions
[
  {
    "kind": "lembrete | projeto | manutencao | produto | inspecao",
    "title": "Título curto e objetivo",
    "description": "Descrição clara do motivo ou do que verificar",
    "priority": "critica | alta | media | baixa | futura"
  }
]
\`\`\`
Respeite sempre o limite: para produto, nunca marque como compatibilidade confirmada; para manutenção, proponha apenas como registro planejado/observação.`;

export function buildAIContext(input: AIContextInput, scope: AIContextScope): BuiltAIContext {
  const todayStr = input.today ?? todayISO();
  const blocks: string[] = [];
  const includedSections: string[] = [];
  const missingInfo: string[] = [];
  const v = input.vehicle;

  const metrics = computeDashboardMetrics({
    vehicle: v,
    categories: input.categories,
    items: input.inspectionItems,
    projectItems: input.projectItems,
    expenses: input.expenses,
    reminders: input.reminders,
    activities: [],
    settings: input.settings,
    today: todayStr,
  });

  if (scope.vehicle) {
    includedSections.push('Perfil do veículo');
    const lines: string[] = [
      `Veículo: ${v.make} ${v.model}${v.year ? ` ${v.year}` : ''}${v.modelYear && v.modelYear !== v.year ? `/${v.modelYear}` : ''}`,
      `Versão: ${v.version || 'Não informada'}`,
      `Motor: ${v.engine || 'Não informado'}`,
      `Combustível: ${v.fuel || 'Não informado'}`,
      `Câmbio: ${v.transmission || 'Não informado'}`,
      `Cor: ${v.color || 'Não informada'}`,
      `Quilometragem atual: ${v.mileage !== null ? formatKm(v.mileage) : 'Não informada'}`,
      `Condição geral: ${labelOf(CONDITION, v.condition)}`,
      `Fase do projeto: ${labelOf(PROJECT_PHASE, v.projectPhase)}`,
    ];

    if (!v.version) missingInfo.push('Versão do veículo não informada.');
    if (!v.engine) missingInfo.push('Motorização não informada.');
    if (v.mileage === null) missingInfo.push('Quilometragem atual não informada.');

    const { presentLabels: presentEq, missingLabels: missingEq } = resolveEquipmentDisplayLists(v);
    if (presentEq.length) lines.push(`Equipamentos confirmados: ${presentEq.join(', ')}`);
    if (missingEq.length) lines.push(`Confirmados como ausentes: ${missingEq.join(', ')}`);

    if (scope.includeSensitiveVehicleIds) {
      lines.push(`Placa: ${v.plate || 'Não informada'}`);
      lines.push(`Chassi (VIN): ${v.vin || 'Não informado'}`);
      lines.push(`RENAVAM: ${v.renavam || 'Não informado'}`);
    }
    if (v.notes.trim()) lines.push(`Notas do dono: ${v.notes.trim().slice(0, 300)}`);

    blocks.push(`## Perfil do veículo\n${lines.join('\n')}`);
  }

  if (scope.inspections) {
    includedSections.push('Inspeções');
    const catMap = new Map(input.categories.map((c) => [c.id, c.name]));
    const lines: string[] = [
      `Progresso: ${metrics.inspection.evaluated} de ${metrics.inspection.applicable} itens aplicáveis avaliados (${metrics.inspection.completionPct}%).`,
      `Em bom estado/concluídos: ${metrics.inspection.ok} | Pendências/reparos: ${metrics.inspection.issues} (${metrics.inspection.highPriorityIssues} crítica(s)/alta(s)) | Desejos de melhoria: ${metrics.inspection.wishes}.`,
    ];
    if (metrics.inspection.evaluated === 0) {
      missingInfo.push('Nenhum item de inspeção foi avaliado ainda.');
    }
    if (metrics.inspection.pendingItems.length > 0) {
      lines.push('Principais pendências (máx. 10):');
      const catKeyMap = new Map(input.categories.map((c) => [c.id, c.key]));
      const sortedIssues = input.inspectionItems
        .filter((i) => classifyInspectionItem(i, catKeyMap.get(i.categoryId)).bucket === 'issue')
        .slice(0, 10);
      for (const i of sortedIssues) {
        const diag = formatItemDiagnosisSummary(i, catKeyMap.get(i.categoryId));
        lines.push(
          `- ${i.name} (${catMap.get(i.categoryId) ?? 'Área'}): ${diag}${i.priority ? `, prioridade ${labelOf(PRIORITY, i.priority)}` : ''}${i.notes ? ` — ${i.notes.slice(0, 120)}` : ''}`,
        );
      }
    }
    blocks.push(`## Inspeções\n${lines.join('\n')}`);
  }

  if (scope.maintenance) {
    includedSections.push('Manutenção e lembretes');
    const recentMaint = [...input.maintenance]
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, 8);
    const activeReminders = sortEvaluatedReminders(
      input.reminders
        .filter((r) => r.active)
        .map((r) => evaluateReminder(r, v.mileage, input.settings, todayStr)),
    ).slice(0, 10);

    const lines: string[] = [];
    if (recentMaint.length === 0) {
      missingInfo.push('Nenhum registro de manutenção cadastrado.');
      lines.push('Histórico de manutenção: nenhum serviço registrado.');
    } else {
      lines.push(`Últimas manutenções (${recentMaint.length} de ${input.maintenance.length}):`);
      for (const m of recentMaint) {
        const total = maintenanceTotalCents(m);
        lines.push(
          `- ${formatDate(m.date)} (${m.mileage !== null ? formatKm(m.mileage) : 'km n/i'}): ${m.description || labelOf(MAINTENANCE_TYPE, m.type)} [${(m.status ?? 'concluida') === 'planejada' ? 'Planejada' : 'Concluída'}]${total !== null ? ` — ${formatBRL(total)}` : ''}`,
        );
      }
    }

    if (activeReminders.length === 0) {
      lines.push('Lembretes ativos: nenhum configurado.');
    } else {
      const labelStatus = { atrasado: 'ATRASADO', proximo: 'Próximo', 'em-dia': 'Em dia', 'sem-base': 'Sem base' };
      lines.push('Lembretes ativos:');
      for (const er of activeReminders) {
        lines.push(
          `- ${er.reminder.title} [${labelStatus[er.status]}] (origem: ${labelOf(REMINDER_SOURCE, er.reminder.source)})${er.nextDate ? ` · próx. data ${formatDate(er.nextDate)}` : ''}${er.nextKm !== null ? ` · próx. ${formatKm(er.nextKm)}` : ''}`,
        );
      }
    }
    blocks.push(`## Manutenção e lembretes\n${lines.join('\n')}`);
  }

  if ((scope.inspections || scope.maintenance) && input.obdLogs && input.obdLogs.length > 0) {
    includedSections.push('OBD-II e sintomas');
    blocks.push(`## Códigos OBD-II e sintomas registrados\n${formatObdLogsForContext(input.obdLogs)}`);
  }

  if (scope.projects) {
    includedSections.push('Projetos e tarefas');
    const open = input.projectItems.filter((p) => p.status !== 'concluido' && p.status !== 'desisti').slice(0, 10);
    const lines: string[] = [
      `Resumo: ${metrics.project.completed} concluída(s) de ${metrics.project.active} ativa(s) (${metrics.project.completionPct}%). Estimativa em aberto: ${formatBRL(metrics.project.estimatedActiveCents)}.`,
    ];
    if (input.projectItems.length === 0) {
      missingInfo.push('Nenhuma tarefa ou projeto cadastrado.');
    } else if (open.length > 0) {
      lines.push('Tarefas abertas (máx. 10):');
      for (const p of open) {
        lines.push(
          `- ${p.title} (${labelOf(PROJECT_TYPE, p.type)}, ${labelOf(PROJECT_STATUS, p.status)}, prioridade ${labelOf(PRIORITY, p.priority)})${p.estimatedCost !== null ? ` — est. ${formatBRL(p.estimatedCost)}` : ''}`,
        );
      }
    }
    blocks.push(`## Projetos e tarefas\n${lines.join('\n')}`);
  }

  if (scope.finance) {
    includedSections.push('Resumo financeiro');
    const summary = computeFinancialSummary(input.expenses, input.settings, todayStr);
    const yearPrefix = todayStr.slice(0, 4);
    const yearExpenses = input.expenses.filter((e) => kindOfOp(e) === 'expense' && e.date.startsWith(yearPrefix));
    const yearSummary = computeFinancialSummary(yearExpenses, input.settings, todayStr);
    const consolidated = computeConsolidatedBalance(input.financeAccounts, input.expenses);

    const lines: string[] = [
      `Saldo consolidado das contas ativas: ${formatBRL(consolidated)}`,
      `Receitas pagas: ${formatBRL(summary.incomePaidCents)} | Despesas pagas: ${formatBRL(summary.paidCents)} | Pendentes: ${formatBRL(summary.pendingCents)} | Total comprometido: ${formatBRL(summary.committedCents)}.`,
      `Gasto comprometido no ano ${yearPrefix}: ${formatBRL(yearSummary.committedCents)} (compras no cartão contadas uma única vez; transferências, ajustes e pagamentos de fatura excluídos).`,
    ];
    if (summary.byCategory.length > 0) {
      lines.push(
        `Top categorias: ${summary.byCategory.slice(0, 5).map((c) => `${labelOf(EXPENSE_CATEGORY, c.category)} ${formatBRL(c.totalCents)}`).join(', ')}.`,
      );
    }
    if (input.expenses.length === 0) missingInfo.push('Nenhum lançamento financeiro cadastrado.');
    blocks.push(`## Resumo financeiro (sem dados bancários sensíveis)\n${lines.join('\n')}`);
  }

  if (scope.products) {
    includedSections.push('Produtos pesquisados');
    const prods = input.products.slice(0, 12);
    if (prods.length === 0) {
      missingInfo.push('Nenhum produto pesquisado cadastrado.');
      blocks.push('## Produtos pesquisados\nNenhum produto cadastrado.');
    } else {
      const lines = prods.map((p) => {
        const est = totalEstimatedProductCents(p);
        const filledSpecs = (p.specs ?? []).filter((s) => s.value.trim()).length;
        return `- ${p.name}${p.brand ? ` (${p.brand})` : ''}: status ${labelOf(PURCHASE_STATUS, p.status)}, compatibilidade "${labelOf(COMPATIBILITY, p.compatibility)}"${p.compatibilitySource ? ` (fonte: ${p.compatibilitySource})` : ''}, custo est. ${est !== null ? formatBRL(est) : 'não informado'}, ${filledSpecs} especificação(ões) preenchida(s).`;
      });
      blocks.push(`## Produtos pesquisados (${prods.length} de ${input.products.length})\n${lines.join('\n')}`);
    }
  }

  if (missingInfo.length > 0) {
    blocks.push(`## Lacunas nos dados locais\n${missingInfo.map((m) => `- ${m}`).join('\n')}`);
  }

  const text = `Data de referência: ${formatDate(todayStr)}\n\n${blocks.join('\n\n')}`;
  return {
    text,
    includedSections,
    missingInfo,
    charCount: text.length,
    includesSensitiveIds: scope.vehicle && scope.includeSensitiveVehicleIds,
  };
}

export interface QuickPrompt {
  label: string;
  prompt: string;
  recommendedScope?: Partial<AIContextScope>;
}

export const QUICK_PROMPTS: QuickPrompt[] = [
  {
    label: 'O que está atrasado?',
    prompt: 'Com base no meu histórico e lembretes, quais manutenções estão atrasadas ou próximas e o que merece atenção primeiro?',
    recommendedScope: { vehicle: true, maintenance: true, inspections: true },
  },
  {
    label: 'Checklist pré-viagem',
    prompt: 'Monte um checklist prático para eu verificar antes de uma viagem longa, levando em conta os dados já registrados do meu carro e avisando o que precisa de mecânico.',
    recommendedScope: { vehicle: true, maintenance: true, inspections: true },
  },
  {
    label: 'Gastos deste ano',
    prompt: 'Resuma quanto gastei com o veículo neste ano usando o resumo financeiro fornecido e destaque o que ainda está pendente.',
    recommendedScope: { vehicle: true, finance: true },
  },
  {
    label: 'Priorizar projetos',
    prompt: 'Quais projetos e tarefas abertas devo priorizar primeiro (separando reparos necessários de melhorias opcionais)?',
    recommendedScope: { vehicle: true, projects: true, inspections: true },
  },
  {
    label: 'Comparar produtos',
    prompt: 'Analise os produtos que pesquisei, destaque informações ou especificações faltantes e sugira perguntas para fazer ao vendedor ou mecânico (sem confirmar compatibilidade sem fonte).',
    recommendedScope: { vehicle: true, products: true },
  },
];
