import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  PRIORITY,
  PROJECT_STATUS,
  PROJECT_TYPE,
  RESTORATION_TYPES,
  UPGRADE_TYPES,
  labelOf,
} from '../data/options';
import {
  deleteProjectItem,
  newProjectItem,
  saveProjectItem,
} from '../db/repo';
import {
  filterAndSortProjects,
  findDuplicateInspectionProject,
  getIncompleteDependencies,
  validateProjectItem,
  wouldCreateCycle,
  type ProjectSort,
  type ProjectTab,
  type ProjectValidationErrors,
} from '../lib/project-maintenance';
import { formatBRL, formatDate, formatDateTime, sumCents, todayISO } from '../lib/utils';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  Priority,
  ProjectItem,
  ProjectStatus,
  ProjectType,
} from '../types';
import { Icon } from '../components/Icon';
import { MediaAttachments } from '../components/MediaAttachments';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DateInput,
  EmptyState,
  Field,
  IconButton,
  MoneyInput,
  OptionBadge,
  PageHeader,
  SearchInput,
  Select,
  Stat,
  Tabs,
  TextArea,
  TextInput,
} from '../components/ui';

function suggestProjectTypeFromInspection(item: InspectionItem): ProjectType {
  if (item.status === 'manutencao' || item.status === 'limpeza') return 'manutencao';
  if (item.status === 'substituir' || item.status === 'ausente') return 'substituicao';
  if (item.status === 'personalizar') return 'personalizacao';
  if (item.status === 'instalar') return 'acessorio';
  return 'reparo';
}

export function ProjectPage({ routeParts, query }: { routeParts: string[]; query: URLSearchParams }) {
  const sub = routeParts[1] || '';
  const { vehicle } = useApp();

  const items = useCollection<ProjectItem>('projectItems', vehicle.id);
  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);

  if (sub === 'novo') {
    const fromInspectionId = query.get('fromInspection') || '';
    const parentId = query.get('parentId') || '';
    const fromInspection = fromInspectionId
      ? inspectionItems.find((i) => i.id === fromInspectionId)
      : undefined;
    const duplicate = fromInspection
      ? findDuplicateInspectionProject(items, fromInspection.id)
      : undefined;

    const initial = newProjectItem(vehicle.id, {
      title: fromInspection ? fromInspection.name : '',
      description: fromInspection ? fromInspection.description || fromInspection.hint : '',
      type: fromInspection ? suggestProjectTypeFromInspection(fromInspection) : 'reparo',
      priority: fromInspection?.priority || 'media',
      categoryId: fromInspection?.categoryId || '',
      estimatedCost: fromInspection?.estimatedCost ?? null,
      inspectionItemIds: fromInspection ? [fromInspection.id] : [],
      parentId,
      notes: fromInspection?.notes || '',
    });

    return (
      <ProjectItemEditor
        isNew
        initial={initial}
        allItems={items}
        categories={categories}
        inspectionItems={inspectionItems}
        maintenance={maintenance}
        duplicateWarning={duplicate}
      />
    );
  }

  if (sub) {
    const existing = items.find((p) => p.id === sub);
    if (!existing) {
      return (
        <>
          <PageHeader title="Item do projeto" back="#/projeto" icon="roadmap" />
          <EmptyState
            icon="search"
            title="Tarefa não encontrada"
            text="Este item pode ter sido excluído ou pertence a outro veículo."
            action={
              <a class="btn btn-primary btn-sm" href="#/projeto">
                Voltar ao Meu projeto
              </a>
            }
          />
        </>
      );
    }
    return (
      <ProjectItemEditor
        isNew={false}
        initial={existing}
        allItems={items}
        categories={categories}
        inspectionItems={inspectionItems}
        maintenance={maintenance}
      />
    );
  }

  return <ProjectOverview items={items} categories={categories} />;
}

/* ------------------------------------------------------------------ */
/* Visão geral do Meu Projeto                                          */
/* ------------------------------------------------------------------ */

function ProjectOverview({
  items,
  categories,
}: {
  items: ProjectItem[];
  categories: InspectionCategory[];
}) {
  const [tab, setTab] = useState<ProjectTab>('todos');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProjectStatus | ''>('');
  const [typeFilter, setTypeFilter] = useState<ProjectType | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<Priority | ''>('');
  const [sort, setSort] = useState<ProjectSort>('prioridade');

  const [overrideTarget, setOverrideTarget] = useState<{ item: ProjectItem; blockers: ProjectItem[] } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const activeItems = useMemo(() => items.filter((p) => p.status !== 'desisti'), [items]);
  const openItems = useMemo(() => activeItems.filter((p) => p.status !== 'concluido'), [activeItems]);
  const repairCount = openItems.filter((p) => RESTORATION_TYPES.includes(p.type)).length;
  const upgradeCount = openItems.filter((p) => UPGRADE_TYPES.includes(p.type)).length;
  const inProgressCount = openItems.filter((p) => p.status === 'em-andamento').length;
  const completedCount = activeItems.filter((p) => p.status === 'concluido').length;
  const openEstimateCents = sumCents(openItems.map((p) => p.estimatedCost));

  const filtered = useMemo(
    () =>
      filterAndSortProjects(
        items,
        { tab, query: search, status: statusFilter, type: typeFilter, priority: priorityFilter },
        sort,
      ),
    [items, tab, search, statusFilter, typeFilter, priorityFilter, sort],
  );

  async function tryToggleComplete(item: ProjectItem) {
    setFeedback(null);
    if (item.status === 'concluido') {
      setBusyId(item.id);
      try {
        await saveProjectItem({ ...item, status: 'em-andamento', completedAt: '' });
        setFeedback({ tone: 'success', text: `Tarefa "${item.title}" reaberta.` });
      } finally {
        setBusyId(null);
      }
      return;
    }
    const blockers = getIncompleteDependencies(items, item);
    if (blockers.length > 0) {
      setOverrideTarget({ item, blockers });
      return;
    }
    setBusyId(item.id);
    try {
      await saveProjectItem({ ...item, status: 'concluido', completedAt: todayISO() });
      setFeedback({
        tone: 'success',
        text: `Tarefa "${item.title}" concluída. Nenhuma despesa foi lançada e itens de inspeção vinculados não foram alterados automaticamente.`,
      });
    } finally {
      setBusyId(null);
    }
  }

  async function confirmOverrideComplete() {
    if (!overrideTarget) return;
    setBusyId(overrideTarget.item.id);
    try {
      await saveProjectItem({ ...overrideTarget.item, status: 'concluido', completedAt: todayISO() });
      setFeedback({
        tone: 'warning',
        text: `Tarefa "${overrideTarget.item.title}" concluída mesmo com dependências em aberto.`,
      });
      setOverrideTarget(null);
    } finally {
      setBusyId(null);
    }
  }

  async function moveOrder(item: ProjectItem, dir: -1 | 1) {
    const ordered = [...filtered];
    const idx = ordered.findIndex((p) => p.id === item.id);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= ordered.length) return;
    const other = ordered[swapIdx];
    const aOrder = item.order;
    const bOrder = other.order === aOrder ? aOrder + dir : other.order;
    await Promise.all([
      saveProjectItem({ ...item, order: bOrder }),
      saveProjectItem({ ...other, order: aOrder }),
    ]);
  }

  const hasFilters = !!(search.trim() || statusFilter || typeFilter || priorityFilter);

  return (
    <>
      <PageHeader
        icon="roadmap"
        title="Meu projeto"
        subtitle="Organize reparos necessários, manutenções, melhorias, acessórios e dependências do veículo."
        actions={
          <a class="btn btn-primary btn-sm" href="#/projeto/novo">
            <Icon name="plus" size={16} />
            <span>Nova tarefa / melhoria</span>
          </a>
        }
      />

      <div class="kpi-grid">
        <Stat
          icon="wrench"
          tone="warning"
          label="Reparos e manutenção"
          value={String(repairCount)}
          hint="Pendências necessárias"
          onClick={() => setTab('reparos')}
        />
        <Stat
          icon="sparkle"
          tone="purple"
          label="Melhorias opcionais"
          value={String(upgradeCount)}
          hint="Upgrades e personalizações"
          onClick={() => setTab('melhorias')}
        />
        <Stat
          icon="clock"
          tone="accent"
          label="Em andamento"
          value={String(inProgressCount)}
          hint={`${completedCount} concluída(s)`}
          onClick={() => setTab('concluidos')}
        />
        <Stat
          icon="money"
          tone="neutral"
          label="Estimativa em aberto"
          value={formatBRL(openEstimateCents)}
          hint="Não cria despesas automáticas"
        />
      </div>

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <Tabs<ProjectTab>
        value={tab}
        onChange={setTab}
        class="mb"
        tabs={[
          { value: 'todos', label: 'Todos', count: items.length },
          { value: 'reparos', label: 'Reparos e manutenção', icon: 'wrench', count: repairCount },
          { value: 'melhorias', label: 'Melhorias opcionais', icon: 'sparkle', count: upgradeCount },
          { value: 'concluidos', label: 'Concluídos', icon: 'check', count: completedCount },
        ]}
      />

      <div class="toolbar insp-toolbar">
        <SearchInput value={search} onInput={setSearch} placeholder="Buscar tarefa, fornecedor ou nota…" />
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          placeholder="Todos os status"
          options={PROJECT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por status"
        />
        <Select
          value={typeFilter}
          onChange={setTypeFilter}
          placeholder="Todos os tipos"
          options={PROJECT_TYPE.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por tipo"
        />
        <Select
          value={priorityFilter}
          onChange={setPriorityFilter}
          placeholder="Prioridade"
          options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por prioridade"
        />
        <Select<ProjectSort>
          value={sort}
          onChange={setSort}
          options={[
            { value: 'prioridade', label: 'Ordenar: prioridade' },
            { value: 'ordem', label: 'Ordenar: manual' },
            { value: 'data', label: 'Ordenar: data prevista' },
            { value: 'atualizacao', label: 'Ordenar: atualização' },
          ]}
          aria-label="Ordenação"
        />
        {hasFilters && (
          <Button
            variant="ghost"
            size="sm"
            icon="x"
            onClick={() => {
              setSearch('');
              setStatusFilter('');
              setTypeFilter('');
              setPriorityFilter('');
            }}
          >
            Limpar
          </Button>
        )}
      </div>

      <Card padded={false}>
        {filtered.length === 0 ? (
          <EmptyState
            icon="roadmap"
            title={items.length === 0 ? 'Nenhuma tarefa no projeto ainda' : 'Nenhuma tarefa corresponde aos filtros'}
            text={
              items.length === 0
                ? 'Adicione reparos, manutenções ou melhorias que deseja fazer — ou converta um item diretamente a partir da tela Inspeções.'
                : 'Limpe ou ajuste os filtros para ver outras tarefas.'
            }
            action={
              items.length === 0 ? (
                <div class="row-wrap">
                  <a class="btn btn-primary btn-sm" href="#/projeto/novo">
                    Criar primeira tarefa
                  </a>
                  <a class="btn btn-secondary btn-sm" href="#/inspecao">
                    Ver Inspeções
                  </a>
                </div>
              ) : undefined
            }
          />
        ) : (
          <div class="insp-item-table">
            {filtered.map((item, idx) => {
              const isNecessary = RESTORATION_TYPES.includes(item.type);
              const blockers = getIncompleteDependencies(items, item);
              const isDone = item.status === 'concluido';
              return (
                <div class="insp-item-row" key={item.id}>
                  <a class="insp-item-main" href={`#/projeto/${item.id}`}>
                    <div class="insp-item-title">
                      <span>{item.title}</span>
                      <Badge tone={isNecessary ? 'warning' : 'purple'}>
                        {labelOf(PROJECT_TYPE, item.type)}
                      </Badge>
                      <OptionBadge options={PRIORITY} value={item.priority} />
                      <OptionBadge options={PROJECT_STATUS} value={item.status} />
                    </div>
                    <div class="insp-item-meta">
                      {item.categoryId && catMap.get(item.categoryId) && (
                        <span class="muted">{catMap.get(item.categoryId)}</span>
                      )}
                      {item.plannedDate && (
                        <span class="muted tabular">Previsão: {formatDate(item.plannedDate)}</span>
                      )}
                      {item.estimatedCost !== null && (
                        <span class="muted tabular">Est.: {formatBRL(item.estimatedCost)}</span>
                      )}
                      {blockers.length > 0 && !isDone && (
                        <Badge tone="danger" icon="lock">
                          Depende de {blockers.length} item(ns)
                        </Badge>
                      )}
                      {item.inspectionItemIds.length > 0 && (
                        <span class="muted">
                          <Icon name="checkCircle" size={13} /> {item.inspectionItemIds.length} inspeção
                        </span>
                      )}
                    </div>
                  </a>
                  <div class="row-wrap">
                    {sort === 'ordem' && (
                      <>
                        <IconButton
                          icon="up"
                          label="Mover para cima"
                          size="sm"
                          disabled={idx === 0}
                          onClick={() => moveOrder(item, -1)}
                        />
                        <IconButton
                          icon="down"
                          label="Mover para baixo"
                          size="sm"
                          disabled={idx === filtered.length - 1}
                          onClick={() => moveOrder(item, 1)}
                        />
                      </>
                    )}
                    <Button
                      variant={isDone ? 'ghost' : 'secondary'}
                      size="sm"
                      icon={isDone ? 'refresh' : 'check'}
                      loading={busyId === item.id}
                      onClick={() => tryToggleComplete(item)}
                    >
                      {isDone ? 'Reabrir' : 'Concluir'}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={!!overrideTarget}
        title="Dependências em aberto"
        message={
          overrideTarget
            ? `A tarefa "${overrideTarget.item.title}" possui dependências ainda não concluídas:\n\n• ${overrideTarget.blockers.map((b) => b.title).join('\n• ')}\n\nDeseja concluir mesmo assim?`
            : ''
        }
        confirmLabel="Concluir mesmo assim"
        variant="primary"
        loading={!!busyId}
        onCancel={() => setOverrideTarget(null)}
        onConfirm={confirmOverrideComplete}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Editor / detalhe de item do projeto                                 */
/* ------------------------------------------------------------------ */

function ProjectItemEditor({
  isNew,
  initial,
  allItems,
  categories,
  inspectionItems,
  maintenance,
  duplicateWarning,
}: {
  isNew: boolean;
  initial: ProjectItem;
  allItems: ProjectItem[];
  categories: InspectionCategory[];
  inspectionItems: InspectionItem[];
  maintenance: MaintenanceRecord[];
  duplicateWarning?: ProjectItem;
}) {
  const [draft, setDraft] = useState<ProjectItem>(initial);
  const [errors, setErrors] = useState<ProjectValidationErrors>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const [depToAdd, setDepToAdd] = useState('');
  const [inspToAdd, setInspToAdd] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [overrideSaveOpen, setOverrideSaveOpen] = useState(false);

  useEffect(() => {
    setDraft(initial);
    setErrors({});
  }, [initial.id, initial.updatedAt]);

  function patch<K extends keyof ProjectItem>(key: K, val: ProjectItem[K]) {
    setDraft((d) => ({ ...d, [key]: val }));
    setFeedback(null);
  }

  const eligibleDeps = useMemo(
    () =>
      allItems.filter(
        (p) =>
          p.id !== draft.id &&
          !draft.dependsOn.includes(p.id) &&
          !wouldCreateCycle(allItems, draft.id, p.id),
      ),
    [allItems, draft.id, draft.dependsOn],
  );

  const subtasks = useMemo(() => allItems.filter((p) => p.parentId === draft.id), [allItems, draft.id]);
  const linkedMaintenance = useMemo(
    () => maintenance.filter((m) => m.projectItemId === draft.id || (draft.maintenanceIds ?? []).includes(m.id)),
    [maintenance, draft.id, draft.maintenanceIds],
  );
  const incompleteBlockers = useMemo(() => getIncompleteDependencies(allItems, draft), [allItems, draft]);

  async function persist(allowOverride = false) {
    const errs = validateProjectItem(draft, allItems);
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      setFeedback({ tone: 'danger', text: 'Corrija os campos destacados antes de salvar.' });
      return;
    }
    if (draft.status === 'concluido' && incompleteBlockers.length > 0 && !allowOverride) {
      setOverrideSaveOpen(true);
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const saved = await saveProjectItem({
        ...draft,
        title: draft.title.trim(),
        description: draft.description.trim(),
        supplier: (draft.supplier || '').trim(),
        links: (draft.links || '').trim(),
        notes: draft.notes.trim(),
      });
      setOverrideSaveOpen(false);
      if (isNew) {
        navigate(`/projeto/${saved.id}`, true);
        return;
      }
      setDraft(saved);
      setFeedback({
        tone: 'success',
        text: 'Tarefa salva localmente. Nenhum lançamento financeiro ou alteração automática de inspeção foi realizado.',
      });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao salvar tarefa.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteProjectItem(draft.id);
      navigate('/projeto');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader
        icon="roadmap"
        title={isNew ? 'Nova tarefa ou melhoria' : draft.title || 'Tarefa do projeto'}
        subtitle="Defina tipo, prioridade, custos em centavos, dependências e vínculos com inspeção e manutenção."
        back="#/projeto"
        actions={
          !isNew ? (
            <div class="row-wrap">
              <OptionBadge options={PRIORITY} value={draft.priority} />
              <OptionBadge options={PROJECT_STATUS} value={draft.status} />
            </div>
          ) : undefined
        }
      />

      {duplicateWarning && (
        <Alert
          tone="warning"
          title="Possível tarefa duplicada"
          class="mb"
          action={
            <a class="btn btn-secondary btn-sm" href={`#/projeto/${duplicateWarning.id}`}>
              Abrir existente
            </a>
          }
        >
          Já existe uma tarefa ativa vinculada a este item de inspeção: <strong>{duplicateWarning.title}</strong>.
          Revise antes de criar outra para evitar duplicidade.
        </Alert>
      )}

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <div class="insp-detail-grid">
        <form
          class="stack"
          onSubmit={(e) => {
            e.preventDefault();
            persist(false);
          }}
        >
          <Card title="Detalhes da tarefa" icon="edit">
            <div class="form-grid">
              <Field label="Título" error={errors.title} full>
                <TextInput
                  value={draft.title}
                  onInput={(v) => patch('title', v)}
                  placeholder="Ex.: Trocar correia dentada e tensor"
                  autoFocus={isNew}
                />
              </Field>
              <Field label="Tipo">
                <Select
                  value={draft.type}
                  onChange={(v) => patch('type', v)}
                  options={PROJECT_TYPE.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Status">
                <Select
                  value={draft.status}
                  onChange={(v) => patch('status', v)}
                  options={PROJECT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Prioridade">
                <Select
                  value={draft.priority}
                  onChange={(v) => patch('priority', v)}
                  options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Área / categoria (opcional)">
                <Select
                  value={draft.categoryId}
                  onChange={(v) => patch('categoryId', v)}
                  placeholder="Sem categoria específica"
                  options={categories.map((c) => ({ value: c.id, label: c.name }))}
                />
              </Field>
              <Field label="Tarefa pai (opcional)" hint="Use para agrupar subtarefas em um projeto maior.">
                <Select
                  value={draft.parentId || ''}
                  onChange={(v) => patch('parentId', v)}
                  placeholder="Nenhuma (item principal)"
                  options={allItems
                    .filter((p) => p.id !== draft.id)
                    .map((p) => ({ value: p.id, label: p.title }))}
                />
              </Field>
              <Field label="Data prevista (opcional)">
                <DateInput value={draft.plannedDate} onChange={(v) => patch('plannedDate', v)} />
              </Field>
              <Field label="Data de conclusão">
                <DateInput value={draft.completedAt} onChange={(v) => patch('completedAt', v)} />
              </Field>
              <Field label="Custo estimado (opcional)" error={errors.estimatedCost} hint="Não cria despesa automática.">
                <MoneyInput value={draft.estimatedCost} onChange={(v) => patch('estimatedCost', v)} />
              </Field>
              <Field label="Custo real (opcional)" error={errors.actualCost} hint="Separado da estimativa.">
                <MoneyInput value={draft.actualCost} onChange={(v) => patch('actualCost', v)} />
              </Field>
              <Field label="Fornecedor ou oficina (opcional)">
                <TextInput value={draft.supplier || ''} onInput={(v) => patch('supplier', v)} placeholder="Nome da loja ou oficina" />
              </Field>
              <Field label="Links / referências de pesquisa (opcional)">
                <TextInput value={draft.links || ''} onInput={(v) => patch('links', v)} placeholder="URLs ou referências" />
              </Field>
              <Field label="Descrição" full>
                <TextArea
                  value={draft.description}
                  onInput={(v) => patch('description', v)}
                  rows={2}
                  placeholder="O que precisa ser feito ou instalado…"
                />
              </Field>
              <Field label="Observações gerais" full>
                <TextArea
                  value={draft.notes}
                  onInput={(v) => patch('notes', v)}
                  rows={3}
                  placeholder="Orçamentos, dúvidas, cuidados técnicos…"
                />
              </Field>
            </div>
            <div class="form-actions mt">
              {!isNew && (
                <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteOpen(true)}>
                  Excluir tarefa
                </Button>
              )}
              <Button type="submit" variant="primary" icon="save" loading={saving}>
                {isNew ? 'Criar tarefa' : 'Salvar alterações'}
              </Button>
            </div>
          </Card>

          {!isNew && (
            <Card title="Fotos e anexos" subtitle="Anexos locais vinculados a esta tarefa." icon="camera">
              <MediaAttachments vehicleId={draft.vehicleId} refKey={`project:${draft.id}`} allowVideo />
            </Card>
          )}
        </form>

        <div class="stack">
          {/* Dependências */}
          <Card
            title="Dependências"
            subtitle="Tarefas que devem ser concluídas antes desta. Ciclos são bloqueados."
            icon="lock"
          >
            {errors.dependsOn && <Alert tone="danger" class="mb-sm">{errors.dependsOn}</Alert>}
            {draft.dependsOn.length === 0 ? (
              <p class="muted mb-sm">Nenhuma dependência definida.</p>
            ) : (
              <div class="item-list mb-sm">
                {draft.dependsOn.map((depId) => {
                  const dep = allItems.find((p) => p.id === depId);
                  return (
                    <div class="item-row" key={depId}>
                      <div class="item-row-main">
                        <div class="item-row-title">{dep ? dep.title : 'Tarefa removida'}</div>
                        <div class="item-row-sub">{dep ? labelOf(PROJECT_STATUS, dep.status) : ''}</div>
                      </div>
                      <IconButton
                        icon="x"
                        size="sm"
                        label="Remover dependência"
                        onClick={() => patch('dependsOn', draft.dependsOn.filter((id) => id !== depId))}
                      />
                    </div>
                  );
                })}
              </div>
            )}
            <div class="row-wrap">
              <div style={{ flex: 1, minWidth: '180px' }}>
                <Select
                  value={depToAdd}
                  onChange={setDepToAdd}
                  placeholder="Adicionar dependência…"
                  options={eligibleDeps.map((p) => ({ value: p.id, label: p.title }))}
                  aria-label="Selecionar dependência"
                />
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon="plus"
                disabled={!depToAdd}
                onClick={() => {
                  if (!depToAdd) return;
                  patch('dependsOn', [...draft.dependsOn, depToAdd]);
                  setDepToAdd('');
                }}
              >
                Vincular
              </Button>
            </div>
          </Card>

          {/* Inspeções vinculadas */}
          <Card
            title="Itens de inspeção vinculados"
            subtitle="Concluir esta tarefa não altera o status da inspeção automaticamente."
            icon="checkCircle"
          >
            {draft.inspectionItemIds.length === 0 ? (
              <p class="muted mb-sm">Nenhum item de inspeção vinculado.</p>
            ) : (
              <div class="item-list mb-sm">
                {draft.inspectionItemIds.map((iid) => {
                  const insp = inspectionItems.find((i) => i.id === iid);
                  return (
                    <div class="item-row" key={iid}>
                      <a class="item-row-main item-row-link" href={`#/inspecao/item/${iid}`}>
                        <div class="item-row-title">{insp ? insp.name : 'Item removido'}</div>
                        <div class="item-row-sub">Abrir inspeção</div>
                      </a>
                      <IconButton
                        icon="x"
                        size="sm"
                        label="Desvincular item de inspeção"
                        onClick={() =>
                          patch('inspectionItemIds', draft.inspectionItemIds.filter((id) => id !== iid))
                        }
                      />
                    </div>
                  );
                })}
              </div>
            )}
            <div class="row-wrap">
              <div style={{ flex: 1, minWidth: '180px' }}>
                <Select
                  value={inspToAdd}
                  onChange={setInspToAdd}
                  placeholder="Vincular item de inspeção…"
                  options={inspectionItems
                    .filter((i) => !draft.inspectionItemIds.includes(i.id))
                    .map((i) => ({ value: i.id, label: i.name }))}
                  aria-label="Selecionar item de inspeção"
                />
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon="link"
                disabled={!inspToAdd}
                onClick={() => {
                  if (!inspToAdd) return;
                  patch('inspectionItemIds', [...draft.inspectionItemIds, inspToAdd]);
                  setInspToAdd('');
                }}
              >
                Vincular
              </Button>
            </div>
          </Card>

          {/* Subtarefas */}
          {!isNew && (
            <Card
              title="Subtarefas"
              icon="list"
              actions={
                <a class="btn btn-secondary btn-sm" href={`#/projeto/novo?parentId=${draft.id}`}>
                  <Icon name="plus" size={14} /> Subtarefa
                </a>
              }
            >
              {subtasks.length === 0 ? (
                <p class="muted">Nenhuma subtarefa cadastrada.</p>
              ) : (
                <div class="item-list">
                  {subtasks.map((st) => (
                    <a class="item-row item-row-link" href={`#/projeto/${st.id}`} key={st.id}>
                      <div class="item-row-main">
                        <div class="item-row-title">{st.title}</div>
                      </div>
                      <OptionBadge options={PROJECT_STATUS} value={st.status} />
                    </a>
                  ))}
                </div>
              )}
            </Card>
          )}

          {/* Manutenções relacionadas */}
          {!isNew && (
            <Card
              title="Manutenções relacionadas"
              icon="wrench"
              actions={
                <a class="btn btn-secondary btn-sm" href={`#/manutencao/novo?projectId=${draft.id}`}>
                  <Icon name="plus" size={14} /> Registrar
                </a>
              }
            >
              {linkedMaintenance.length === 0 ? (
                <p class="muted">Nenhuma manutenção vinculada ainda.</p>
              ) : (
                <div class="item-list">
                  {linkedMaintenance.map((m) => (
                    <a class="item-row item-row-link" href={`#/manutencao/${m.id}`} key={m.id}>
                      <div class="item-row-main">
                        <div class="item-row-title">{m.description || m.component || 'Serviço'}</div>
                        <div class="item-row-sub tabular">{formatDate(m.date)} · {formatBRL(m.totalCost)}</div>
                      </div>
                      <Badge tone={m.status === 'planejada' ? 'info' : 'success'}>
                        {m.status === 'planejada' ? 'Planejada' : 'Concluída'}
                      </Badge>
                    </a>
                  ))}
                </div>
              )}
            </Card>
          )}

          {!isNew && (
            <Card
              title="Financeiro da etapa"
              icon="money"
              actions={
                <a class="btn btn-secondary btn-sm" href={`#/financeiro?fromProject=${draft.id}`}>
                  <Icon name="plus" size={14} /> Registrar despesa
                </a>
              }
            >
              <p class="field-hint">
                Nenhum gasto é criado automaticamente ao salvar uma etapa. Use o botão acima para lançar a despesa vinculada no Financeiro.
              </p>
            </Card>
          )}

          {!isNew && (
            <Card title="Registro" icon="clock">
              <p class="field-hint">Criado em: {formatDateTime(draft.createdAt)}</p>
              <p class="field-hint">Atualizado em: {formatDateTime(draft.updatedAt)}</p>
            </Card>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={overrideSaveOpen}
        title="Dependências ainda em aberto"
        message={
          `Esta tarefa depende de:\n\n• ${incompleteBlockers.map((b) => b.title).join('\n• ')}\n\nDeseja marcá-la como concluída mesmo assim?`
        }
        confirmLabel="Concluir mesmo assim"
        variant="primary"
        loading={saving}
        onCancel={() => setOverrideSaveOpen(false)}
        onConfirm={() => persist(true)}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={`Excluir "${draft.title}"?`}
        message="Dependências e vínculos em compras, despesas, manutenções e mídias serão limpos atomicamente."
        confirmLabel="Excluir tarefa"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </>
  );
}
