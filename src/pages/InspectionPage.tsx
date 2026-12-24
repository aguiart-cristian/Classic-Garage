import { useEffect, useMemo, useState } from 'preact/hooks';
import { AREA_GROUPS, INSPECTION_STATUS, PRIORITY, PROJECT_STATUS, labelOf } from '../data/options';
import {
  appendInspectionMediaHistory,
  deleteCategory,
  deleteInspectionItem,
  newCategory,
  newInspectionItem,
  saveCategory,
  saveInspectionItem,
} from '../db/repo';
import { computeCategoryProgress, filterInspectionItems } from '../lib/inspection';
import { formatBRL, formatDateTime, todayISO } from '../lib/utils';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  AreaGroup,
  InspectionCategory,
  InspectionItem,
  InspectionStatus,
  MediaRecord,
  Priority,
  ProjectItem,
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
  Modal,
  MoneyInput,
  OptionBadge,
  PageHeader,
  ProgressBar,
  SearchInput,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';

export function InspectionPage({ routeParts, query }: { routeParts: string[]; query?: URLSearchParams }) {
  // Rotas:
  //   /inspecao                 -> visão geral de categorias + busca global
  //   /inspecao/cat/:categoryId -> itens de uma categoria
  //   /inspecao/item/:itemId    -> detalhe e edição de um item
  const sub = routeParts[1] || '';
  const targetId = routeParts[2] || '';

  const { vehicle } = useApp();
  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const items = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const allMedia = useCollection<MediaRecord>('media', vehicle.id);

  const sortedCategories = useMemo(
    () => [...categories].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'pt-BR')),
    [categories],
  );

  const mediaCountByItem = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of allMedia) {
      for (const r of m.refs) {
        if (r.startsWith('inspection:')) {
          const id = r.slice('inspection:'.length);
          map.set(id, (map.get(id) ?? 0) + 1);
        }
      }
    }
    return map;
  }, [allMedia]);

  if (sub === 'item' && targetId) {
    const item = items.find((i) => i.id === targetId);
    const cat = item ? categories.find((c) => c.id === item.categoryId) : undefined;
    if (!item) {
      return (
        <>
          <PageHeader title="Item de inspeção" back="#/inspecao" icon="checkCircle" />
          <EmptyState
            icon="search"
            title="Item não encontrado"
            text="Este item pode ter sido excluído ou não pertence ao veículo atual."
            action={
              <a class="btn btn-primary btn-sm" href="#/inspecao">
                Voltar às categorias
              </a>
            }
          />
        </>
      );
    }
    return (
      <InspectionItemDetail
        item={item}
        category={cat}
        relatedProjects={projectItems.filter((p) => p.inspectionItemIds.includes(item.id))}
      />
    );
  }

  if (sub === 'cat' && targetId) {
    const cat = categories.find((c) => c.id === targetId);
    if (!cat) {
      return (
        <>
          <PageHeader title="Categoria de inspeção" back="#/inspecao" icon="checkCircle" />
          <EmptyState
            icon="folder"
            title="Categoria não encontrada"
            text="Esta categoria pode ter sido removida."
            action={
              <a class="btn btn-primary btn-sm" href="#/inspecao">
                Voltar às categorias
              </a>
            }
          />
        </>
      );
    }
    const catItems = items.filter((i) => i.categoryId === cat.id);
    return (
      <InspectionCategoryView
        category={cat}
        items={catItems}
        mediaCountByItem={mediaCountByItem}
      />
    );
  }

  const initialGroupParam = (query?.get('group') || '') as AreaGroup | '';
  const validInitialGroup = AREA_GROUPS.some((g) => g.value === initialGroupParam) ? initialGroupParam : '';

  return (
    <InspectionOverview
      categories={sortedCategories}
      items={items}
      mediaCountByItem={mediaCountByItem}
      initialGroup={validInitialGroup}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Visão geral: progresso global + filtros + grade de categorias       */
/* ------------------------------------------------------------------ */

function InspectionOverview({
  categories,
  items,
  mediaCountByItem,
  initialGroup = '',
}: {
  categories: InspectionCategory[];
  items: InspectionItem[];
  mediaCountByItem: Map<string, number>;
  initialGroup?: AreaGroup | '';
}) {
  const { vehicle } = useApp();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<InspectionStatus | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<Priority | ''>('');
  const [groupFilter, setGroupFilter] = useState<AreaGroup | ''>(initialGroup);

  useEffect(() => {
    setGroupFilter(initialGroup);
  }, [initialGroup]);

  const visibleCategories = useMemo(
    () => (groupFilter ? categories.filter((c) => c.group === groupFilter) : categories),
    [categories, groupFilter],
  );

  const [newCatOpen, setNewCatOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catGroup, setCatGroup] = useState<AreaGroup>('exterior');
  const [savingCat, setSavingCat] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);

  const overall = useMemo(() => computeCategoryProgress(items), [items]);

  const hasFilter = !!(query.trim() || statusFilter || priorityFilter);
  const filteredItems = useMemo(
    () =>
      hasFilter
        ? filterInspectionItems(items, {
            query,
            status: statusFilter,
            priority: priorityFilter,
          })
        : [],
    [hasFilter, items, query, statusFilter, priorityFilter],
  );

  const catNameMap = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  async function handleCreateCategory() {
    if (!catName.trim()) {
      setCatError('Informe o nome da categoria.');
      return;
    }
    setSavingCat(true);
    setCatError(null);
    try {
      const created = await saveCategory(
        newCategory(vehicle.id, {
          name: catName.trim(),
          description: catDesc.trim(),
          group: catGroup,
          order: categories.length + 1,
        }),
      );
      setNewCatOpen(false);
      setCatName('');
      setCatDesc('');
      navigate(`/inspecao/cat/${created.id}`);
    } catch (err) {
      setCatError((err as Error).message || 'Falha ao criar categoria.');
    } finally {
      setSavingCat(false);
    }
  }

  return (
    <>
      <PageHeader
        icon="checkCircle"
        title="Inspeções"
        subtitle="Catálogo completo do veículo. Abrir um item nunca altera seu status automaticamente."
        actions={
          <Button variant="secondary" size="sm" icon="plus" onClick={() => setNewCatOpen(true)}>
            Nova categoria
          </Button>
        }
      />

      {/* Resumo geral */}
      <Card class="mb">
        <div class="insp-overview-head">
          <div class="insp-overview-progress">
            <ProgressBar
              value={overall.completionPct}
              tone={overall.completionPct === 100 ? 'success' : 'accent'}
              label={`Progresso geral (${overall.evaluated} de ${overall.applicable} itens aplicáveis avaliados)`}
              showValue
            />
          </div>
          <div class="row-wrap">
            <Badge tone="success">{overall.ok} bom/concluído</Badge>
            <Badge tone="warning">{overall.issues} pendência(s)</Badge>
            {overall.criticalOrHigh > 0 && (
              <Badge tone="danger">{overall.criticalOrHigh} alta/crítica</Badge>
            )}
            <Badge tone="purple">{overall.wishes} melhoria(s) desejada(s)</Badge>
            <Badge tone="muted">{items.length - overall.applicable} não se aplica</Badge>
          </div>
        </div>
      </Card>

      {/* Busca e filtros globais */}
      <div class="toolbar insp-toolbar">
        <SearchInput value={query} onInput={setQuery} placeholder="Buscar item (ex.: farol, correia, freio)…" />
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          placeholder="Todos os status"
          options={INSPECTION_STATUS.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por status"
        />
        <Select
          value={priorityFilter}
          onChange={setPriorityFilter}
          placeholder="Todas as prioridades"
          options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por prioridade"
        />
        {hasFilter && (
          <Button
            variant="ghost"
            size="sm"
            icon="x"
            onClick={() => {
              setQuery('');
              setStatusFilter('');
              setPriorityFilter('');
            }}
          >
            Limpar
          </Button>
        )}
      </div>

      {/* Filtro rápido por área (sincronizado com o mapa do painel) */}
      {!hasFilter && (
        <div class="chips mb" role="group" aria-label="Filtrar categorias por área">
          <button
            type="button"
            class={`chip ${groupFilter === '' ? 'active' : ''}`}
            aria-pressed={groupFilter === ''}
            onClick={() => setGroupFilter('')}
          >
            Todas as áreas
            <span class="chip-count">{categories.length}</span>
          </button>
          {AREA_GROUPS.map((g) => {
            const count = categories.filter((c) => c.group === g.value).length;
            if (count === 0) return null;
            return (
              <button
                key={g.value}
                type="button"
                class={`chip ${groupFilter === g.value ? 'active' : ''}`}
                aria-pressed={groupFilter === g.value}
                onClick={() => setGroupFilter(groupFilter === g.value ? '' : g.value)}
              >
                <Icon name={g.icon || 'folder'} size={13} />
                {g.label}
                <span class="chip-count">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Resultados de busca ou grade de categorias */}
      {hasFilter ? (
        <Card
          title={`Resultados (${filteredItems.length})`}
          subtitle="Clique em qualquer item para editar detalhes, notas, custos e mídias."
          icon="search"
        >
          {filteredItems.length === 0 ? (
            <EmptyState
              icon="search"
              title="Nenhum item encontrado"
              text="Tente ajustar o termo de busca ou limpar os filtros de status e prioridade."
            />
          ) : (
            <div class="item-list">
              {filteredItems.map((item) => {
                const mCount = mediaCountByItem.get(item.id) ?? 0;
                return (
                  <a class="item-row item-row-link" href={`#/inspecao/item/${item.id}`} key={item.id}>
                    <div class="item-row-main">
                      <div class="item-row-title">
                        {item.name}
                        {item.conditional && <span class="muted"> · se equipado</span>}
                      </div>
                      <div class="item-row-sub">
                        {catNameMap.get(item.categoryId) || 'Categoria'}
                        {mCount > 0 ? ` · ${mCount} mídia(s)` : ''}
                      </div>
                    </div>
                    <div class="item-row-end">
                      {item.priority && <OptionBadge options={PRIORITY} value={item.priority} />}
                      <OptionBadge options={INSPECTION_STATUS} value={item.status} />
                      <Icon name="right" size={16} class="muted" />
                    </div>
                  </a>
                );
              })}
            </div>
          )}
        </Card>
      ) : (
        <div class="category-grid">
          {visibleCategories.map((cat) => {
            const catItems = items.filter((i) => i.categoryId === cat.id);
            const prog = computeCategoryProgress(catItems);
            return (
              <a class="card card-link category-card" href={`#/inspecao/cat/${cat.id}`} key={cat.id}>
                <div class="category-card-top">
                  <span class="card-icon">
                    <Icon name={cat.icon} size={18} />
                  </span>
                  <div class="category-card-head">
                    <h3 class="card-title">{cat.name}</h3>
                    {cat.custom && <Badge tone="info">Personalizada</Badge>}
                  </div>
                  <Icon name="right" size={16} class="muted" />
                </div>
                {cat.description && <p class="category-card-desc">{cat.description}</p>}
                <div class="category-card-foot">
                  <ProgressBar
                    value={prog.completionPct}
                    tone={prog.criticalOrHigh > 0 ? 'danger' : prog.issues > 0 ? 'warning' : prog.completionPct === 100 ? 'success' : 'accent'}
                    ariaLabel={`Progresso em ${cat.name}`}
                  />
                  <div class="category-card-meta">
                    <span class="tabular">
                      {prog.evaluated}/{prog.applicable} avaliado(s)
                    </span>
                    <div class="row-wrap">
                      {prog.criticalOrHigh > 0 && <Badge tone="danger">{prog.criticalOrHigh} crítica/alta</Badge>}
                      {prog.issues > 0 && prog.criticalOrHigh === 0 && <Badge tone="warning">{prog.issues} pend.</Badge>}
                      {prog.wishes > 0 && <Badge tone="purple">{prog.wishes} desej.</Badge>}
                    </div>
                  </div>
                </div>
              </a>
            );
          })}
        </div>
      )}

      <Modal
        open={newCatOpen}
        size="sm"
        title="Nova categoria personalizada"
        onClose={() => setNewCatOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewCatOpen(false)}>
              Cancelar
            </Button>
            <Button variant="primary" icon="plus" loading={savingCat} onClick={handleCreateCategory}>
              Criar categoria
            </Button>
          </>
        }
      >
        <div class="stack">
          {catError && <Alert tone="danger">{catError}</Alert>}
          <Field label="Nome da categoria">
            <TextInput value={catName} onInput={setCatName} placeholder="Ex.: Som e multimídia" autoFocus />
          </Field>
          <Field label="Grupo no painel">
            <Select
              value={catGroup}
              onChange={setCatGroup}
              options={AREA_GROUPS.map((g) => ({ value: g.value, label: g.label }))}
            />
          </Field>
          <Field label="Descrição (opcional)">
            <TextArea value={catDesc} onInput={setCatDesc} rows={2} placeholder="Quais itens fazem parte desta área." />
          </Field>
        </div>
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Lista de itens de uma categoria                                     */
/* ------------------------------------------------------------------ */

function InspectionCategoryView({
  category,
  items,
  mediaCountByItem,
}: {
  category: InspectionCategory;
  items: InspectionItem[];
  mediaCountByItem: Map<string, number>;
}) {
  const { vehicle } = useApp();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<InspectionStatus | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<Priority | ''>('');

  const [newItemOpen, setNewItemOpen] = useState(false);
  const [itemName, setItemName] = useState('');
  const [itemHint, setItemHint] = useState('');
  const [savingItem, setSavingItem] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);

  const [deleteCatOpen, setDeleteCatOpen] = useState(false);
  const [deletingCat, setDeletingCat] = useState(false);
  const [bulkOkOpen, setBulkOkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const prog = useMemo(() => computeCategoryProgress(items), [items]);
  const uninspectedItems = useMemo(
    () => items.filter((i) => i.status === 'nao-avaliado'),
    [items],
  );

  async function handleBulkMarkOk() {
    setBulkBusy(true);
    try {
      const today = todayISO();
      for (const it of uninspectedItems) {
        await saveInspectionItem(
          {
            ...it,
            status: 'bom',
            inspectedAt: it.inspectedAt || today,
          },
          { log: false },
        );
      }
      setBulkOkOpen(false);
    } finally {
      setBulkBusy(false);
    }
  }
  const filtered = useMemo(
    () => filterInspectionItems(items, { query, status: statusFilter, priority: priorityFilter }),
    [items, query, statusFilter, priorityFilter],
  );

  async function handleQuickStatus(item: InspectionItem, status: InspectionStatus) {
    if (item.status === status) return;
    await saveInspectionItem({
      ...item,
      status,
      inspectedAt: item.inspectedAt || (status !== 'nao-avaliado' ? todayISO() : ''),
    });
  }

  async function handleCreateItem() {
    if (!itemName.trim()) {
      setItemError('Informe o nome do item.');
      return;
    }
    setSavingItem(true);
    setItemError(null);
    try {
      const created = await saveInspectionItem(
        newInspectionItem(vehicle.id, category.id, {
          name: itemName.trim(),
          hint: itemHint.trim(),
          order: items.length + 1,
          custom: true,
        }),
        { log: false },
      );
      setNewItemOpen(false);
      setItemName('');
      setItemHint('');
      navigate(`/inspecao/item/${created.id}`);
    } catch (err) {
      setItemError((err as Error).message || 'Erro ao criar item.');
    } finally {
      setSavingItem(false);
    }
  }

  async function handleDeleteCategory() {
    setDeletingCat(true);
    try {
      await deleteCategory(category.id);
      navigate('/inspecao');
    } finally {
      setDeletingCat(false);
    }
  }

  return (
    <>
      <PageHeader
        icon={category.icon}
        title={category.name}
        subtitle={category.description || 'Itens de inspeção desta área.'}
        back="#/inspecao"
        actions={
          <div class="row-wrap">
            {uninspectedItems.length > 0 && (
              <Button variant="subtle" size="sm" icon="check" onClick={() => setBulkOkOpen(true)}>
                Marcar {uninspectedItems.length} como OK
              </Button>
            )}
            <Button variant="secondary" size="sm" icon="plus" onClick={() => setNewItemOpen(true)}>
              Novo item
            </Button>
            {category.custom && (
              <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteCatOpen(true)}>
                Excluir categoria
              </Button>
            )}
          </div>
        }
      />

      <Card class="mb">
        <ProgressBar
          value={prog.completionPct}
          tone={prog.criticalOrHigh > 0 ? 'danger' : prog.issues > 0 ? 'warning' : prog.completionPct === 100 ? 'success' : 'accent'}
          label={`${prog.evaluated} de ${prog.applicable} item(ns) aplicáveis avaliado(s)`}
          showValue
        />
        <div class="row-wrap mt-sm">
          <Badge tone="success">{prog.ok} bom/concluído</Badge>
          <Badge tone="warning">{prog.issues} pendência(s)</Badge>
          <Badge tone="purple">{prog.wishes} melhoria(s) desejada(s)</Badge>
          <Badge tone="muted">{items.length - prog.applicable} não se aplica</Badge>
        </div>
      </Card>

      <div class="toolbar insp-toolbar">
        <SearchInput value={query} onInput={setQuery} placeholder="Buscar nesta categoria…" />
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          placeholder="Todos os status"
          options={INSPECTION_STATUS.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por status"
        />
        <Select
          value={priorityFilter}
          onChange={setPriorityFilter}
          placeholder="Todas as prioridades"
          options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))}
          aria-label="Filtrar por prioridade"
        />
      </div>

      <Card padded={false}>
        {filtered.length === 0 ? (
          <EmptyState
            icon="checkCircle"
            title="Nenhum item encontrado"
            text={items.length === 0 ? 'Adicione o primeiro item personalizado desta categoria.' : 'Tente ajustar os filtros.'}
          />
        ) : (
          <div class="insp-item-table">
            {filtered.map((item) => {
              const mCount = mediaCountByItem.get(item.id) ?? 0;
              return (
                <div class="insp-item-row" key={item.id}>
                  <a class="insp-item-main" href={`#/inspecao/item/${item.id}`}>
                    <div class="insp-item-title">
                      {item.name}
                      {item.conditional && <Badge tone="muted">Se equipado</Badge>}
                      {item.custom && <Badge tone="info">Custom</Badge>}
                    </div>
                    {item.hint && <p class="insp-item-hint">{item.hint}</p>}
                    <div class="insp-item-meta">
                      {item.priority && <OptionBadge options={PRIORITY} value={item.priority} />}
                      {item.estimatedCost !== null && (
                        <span class="muted tabular">Est.: {formatBRL(item.estimatedCost)}</span>
                      )}
                      {mCount > 0 && (
                        <span class="muted">
                          <Icon name="camera" size={13} /> {mCount}
                        </span>
                      )}
                      {item.notes.trim() && <span class="muted">Com observações</span>}
                    </div>
                  </a>
                  <div class="insp-item-controls">
                    <Select
                      value={item.status}
                      onChange={(st) => handleQuickStatus(item, st)}
                      options={INSPECTION_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                      aria-label={`Status de ${item.name}`}
                    />
                    <a class="btn btn-secondary btn-sm" href={`#/inspecao/item/${item.id}`}>
                      Detalhes
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        open={newItemOpen}
        size="sm"
        title="Novo item personalizado"
        onClose={() => setNewItemOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewItemOpen(false)}>
              Cancelar
            </Button>
            <Button variant="primary" icon="plus" loading={savingItem} onClick={handleCreateItem}>
              Adicionar item
            </Button>
          </>
        }
      >
        <div class="stack">
          {itemError && <Alert tone="danger">{itemError}</Alert>}
          <Field label="Nome do item">
            <TextInput value={itemName} onInput={setItemName} placeholder="Ex.: Moldura do painel" autoFocus />
          </Field>
          <Field label="Explicação curta (opcional)">
            <TextArea value={itemHint} onInput={setItemHint} rows={2} placeholder="Dica para ajudar a avaliar este item." />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={bulkOkOpen}
        variant="primary"
        title="Marcar itens não avaliados como OK?"
        message={`Os ${uninspectedItems.length} item(ns) ainda não avaliados em "${category.name}" serão marcados como "Original e em bom estado". Itens já avaliados não serão alterados.`}
        confirmLabel="Confirmar e marcar"
        loading={bulkBusy}
        onCancel={() => setBulkOkOpen(false)}
        onConfirm={handleBulkMarkOk}
      />

      <ConfirmDialog
        open={deleteCatOpen}
        title={`Excluir categoria "${category.name}"?`}
        message="Todos os itens desta categoria serão removidos e os vínculos em tarefas, recomendações, análises e mídias serão limpos atomicamente."
        confirmLabel="Excluir categoria"
        loading={deletingCat}
        onCancel={() => setDeleteCatOpen(false)}
        onConfirm={handleDeleteCategory}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Detalhe e edição de um item individual                              */
/* ------------------------------------------------------------------ */

function InspectionItemDetail({
  item,
  category,
  relatedProjects,
}: {
  item: InspectionItem;
  category?: InspectionCategory;
  relatedProjects: ProjectItem[];
}) {
  const [draft, setDraft] = useState<InspectionItem>(item);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setDraft(item);
  }, [item.id, item.updatedAt]);

  function patch<K extends keyof InspectionItem>(key: K, value: InspectionItem[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    setFeedback(null);
  }

  async function handleSave(e: Event) {
    e.preventDefault();
    if (!draft.name.trim()) {
      setFeedback({ tone: 'danger', text: 'O nome do item não pode ficar vazio.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const next = await saveInspectionItem({
        ...draft,
        name: draft.name.trim(),
        inspectedAt: draft.inspectedAt || (draft.status !== 'nao-avaliado' ? todayISO() : ''),
      });
      setDraft(next);
      setFeedback({ tone: 'success', text: 'Item salvo localmente.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Erro ao salvar item.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteInspectionItem(item.id);
      navigate(category ? `/inspecao/cat/${category.id}` : '/inspecao');
    } finally {
      setDeleting(false);
    }
  }

  const history = item.history ?? [];
  const selectedStatusInfo = INSPECTION_STATUS.find((s) => s.value === draft.status);
  const selectedPriorityInfo = PRIORITY.find((p) => p.value === draft.priority);

  return (
    <>
      <PageHeader
        icon={category?.icon || 'checkCircle'}
        title={item.name}
        subtitle={category ? `Categoria: ${category.name}` : 'Item de inspeção'}
        back={category ? `#/inspecao/cat/${category.id}` : '#/inspecao'}
        actions={
          <div class="row-wrap">
            {item.conditional && <Badge tone="muted">Somente se equipado</Badge>}
            <OptionBadge options={INSPECTION_STATUS} value={item.status} />
            {item.priority && <OptionBadge options={PRIORITY} value={item.priority} />}
          </div>
        }
      />

      {(item.hint || item.conditional) && (
        <Alert tone="info" class="mb" title={item.conditional ? 'Item opcional (se equipado)' : 'O que verificar'}>
          {item.hint || 'Se o seu veículo não saiu de fábrica com este equipamento, isso não é um defeito. Use "Não se aplica" ou "Quero instalar".'}
        </Alert>
      )}

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <div class="insp-detail-grid">
        <form onSubmit={handleSave} class="stack">
          <Card title="Avaliação do item" icon="edit">
            <div class="form-grid">
              {item.custom && (
                <Field label="Nome do item" full>
                  <TextInput value={draft.name} onInput={(v) => patch('name', v)} />
                </Field>
              )}
              <Field
                label="Status atual"
                hint={selectedStatusInfo?.hint}
              >
                <Select
                  value={draft.status}
                  onChange={(v) => patch('status', v)}
                  options={INSPECTION_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field
                label="Prioridade"
                hint={selectedPriorityInfo?.hint || 'Use "Crítica" apenas para segurança imediata ou risco mecânico grave.'}
              >
                <Select
                  value={draft.priority}
                  onChange={(v) => patch('priority', v)}
                  placeholder="Sem prioridade definida"
                  options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Data da inspeção">
                <DateInput value={draft.inspectedAt} onChange={(v) => patch('inspectedAt', v)} />
              </Field>
              <Field label="Data de conclusão (quando aplicável)">
                <DateInput value={draft.completedAt || ''} onChange={(v) => patch('completedAt', v)} />
              </Field>
              <Field label="Custo estimado (opcional)" hint="Não cria lançamento financeiro automaticamente.">
                <MoneyInput value={draft.estimatedCost} onChange={(v) => patch('estimatedCost', v)} />
              </Field>
              <Field label="Custo real (opcional)" hint="Apenas referência neste item de inspeção.">
                <MoneyInput value={draft.actualCost} onChange={(v) => patch('actualCost', v)} />
              </Field>
              <Field label="Descrição do estado atual" full>
                <TextArea
                  value={draft.description}
                  onInput={(v) => patch('description', v)}
                  rows={2}
                  placeholder="Descreva o que foi encontrado (ex.: risco leve no canto esquerdo, folga ao virar…)."
                />
              </Field>
              <Field label="Observações e notas" full>
                <TextArea
                  value={draft.notes}
                  onInput={(v) => patch('notes', v)}
                  rows={3}
                  placeholder="Anotações de orçamento, peças a pesquisar ou dúvida para o mecânico."
                />
              </Field>
            </div>
            <div class="form-actions mt">
              {item.custom && (
                <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteOpen(true)}>
                  Excluir item
                </Button>
              )}
              <Button type="submit" variant="primary" icon="save" loading={saving}>
                Salvar alterações
              </Button>
            </div>
          </Card>

          <Card
            title="Fotos e vídeos deste item"
            subtitle="Armazenados localmente. Use as etapas Antes/Depois para comparar a evolução."
            icon="camera"
          >
            <MediaAttachments
              vehicleId={item.vehicleId}
              refKey={`inspection:${item.id}`}
              categoryId={item.categoryId}
              allowVideo
              onMediaAdded={async (added) => {
                await appendInspectionMediaHistory(
                  item.id,
                  'midia-adicionada',
                  `${added.length} mídia(s) anexada(s): ${added.map((m) => m.name).join(', ')}.`,
                );
              }}
              onMediaRemoved={async (removed, deletedBlob) => {
                await appendInspectionMediaHistory(
                  item.id,
                  'midia-removida',
                  `Mídia "${removed.name}" ${deletedBlob ? 'removida' : 'desvinculada'}.`,
                );
              }}
            />
          </Card>
        </form>

        <div class="stack">
          <Card
            title="Tarefas relacionadas"
            icon="roadmap"
            actions={
              <a class="btn btn-secondary btn-sm" href={`#/projeto/novo?fromInspection=${item.id}`}>
                <Icon name="plus" size={14} /> Criar tarefa
              </a>
            }
          >
            {relatedProjects.length === 0 ? (
              <p class="muted">
                Nenhuma tarefa do módulo Meu projeto vinculada a este item ainda.
              </p>
            ) : (
              <div class="item-list">
                {relatedProjects.map((p) => (
                  <a class="item-row item-row-link" href={`#/projeto/${p.id}`} key={p.id}>
                    <div class="item-row-main">
                      <div class="item-row-title">{p.title}</div>
                      <div class="item-row-sub">{labelOf(PROJECT_STATUS, p.status)}</div>
                    </div>
                    <OptionBadge options={PRIORITY} value={p.priority} />
                  </a>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="Histórico de alterações"
            subtitle="Registra apenas mudanças relevantes salvas neste item."
            icon="history"
          >
            {history.length === 0 ? (
              <p class="muted">
                Nenhuma alteração registrada ainda. O histórico começa quando você alterar status,
                prioridade, observações ou anexos.
              </p>
            ) : (
              <div class="activity-list">
                {history.map((h) => (
                  <div class="activity-row" key={h.id}>
                    <div class="activity-icon" aria-hidden="true">
                      <Icon
                        name={
                          h.kind === 'conclusao'
                            ? 'check'
                            : h.kind === 'prioridade'
                              ? 'flag'
                              : h.kind === 'midia-adicionada' || h.kind === 'midia-removida'
                                ? 'camera'
                                : 'edit'
                        }
                        size={14}
                      />
                    </div>
                    <div>
                      <div class="activity-text">{h.summary}</div>
                      <div class="activity-time">{formatDateTime(h.at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title={`Excluir item "${item.name}"?`}
        message="Os vínculos deste item em tarefas, recomendações e mídias serão limpos atomicamente."
        confirmLabel="Excluir item"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </>
  );
}
