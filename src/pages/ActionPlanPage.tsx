/**
 * Plano de Ação — Configuração (Montar Manualmente ou Recomendar com IA),
 * execução com cronograma mensal, controle financeiro em R$ e fechamento de ciclo.
 */
import { useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import {
  GenerationFeedbackModal,
  type GenerationFeedbackData,
} from '../components/GenerationFeedbackModal';
import { useToast } from '../components/ToastProvider';
import { WorkflowHeader } from '../components/WorkflowHeader';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DateInput,
  EmptyState,
  Field,
  Modal,
  MoneyInput,
  NumberInput,
  PageHeader,
  ProgressBar,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';
import { EXPENSE_CATEGORY } from '../data/options';
import {
  completeActionItem,
  deleteActionItem,
  inferExpenseCategoryFromAction,
  newActionItem,
  pinConfirmedPart,
  saveActionItem,
  saveGeneratedActionPlan,
} from '../db/repo';
import { findBeforeMediaForInspection } from '../lib/gallery';
import { addMediaFiles } from '../services/media';
import {
  ACTION_PRIORITY_OPTIONS,
  ACTION_PRIORITY_RANK,
  ACTION_SOURCE_LABELS,
  ACTION_STATUS_OPTIONS,
  actionTotalCents,
  autoScheduleDraftTasks,
  buildActionPlanPrompt,
  buildTriageSummary,
  computeActionPlanTotals,
  computeMonthlyBudgetIndicator,
  defaultActionPlanMonth,
  findActiveActionForInspectionItem,
  formatMonthPT,
  getActionPriorityMeta,
  getActionStatusMeta,
  groupActionItemsByMonth,
  inferActionPriorityFromTriage,
  parseAndValidateAnalysisJson,
  sortActionItems,
  type SchedulableTaskDraft,
} from '../lib/workflow';
import { formatBRL, formatDate, formatKm, sumCents, uid } from '../lib/utils';
import { generateActionPlanViaApi } from '../services/actionPlanAi';
import { useApp, useCollection, useMediaQuery } from '../state/hooks';
import type {
  ActionItem,
  ActionPlanConfig,
  ActionPlanMode,
  ActionPriority,
  ActionStatus,
  AnalysisSession,
  Cents,
  ExpenseCategory,
  InspectionCategory,
  InspectionItem,
  MediaRecord,
  Purchase,
} from '../types';

function normalizeExternalUrl(raw?: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

interface ReviewableTaskDraft extends SchedulableTaskDraft {
  selected: boolean;
  legalNote?: string;
}

export function ActionPlanPage() {
  const { vehicle } = useApp();
  const { showToast } = useToast();
  const isMobile = useMediaQuery('(max-width: 820px)');

  const rawActions = useCollection<ActionItem>('actionItems', vehicle.id);
  const planConfigs = useCollection<ActionPlanConfig>('actionPlanConfigs', vehicle.id);
  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const analysisSessions = useCollection<AnalysisSession>('analysisSessions', vehicle.id);
  const products = useCollection<Purchase>('purchases', vehicle.id);
  const vehicleMedia = useCollection<MediaRecord>('media', vehicle.id);

  const planConfig = planConfigs[0] ?? null;
  const actions = useMemo(() => sortActionItems(rawActions), [rawActions]);
  const totals = useMemo(() => computeActionPlanTotals(actions), [actions]);
  const monthlyBudget = useMemo(
    () => computeMonthlyBudgetIndicator(actions, planConfig),
    [actions, planConfig],
  );
  const triage = useMemo(
    () => buildTriageSummary(categories, inspectionItems),
    [categories, inspectionItems],
  );
  const inspNameMap = useMemo(
    () => new Map(inspectionItems.map((i) => [i.id, i.name])),
    [inspectionItems],
  );
  const validItemIds = useMemo(
    () => new Set(inspectionItems.map((i) => i.id)),
    [inspectionItems],
  );

  // Latest unpromoted analysis recommendations
  const latestUnpromotedRecs = useMemo(() => {
    if (analysisSessions.length === 0) return [];
    const latest = [...analysisSessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
    return latest.recommendations
      .filter((r) => !r.promotedToActionId)
      .map((r) => ({ sessionId: latest.id, rec: r }));
  }, [analysisSessions]);

  // Views & filters
  const [desktopView, setDesktopView] = useState<'list' | 'columns' | 'month'>('list');
  const [mobileGroupByMonth, setMobileGroupByMonth] = useState(false);
  const [statusFilter, setStatusFilter] = useState<ActionStatus | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState<ActionPriority | 'all'>('all');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);

  // Plan Setup / Generator Modal state
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupMode, setSetupMode] = useState<ActionPlanMode>('manual');
  const [cfgMonthlyBudget, setCfgMonthlyBudget] = useState<Cents | null>(null);
  const [cfgTasksPerMonth, setCfgTasksPerMonth] = useState<number | null>(null);
  const [cfgTargetEndDate, setCfgTargetEndDate] = useState('');
  const [manualDrafts, setManualDrafts] = useState<ReviewableTaskDraft[]>([]);
  const [customTitle, setCustomTitle] = useState('');
  const [customCategory, setCustomCategory] = useState('Manutenção');
  const [customPriority, setCustomPriority] = useState<ActionPriority>('preventive');
  const [customPartsCost, setCustomPartsCost] = useState<Cents | null>(0);
  const [customLaborCost, setCustomLaborCost] = useState<Cents | null>(0);

  // AI Autopilot state inside Setup Modal
  const [aiBusy, setAiBusy] = useState(false);
  const [aiWarning, setAiWarning] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState('');
  const [aiPromptVisible, setAiPromptVisible] = useState(false);
  const [aiPasteText, setAiPasteText] = useState('');
  const [aiValidationErrors, setAiValidationErrors] = useState<string[]>([]);
  const [aiDrafts, setAiDrafts] = useState<ReviewableTaskDraft[]>([]);
  const [savingPlan, setSavingPlan] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Create / Edit single task modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ActionItem | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState('');
  const [draftPriority, setDraftPriority] = useState<ActionPriority>('preventive');
  const [draftStatus, setDraftStatus] = useState<ActionStatus>('pending');
  const [draftScheduledMonth, setDraftScheduledMonth] = useState('');
  const [draftTargetDate, setDraftTargetDate] = useState('');
  const [draftPartName, setDraftPartName] = useState('');
  const [draftPartBrand, setDraftPartBrand] = useState('');
  const [draftPartCode, setDraftPartCode] = useState('');
  const [draftLinkedProductId, setDraftLinkedProductId] = useState('');
  const [draftPartsCost, setDraftPartsCost] = useState<Cents | null>(0);
  const [draftLaborCost, setDraftLaborCost] = useState<Cents | null>(0);
  const [draftPartUrl, setDraftPartUrl] = useState('');
  const [draftWorkshop, setDraftWorkshop] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [editorError, setEditorError] = useState<string | null>(null);
  const [savingEditor, setSavingEditor] = useState(false);

  // Completion modal state
  const [completeTarget, setCompleteTarget] = useState<ActionItem | null>(null);
  const [completeKm, setCompleteKm] = useState<number | null>(null);
  const [completePaid, setCompletePaid] = useState<Cents | null>(0);
  const [completeCategory, setCompleteCategory] = useState<ExpenseCategory>('manutencao');
  const [completeWorkshop, setCompleteWorkshop] = useState('');
  const [completeNotes, setCompleteNotes] = useState('');
  const [completeAfterPhoto, setCompleteAfterPhoto] = useState<File | null>(null);
  const [completePinEnabled, setCompletePinEnabled] = useState(false);
  const [completePinBrand, setCompletePinBrand] = useState('');
  const [completePinOem, setCompletePinOem] = useState('');
  const [completePinAlt, setCompletePinAlt] = useState('');
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const afterPhotoInputRef = useRef<HTMLInputElement>(null);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<ActionItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Generation feedback pop-up modal state
  const [genFeedback, setGenFeedback] = useState<GenerationFeedbackData | null>(null);
  const [lastErrorOrigin, setLastErrorOrigin] = useState<'ai_api' | 'ai_json' | 'save_plan'>('ai_api');

  const effectiveView: 'list' | 'columns' | 'month' = isMobile
    ? mobileGroupByMonth
      ? 'month'
      : 'list'
    : desktopView;

  const filteredActions = useMemo(() => {
    return actions.filter((item) => {
      if (effectiveView !== 'columns' && statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) {
        return false;
      }
      return true;
    });
  }, [actions, effectiveView, statusFilter, priorityFilter]);

  const monthlyGroups = useMemo(
    () => groupActionItemsByMonth(filteredActions),
    [filteredActions],
  );

  // Prompt for AI Autopilot mode
  const aiPlanPrompt = useMemo(
    () =>
      buildActionPlanPrompt({
        vehicle,
        flaggedItems: [...triage.critical, ...triage.attention],
        existingRecommendations: latestUnpromotedRecs.map((x) => x.rec),
        existingOpenActions: actions.filter((a) => a.status !== 'done'),
        constraints: {
          monthlyBudgetLimit: cfgMonthlyBudget,
          tasksPerMonth: cfgTasksPerMonth,
          targetEndDate: cfgTargetEndDate,
        },
      }),
    [vehicle, triage, latestUnpromotedRecs, actions, cfgMonthlyBudget, cfgTasksPerMonth, cfgTargetEndDate],
  );

  function buildInitialManualCandidates(): ReviewableTaskDraft[] {
    const out: ReviewableTaskDraft[] = [];
    const coveredInspIds = new Set<string>();

    // 1. Unpromoted recommendations from Central de Análise
    for (const { sessionId, rec } of latestUnpromotedRecs) {
      rec.linkedInspectionItemIds.forEach((id) => coveredInspIds.add(id));
      out.push({
        id: uid(),
        selected: true,
        title: rec.title,
        category: rec.category,
        priority: rec.priority,
        linkedInspectionItemIds: [...rec.linkedInspectionItemIds],
        partsCost: rec.estimatedPartsCost,
        laborCost: rec.estimatedLaborCost,
        notes: rec.diagnosis,
        legalNote: rec.legalNote,
        scheduledMonth: rec.scheduledMonth || '',
        targetDate: rec.targetDate || '',
        source: 'analysis',
        analysisSessionId: sessionId,
        recommendationId: rec.id,
      });
    }

    // 2. Flagged inspection items not yet in Action Plan or covered by a recommendation
    for (const entry of [...triage.critical, ...triage.attention]) {
      if (coveredInspIds.has(entry.item.id)) continue;
      if (findActiveActionForInspectionItem(actions, entry.item.id)) continue;
      out.push({
        id: uid(),
        selected: entry.severity === 'critical',
        title: entry.item.name,
        category: entry.category?.name || 'Vistoria',
        priority: inferActionPriorityFromTriage(entry),
        linkedInspectionItemIds: [entry.item.id],
        partsCost: entry.item.estimatedCost ?? 0,
        laborCost: 0,
        notes: [entry.diagnosisSummary, entry.item.notes.trim()].filter(Boolean).join(' — '),
        scheduledMonth: '',
        targetDate: '',
        source: 'report_shortcut',
      });
    }

    return out.sort((a, b) => ACTION_PRIORITY_RANK[a.priority] - ACTION_PRIORITY_RANK[b.priority]);
  }

  function openSetupModal(initialMode: ActionPlanMode = planConfig?.mode || 'manual') {
    setSetupMode(initialMode);
    setCfgMonthlyBudget(planConfig?.monthlyBudgetLimit ?? null);
    setCfgTasksPerMonth(planConfig?.tasksPerMonth ?? null);
    setCfgTargetEndDate(planConfig?.targetEndDate ?? '');
    setManualDrafts(
      autoScheduleDraftTasks(buildInitialManualCandidates(), {
        monthlyBudgetLimit: planConfig?.monthlyBudgetLimit ?? null,
        tasksPerMonth: planConfig?.tasksPerMonth ?? null,
        targetEndDate: planConfig?.targetEndDate ?? '',
        startMonth: defaultActionPlanMonth(),
      }),
    );
    setCustomTitle('');
    setCustomCategory('Manutenção');
    setCustomPriority('preventive');
    setCustomPartsCost(0);
    setCustomLaborCost(0);
    setAiWarning(null);
    setAiSummary('');
    setAiPromptVisible(false);
    setAiPasteText('');
    setAiValidationErrors([]);
    setAiDrafts([]);
    setSetupError(null);
    setSetupOpen(true);
  }

  function handleAutoDistributeManual() {
    setManualDrafts((prev) => {
      const cleared = prev.map((t) => ({ ...t, scheduledMonth: '' }));
      const selectedOnly = cleared.filter((t) => t.selected);
      const unselected = cleared.filter((t) => !t.selected);
      const scheduled = autoScheduleDraftTasks(selectedOnly, {
        monthlyBudgetLimit: cfgMonthlyBudget,
        tasksPerMonth: cfgTasksPerMonth,
        targetEndDate: cfgTargetEndDate,
        startMonth: defaultActionPlanMonth(),
      });
      return [...scheduled, ...unselected].sort(
        (a, b) => ACTION_PRIORITY_RANK[a.priority] - ACTION_PRIORITY_RANK[b.priority],
      );
    });
  }

  function handleAddCustomManualDraft() {
    if (!customTitle.trim()) return;
    const created: ReviewableTaskDraft = {
      id: uid(),
      selected: true,
      title: customTitle.trim(),
      category: customCategory.trim() || 'Geral',
      priority: customPriority,
      linkedInspectionItemIds: [],
      partsCost: customPartsCost ?? 0,
      laborCost: customLaborCost ?? 0,
      scheduledMonth: defaultActionPlanMonth(),
      targetDate: '',
      source: 'manual',
    };
    setManualDrafts((prev) =>
      [...prev, created].sort(
        (a, b) => ACTION_PRIORITY_RANK[a.priority] - ACTION_PRIORITY_RANK[b.priority],
      ),
    );
    setCustomTitle('');
    setCustomPartsCost(0);
    setCustomLaborCost(0);
  }

  async function handleCopyAiPlanPrompt() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(aiPlanPrompt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = aiPlanPrompt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setFeedback({
        tone: 'success',
        text: 'Prompt do Plano de Ação copiado! Cole no ChatGPT, Gemini ou Claude e importe o JSON abaixo.',
      });
    } catch {
      setAiPromptVisible(true);
    }
  }

  function loadRecsIntoAiDrafts(
    summary: string,
    recs: ReturnType<typeof parseAndValidateAnalysisJson> extends infer R
      ? R extends { ok: true; recommendations: infer L }
        ? L
        : never
      : never,
  ) {
    setAiSummary(summary);
    const rawDrafts: ReviewableTaskDraft[] = recs.map((r) => ({
      id: uid(),
      selected: true,
      title: r.title,
      category: r.category,
      priority: r.priority,
      linkedInspectionItemIds: [...r.linkedInspectionItemIds],
      partsCost: r.estimatedPartsCost,
      laborCost: r.estimatedLaborCost,
      notes: [r.diagnosis, r.legalNote ? `Atenção CTB/CONTRAN: ${r.legalNote}` : '']
        .filter(Boolean)
        .join('\n'),
      legalNote: r.legalNote,
      scheduledMonth: r.scheduledMonth || '',
      targetDate: r.targetDate || '',
      source: 'ai_plan',
    }));
    setAiDrafts(
      autoScheduleDraftTasks(rawDrafts, {
        monthlyBudgetLimit: cfgMonthlyBudget,
        tasksPerMonth: cfgTasksPerMonth,
        targetEndDate: cfgTargetEndDate,
        startMonth: defaultActionPlanMonth(),
      }),
    );
  }

  async function handleGenerateAiPlanViaApi() {
    setAiBusy(true);
    setAiWarning(null);
    setAiValidationErrors([]);
    try {
      const res = await generateActionPlanViaApi(aiPlanPrompt, validItemIds);
      if (!res.ok) {
        setAiWarning(res.reason);
        setLastErrorOrigin('ai_api');
        setGenFeedback({
          variant: 'error',
          context: 'action_plan',
          errorReason: res.reason,
        });
        return;
      }
      loadRecsIntoAiDrafts(res.summary, res.recommendations);
      const totalCents = sumCents(
        res.recommendations.map((r) => sumCents([r.estimatedPartsCost, r.estimatedLaborCost])),
      );
      setGenFeedback({
        variant: 'success',
        context: 'action_plan',
        title: 'Cronograma sugerido pronto!',
        summary: `${res.summary} Revise os meses abaixo e clique em "Salvar Plano de Ação".`,
        itemCount: res.recommendations.length,
        totalEstimatedCents: totalCents,
      });
    } catch (err) {
      const msg =
        (err as Error).message || 'Falha ao gerar o plano via API. Use o Modo Manual (prompt/JSON) abaixo.';
      setAiWarning(msg);
      setLastErrorOrigin('ai_api');
      setGenFeedback({
        variant: 'error',
        context: 'action_plan',
        errorReason: msg,
      });
    } finally {
      setAiBusy(false);
    }
  }

  function handleImportAiPlanJson() {
    setAiValidationErrors([]);
    if (!aiPasteText.trim()) {
      const msg = 'Cole a resposta da IA contendo o bloco JSON antes de carregar o cronograma.';
      setAiValidationErrors([msg]);
      setLastErrorOrigin('ai_json');
      setGenFeedback({ variant: 'error', context: 'action_plan', errorReason: msg });
      return;
    }
    const parsed = parseAndValidateAnalysisJson(aiPasteText, validItemIds);
    if (!parsed.ok) {
      setAiValidationErrors(parsed.errors);
      setLastErrorOrigin('ai_json');
      setGenFeedback({
        variant: 'error',
        context: 'action_plan',
        errorReason: parsed.errors[0],
      });
      return;
    }
    loadRecsIntoAiDrafts(parsed.summary, parsed.recommendations);
    setAiPasteText('');
    const totalCents = sumCents(
      parsed.recommendations.map((r) => sumCents([r.estimatedPartsCost, r.estimatedLaborCost])),
    );
    setGenFeedback({
      variant: 'success',
      context: 'action_plan',
      title: 'Cronograma carregado!',
      summary: `${parsed.summary} Revise as datas abaixo e salve no Plano de Ação.`,
      itemCount: parsed.recommendations.length,
      totalEstimatedCents: totalCents,
    });
  }

  async function handleSaveSetupPlan() {
    const activeList = setupMode === 'manual' ? manualDrafts : aiDrafts;
    const chosen = activeList.filter((t) => t.selected);
    setSetupError(null);
    setSavingPlan(true);
    try {
      const res = await saveGeneratedActionPlan(
        vehicle.id,
        {
          mode: setupMode,
          monthlyBudgetLimit: cfgMonthlyBudget,
          tasksPerMonth: cfgTasksPerMonth,
          targetEndDate: cfgTargetEndDate,
        },
        chosen.map((t) => ({
          title: t.title,
          category: t.category,
          priority: t.priority,
          source: setupMode === 'ai_autopilot' ? 'ai_plan' : t.source,
          analysisSessionId: t.analysisSessionId,
          recommendationId: t.recommendationId,
          linkedInspectionItemIds: t.linkedInspectionItemIds,
          scheduledMonth: t.scheduledMonth || undefined,
          targetDate: t.targetDate || undefined,
          partsCost: t.partsCost,
          laborCost: t.laborCost,
          notes: t.notes,
        })),
      );
      setSetupOpen(false);
      const totalCents = sumCents(res.created.map(actionTotalCents));
      const modeLabel = setupMode === 'ai_autopilot' ? 'Recomendar com IA' : 'Montar Manualmente';
      if (res.created.length > 0) {
        showToast('Tarefa adicionada ao Plano de Ação', 'success');
      } else {
        showToast('Alterações salvas', 'success');
      }
      setGenFeedback({
        variant: 'success',
        context: 'action_plan',
        title: 'Plano de Ação gerado!',
        summary: `Plano salvo pelo modo ${modeLabel}${
          res.skipped > 0 ? ` (${res.skipped} tarefa(s) já existente(s) preservada(s))` : ''
        }.`,
        itemCount: res.created.length > 0 ? res.created.length : actions.length,
        totalEstimatedCents:
          res.created.length > 0 ? totalCents : sumCents(actions.map(actionTotalCents)),
      });
    } catch (err) {
      const msg = (err as Error).message || 'Não foi possível salvar o Plano de Ação.';
      setSetupError(msg);
      showToast('Erro ao salvar no navegador', 'error');
      setLastErrorOrigin('save_plan');
      setGenFeedback({
        variant: 'error',
        context: 'action_plan',
        errorReason: msg,
      });
    } finally {
      setSavingPlan(false);
    }
  }

  function openCreateModal() {
    setEditingItem(null);
    setDraftTitle('');
    setDraftCategory('Manutenção');
    setDraftPriority('preventive');
    setDraftStatus('pending');
    setDraftScheduledMonth(defaultActionPlanMonth());
    setDraftTargetDate('');
    setDraftPartName('');
    setDraftPartBrand('');
    setDraftPartCode('');
    setDraftLinkedProductId('');
    setDraftPartsCost(0);
    setDraftLaborCost(0);
    setDraftPartUrl('');
    setDraftWorkshop('');
    setDraftNotes('');
    setEditorError(null);
    setEditorOpen(true);
  }

  function openEditModal(item: ActionItem) {
    setEditingItem(item);
    setDraftTitle(item.title);
    setDraftCategory(item.category);
    setDraftPriority(item.priority);
    setDraftStatus(item.status);
    setDraftScheduledMonth(item.scheduledMonth || '');
    setDraftTargetDate(item.targetDate || '');
    setDraftPartName(item.partName || '');
    setDraftPartBrand(item.partBrand || '');
    setDraftPartCode(item.partCode || '');
    setDraftLinkedProductId(item.linkedProductId || '');
    setDraftPartsCost(item.partsCost);
    setDraftLaborCost(item.laborCost);
    setDraftPartUrl(item.partUrl || '');
    setDraftWorkshop(item.workshopName || '');
    setDraftNotes(item.notes || '');
    setEditorError(null);
    setEditorOpen(true);
  }

  function openCompleteModal(item: ActionItem) {
    setCompleteTarget(item);
    setCompleteKm(vehicle.mileage);
    setCompletePaid(actionTotalCents(item));
    setCompleteCategory(inferExpenseCategoryFromAction(item));
    setCompleteWorkshop(item.workshopName || '');
    setCompleteNotes(item.notes || '');
    setCompleteAfterPhoto(null);
    setCompletePinEnabled(Boolean(item.partCode || item.partBrand));
    setCompletePinBrand(item.partBrand || '');
    setCompletePinOem('');
    setCompletePinAlt(item.partCode || '');
    setCompleteError(null);
  }

  function applyLinkedProduct(productId: string) {
    setDraftLinkedProductId(productId);
    const p = products.find((x) => x.id === productId);
    if (!p) return;
    if (p.name) setDraftPartName(p.name);
    if (p.brand) setDraftPartBrand(p.brand);
    if (p.sku) setDraftPartCode(p.sku);
    if (p.price !== null) setDraftPartsCost(p.price);
    if (p.url) setDraftPartUrl(p.url);
  }

  async function handlePinCardPart(item: ActionItem) {
    try {
      const res = await pinConfirmedPart(vehicle.id, {
        system: item.category,
        partName: item.partName || item.title,
        brand: item.partBrand || '',
        aftermarketCode: item.partCode || '',
        sourceActionId: item.id,
        sourceProductId: item.linkedProductId || '',
      });
      showToast(
        res.alreadyExisted
          ? 'Este código já está fixado em Meu veículo.'
          : 'Código fixado na ficha do carro!',
        res.alreadyExisted ? 'info' : 'success',
      );
    } catch {
      showToast('Não foi possível fixar a peça agora.', 'error');
    }
  }

  async function handleStatusChange(item: ActionItem, nextStatus: ActionStatus) {
    if (nextStatus === item.status) return;
    if (nextStatus === 'done') {
      openCompleteModal(item);
      return;
    }
    try {
      await saveActionItem({
        ...item,
        status: nextStatus,
        completedAt: undefined,
        completedMileageKm: undefined,
      });
      showToast('Status atualizado', 'info');
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível atualizar o status da tarefa.',
      });
    }
  }

  async function handleSaveEditor() {
    if (!draftTitle.trim()) {
      setEditorError('Informe o título da tarefa.');
      return;
    }
    setEditorError(null);
    setSavingEditor(true);
    try {
      const base = editingItem
        ? { ...editingItem }
        : newActionItem(vehicle.id, { source: 'manual' });

      const wantsDoneNow = draftStatus === 'done' && editingItem?.status !== 'done';
      const normalizedMonth =
        draftScheduledMonth.trim() ||
        (draftTargetDate.trim() ? draftTargetDate.trim().slice(0, 7) : '');

      const saved = await saveActionItem({
        ...base,
        title: draftTitle.trim(),
        category: draftCategory.trim() || 'Geral',
        priority: draftPriority,
        status: wantsDoneNow ? (editingItem?.status ?? 'pending') : draftStatus,
        scheduledMonth: normalizedMonth || undefined,
        targetDate: draftTargetDate.trim() || undefined,
        partName: draftPartName.trim() || undefined,
        partBrand: draftPartBrand.trim() || undefined,
        partCode: draftPartCode.trim() || undefined,
        linkedProductId: draftLinkedProductId || undefined,
        partsCost: draftPartsCost ?? 0,
        laborCost: draftLaborCost ?? 0,
        partUrl: draftPartUrl.trim() || undefined,
        workshopName: draftWorkshop.trim() || undefined,
        notes: draftNotes.trim() || undefined,
      });

      setEditorOpen(false);
      if (wantsDoneNow) {
        openCompleteModal(saved);
      } else {
        showToast(
          editingItem ? 'Alterações salvas' : 'Tarefa adicionada ao Plano de Ação',
          'success',
        );
      }
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setEditorError((err as Error).message || 'Falha ao salvar tarefa.');
    } finally {
      setSavingEditor(false);
    }
  }

  async function handleConfirmComplete() {
    if (!completeTarget) return;
    if (completeKm !== null && (!Number.isInteger(completeKm) || completeKm < 0)) {
      setCompleteError('Informe uma quilometragem inteira válida (ou deixe em branco).');
      return;
    }
    setCompleteError(null);
    setCompleting(true);
    try {
      let afterMediaId: string | null = null;
      if (completeAfterPhoto) {
        const up = await addMediaFiles([completeAfterPhoto], {
          vehicleId: vehicle.id,
          refs: completeTarget.linkedInspectionItemIds.map((id) => `inspection:${id}` as const),
          phase: 'depois',
          tags: ['peca-nova'],
          description: `Reparo concluído — ${completeTarget.title}`,
        });
        afterMediaId = up.added[0]?.id ?? null;
      }

      const res = await completeActionItem(completeTarget.id, {
        completedMileageKm: completeKm,
        finalPaidCents: completePaid ?? 0,
        expenseCategory: completeCategory,
        workshopName: completeWorkshop,
        notes: completeNotes,
        afterMediaId,
        pinPart:
          completePinEnabled && (completeTarget.partName || completeTarget.title)
            ? {
                system: completeTarget.category,
                partName: completeTarget.partName || completeTarget.title,
                brand: completePinBrand,
                oemCode: completePinOem,
                aftermarketCode: completePinAlt,
                notes: completeNotes,
                sourceProductId: completeTarget.linkedProductId || '',
              }
            : null,
      });
      setCompleteTarget(null);
      setCompleteAfterPhoto(null);
      showToast('Tarefa concluída e registrada no histórico', 'success');
      const parts: string[] = [
        res.expenseRecord
          ? `"${res.action.title}" concluída e salva em Manutenção e Financeiro (${formatBRL(res.logEntry.totalPaid)}).`
          : `"${res.action.title}" concluída e salva em Manutenção.`,
      ];
      if (res.resolvedInspectionIds.length > 0) {
        parts.push(`${res.resolvedInspectionIds.length} item(ns) da vistoria marcado(s) como íntegro(s) automaticamente.`);
      }
      if (res.pairedComparison) {
        parts.push('Par Antes / Depois criado automaticamente na Galeria.');
      }
      if (res.pinnedPart) {
        parts.push(`Peça "${res.pinnedPart.partName}" fixada em Meu veículo.`);
      }
      if (res.vehicleMileageUpdated && res.logEntry.mileageKm !== null) {
        parts.push(`Quilometragem atualizada para ${formatKm(res.logEntry.mileageKm)}.`);
      }
      setFeedback({ tone: 'success', text: parts.join(' ') });
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setCompleteError((err as Error).message || 'Não foi possível concluir a tarefa.');
    } finally {
      setCompleting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteActionItem(deleteTarget.id);
      setDeleteTarget(null);
      showToast('Tarefa removida', 'info');
    } catch {
      showToast('Erro ao salvar no navegador', 'error');
    } finally {
      setDeleting(false);
    }
  }

  function renderDraftReviewList(
    drafts: ReviewableTaskDraft[],
    setDrafts: (updater: (prev: ReviewableTaskDraft[]) => ReviewableTaskDraft[]) => void,
  ) {
    // Live monthly spend preview
    const byMonth = new Map<string, Cents>();
    for (const t of drafts) {
      if (!t.selected) continue;
      const key = t.scheduledMonth || 'sem-mes';
      byMonth.set(key, (byMonth.get(key) ?? 0) + sumCents([t.partsCost, t.laborCost]));
    }
    const sortedMonthKeys = Array.from(byMonth.keys()).sort((a, b) =>
      a === 'sem-mes' ? 1 : b === 'sem-mes' ? -1 : a.localeCompare(b),
    );

    return (
      <div class="stack">
        {sortedMonthKeys.length > 0 && (
          <div class="plan-month-summary-bar" aria-label="Resumo de gastos por mês previsto">
            {sortedMonthKeys.map((mk) => {
              const spend = byMonth.get(mk) ?? 0;
              const over =
                cfgMonthlyBudget !== null && cfgMonthlyBudget > 0 && spend > cfgMonthlyBudget;
              return (
                <span key={mk} class={`plan-month-chip ${over ? 'is-over' : ''}`}>
                  <strong>{mk === 'sem-mes' ? 'Sem mês' : formatMonthPT(mk)}:</strong>{' '}
                  <span class="tabular">{formatBRL(spend)}</span>
                  {over && ' (acima do teto)'}
                </span>
              );
            })}
          </div>
        )}

        <div class="plan-review-list">
          {drafts.map((task) => {
            const prio = getActionPriorityMeta(task.priority);
            return (
              <div
                key={task.id}
                class={`plan-review-row priority-${task.priority} ${task.selected ? '' : 'is-unselected'}`}
              >
                <div class="plan-review-top">
                  <label class="plan-review-check">
                    <input
                      type="checkbox"
                      checked={task.selected}
                      onChange={() =>
                        setDrafts((prev) =>
                          prev.map((x) => (x.id === task.id ? { ...x, selected: !x.selected } : x)),
                        )
                      }
                    />
                    <strong>{task.title}</strong>
                  </label>
                  <div class="row-wrap">
                    <Badge tone={prio.tone}>{prio.label}</Badge>
                    <Badge tone="muted">{task.category}</Badge>
                    {task.legalNote && <Badge tone="danger">CTB/CONTRAN</Badge>}
                  </div>
                </div>

                <div class="plan-review-fields">
                  <Field label="Mês previsto" htmlFor={`rev-month-${task.id}`}>
                    <input
                      id={`rev-month-${task.id}`}
                      type="month"
                      class="input"
                      value={task.scheduledMonth || ''}
                      onInput={(e) => {
                        const val = (e.currentTarget as HTMLInputElement).value;
                        setDrafts((prev) =>
                          prev.map((x) => (x.id === task.id ? { ...x, scheduledMonth: val } : x)),
                        );
                      }}
                    />
                  </Field>
                  <Field label="Prazo" htmlFor={`rev-date-${task.id}`}>
                    <DateInput
                      id={`rev-date-${task.id}`}
                      value={task.targetDate || ''}
                      onChange={(val) =>
                        setDrafts((prev) =>
                          prev.map((x) =>
                            x.id === task.id
                              ? {
                                  ...x,
                                  targetDate: val,
                                  scheduledMonth: x.scheduledMonth || (val ? val.slice(0, 7) : ''),
                                }
                              : x,
                          ),
                        )
                      }
                    />
                  </Field>
                  <Field label="Valor da peça" htmlFor={`rev-parts-${task.id}`}>
                    <MoneyInput
                      id={`rev-parts-${task.id}`}
                      value={task.partsCost}
                      onChange={(val) =>
                        setDrafts((prev) =>
                          prev.map((x) => (x.id === task.id ? { ...x, partsCost: val ?? 0 } : x)),
                        )
                      }
                    />
                  </Field>
                  <Field label="Mão de obra" htmlFor={`rev-labor-${task.id}`}>
                    <MoneyInput
                      id={`rev-labor-${task.id}`}
                      value={task.laborCost}
                      onChange={(val) =>
                        setDrafts((prev) =>
                          prev.map((x) => (x.id === task.id ? { ...x, laborCost: val ?? 0 } : x)),
                        )
                      }
                    />
                  </Field>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  function renderActionCard(item: ActionItem, compact = false) {
    const prio = getActionPriorityMeta(item.priority);
    const stat = getActionStatusMeta(item.status);
    const total = actionTotalCents(item);
    const safeUrl = normalizeExternalUrl(item.partUrl);

    return (
      <article
        key={item.id}
        class={`action-card priority-${item.priority} ${item.status === 'done' ? 'is-done' : ''} ${
          compact ? 'is-compact' : ''
        }`}
      >
        <div class="action-card-top">
          <div class="action-card-badges">
            <Badge tone={prio.tone}>{prio.label}</Badge>
            <Badge tone="muted">{item.category}</Badge>
            <Badge tone={stat.tone}>{stat.label}</Badge>
            {item.scheduledMonth && (
              <Badge tone="info">{formatMonthPT(item.scheduledMonth)}</Badge>
            )}
            {item.targetDate && (
              <Badge tone="muted">Prazo: {formatDate(item.targetDate)}</Badge>
            )}
          </div>
          <span class="action-source-tag">{ACTION_SOURCE_LABELS[item.source]}</span>
        </div>

        <h3 class="action-card-title">{item.title}</h3>

        {(item.partName || item.workshopName) && (
          <div class="action-card-meta">
            {item.partName && (
              <span>
                <strong>Peça:</strong> {item.partName}
              </span>
            )}
            {item.workshopName && (
              <span>
                <strong>Oficina:</strong> {item.workshopName}
              </span>
            )}
          </div>
        )}

        <div class="action-card-costs">
          <span>
            Peça: <strong class="tabular">{formatBRL(item.partsCost)}</strong>
          </span>
          <span>
            Mão de obra: <strong class="tabular">{formatBRL(item.laborCost)}</strong>
          </span>
          <span class="action-card-total">
            Total: <strong class="tabular">{formatBRL(total)}</strong>
          </span>
        </div>

        {item.notes && <p class="action-card-notes">{item.notes}</p>}

        {item.linkedInspectionItemIds.length > 0 && (
          <div class="action-linked-row">
            <Icon name="link" size={12} class="muted" />
            <span class="muted">
              Vistoria:{' '}
              {item.linkedInspectionItemIds
                .map((id) => inspNameMap.get(id) || 'Item vinculado')
                .join(', ')}
            </span>
          </div>
        )}

        {item.status === 'done' && item.completedAt && (
          <div class="action-done-meta">
            <Icon name="checkCircle" size={13} />
            <span>
              Concluído em {formatDate(item.completedAt)}
              {item.completedMileageKm !== null && item.completedMileageKm !== undefined
                ? ` · ${formatKm(item.completedMileageKm)}`
                : ''}
            </span>
          </div>
        )}

        <div class="action-card-controls">
          <div class="action-status-select-wrap">
            <label class="sr-only" htmlFor={`status-${item.id}`}>
              Status da tarefa {item.title}
            </label>
            <Select<ActionStatus>
              id={`status-${item.id}`}
              value={item.status}
              onChange={(next) => {
                if (next) void handleStatusChange(item, next);
              }}
              options={ACTION_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </div>

          <div class="action-card-btns">
            {safeUrl && (
              <a
                class="btn btn-ghost btn-sm"
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Abrir link de compra em nova aba"
              >
                <Icon name="external" size={14} />
                <span>Link</span>
              </a>
            )}
            <Button variant="secondary" size="sm" icon="edit" onClick={() => openEditModal(item)}>
              Editar
            </Button>
            {item.status === 'done' && (item.partName || item.partCode || item.partBrand) && (
              <Button
                variant="secondary"
                size="sm"
                icon="gear"
                onClick={() => void handlePinCardPart(item)}
              >
                Fixar código na ficha do carro
              </Button>
            )}
            {item.status !== 'done' && (
              <Button
                variant="primary"
                size="sm"
                icon="checkCircle"
                onClick={() => openCompleteModal(item)}
              >
                Concluir
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon="trash"
              class="btn-danger-ghost"
              aria-label={`Excluir tarefa ${item.title}`}
              onClick={() => setDeleteTarget(item)}
            />
          </div>
        </div>
      </article>
    );
  }

  const activeDraftCount =
    setupMode === 'manual'
      ? manualDrafts.filter((t) => t.selected).length
      : aiDrafts.filter((t) => t.selected).length;

  return (
    <>
      <WorkflowHeader
        activeStep="action"
        actions={
          <div class="row-wrap">
            <Button
              variant="secondary"
              size="sm"
              icon="sparkle"
              onClick={() => openSetupModal(planConfig?.mode || 'manual')}
            >
              Criar Plano de Ação
            </Button>
            <Button variant="primary" size="sm" icon="plus" onClick={openCreateModal}>
              Nova tarefa
            </Button>
          </div>
        }
      />

      <PageHeader
        icon="roadmap"
        title="Plano de Ação"
        subtitle="Monte manualmente ou com IA, acompanhe gastos por mês e conclua serviços atualizando a vistoria e o histórico de manutenção."
      />

      {feedback && (
        <div class="mb">
          <Alert
            tone={feedback.tone}
            action={
              <Button variant="ghost" size="sm" icon="x" onClick={() => setFeedback(null)}>
                Fechar
              </Button>
            }
          >
            {feedback.text}
          </Alert>
        </div>
      )}

      {/* Top financial bar (+ optional monthly budget indicator) */}
      <section
        class={`action-fin-strip mb ${monthlyBudget ? 'has-budget' : ''}`}
        aria-label="Resumo financeiro do Plano de Ação"
      >
        <div class="action-fin-card tone-warning">
          <span class="action-fin-label">Falta gastar</span>
          <strong class="action-fin-value tabular">{formatBRL(totals.toSpend)}</strong>
          <span class="action-fin-hint">{totals.pendingCount} tarefa(s) pendente(s)</span>
        </div>
        <div class="action-fin-card tone-info">
          <span class="action-fin-label">Comprometido</span>
          <strong class="action-fin-value tabular">{formatBRL(totals.committed)}</strong>
          <span class="action-fin-hint">{totals.inProgressCount} orçando ou comprado</span>
        </div>
        <div class="action-fin-card tone-success">
          <span class="action-fin-label">Total pago</span>
          <strong class="action-fin-value tabular">{formatBRL(totals.totalPaid)}</strong>
          <span class="action-fin-hint">{totals.doneCount} serviço(s) concluído(s)</span>
        </div>

        {monthlyBudget && (
          <div
            class={`action-fin-card ${monthlyBudget.exceeded ? 'tone-danger' : 'tone-accent'}`}
          >
            <span class="action-fin-label">Orçamento mensal ({monthlyBudget.monthLabel})</span>
            <strong class="action-fin-value tabular">{formatBRL(monthlyBudget.plannedCents)}</strong>
            <ProgressBar
              value={monthlyBudget.percent}
              tone={monthlyBudget.exceeded ? 'danger' : 'accent'}
              ariaLabel="Uso do orçamento mensal"
            />
            <span class="action-fin-hint">
              Limite: {formatBRL(monthlyBudget.limitCents)} ·{' '}
              {monthlyBudget.exceeded
                ? `Excedido em ${formatBRL(Math.abs(monthlyBudget.remainingCents))}`
                : `Disponível: ${formatBRL(monthlyBudget.remainingCents)}`}
            </span>
          </div>
        )}
      </section>

      {/* Toolbar: view toggle (desktop Lista / Colunas / Mês) + filter chips */}
      <div class="action-toolbar mb">
        <div class="action-filters">
          {effectiveView !== 'columns' && (
            <div class="chips" role="group" aria-label="Filtrar por status">
              <button
                type="button"
                class={`chip ${statusFilter === 'all' ? 'active' : ''}`}
                onClick={() => setStatusFilter('all')}
              >
                Todos ({actions.length})
              </button>
              {ACTION_STATUS_OPTIONS.map((opt) => {
                const count = actions.filter((a) => a.status === opt.value).length;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    class={`chip ${statusFilter === opt.value ? 'active' : ''}`}
                    onClick={() => setStatusFilter(opt.value)}
                  >
                    {opt.label} ({count})
                  </button>
                );
              })}
            </div>
          )}

          <div class="chips" role="group" aria-label="Filtrar por prioridade">
            <button
              type="button"
              class={`chip ${priorityFilter === 'all' ? 'active' : ''}`}
              onClick={() => setPriorityFilter('all')}
            >
              Todas as prioridades
            </button>
            {ACTION_PRIORITY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                class={`chip ${priorityFilter === opt.value ? 'active' : ''}`}
                onClick={() => setPriorityFilter(priorityFilter === opt.value ? 'all' : opt.value)}
              >
                {opt.label}
              </button>
            ))}
            {isMobile && (
              <button
                type="button"
                class={`chip ${mobileGroupByMonth ? 'active' : ''}`}
                aria-pressed={mobileGroupByMonth}
                onClick={() => setMobileGroupByMonth((v) => !v)}
              >
                <Icon name="calendar" size={12} />
                <span>Agrupar por mês</span>
              </button>
            )}
          </div>
        </div>

        {!isMobile && (
          <div class="view-toggle" role="group" aria-label="Alternar visualização">
            <button
              type="button"
              class={`view-toggle-btn ${desktopView === 'list' ? 'is-active' : ''}`}
              aria-pressed={desktopView === 'list'}
              onClick={() => setDesktopView('list')}
            >
              <Icon name="list" size={14} />
              <span>Lista</span>
            </button>
            <button
              type="button"
              class={`view-toggle-btn ${desktopView === 'columns' ? 'is-active' : ''}`}
              aria-pressed={desktopView === 'columns'}
              onClick={() => setDesktopView('columns')}
            >
              <Icon name="kanban" size={14} />
              <span>Colunas</span>
            </button>
            <button
              type="button"
              class={`view-toggle-btn ${desktopView === 'month' ? 'is-active' : ''}`}
              aria-pressed={desktopView === 'month'}
              onClick={() => setDesktopView('month')}
            >
              <Icon name="calendar" size={14} />
              <span>Mês</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Content */}
      <div id="action-plan-list">
      {actions.length === 0 ? (
        <Card>
          <EmptyState
            icon="roadmap"
            title="Seu Plano de Ação ainda não foi montado"
            text="Escolha entre montar manualmente (selecionando pendências e metas opcionais) ou deixar a IA recomendar um cronograma priorizado."
            action={
              <div class="row-wrap" style={{ justifyContent: 'center' }}>
                <Button variant="primary" size="sm" icon="roadmap" onClick={() => openSetupModal('manual')}>
                  Montar Manualmente
                </Button>
                <Button variant="secondary" size="sm" icon="sparkle" onClick={() => openSetupModal('ai_autopilot')}>
                  Recomendar com IA
                </Button>
              </div>
            }
          />
        </Card>
      ) : effectiveView === 'columns' ? (
        <div class="action-columns-grid">
          {ACTION_STATUS_OPTIONS.map((col) => {
            const colItems = filteredActions.filter((a) => a.status === col.value);
            return (
              <section key={col.value} class="action-column" aria-label={`Coluna ${col.label}`}>
                <header class="action-column-head">
                  <h3>{col.label}</h3>
                  <Badge tone={col.tone}>{colItems.length}</Badge>
                </header>
                <div class="action-column-body">
                  {colItems.length === 0 ? (
                    <p class="muted action-col-empty">Nenhuma tarefa aqui.</p>
                  ) : (
                    colItems.map((item) => renderActionCard(item, true))
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : effectiveView === 'month' ? (
        filteredActions.length === 0 ? (
          <Card>
            <EmptyState
              icon="search"
              title="Nenhuma tarefa com esses filtros"
              text="Limpe os filtros para visualizar o cronograma mensal completo."
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setStatusFilter('all');
                    setPriorityFilter('all');
                  }}
                >
                  Limpar filtros
                </Button>
              }
            />
          </Card>
        ) : (
          <div class="stack">
            {monthlyGroups.map((group) => {
              const overBudget =
                group.monthKey !== 'unscheduled' &&
                planConfig?.monthlyBudgetLimit !== null &&
                planConfig?.monthlyBudgetLimit !== undefined &&
                planConfig.monthlyBudgetLimit > 0 &&
                group.totalCents > planConfig.monthlyBudgetLimit;
              return (
                <Card
                  key={group.monthKey}
                  title={group.label}
                  subtitle={`${group.items.length} tarefa(s) · Total previsto: ${formatBRL(group.totalCents)}`}
                  icon="calendar"
                  actions={
                    <div class="row-wrap">
                      {overBudget && (
                        <Badge tone="danger">
                          Acima do teto ({formatBRL(planConfig!.monthlyBudgetLimit!)})
                        </Badge>
                      )}
                      <Badge tone="muted">{formatBRL(group.totalCents)}</Badge>
                    </div>
                  }
                >
                  <div class="action-list">
                    {group.items.map((item) => renderActionCard(item, false))}
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : filteredActions.length === 0 ? (
        <Card>
          <EmptyState
            icon="search"
            title="Nenhuma tarefa com esses filtros"
            text="Limpe os filtros de status ou prioridade para visualizar todas as tarefas do veículo."
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setStatusFilter('all');
                  setPriorityFilter('all');
                }}
              >
                Limpar filtros
              </Button>
            }
          />
        </Card>
      ) : (
        <div class="action-list">{filteredActions.map((item) => renderActionCard(item, false))}</div>
      )}
      </div>

      {/* Setup / Plan Generator Modal ("Criar Plano de Ação": Manual + AI Autopilot) */}
      <Modal
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        title="Criar Plano de Ação"
        subtitle="Todas as restrições são opcionais. Revise datas e custos antes de salvar."
        size="lg"
        footer={
          <div class="wizard-footer-row">
            <div class="wizard-footer-left">
              <span class="muted" style={{ fontSize: '12.5px' }}>
                {activeDraftCount} tarefa(s) selecionada(s) para entrar no plano
              </span>
            </div>
            <div class="wizard-footer-right">
              <Button variant="secondary" onClick={() => setSetupOpen(false)} disabled={savingPlan || aiBusy}>
                Cancelar
              </Button>
              {setupMode === 'manual' && (
                <Button
                  variant="primary"
                  icon="checkCircle"
                  loading={savingPlan}
                  disabled={aiBusy}
                  onClick={() => void handleSaveSetupPlan()}
                >
                  {savingPlan ? 'Gerando plano de ação...' : 'Salvar Plano de Ação'}
                </Button>
              )}
            </div>
          </div>
        }
      >
        <div class="stack">
          {setupError && <Alert tone="danger">{setupError}</Alert>}

          {(aiBusy || savingPlan) && (
            <div class="gen-loading-bar" role="status" aria-live="polite">
              <span class="spinner" aria-hidden="true" />
              <span>Gerando plano de ação...</span>
            </div>
          )}

          {/* Mode Selector: Manual vs AI Autopilot */}
          <div class="plan-mode-switch" role="tablist" aria-label="Modo de criação do Plano de Ação">
            <button
              type="button"
              role="tab"
              aria-selected={setupMode === 'manual'}
              class={`plan-mode-tab ${setupMode === 'manual' ? 'is-active' : ''}`}
              onClick={() => setSetupMode('manual')}
            >
              <Icon name="roadmap" size={16} />
              <div>
                <strong>Montar Manualmente</strong>
                <span>Selecione pendências, adicione tarefas e ajuste os meses.</span>
              </div>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={setupMode === 'ai_autopilot'}
              class={`plan-mode-tab ${setupMode === 'ai_autopilot' ? 'is-active' : ''}`}
              onClick={() => setSetupMode('ai_autopilot')}
            >
              <Icon name="sparkle" size={16} />
              <div>
                <strong>Recomendar com IA</strong>
                <span>Gere um cronograma priorizado automaticamente ou usando sua IA preferida.</span>
              </div>
            </button>
          </div>

          {/* Optional Constraints (shared by both modes) */}
          <div class="plan-constraints-box">
            <div class="plan-constraints-head">
              <strong>Restrições opcionais do cronograma</strong>
              <span class="muted">Deixe em branco se quiser liberdade total</span>
            </div>
            <div class="form-grid plan-constraints-grid">
              <Field label="Orçamento mensal (R$)" htmlFor="plan-monthly-budget">
                <MoneyInput
                  id="plan-monthly-budget"
                  value={cfgMonthlyBudget}
                  onChange={setCfgMonthlyBudget}
                  placeholder="Ex.: 600,00"
                />
              </Field>
              <Field label="Tarefas por mês" htmlFor="plan-tasks-month">
                <NumberInput
                  id="plan-tasks-month"
                  value={cfgTasksPerMonth}
                  onChange={setCfgTasksPerMonth}
                  min={1}
                  max={20}
                  step={1}
                  placeholder="Ex.: 2"
                />
              </Field>
              <Field label="Prazo desejado" htmlFor="plan-target-end">
                <DateInput
                  id="plan-target-end"
                  value={cfgTargetEndDate}
                  onChange={setCfgTargetEndDate}
                />
              </Field>
            </div>
          </div>

          {setupMode === 'manual' ? (
            <div class="stack">
              <div class="plan-sub-bar">
                <div>
                  <h3 class="analysis-sub-title">Tarefas selecionadas ({manualDrafts.length})</h3>
                  <p class="muted" style={{ margin: '2px 0 0', fontSize: '12.5px' }}>
                    Ordenadas automaticamente com Segurança no topo. Você pode ajustar cada mês e prazo.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  icon="calendar"
                  disabled={manualDrafts.length === 0}
                  onClick={handleAutoDistributeManual}
                >
                  Distribuir meses automaticamente
                </Button>
              </div>

              {/* Quick custom task adder */}
              <div class="plan-custom-adder">
                <TextInput
                  value={customTitle}
                  onInput={setCustomTitle}
                  placeholder="Nova tarefa (ex.: Troca de óleo)…"
                />
                <Select<ActionPriority>
                  value={customPriority}
                  onChange={(v) => setCustomPriority(v || 'preventive')}
                  options={ACTION_PRIORITY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                  aria-label="Prioridade da tarefa personalizada"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  icon="plus"
                  disabled={!customTitle.trim()}
                  onClick={handleAddCustomManualDraft}
                >
                  Incluir
                </Button>
              </div>

              {manualDrafts.length === 0 ? (
                <Alert tone="info">
                  Nenhuma pendência pendente encontrada na vistoria ou na Central de Análise. Adicione tarefas personalizadas acima ou salve apenas as metas mensais.
                </Alert>
              ) : (
                renderDraftReviewList(manualDrafts, setManualDrafts)
              )}
            </div>
          ) : (
            <div class="stack">
              {/* Automated Schedule */}
              <div class="analysis-direct-row">
                <div>
                  <h3 class="analysis-sub-title">Cronograma Automático com IA</h3>
                  <p class="muted" style={{ margin: '2px 0 0', fontSize: '12.5px' }}>
                    A IA organiza pendências da vistoria e recomendações em um cronograma mensal respeitando suas metas (ou decidindo tudo se deixadas em branco).
                  </p>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  icon="sparkle"
                  loading={aiBusy}
                  disabled={savingPlan}
                  onClick={() => void handleGenerateAiPlanViaApi()}
                >
                  {aiBusy ? 'Gerando plano de ação...' : 'Gerar cronograma com IA'}
                </Button>
              </div>

              {aiWarning && (
                <Alert tone="warning" title="Geração automática indisponível no momento — use o Modo Manual abaixo">
                  {aiWarning}
                </Alert>
              )}

              <hr class="analysis-divider" />

              {/* Manual Mode */}
              <div class="stack">
                <div class="analysis-manual-head">
                  <div>
                    <h3 class="analysis-sub-title">Modo Manual (usar sua própria IA)</h3>
                    <p class="muted" style={{ margin: '2px 0 0', fontSize: '12.5px' }}>
                      Copie a pergunta pronta, envie na sua IA preferida e cole a resposta com os meses sugeridos para revisar antes de salvar.
                    </p>
                  </div>
                  <div class="row-wrap">
                    <Button variant="secondary" size="sm" icon="copy" onClick={() => void handleCopyAiPlanPrompt()}>
                      Copiar prompt do cronograma
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={aiPromptVisible ? 'up' : 'eye'}
                      onClick={() => setAiPromptVisible((v) => !v)}
                    >
                      {aiPromptVisible ? 'Ocultar prompt' : 'Visualizar prompt'}
                    </Button>
                  </div>
                </div>

                {aiPromptVisible && (
                  <pre class="analysis-prompt-pre" aria-label="Prompt do cronograma de Plano de Ação">
                    {aiPlanPrompt}
                  </pre>
                )}

                <Field
                  label="Colar resposta da IA"
                  htmlFor="ai-plan-json-paste"
                >
                  <TextArea
                    id="ai-plan-json-paste"
                    rows={4}
                    value={aiPasteText}
                    onInput={(v) => {
                      setAiPasteText(v);
                      if (aiValidationErrors.length > 0) setAiValidationErrors([]);
                    }}
                    placeholder='Cole aqui a resposta completa da sua IA preferida'
                  />
                </Field>

                {aiValidationErrors.length > 0 && (
                  <Alert tone="danger" title="Não foi possível interpretar o cronograma colado">
                    <ul class="validation-error-list">
                      {aiValidationErrors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </Alert>
                )}

                <div class="row-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon="upload"
                    disabled={!aiPasteText.trim()}
                    onClick={handleImportAiPlanJson}
                  >
                    Carregar cronograma para revisão
                  </Button>
                </div>
              </div>

              {/* Review & Edit AI Schedule before saving */}
              {aiDrafts.length > 0 && (
                <div class="stack">
                  <hr class="analysis-divider" />
                  <h3 class="analysis-sub-title">Revisar e editar antes de salvar ({aiDrafts.length})</h3>
                  {aiSummary && (
                    <div class="analysis-summary-box">
                      <strong>Estratégia sugerida:</strong> {aiSummary}
                    </div>
                  )}
                  {renderDraftReviewList(aiDrafts, setAiDrafts)}
                  <div class="row-end">
                    <Button
                      variant="primary"
                      icon="checkCircle"
                      loading={savingPlan}
                      disabled={aiBusy || aiDrafts.filter((t) => t.selected).length === 0}
                      onClick={() => void handleSaveSetupPlan()}
                    >
                      {savingPlan ? 'Salvando cronograma...' : 'Salvar cronograma gerado'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Create / Edit Single Task Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingItem ? 'Editar tarefa do Plano de Ação' : 'Nova tarefa no Plano de Ação'}
        subtitle="Preencha os dados práticos de oficina, peça, orçamento e cronograma."
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditorOpen(false)} disabled={savingEditor}>
              Cancelar
            </Button>
            <Button variant="primary" icon="save" loading={savingEditor} onClick={() => void handleSaveEditor()}>
              {editingItem ? 'Salvar alterações' : 'Adicionar tarefa'}
            </Button>
          </>
        }
      >
        <div class="stack">
          {editorError && <Alert tone="danger">{editorError}</Alert>}

          <div class="form-grid">
            <Field label="Título *" htmlFor="act-title" class="span-2">
              <TextInput
                id="act-title"
                required
                value={draftTitle}
                onInput={setDraftTitle}
                placeholder="Ex.: Troca de pastilhas e discos dianteiros"
              />
            </Field>

            <Field label="Categoria" htmlFor="act-category">
              <TextInput
                id="act-category"
                value={draftCategory}
                onInput={setDraftCategory}
                placeholder="Ex.: Freios, Motor, Suspensão, Elétrica"
              />
            </Field>

            <Field label="Prioridade" htmlFor="act-priority">
              <Select<ActionPriority>
                id="act-priority"
                value={draftPriority}
                onChange={(v) => setDraftPriority(v || 'preventive')}
                options={ACTION_PRIORITY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>

            <Field label="Status" htmlFor="act-status">
              <Select<ActionStatus>
                id="act-status"
                value={draftStatus}
                onChange={(v) => setDraftStatus(v || 'pending')}
                options={ACTION_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>

            <Field label="Mês previsto" htmlFor="act-month">
              <input
                id="act-month"
                type="month"
                class="input"
                value={draftScheduledMonth}
                onInput={(e) => setDraftScheduledMonth((e.currentTarget as HTMLInputElement).value)}
              />
            </Field>

            <Field label="Prazo" htmlFor="act-target-date">
              <DateInput
                id="act-target-date"
                value={draftTargetDate}
                onChange={(val) => {
                  setDraftTargetDate(val);
                  if (!draftScheduledMonth && val) setDraftScheduledMonth(val.slice(0, 7));
                }}
              />
            </Field>

            {products.length > 0 && (
              <Field label="Vincular produto salvo (opcional)" htmlFor="act-product" class="span-2">
                <Select
                  id="act-product"
                  value={draftLinkedProductId}
                  onChange={applyLinkedProduct}
                  placeholder="Selecionar de Comparar produtos…"
                  options={products.map((p) => ({
                    value: p.id,
                    label: `${p.name}${p.brand ? ` (${p.brand})` : ''}${p.price ? ` — ${formatBRL(p.price)}` : ''}`,
                  }))}
                />
              </Field>
            )}

            <Field label="Peça" htmlFor="act-part">
              <TextInput
                id="act-part"
                value={draftPartName}
                onInput={setDraftPartName}
                placeholder="Ex.: Jogo de pastilhas Cobreq / Disco Fremax"
              />
            </Field>

            <Field label="Marca da peça (opcional)" htmlFor="act-part-brand">
              <TextInput
                id="act-part-brand"
                value={draftPartBrand}
                onInput={setDraftPartBrand}
                placeholder="Ex.: Bosch, Cobreq, Cofap"
              />
            </Field>

            <Field label="Código da peça (opcional)" htmlFor="act-part-code">
              <TextInput
                id="act-part-code"
                value={draftPartCode}
                onInput={setDraftPartCode}
                placeholder="Ex.: N-1402 ou código original"
              />
            </Field>

            <Field label="Valor da peça" htmlFor="act-parts-cost">
              <MoneyInput id="act-parts-cost" value={draftPartsCost} onChange={setDraftPartsCost} />
            </Field>

            <Field label="Mão de obra" htmlFor="act-labor-cost">
              <MoneyInput id="act-labor-cost" value={draftLaborCost} onChange={setDraftLaborCost} />
            </Field>

            <Field label="Oficina" htmlFor="act-workshop">
              <TextInput
                id="act-workshop"
                value={draftWorkshop}
                onInput={setDraftWorkshop}
                placeholder="Ex.: Auto Center do João"
              />
            </Field>

            <Field label="Link de compra" htmlFor="act-url">
              <TextInput
                id="act-url"
                value={draftPartUrl}
                onInput={setDraftPartUrl}
                placeholder="https://..."
              />
            </Field>

            <Field label="Anotações" htmlFor="act-notes" class="span-2">
              <TextArea
                id="act-notes"
                rows={3}
                value={draftNotes}
                onInput={setDraftNotes}
                placeholder="Detalhes do orçamento, medidas da peça ou observações para a oficina."
              />
            </Field>
          </div>
        </div>
      </Modal>

      {/* Completion Confirmation Modal (Closes the Loop) */}
      <Modal
        open={Boolean(completeTarget)}
        onClose={() => setCompleteTarget(null)}
        title="Concluir tarefa e registrar manutenção"
        subtitle={completeTarget ? completeTarget.title : ''}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCompleteTarget(null)} disabled={completing}>
              Cancelar
            </Button>
            <Button
              variant="primary"
              icon="checkCircle"
              loading={completing}
              onClick={() => void handleConfirmComplete()}
            >
              Confirmar conclusão
            </Button>
          </>
        }
      >
        <div class="stack">
          {completeError && <Alert tone="danger">{completeError}</Alert>}

          <Field
            label="Quilometragem atual"
            htmlFor="complete-km"
            hint="Se for maior que a quilometragem salva no veículo, o perfil será atualizado automaticamente."
          >
            <NumberInput
              id="complete-km"
              value={completeKm}
              onChange={setCompleteKm}
              min={0}
              step={1}
              placeholder="Ex.: 112500"
            />
          </Field>

          <Field
            label="Valor final pago"
            htmlFor="complete-paid"
            hint="Se maior que zero, será lançado automaticamente como despesa paga no Financeiro."
          >
            <MoneyInput id="complete-paid" value={completePaid} onChange={setCompletePaid} />
          </Field>

          <Field
            label="Categoria no Financeiro"
            htmlFor="complete-category"
            hint="Usada para classificar o gasto lançado automaticamente em Financeiro."
          >
            <Select<ExpenseCategory>
              id="complete-category"
              value={completeCategory}
              onChange={(cat) => setCompleteCategory(cat || 'manutencao')}
              options={EXPENSE_CATEGORY.map((c) => ({ value: c.value, label: c.label }))}
            />
          </Field>

          <Field label="Oficina (opcional)" htmlFor="complete-workshop">
            <TextInput
              id="complete-workshop"
              value={completeWorkshop}
              onInput={setCompleteWorkshop}
              placeholder="Ex.: Oficina Mecânica Central"
            />
          </Field>

          <Field label="Anotações do serviço (opcional)" htmlFor="complete-notes">
            <TextArea
              id="complete-notes"
              rows={2}
              value={completeNotes}
              onInput={setCompleteNotes}
              placeholder="Garantia, marca da peça aplicada ou observações."
            />
          </Field>

          <Field
            label="Foto da peça instalada / reparo concluído (Depois)"
            hint={
              completeTarget && findBeforeMediaForInspection(vehicleMedia, completeTarget.linkedInspectionItemIds)
                ? 'Será pareada automaticamente como Antes / Depois na Galeria com a foto original da vistoria.'
                : 'Opcional — salva localmente na Galeria com etiqueta Peça nova.'
            }
          >
            <input
              ref={afterPhotoInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(e) => setCompleteAfterPhoto((e.currentTarget as HTMLInputElement).files?.[0] ?? null)}
            />
            <div class="row-wrap">
              <Button
                variant="secondary"
                size="sm"
                icon="camera"
                onClick={() => afterPhotoInputRef.current?.click()}
              >
                {completeAfterPhoto ? `Trocar foto (${completeAfterPhoto.name})` : 'Anexar foto do Depois'}
              </Button>
              {completeAfterPhoto && (
                <Button variant="ghost" size="sm" icon="x" onClick={() => setCompleteAfterPhoto(null)}>
                  Remover
                </Button>
              )}
            </div>
          </Field>

          <div class="pin-part-box">
            <Checkbox
              checked={completePinEnabled}
              onChange={setCompletePinEnabled}
              label="Fixar código na ficha do carro (Meu veículo)"
            />
            {completePinEnabled && (
              <div class="form-grid mt-sm">
                <Field label="Marca">
                  <TextInput
                    value={completePinBrand}
                    onInput={setCompletePinBrand}
                    placeholder="Ex.: Bosch, Cofap"
                  />
                </Field>
                <Field label="Código original">
                  <TextInput
                    value={completePinOem}
                    onInput={setCompletePinOem}
                    placeholder="Opcional"
                  />
                </Field>
                <Field label="Código paralelo" class="span-2">
                  <TextInput
                    value={completePinAlt}
                    onInput={setCompletePinAlt}
                    placeholder="Ex.: Wega WO-130"
                  />
                </Field>
              </div>
            )}
          </div>

          <Alert tone="info" title="Sincronização automática ao concluir">
            Ao confirmar, o serviço será salvo em <strong>Manutenção</strong>
            {(completePaid ?? 0) > 0 ? <> e a despesa será lançada como paga em <strong>Financeiro</strong></> : ''}.
            {completeTarget && completeTarget.linkedInspectionItemIds.length > 0 && (
              <>
                {' '}Além disso, {completeTarget.linkedInspectionItemIds.length} item(ns) vinculado(s) (
                {completeTarget.linkedInspectionItemIds
                  .map((id) => inspNameMap.get(id) || 'Item')
                  .join(', ')}
                ) voltará(ão) ao estado íntegro nas <strong>Inspeções</strong> e sairá(ão) das pendências do <strong>Relatório</strong>.
              </>
            )}
          </Alert>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Excluir tarefa "${deleteTarget?.title || ''}"?`}
        message="Esta tarefa será removida do Plano de Ação. Os itens da vistoria e registros de manutenção já concluídos não serão apagados."
        confirmLabel="Excluir tarefa"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />

      <GenerationFeedbackModal
        feedback={genFeedback}
        onClose={() => setGenFeedback(null)}
        onPrimarySuccess={() => {
          setGenFeedback(null);
          if (!setupOpen) {
            const el = document.getElementById('action-plan-list');
            el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }}
        onRetry={() => {
          setGenFeedback(null);
          if (lastErrorOrigin === 'ai_api') {
            void handleGenerateAiPlanViaApi();
          } else if (lastErrorOrigin === 'save_plan') {
            void handleSaveSetupPlan();
          } else {
            const ta = document.getElementById('ai-plan-json-paste');
            ta?.focus();
          }
        }}
        onSwitchToManual={() => {
          setGenFeedback(null);
          setSetupOpen(true);
          if (lastErrorOrigin === 'ai_api') {
            setTimeout(() => {
              const ta = document.getElementById('ai-plan-json-paste');
              ta?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              ta?.focus();
            }, 60);
          } else {
            setSetupMode('manual');
          }
        }}
      />
    </>
  );
}
