/**
 * Plano de Ação — Execução de reparos, compras e fechamento de ciclo com
 * registro imutável de manutenção e aprovação automática dos itens de vistoria vinculados.
 */
import { useMemo, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import { WorkflowHeader } from '../components/WorkflowHeader';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Modal,
  MoneyInput,
  NumberInput,
  PageHeader,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';
import {
  completeActionItem,
  deleteActionItem,
  newActionItem,
  saveActionItem,
} from '../db/repo';
import {
  ACTION_PRIORITY_OPTIONS,
  ACTION_SOURCE_LABELS,
  ACTION_STATUS_OPTIONS,
  actionTotalCents,
  computeActionPlanTotals,
  getActionPriorityMeta,
  getActionStatusMeta,
  sortActionItems,
} from '../lib/workflow';
import { formatBRL, formatDate, formatKm } from '../lib/utils';
import { useApp, useCollection, useMediaQuery } from '../state/hooks';
import type {
  ActionItem,
  ActionPriority,
  ActionStatus,
  Cents,
  InspectionItem,
} from '../types';

function normalizeExternalUrl(raw?: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

export function ActionPlanPage() {
  const { vehicle } = useApp();
  const isMobile = useMediaQuery('(max-width: 820px)');

  const rawActions = useCollection<ActionItem>('actionItems', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);

  const actions = useMemo(() => sortActionItems(rawActions), [rawActions]);
  const totals = useMemo(() => computeActionPlanTotals(actions), [actions]);
  const inspNameMap = useMemo(
    () => new Map(inspectionItems.map((i) => [i.id, i.name])),
    [inspectionItems],
  );

  // View & filters
  const [desktopView, setDesktopView] = useState<'list' | 'columns'>('list');
  const [statusFilter, setStatusFilter] = useState<ActionStatus | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState<ActionPriority | 'all'>('all');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);

  // Create / Edit modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ActionItem | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState('');
  const [draftPriority, setDraftPriority] = useState<ActionPriority>('preventive');
  const [draftStatus, setDraftStatus] = useState<ActionStatus>('pending');
  const [draftPartName, setDraftPartName] = useState('');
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
  const [completeWorkshop, setCompleteWorkshop] = useState('');
  const [completeNotes, setCompleteNotes] = useState('');
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<ActionItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const effectiveView = isMobile ? 'list' : desktopView;

  const filteredActions = useMemo(() => {
    return actions.filter((item) => {
      if (effectiveView === 'list' && statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) {
        return false;
      }
      return true;
    });
  }, [actions, effectiveView, statusFilter, priorityFilter]);

  function openCreateModal() {
    setEditingItem(null);
    setDraftTitle('');
    setDraftCategory('Manutenção');
    setDraftPriority('preventive');
    setDraftStatus('pending');
    setDraftPartName('');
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
    setDraftPartName(item.partName || '');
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
    setCompleteWorkshop(item.workshopName || '');
    setCompleteNotes(item.notes || '');
    setCompleteError(null);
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
    } catch (err) {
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
      const saved = await saveActionItem({
        ...base,
        title: draftTitle.trim(),
        category: draftCategory.trim() || 'Geral',
        priority: draftPriority,
        status: wantsDoneNow ? (editingItem?.status ?? 'pending') : draftStatus,
        partName: draftPartName.trim() || undefined,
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
        setFeedback({
          tone: 'success',
          text: editingItem ? `Tarefa "${saved.title}" atualizada.` : `Tarefa "${saved.title}" adicionada ao Plano de Ação.`,
        });
      }
    } catch (err) {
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
      const res = await completeActionItem(completeTarget.id, {
        completedMileageKm: completeKm,
        finalPaidCents: completePaid ?? 0,
        workshopName: completeWorkshop,
        notes: completeNotes,
      });
      setCompleteTarget(null);
      const parts: string[] = [
        `"${res.action.title}" concluída e salva no Histórico de Manutenção (${formatBRL(res.logEntry.totalPaid)}).`,
      ];
      if (res.resolvedInspectionIds.length > 0) {
        parts.push(`${res.resolvedInspectionIds.length} item(ns) da vistoria aprovado(s) automaticamente.`);
      }
      if (res.vehicleMileageUpdated && res.logEntry.mileageKm !== null) {
        parts.push(`Quilometragem atualizada para ${formatKm(res.logEntry.mileageKm)}.`);
      }
      setFeedback({ tone: 'success', text: parts.join(' ') });
    } catch (err) {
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
    } finally {
      setDeleting(false);
    }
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
              Concluído em {formatDate(item.completedAt.slice(0, 10))}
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

  return (
    <>
      <WorkflowHeader
        activeStep="action"
        actions={
          <Button variant="primary" size="sm" icon="plus" onClick={openCreateModal}>
            Nova tarefa
          </Button>
        }
      />

      <PageHeader
        icon="roadmap"
        title="Plano de Ação"
        subtitle="Organize orçamentos, peças e oficinas. Ao concluir uma tarefa, a manutenção é registrada e a vistoria é atualizada automaticamente."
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

      {/* Top financial bar */}
      <section class="action-fin-strip mb" aria-label="Resumo financeiro do Plano de Ação">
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
      </section>

      {/* Toolbar: view toggle (desktop) + filter chips */}
      <div class="action-toolbar mb">
        <div class="action-filters">
          {effectiveView === 'list' && (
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
          </div>
        )}
      </div>

      {/* Main Content */}
      {actions.length === 0 ? (
        <Card>
          <EmptyState
            icon="roadmap"
            title="Seu Plano de Ação está vazio"
            text="Envie pendências diretamente do Relatório, importe recomendações pela Central de Análise ou crie uma tarefa manual."
            action={
              <Button variant="primary" size="sm" icon="plus" onClick={openCreateModal}>
                Criar primeira tarefa
              </Button>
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

      {/* Create / Edit Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingItem ? 'Editar tarefa do Plano de Ação' : 'Nova tarefa no Plano de Ação'}
        subtitle="Preencha os dados práticos de oficina, peça e orçamento."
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

            <Field label="Peça" htmlFor="act-part">
              <TextInput
                id="act-part"
                value={draftPartName}
                onInput={setDraftPartName}
                placeholder="Ex.: Jogo de pastilhas Cobreq / Disco Fremax"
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
            hint="Pré-preenchido com Valor da peça + Mão de obra."
          >
            <MoneyInput id="complete-paid" value={completePaid} onChange={setCompletePaid} />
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

          {completeTarget && completeTarget.linkedInspectionItemIds.length > 0 && (
            <Alert tone="info" title="Atualização automática da vistoria">
              Ao confirmar, {completeTarget.linkedInspectionItemIds.length} item(ns) vinculado(s) (
              {completeTarget.linkedInspectionItemIds
                .map((id) => inspNameMap.get(id) || 'Item')
                .join(', ')}
              ) será(ão) marcado(s) como aprovado(s) e removido(s) das pendências do Relatório.
            </Alert>
          )}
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
    </>
  );
}
