import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getDiagnosticOptionsForItem } from '../data/inspectionDiagnostics';
import { AREA_GROUPS, PRIORITY, PROJECT_STATUS, labelOf } from '../data/options';
import { getOne } from '../db/idb';
import {
  appendInspectionMediaHistory,
  deleteCategory,
  deleteInspectionItem,
  newCategory,
  newInspectionItem,
  saveCategory,
  saveInspectionItem,
  selectActiveVehicle,
} from '../db/repo';
import {
  formatVehicleTitle,
  summarizeVehicleProfileTags,
  vehicleToProfile,
} from '../lib/catalog-filter';
import {
  classifyInspectionItem,
  computeCategoryProgress,
  computeInspectionProgress,
  deriveStatusFromDiagnostics,
  filterByUnevaluated,
  filterInspectionItems,
  formatItemDiagnosisSummary,
  readItemDiagnostics,
  sanitizeDiagnostics,
  selectQuickCheckupItems,
  toggleDiagnosticOption,
  type InspectionHealthFilter,
} from '../lib/inspection';
import { addMediaFiles } from '../services/media';
import { formatBRL, formatDateTime, normalize, todayISO } from '../lib/utils';
import { useSearchHighlight } from '../lib/scroll-highlight';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  AreaGroup,
  InspectionCategory,
  InspectionItem,
  InspectionStatus,
  MediaRecord,
  Priority,
  ProjectItem,
  VehicleEquipmentRecord,
} from '../types';
import { Icon } from '../components/Icon';
import { VirtualList } from '../components/VirtualList';
import { MediaAttachments } from '../components/MediaAttachments';
import { VehiclePhoto } from '../components/VehiclePhoto';
import { VehicleWizardModal, type VehicleWizardResult } from '../components/VehicleWizardModal';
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

const HEALTH_FILTER_OPTIONS: { value: Exclude<InspectionHealthFilter, ''>; label: string }[] = [
  { value: 'ok', label: 'Íntegro / Concluído' },
  { value: 'issue', label: 'Com anomalia / defeito' },
  { value: 'uninspected', label: 'Ainda não avaliado' },
  { value: 'in-progress', label: 'Em andamento' },
  { value: 'wish', label: 'Melhoria desejada' },
  { value: 'na', label: 'Não se aplica' },
];

type SpecialWorkflowStatus = '' | 'em-andamento' | 'concluido' | 'personalizar' | 'instalar' | 'nao-aplicavel';

const SPECIAL_WORKFLOW_OPTIONS: { value: Exclude<SpecialWorkflowStatus, ''>; label: string }[] = [
  { value: 'em-andamento', label: 'Em andamento (serviço aberto)' },
  { value: 'concluido', label: 'Concluído / reparo finalizado' },
  { value: 'personalizar', label: 'Quero personalizar' },
  { value: 'instalar', label: 'Quero instalar' },
  { value: 'nao-aplicavel', label: 'Não se aplica a este veículo' },
];

function isSpecialWorkflow(status: InspectionStatus): status is Exclude<SpecialWorkflowStatus, ''> {
  return (
    status === 'em-andamento' ||
    status === 'concluido' ||
    status === 'personalizar' ||
    status === 'instalar' ||
    status === 'nao-aplicavel'
  );
}

/**
 * Seletor dinâmico de diagnósticos técnicos específicos do item.
 * - Opção 1 (estado íntegro): exclusiva (limpa defeitos ao marcar).
 * - Demais opções (defeitos/desgastes): multi-seleção (desmarcam estado íntegro automaticamente).
 */
function DiagnosticChipGroup({
  itemName,
  categoryKey,
  selected,
  onToggle,
  onClear,
  compact = false,
  large = false,
}: {
  itemName: string;
  categoryKey?: string;
  selected: string[];
  onToggle: (option: string) => void;
  onClear?: () => void;
  compact?: boolean;
  large?: boolean;
}) {
  const { definition } = useMemo(
    () => getDiagnosticOptionsForItem(itemName, categoryKey),
    [itemName, categoryKey],
  );
  const sanitizedSelected = useMemo(
    () => sanitizeDiagnostics(selected, definition),
    [selected, definition],
  );
  const selectedSet = useMemo(() => new Set(sanitizedSelected.map((s) => normalize(s))), [sanitizedSelected]);
  const normalSelected = selectedSet.has(normalize(definition.normal));

  return (
    <div
      class={`diag-group ${compact ? 'diag-group-compact' : ''} ${large ? 'diag-group-large' : ''}`}
      role="group"
      aria-label={`Diagnóstico técnico de ${itemName}`}
    >
      <button
        type="button"
        class={`diag-chip diag-chip-normal ${normalSelected ? 'is-selected' : ''}`}
        aria-pressed={normalSelected}
        onClick={() => onToggle(definition.normal)}
      >
        <Icon name={normalSelected ? 'checkCircle' : 'check'} size={13} />
        <span>{definition.normal}</span>
      </button>

      {definition.issues.map((issue) => {
        const active = selectedSet.has(normalize(issue));
        return (
          <button
            key={issue}
            type="button"
            class={`diag-chip diag-chip-issue ${active ? 'is-selected' : ''}`}
            aria-pressed={active}
            onClick={() => onToggle(issue)}
          >
            {active && <Icon name="alert" size={12} />}
            <span>{issue}</span>
          </button>
        );
      })}

      {sanitizedSelected.length > 0 && onClear && (
        <button
          type="button"
          class="diag-clear-btn"
          onClick={onClear}
          title="Limpar seleção deste item"
          aria-label={`Limpar seleção de ${itemName}`}
        >
          <Icon name="x" size={12} />
          <span>Limpar</span>
        </button>
      )}
    </div>
  );
}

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

  const highlightId = query?.get('highlight') || '';

  // When arriving from Global Search (`/inspecao?highlight=<itemId>`), jump straight to the item's category
  // once IndexedDB has loaded its items so virtualized scrolling and pulse highlighting always find it.
  useEffect(() => {
    if (sub || !highlightId || items.length === 0) return;
    const target = items.find((i) => i.id === highlightId);
    if (target) {
      navigate(`/inspecao/cat/${target.categoryId}?highlight=${encodeURIComponent(target.id)}`, true);
    }
  }, [sub, highlightId, items]);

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
        urlQuery={query}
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
      highlightId={highlightId}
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
  highlightId = '',
}: {
  categories: InspectionCategory[];
  items: InspectionItem[];
  mediaCountByItem: Map<string, number>;
  initialGroup?: AreaGroup | '';
  highlightId?: string;
}) {
  const { vehicle, vehicles } = useApp();
  const equipmentRecords = useCollection<VehicleEquipmentRecord>('vehicleEquipment', vehicle.id);
  const [query, setQuery] = useState('');
  const [healthFilter, setHealthFilter] = useState<InspectionHealthFilter>('');
  const [priorityFilter, setPriorityFilter] = useState<Priority | ''>('');
  const [groupFilter, setGroupFilter] = useState<AreaGroup | ''>(initialGroup);
  const [inspectionMode, setInspectionMode] = useState<'list' | 'guided'>('list');
  const [quickCheckupOnly, setQuickCheckupOnly] = useState(false);
  const [onlyUnevaluated, setOnlyUnevaluated] = useState(false);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardMode, setWizardMode] = useState<'create' | 'edit'>('create');
  const [vehicleFeedback, setVehicleFeedback] = useState<string | null>(null);
  const [switchingVehicleId, setSwitchingVehicleId] = useState<string | null>(null);

  const activeVehicleTitle = useMemo(() => formatVehicleTitle(vehicle), [vehicle]);

  const activeProfileTags = useMemo(
    () => summarizeVehicleProfileTags(vehicleToProfile(vehicle, equipmentRecords[0])),
    [vehicle, equipmentRecords],
  );

  async function handleSelectVehicle(id: string) {
    if (id === vehicle.id || switchingVehicleId) return;
    setSwitchingVehicleId(id);
    setVehicleFeedback(null);
    try {
      await selectActiveVehicle(id);
    } finally {
      setSwitchingVehicleId(null);
    }
  }

  function handleWizardSaved(result: VehicleWizardResult) {
    const title = formatVehicleTitle(result.vehicle);
    if (result.mode === 'create') {
      setVehicleFeedback(
        `${title} adicionado à garagem com ${result.itemCount} itens de inspeção adaptados.`,
      );
    } else {
      setVehicleFeedback(
        `Ficha de ${title} atualizada (${result.added ?? 0} item(ns) incluído(s), ${result.removed ?? 0} removido(s)).`,
      );
    }
  }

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

  const overall = useMemo(() => computeInspectionProgress(items, categories), [items, categories]);

  const baseItems = useMemo(() => {
    let pool = quickCheckupOnly ? selectQuickCheckupItems(items, categories) : items;
    if (onlyUnevaluated) pool = filterByUnevaluated(pool, categories);
    return pool;
  }, [items, categories, quickCheckupOnly, onlyUnevaluated]);

  const hasFilter = !!(query.trim() || healthFilter || priorityFilter || quickCheckupOnly || onlyUnevaluated);
  const filteredItems = useMemo(
    () =>
      hasFilter
        ? filterInspectionItems(baseItems, {
            query,
            health: healthFilter,
            priority: priorityFilter,
          })
        : [],
    [hasFilter, baseItems, query, healthFilter, priorityFilter],
  );

  const guidedPool = useMemo(() => {
    let pool = quickCheckupOnly ? selectQuickCheckupItems(items, categories) : [...items];
    if (!quickCheckupOnly && groupFilter) {
      const catIds = new Set(categories.filter((c) => c.group === groupFilter).map((c) => c.id));
      pool = pool.filter((i) => catIds.has(i.categoryId));
    }
    if (onlyUnevaluated) pool = filterByUnevaluated(pool, categories);
    return pool;
  }, [items, categories, quickCheckupOnly, groupFilter, onlyUnevaluated]);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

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
        subtitle="Diagnóstico técnico adaptado aos equipamentos reais do veículo selecionado."
        actions={
          <div class="row-wrap">
            <Button
              variant="secondary"
              size="sm"
              icon="plus"
              onClick={() => setNewCatOpen(true)}
            >
              Nova categoria
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon="car"
              onClick={() => {
                setWizardMode('create');
                setWizardOpen(true);
              }}
            >
              + Adicionar carro
            </Button>
          </div>
        }
      />

      {vehicleFeedback && (
        <div class="mb">
          <Alert
            tone="success"
            title="Garagem atualizada"
            action={
              <Button variant="ghost" size="sm" icon="x" onClick={() => setVehicleFeedback(null)}>
                Fechar
              </Button>
            }
          >
            {vehicleFeedback}
          </Alert>
        </div>
      )}

      {/* Barra de seleção e perfil do veículo ativo */}
      <Card class="mb veh-garage-card">
        <div class="veh-garage-bar">
          <div class="veh-garage-left">
            <div class="veh-garage-label">
              <Icon name="car" size={14} />
              <span>{vehicles.length > 1 ? `Veículos na garagem (${vehicles.length})` : 'Veículo em inspeção'}</span>
            </div>
            <div class="veh-switcher-pills" role="group" aria-label="Selecionar veículo para inspeção">
              {vehicles.map((v) => {
                const active = v.id === vehicle.id;
                const label = formatVehicleTitle(v);
                return (
                  <button
                    key={v.id}
                    type="button"
                    class={`veh-pill ${active ? 'is-active' : ''}`}
                    aria-pressed={active}
                    disabled={switchingVehicleId === v.id}
                    onClick={() => void handleSelectVehicle(v.id)}
                  >
                    <Icon name={active ? 'checkCircle' : 'car'} size={13} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
            <div class="veh-profile-tags" aria-label="Resumo técnico do veículo ativo">
              {activeProfileTags.map((tag) => (
                <span key={tag} class="veh-profile-tag">
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <div class="veh-garage-actions">
            <Button
              variant="secondary"
              size="sm"
              icon="gear"
              onClick={() => {
                setWizardMode('edit');
                setWizardOpen(true);
              }}
            >
              Ajustar equipamentos
            </Button>
          </div>
        </div>
      </Card>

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
            <Badge tone="success">{overall.ok} íntegro(s)</Badge>
            <Badge tone="warning">{overall.issues} com anomalia</Badge>
            {overall.criticalOrHigh > 0 && (
              <Badge tone="danger">{overall.criticalOrHigh} alta/crítica</Badge>
            )}
            <Badge tone="purple">{overall.wishes} melhoria(s) desejada(s)</Badge>
            {items.length - overall.applicable > 0 && (
              <Badge tone="muted">{items.length - overall.applicable} não se aplica</Badge>
            )}
          </div>
        </div>
      </Card>

      {/* Modo de vistoria + filtros rápidos (Vistoria Guiada / Check-up Rápido / Não avaliados) */}
      <div class="insp-mode-bar mb">
        <div class="view-toggle" role="group" aria-label="Modo de inspeção">
          <button
            type="button"
            class={`view-toggle-btn ${inspectionMode === 'list' ? 'is-active' : ''}`}
            aria-pressed={inspectionMode === 'list'}
            onClick={() => setInspectionMode('list')}
          >
            <Icon name="list" size={14} />
            <span>Lista por área</span>
          </button>
          <button
            type="button"
            class={`view-toggle-btn ${inspectionMode === 'guided' ? 'is-active' : ''}`}
            aria-pressed={inspectionMode === 'guided'}
            onClick={() => setInspectionMode('guided')}
          >
            <Icon name="target" size={14} />
            <span>Modo Vistoria Guiada</span>
          </button>
        </div>

        <div class="chips" role="group" aria-label="Filtros rápidos de vistoria">
          <button
            type="button"
            class={`chip ${quickCheckupOnly ? 'active' : ''}`}
            aria-pressed={quickCheckupOnly}
            onClick={() => setQuickCheckupOnly((v) => !v)}
          >
            <Icon name="shield" size={13} />
            <span>Check-up Rápido</span>
          </button>
          <button
            type="button"
            class={`chip ${onlyUnevaluated ? 'active' : ''}`}
            aria-pressed={onlyUnevaluated}
            onClick={() => setOnlyUnevaluated((v) => !v)}
          >
            <Icon name="clock" size={13} />
            <span>Apenas não avaliados</span>
          </button>
        </div>
      </div>

      {inspectionMode === 'guided' ? (
        <GuidedInspectionView
          vehicleId={vehicle.id}
          items={guidedPool}
          catMap={catMap}
          quickCheckupOnly={quickCheckupOnly}
          onlyUnevaluated={onlyUnevaluated}
          onClearFilters={() => {
            setQuickCheckupOnly(false);
            setOnlyUnevaluated(false);
            setGroupFilter('');
          }}
        />
      ) : (
      <>
      {/* Busca e filtros globais */}
      <div class="toolbar insp-toolbar">
        <SearchInput
          value={query}
          onInput={setQuery}
          placeholder="Buscar item ou diagnóstico (ex.: ferrugem, farol, correia, TWI)…"
        />
        <Select<InspectionHealthFilter>
          value={healthFilter}
          onChange={setHealthFilter}
          placeholder="Todas as situações"
          options={HEALTH_FILTER_OPTIONS}
          aria-label="Filtrar por situação"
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
              setHealthFilter('');
              setPriorityFilter('');
              setQuickCheckupOnly(false);
              setOnlyUnevaluated(false);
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
          subtitle="Clique em qualquer item para editar diagnósticos, notas, custos e mídias."
          icon="search"
        >
          {filteredItems.length === 0 ? (
            <EmptyState
              icon="search"
              title="Nenhum item encontrado"
              text="Tente ajustar o termo de busca ou limpar os filtros de situação e prioridade."
            />
          ) : (
            <VirtualList
              items={filteredItems}
              getItemKey={(item) => item.id}
              class="item-list"
              ariaLabel="Itens de inspeção"
              estimateSize={72}
              scrollToId={highlightId || null}
              renderItem={(item) => {
                const mCount = mediaCountByItem.get(item.id) ?? 0;
                const cat = catMap.get(item.categoryId);
                const cls = classifyInspectionItem(item, cat?.key);
                const diagText = formatItemDiagnosisSummary(item, cat?.key);
                return (
                  <a data-search-id={item.id} class="item-row item-row-link" href={`#/inspecao/item/${item.id}`}>
                    <div class="item-row-main">
                      <div class="item-row-title">
                        {item.name}
                        {item.conditional && <span class="muted"> · se equipado</span>}
                      </div>
                      <div class="item-row-sub">
                        {cat?.name || 'Categoria'}
                        {cls.bucket !== 'uninspected' ? ` · ${diagText}` : ''}
                        {mCount > 0 ? ` · ${mCount} mídia(s)` : ''}
                      </div>
                    </div>
                    <div class="item-row-end">
                      {item.priority && <OptionBadge options={PRIORITY} value={item.priority} />}
                      <Badge tone={cls.badgeTone}>{cls.badgeLabel}</Badge>
                      <Icon name="right" size={16} class="muted" />
                    </div>
                  </a>
                );
              }}
            />
          )}
        </Card>
      ) : (
        <div class="category-grid">
          {visibleCategories.map((cat) => {
            const catItems = items.filter((i) => i.categoryId === cat.id);
            const prog = computeCategoryProgress(catItems, cat.key);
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
                      {prog.issues > 0 && prog.criticalOrHigh === 0 && <Badge tone="warning">{prog.issues} anomalia(s)</Badge>}
                      {prog.wishes > 0 && <Badge tone="purple">{prog.wishes} desej.</Badge>}
                    </div>
                  </div>
                </div>
              </a>
            );
          })}
        </div>
      )}
      </>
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
      <VehicleWizardModal
        open={wizardOpen}
        mode={wizardMode}
        initialVehicle={wizardMode === 'edit' ? vehicle : undefined}
        onClose={() => setWizardOpen(false)}
        onSaved={handleWizardSaved}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Modo Vistoria Guiada (um item por vez, otimizado para celular/iPad) */
/* ------------------------------------------------------------------ */

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function GuidedInspectionView({
  vehicleId,
  items,
  catMap,
  quickCheckupOnly,
  onlyUnevaluated,
  onClearFilters,
}: {
  vehicleId: string;
  items: InspectionItem[];
  catMap: Map<string, InspectionCategory>;
  quickCheckupOnly: boolean;
  onlyUnevaluated: boolean;
  onClearFilters: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [notesDraft, setNotesDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [guidedFeedback, setGuidedFeedback] = useState<string | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);

  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);
  const allMedia = useCollection<MediaRecord>('media', vehicleId);

  const safeIndex = items.length === 0 ? 0 : Math.min(index, items.length - 1);
  const current = items[safeIndex] ?? null;
  const currentCat = current ? catMap.get(current.categoryId) : undefined;

  useEffect(() => {
    setNotesDraft(current?.notes ?? '');
    setGuidedFeedback(null);
    if (recRef.current) {
      try {
        recRef.current.stop();
      } catch {
        /* ignore */
      }
      recRef.current = null;
      setDictating(false);
    }
  }, [current?.id]);

  useEffect(() => {
    return () => {
      if (recRef.current) {
        try {
          recRef.current.stop();
        } catch {
          /* ignore */
        }
      }
    };
  }, []);

  const currentPhotos = useMemo(() => {
    if (!current) return [];
    return allMedia.filter((m) => m.kind === 'image' && m.refs.includes(`inspection:${current.id}`));
  }, [allMedia, current]);

  async function handleToggleDiagnostic(option: string) {
    if (!current) return;
    const { definition } = getDiagnosticOptionsForItem(current.name, currentCat?.key);
    const currentDiags = readItemDiagnostics(current);
    const nextDiags = sanitizeDiagnostics(
      toggleDiagnosticOption(currentDiags, option, definition),
      definition,
    );
    const nextStatus = deriveStatusFromDiagnostics(nextDiags, definition, current.status);
    setSaving(true);
    try {
      await saveInspectionItem({
        ...current,
        diagnostics: nextDiags,
        status: nextStatus,
        inspectedAt: todayISO(),
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearDiagnostics() {
    if (!current) return;
    setSaving(true);
    try {
      await saveInspectionItem({
        ...current,
        diagnostics: [],
        status: 'nao-avaliado',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveNotes() {
    if (!current || notesDraft === current.notes) return;
    setSaving(true);
    try {
      await saveInspectionItem({
        ...current,
        notes: notesDraft.trim(),
        inspectedAt: current.inspectedAt || todayISO(),
      });
      setGuidedFeedback('Observação salva.');
    } finally {
      setSaving(false);
    }
  }

  async function handleCameraCapture(files: FileList | null) {
    if (!current || !files || files.length === 0) return;
    setCapturing(true);
    setGuidedFeedback(null);
    try {
      const res = await addMediaFiles(files, {
        vehicleId,
        refs: [`inspection:${current.id}`],
        categoryId: current.categoryId,
        phase: 'antes',
        tags: ['avaria'],
        description: current.name,
      });
      if (res.added.length > 0) {
        await appendInspectionMediaHistory(current.id, 'midia-adicionada', `${res.added.length} foto(s) capturada(s) na vistoria guiada`);
        setGuidedFeedback('Foto salva e vinculada a este item.');
      }
      if (res.errors.length > 0) {
        setGuidedFeedback(res.errors[0]);
      }
    } finally {
      setCapturing(false);
      if (cameraRef.current) cameraRef.current.value = '';
    }
  }

  function handleToggleDictation() {
    if (!speechSupported) return;
    if (dictating && recRef.current) {
      recRef.current.stop();
      setDictating(false);
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.lang = 'pt-BR';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          setNotesDraft((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
          setGuidedFeedback('Texto ditado adicionado às observações.');
        }
      };
      rec.onerror = () => {
        setDictating(false);
        setGuidedFeedback('Não foi possível captar áudio agora. Tente novamente ou digite.');
      };
      rec.onend = () => {
        setDictating(false);
        recRef.current = null;
      };
      recRef.current = rec;
      setDictating(true);
      rec.start();
    } catch {
      setDictating(false);
      setGuidedFeedback('Ditado por voz indisponível neste dispositivo.');
    }
  }

  if (!current) {
    return (
      <Card>
        <EmptyState
          icon="checkCircle"
          title={onlyUnevaluated ? 'Todos os itens já foram avaliados!' : 'Nenhum item nesta seleção'}
          text={
            quickCheckupOnly
              ? 'Nenhum item pendente encontrado no Check-up Rápido.'
              : 'Limpe os filtros para revisar outros itens da vistoria.'
          }
          action={
            <Button variant="secondary" size="sm" onClick={onClearFilters}>
              Mostrar todos os itens
            </Button>
          }
        />
      </Card>
    );
  }

  const pctDone = items.length > 0 ? Math.round(((safeIndex + 1) / items.length) * 100) : 0;

  return (
    <Card class="guided-card">
      <div class="stack">
        <div class="guided-head">
          <div class="row-wrap">
            <Badge tone="accent">{currentCat?.name || 'Vistoria'}</Badge>
            {quickCheckupOnly && <Badge tone="info">Check-up Rápido</Badge>}
          </div>
          <span class="tabular muted" style={{ fontWeight: 600 }}>
            Item {safeIndex + 1} de {items.length}
          </span>
        </div>

        <ProgressBar
          value={pctDone}
          tone="accent"
          ariaLabel={`Progresso da vistoria guiada: item ${safeIndex + 1} de ${items.length}`}
        />

        <div>
          <h2 class="guided-title">{current.name}</h2>
          {current.hint && <p class="guided-hint">{current.hint}</p>}
        </div>

        <DiagnosticChipGroup
          itemName={current.name}
          categoryKey={currentCat?.key}
          selected={readItemDiagnostics(current)}
          onToggle={(opt) => void handleToggleDiagnostic(opt)}
          onClear={() => void handleClearDiagnostics()}
          large
        />

        <div class="guided-media-bar">
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => void handleCameraCapture((e.currentTarget as HTMLInputElement).files)}
          />
          <Button
            variant="secondary"
            icon="camera"
            loading={capturing}
            onClick={() => cameraRef.current?.click()}
          >
            {capturing ? 'Salvando foto...' : 'Fotografar item'}
          </Button>

          {speechSupported ? (
            <Button
              variant={dictating ? 'danger' : 'secondary'}
              icon={dictating ? 'x' : 'bolt'}
              onClick={handleToggleDictation}
            >
              {dictating ? 'Ouvindo... toque para parar' : 'Ditar observação'}
            </Button>
          ) : (
            <span class="field-hint">Ditado por voz indisponível neste navegador.</span>
          )}
        </div>

        {currentPhotos.length > 0 && (
          <div class="guided-thumb-strip">
            {currentPhotos.slice(0, 6).map((p) => (
              <div class="guided-thumb-box" key={p.id}>
                <VehiclePhoto mediaId={p.id} alt={p.description || current.name} variant="thumb" />
              </div>
            ))}
          </div>
        )}

        <Field label="Observações deste item">
          <div onBlurCapture={() => void handleSaveNotes()}>
            <TextArea
              rows={3}
              value={notesDraft}
              onInput={setNotesDraft}
              placeholder="Anote detalhes observados, folgas, ruídos ou peças a conferir..."
            />
          </div>
        </Field>

        {guidedFeedback && <Alert tone="info">{guidedFeedback}</Alert>}

        <div class="guided-nav-row">
          <Button
            variant="secondary"
            icon="left"
            disabled={safeIndex === 0 || saving}
            onClick={() => {
              void handleSaveNotes();
              setIndex((i) => Math.max(0, i - 1));
            }}
          >
            Anterior
          </Button>
          <a class="btn btn-ghost btn-sm" href={`#/inspecao/item/${current.id}`}>
            Detalhes completos
          </a>
          <Button
            variant="primary"
            disabled={safeIndex >= items.length - 1 || saving}
            onClick={() => {
              void handleSaveNotes();
              setIndex((i) => Math.min(items.length - 1, i + 1));
            }}
          >
            Próximo <Icon name="right" size={16} />
          </Button>
        </div>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Lista de itens de uma categoria com opções técnicas dinâmicas       */
/* ------------------------------------------------------------------ */

function InspectionCategoryView({
  category,
  items,
  mediaCountByItem,
  urlQuery,
}: {
  category: InspectionCategory;
  items: InspectionItem[];
  mediaCountByItem: Map<string, number>;
  urlQuery?: URLSearchParams;
}) {
  const { vehicle } = useApp();
  const [query, setQuery] = useState('');
  const [healthFilter, setHealthFilter] = useState<InspectionHealthFilter>('');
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

  const prog = useMemo(() => computeCategoryProgress(items, category.key), [items, category.key]);
  const uninspectedItems = useMemo(
    () => items.filter((i) => classifyInspectionItem(i, category.key).bucket === 'uninspected'),
    [items, category.key],
  );
  const [optimisticMap, setOptimisticMap] = useState<Record<string, InspectionItem>>({});
  const latestItemRef = useRef<Map<string, InspectionItem>>(new Map());
  const toggleChainRef = useRef<Map<string, Promise<void>>>(new Map());

  // Clear optimistic overrides once persisted items refresh with equal or newer updatedAt
  useEffect(() => {
    setOptimisticMap((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      let changed = false;
      const next: Record<string, InspectionItem> = {};
      for (const id of keys) {
        const opt = prev[id];
        const persisted = items.find((i) => i.id === id);
        if (persisted && persisted.updatedAt >= opt.updatedAt) {
          changed = true;
          latestItemRef.current.delete(id);
        } else {
          next[id] = opt;
        }
      }
      return changed ? next : prev;
    });
  }, [items]);

  const displayItems = useMemo(
    () => items.map((it) => optimisticMap[it.id] ?? it),
    [items, optimisticMap],
  );

  async function handleBulkMarkOk() {
    setBulkBusy(true);
    try {
      const today = todayISO();
      for (const it of uninspectedItems) {
        const { definition } = getDiagnosticOptionsForItem(it.name, category.key);
        await saveInspectionItem(
          {
            ...it,
            diagnostics: [definition.normal],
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
    () => filterInspectionItems(displayItems, { query, health: healthFilter, priority: priorityFilter }),
    [displayItems, query, healthFilter, priorityFilter],
  );
  useSearchHighlight(
    urlQuery,
    () => {
      setQuery('');
      setHealthFilter('');
      setPriorityFilter('');
    },
    { ready: filtered.length > 0 },
  );

  async function handleToggleDiagnostic(item: InspectionItem, option: string) {
    const { definition } = getDiagnosticOptionsForItem(item.name, category.key);
    const currentItem = latestItemRef.current.get(item.id) ?? item;
    const currentDiag = sanitizeDiagnostics(readItemDiagnostics(currentItem), definition);
    const nextDiagnostics = toggleDiagnosticOption(currentDiag, option, definition);
    const nextStatus = deriveStatusFromDiagnostics(nextDiagnostics, definition, 'nao-avaliado');
    const optimisticUpdatedAt = new Date().toISOString();
    const optimisticNext: InspectionItem = {
      ...currentItem,
      diagnostics: nextDiagnostics,
      status: nextStatus,
      inspectedAt: nextDiagnostics.length > 0 ? currentItem.inspectedAt || todayISO() : currentItem.inspectedAt,
      updatedAt: optimisticUpdatedAt,
    };

    latestItemRef.current.set(item.id, optimisticNext);
    setOptimisticMap((prev) => ({ ...prev, [item.id]: optimisticNext }));

    const prevChain = toggleChainRef.current.get(item.id) ?? Promise.resolve();
    const nextChain = prevChain
      .catch(() => {})
      .then(async () => {
        const persisted = (await getOne<InspectionItem>('inspectionItems', item.id)) ?? currentItem;
        const baseDiag = sanitizeDiagnostics(readItemDiagnostics(persisted), definition);
        const computedDiag = toggleDiagnosticOption(baseDiag, option, definition);
        const computedStatus = deriveStatusFromDiagnostics(computedDiag, definition, 'nao-avaliado');
        const saved = await saveInspectionItem({
          ...persisted,
          diagnostics: computedDiag,
          status: computedStatus,
          inspectedAt: computedDiag.length > 0 ? persisted.inspectedAt || todayISO() : persisted.inspectedAt,
        });
        latestItemRef.current.set(item.id, saved);
        setOptimisticMap((prev) => ({ ...prev, [item.id]: saved }));
      });
    toggleChainRef.current.set(item.id, nextChain);
    await nextChain;
  }

  async function handleClearDiagnostic(item: InspectionItem) {
    const prevChain = toggleChainRef.current.get(item.id) ?? Promise.resolve();
    const optimisticNext: InspectionItem = {
      ...item,
      diagnostics: [],
      status: 'nao-avaliado',
      updatedAt: new Date().toISOString(),
    };
    latestItemRef.current.set(item.id, optimisticNext);
    setOptimisticMap((prev) => ({ ...prev, [item.id]: optimisticNext }));
    const nextChain = prevChain
      .catch(() => {})
      .then(async () => {
        const persisted = (await getOne<InspectionItem>('inspectionItems', item.id)) ?? item;
        const saved = await saveInspectionItem({
          ...persisted,
          diagnostics: [],
          status: 'nao-avaliado',
        });
        latestItemRef.current.set(item.id, saved);
        setOptimisticMap((prev) => ({ ...prev, [item.id]: saved }));
      });
    toggleChainRef.current.set(item.id, nextChain);
    await nextChain;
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
        subtitle={category.description || 'Selecione a condição íntegra (1ª opção) ou uma ou mais anomalias reais.'}
        back="#/inspecao"
        actions={
          <div class="row-wrap">
            {uninspectedItems.length > 0 && (
              <Button variant="subtle" size="sm" icon="check" onClick={() => setBulkOkOpen(true)}>
                Marcar {uninspectedItems.length} como íntegros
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
          <Badge tone="success">{prog.ok} íntegro(s)</Badge>
          <Badge tone="warning">{prog.issues} com anomalia</Badge>
          {prog.wishes > 0 && <Badge tone="purple">{prog.wishes} melhoria(s) desejada(s)</Badge>}
          {items.length - prog.applicable > 0 && (
            <Badge tone="muted">{items.length - prog.applicable} não se aplica</Badge>
          )}
        </div>
      </Card>

      <div class="toolbar insp-toolbar">
        <SearchInput value={query} onInput={setQuery} placeholder="Buscar item ou diagnóstico nesta categoria…" />
        <Select<InspectionHealthFilter>
          value={healthFilter}
          onChange={setHealthFilter}
          placeholder="Todas as situações"
          options={HEALTH_FILTER_OPTIONS}
          aria-label="Filtrar por situação"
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
          <VirtualList
            items={filtered}
            getItemKey={(item) => item.id}
            class="insp-item-table"
            ariaLabel="Itens da categoria"
            estimateSize={156}
            scrollToId={urlQuery?.get('highlight') || null}
            renderItem={(item) => {
              const mCount = mediaCountByItem.get(item.id) ?? 0;
              const cls = classifyInspectionItem(item, category.key);
              const selected = cls.diagnostics;
              return (
                <div
                  data-search-id={item.id}
                  class={`insp-item-card-row ${cls.bucket === 'issue' ? 'is-issue' : cls.bucket === 'ok' ? 'is-ok' : ''}`}
                >
                  <div class="insp-item-top">
                    <a class="insp-item-main" href={`#/inspecao/item/${item.id}`}>
                      <div class="insp-item-title">
                        <span>{item.name}</span>
                        {item.conditional && <Badge tone="muted">Se equipado</Badge>}
                        {item.custom && <Badge tone="info">Custom</Badge>}
                      </div>
                      {item.hint && <p class="insp-item-hint">{item.hint}</p>}
                    </a>

                    <div class="insp-item-top-end">
                      {item.priority && <OptionBadge options={PRIORITY} value={item.priority} />}
                      <Badge tone={cls.badgeTone}>{cls.badgeLabel}</Badge>
                      <a class="btn btn-secondary btn-sm" href={`#/inspecao/item/${item.id}`}>
                        Detalhes
                      </a>
                    </div>
                  </div>

                  {cls.isLegacy && (
                    <div class="diag-legacy-note">
                      <Icon name="info" size={13} />
                      <span>
                        Avaliação anterior salva: <strong>{formatItemDiagnosisSummary(item, category.key)}</strong>. Selecione uma opção técnica abaixo para detalhar.
                      </span>
                    </div>
                  )}

                  <DiagnosticChipGroup
                    itemName={item.name}
                    categoryKey={category.key}
                    selected={selected}
                    compact
                    onToggle={(opt) => handleToggleDiagnostic(item, opt)}
                    onClear={selected.length > 0 ? () => handleClearDiagnostic(item) : undefined}
                  />

                  {(item.estimatedCost !== null || mCount > 0 || item.notes.trim()) && (
                    <div class="insp-item-meta">
                      {item.estimatedCost !== null && (
                        <span class="muted tabular">Est.: {formatBRL(item.estimatedCost)}</span>
                      )}
                      {mCount > 0 && (
                        <span class="muted">
                          <Icon name="camera" size={13} /> {mCount} mídia(s)
                        </span>
                      )}
                      {item.notes.trim() && (
                        <span class="muted insp-item-note-preview">Obs.: {item.notes.trim()}</span>
                      )}
                    </div>
                  )}
                </div>
              );
            }}
          />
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
        title="Marcar itens não avaliados como íntegros?"
        message={`Os ${uninspectedItems.length} item(ns) ainda não avaliados em "${category.name}" receberão a condição técnica íntegra padrão (1ª opção de cada item). Itens já avaliados não serão alterados.`}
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

  const { definition } = useMemo(
    () => getDiagnosticOptionsForItem(draft.name, category?.key),
    [draft.name, category?.key],
  );
  const selectedDiagnostics = useMemo(
    () => sanitizeDiagnostics(readItemDiagnostics(draft), definition),
    [draft.diagnostics, definition],
  );
  const cls = useMemo(() => classifyInspectionItem(draft, category?.key), [draft, category?.key]);

  function patch<K extends keyof InspectionItem>(key: K, value: InspectionItem[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    setFeedback(null);
  }

  function handleToggleDetailDiagnostic(option: string) {
    setDraft((prev) => {
      const cur = sanitizeDiagnostics(readItemDiagnostics(prev), definition);
      const nextDiag = toggleDiagnosticOption(cur, option, definition);
      const nextStatus = deriveStatusFromDiagnostics(nextDiag, definition, 'nao-avaliado');
      return {
        ...prev,
        diagnostics: nextDiag,
        status: nextStatus,
        inspectedAt: nextDiag.length > 0 ? prev.inspectedAt || todayISO() : prev.inspectedAt,
      };
    });
    setFeedback(null);
  }

  function handleClearDetailDiagnostic() {
    setDraft((d) => ({
      ...d,
      diagnostics: [],
      status: 'nao-avaliado',
    }));
    setFeedback(null);
  }

  function handleSpecialWorkflowChange(val: SpecialWorkflowStatus) {
    if (!val) {
      setDraft((d) => {
        const cur = sanitizeDiagnostics(readItemDiagnostics(d), definition);
        return {
          ...d,
          diagnostics: cur,
          status: deriveStatusFromDiagnostics(cur, definition, 'nao-avaliado'),
        };
      });
      return;
    }
    if (val === 'nao-aplicavel') {
      setDraft((d) => ({ ...d, diagnostics: [], status: 'nao-aplicavel' }));
    } else if (val === 'concluido') {
      setDraft((d) => ({ ...d, diagnostics: [definition.normal], status: 'concluido' }));
    } else {
      patch('status', val);
    }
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
        diagnostics: selectedDiagnostics,
        inspectedAt:
          draft.inspectedAt ||
          (selectedDiagnostics.length > 0 || draft.status !== 'nao-avaliado' ? todayISO() : ''),
      });
      setDraft(next);
      setFeedback({ tone: 'success', text: 'Diagnóstico e alterações salvos localmente.' });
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
  const selectedPriorityInfo = PRIORITY.find((p) => p.value === draft.priority);
  const specialWorkflowValue: SpecialWorkflowStatus = isSpecialWorkflow(draft.status) ? draft.status : '';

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
            <Badge tone={cls.badgeTone}>{cls.badgeLabel}</Badge>
            {draft.priority && <OptionBadge options={PRIORITY} value={draft.priority} />}
          </div>
        }
      />

      {(item.hint || item.conditional) && (
        <Alert tone="info" class="mb" title={item.conditional ? 'Item opcional (se equipado)' : 'O que verificar'}>
          {item.hint || 'Se o seu veículo não possui este equipamento, marque "Não se aplica" em situação complementar.'}
        </Alert>
      )}

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <div class="insp-detail-grid">
        <form onSubmit={handleSave} class="stack">
          <Card
            title="Diagnóstico técnico deste item"
            subtitle="Selecione a 1ª opção para estado íntegro ou marque uma ou mais condições reais de desgaste/defeito."
            icon="checkCircle"
          >
            {cls.isLegacy && (
              <Alert tone="info" class="mb-sm">
                Este item possui uma avaliação anterior (<strong>{formatItemDiagnosisSummary(draft, category?.key)}</strong>). Escolha abaixo o diagnóstico técnico específico e salve.
              </Alert>
            )}

            <DiagnosticChipGroup
              itemName={draft.name}
              categoryKey={category?.key}
              selected={selectedDiagnostics}
              onToggle={handleToggleDetailDiagnostic}
              onClear={selectedDiagnostics.length > 0 ? handleClearDetailDiagnostic : undefined}
            />

            <div class="form-grid mt">
              {item.custom && (
                <Field label="Nome do item" full>
                  <TextInput value={draft.name} onInput={(v) => patch('name', v)} />
                </Field>
              )}
              <Field
                label="Situação complementar (opcional)"
                hint="Deixe automático para derivar do diagnóstico técnico acima."
              >
                <Select<SpecialWorkflowStatus>
                  value={specialWorkflowValue}
                  onChange={handleSpecialWorkflowChange}
                  placeholder="Automático pelo diagnóstico"
                  options={SPECIAL_WORKFLOW_OPTIONS}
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
              <Field label="Descrição complementar (opcional)" full>
                <TextArea
                  value={draft.description}
                  onInput={(v) => patch('description', v)}
                  rows={2}
                  placeholder="Detalhe localização exata, lado (esquerdo/direito) ou contexto adicional…"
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
                Nenhuma alteração registrada ainda. O histórico começa quando você alterar diagnóstico,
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
