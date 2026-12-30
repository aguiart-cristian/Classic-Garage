import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  COMPATIBILITY,
  EXPENSE_CATEGORY,
  PRIORITY,
  PURCHASE_STATUS,
  labelOf,
} from '../data/options';
import {
  PRODUCT_CATEGORIES,
  SPEC_TEMPLATES,
  createSpecsFromTemplate,
  isSafetySensitiveCategory,
} from '../data/productTemplates';
import {
  createExpenseFromPurchase,
  deleteProductCategory,
  deleteProductComparison,
  deletePurchase,
  newProductCategory,
  newProductComparison,
  newPurchase,
  saveProductCategory,
  saveProductComparison,
  savePurchase,
} from '../db/repo';
import {
  buildComparisonMatrix,
  computePriceHistoryStats,
  filterAndSortProducts,
  findLinkedExpense,
  totalEstimatedProductCents,
  type ProductSort,
} from '../lib/products';
import { formatBRL, formatDate, todayISO, uid } from '../lib/utils';
import { extractDocumentFromImage } from '../services/documentExtract';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  Compatibility,
  Expense,
  ExpenseCategory,
  FinanceAccount,
  MaintenanceRecord,
  MediaRecord,
  PriceObservation,
  ProductCategory,
  ProductComparison,
  ProductSpec,
  ProjectItem,
  Purchase,
  PurchaseStatus,
} from '../types';
import { Icon } from '../components/Icon';
import { MediaAttachments } from '../components/MediaAttachments';
import { VehiclePhoto } from '../components/VehiclePhoto';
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
  IconButton,
  Modal,
  MoneyInput,
  OptionBadge,
  PageHeader,
  SearchInput,
  Select,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';

type ProductsTab = 'catalogo' | 'comparar' | 'categorias';

export function ProductsPage({ routeParts, query }: { routeParts: string[]; query: URLSearchParams }) {
  const sub = routeParts[1] || '';
  const { vehicle } = useApp();

  const products = useCollection<Purchase>('purchases', vehicle.id);
  const customCategories = useCollection<ProductCategory>('productCategories', vehicle.id);
  const savedComparisons = useCollection<ProductComparison>('productComparisons', vehicle.id);
  const projects = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const accounts = useCollection<FinanceAccount>('financeAccounts', vehicle.id);
  const allMedia = useCollection<MediaRecord>('media', vehicle.id);

  const categoryOptions = useMemo(() => {
    const presets = PRODUCT_CATEGORIES.map((c) => ({ value: c.value, label: c.label }));
    const custom = customCategories.map((c) => ({ value: c.id, label: `${c.name} (personalizada)` }));
    return [...presets, ...custom];
  }, [customCategories]);

  if (sub === 'novo') {
    const projectItemId = query.get('projectId') || '';
    return (
      <ProductEditor
        isNew
        initial={newPurchase(vehicle.id, { projectItemId })}
        categoryOptions={categoryOptions}
        projects={projects}
        maintenance={maintenance}
        expenses={expenses}
        accounts={accounts}
      />
    );
  }

  if (sub) {
    const existing = products.find((p) => p.id === sub);
    if (!existing) {
      return (
        <>
          <PageHeader title="Produto" back="#/comparar" icon="compare" />
          <EmptyState
            icon="search"
            title="Produto não encontrado"
            text="Este produto pode ter sido removido."
            action={
              <a class="btn btn-primary btn-sm" href="#/comparar">
                Voltar a Comparar produtos
              </a>
            }
          />
        </>
      );
    }
    return (
      <ProductEditor
        isNew={false}
        initial={existing}
        categoryOptions={categoryOptions}
        projects={projects}
        maintenance={maintenance}
        expenses={expenses}
        accounts={accounts}
      />
    );
  }

  return (
    <ProductsOverview
      products={products}
      customCategories={customCategories}
      savedComparisons={savedComparisons}
      categoryOptions={categoryOptions}
      projects={projects}
      allMedia={allMedia}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Visão geral: Catálogo, Comparação (até 3) e Categorias              */
/* ------------------------------------------------------------------ */

function ProductsOverview({
  products,
  customCategories,
  savedComparisons,
  categoryOptions,
  projects,
  allMedia,
}: {
  products: Purchase[];
  customCategories: ProductCategory[];
  savedComparisons: ProductComparison[];
  categoryOptions: { value: string; label: string }[];
  projects: ProjectItem[];
  allMedia: MediaRecord[];
}) {
  const { vehicle } = useApp();
  const [tab, setTab] = useState<ProductsTab>('catalogo');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'danger' | 'info'; text: string } | null>(null);

  // Filtros
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<PurchaseStatus | ''>('');
  const [compatFilter, setCompatFilter] = useState<Compatibility | ''>('');
  const [sellerFilter, setSellerFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [minPrice, setMinPrice] = useState<number | null>(null);
  const [maxPrice, setMaxPrice] = useState<number | null>(null);
  const [sort, setSort] = useState<ProductSort>('recent');
  const [showFilters, setShowFilters] = useState(false);

  // Salvar comparação
  const [cmpTitle, setCmpTitle] = useState('');
  const [cmpNotes, setCmpNotes] = useState('');
  const [cmpProjectId, setCmpProjectId] = useState('');

  // Categoria personalizada
  const [newCatName, setNewCatName] = useState('');
  const [catError, setCatError] = useState<string | null>(null);

  // Modal rápido em duas camadas (Novo / Editar produto)
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickDraft, setQuickDraft] = useState<Purchase | null>(null);
  const [quickIsNew, setQuickIsNew] = useState(true);
  const [quickDetailsOpen, setQuickDetailsOpen] = useState(false);
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickScanning, setQuickScanning] = useState(false);
  const [quickScanNotice, setQuickScanNotice] = useState<{ tone: 'info' | 'warning'; text: string } | null>(null);
  const quickScanRef = useRef<HTMLInputElement>(null);

  function openQuickNew() {
    setQuickIsNew(true);
    setQuickDraft(newPurchase(vehicle.id));
    setQuickDetailsOpen(false);
    setQuickError(null);
    setQuickScanNotice(null);
    setQuickOpen(true);
  }

  function openQuickEdit(product: Purchase) {
    setQuickIsNew(false);
    setQuickDraft({ ...product });
    setQuickDetailsOpen(false);
    setQuickError(null);
    setQuickScanNotice(null);
    setQuickOpen(true);
  }

  async function handleQuickScan(files: FileList | null) {
    const file = files?.[0];
    if (!file || !quickDraft) return;
    setQuickScanning(true);
    setQuickScanNotice(null);
    setQuickError(null);
    try {
      const res = await extractDocumentFromImage(file, 'product');
      if (!res.ok) {
        setQuickScanNotice({ tone: 'warning', text: res.reason });
        return;
      }
      const d = res.data;
      setQuickDraft((prev) =>
        prev
          ? {
              ...prev,
              name: d.name || prev.name,
              category: d.productCategoryKey || prev.category,
              price: d.amountCents !== null ? d.amountCents : prev.price,
              store: d.store || prev.store,
              priceDate: d.date || prev.priceDate || todayISO(),
            }
          : prev,
      );
      setQuickScanNotice({
        tone: 'info',
        text: 'Dados preenchidos a partir da imagem — revise antes de salvar.',
      });
    } finally {
      setQuickScanning(false);
      if (quickScanRef.current) quickScanRef.current.value = '';
    }
  }

  async function handleQuickSave(e: Event) {
    e.preventDefault();
    if (!quickDraft) return;
    if (!quickDraft.name.trim()) {
      setQuickError('Informe o nome do produto.');
      return;
    }
    setQuickSaving(true);
    setQuickError(null);
    try {
      await savePurchase({
        ...quickDraft,
        name: quickDraft.name.trim(),
        brand: quickDraft.brand.trim(),
        model: quickDraft.model.trim(),
        store: quickDraft.store.trim(),
        url: quickDraft.url.trim(),
        notes: quickDraft.notes.trim(),
        priceDate: quickDraft.price !== null ? quickDraft.priceDate || todayISO() : quickDraft.priceDate,
      });
      setQuickOpen(false);
      setQuickDraft(null);
      setFeedback({
        tone: 'success',
        text: quickIsNew ? 'Produto cadastrado no catálogo.' : 'Produto atualizado.',
      });
    } catch (err) {
      setQuickError((err as Error).message || 'Não foi possível salvar o produto.');
    } finally {
      setQuickSaving(false);
    }
  }

  const catLabelMap = useMemo(() => new Map(categoryOptions.map((c) => [c.value, c.label])), [categoryOptions]);
  const projMap = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects]);

  const firstMediaByProduct = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of allMedia) {
      if (m.kind !== 'image') continue;
      for (const r of m.refs) {
        if (r.startsWith('purchase:')) {
          const pid = r.slice('purchase:'.length);
          if (!map.has(pid)) map.set(pid, m.id);
        }
      }
    }
    return map;
  }, [allMedia]);

  const filtered = useMemo(
    () =>
      filterAndSortProducts(
        products,
        {
          query: search,
          category: catFilter,
          status: statusFilter,
          compatibility: compatFilter,
          seller: sellerFilter,
          projectItemId: projectFilter,
          minPriceCents: minPrice,
          maxPriceCents: maxPrice,
        },
        sort,
      ),
    [products, search, catFilter, statusFilter, compatFilter, sellerFilter, projectFilter, minPrice, maxPrice, sort],
  );

  const selectedProducts = useMemo(
    () => selectedIds.map((id) => products.find((p) => p.id === id)).filter((p): p is Purchase => !!p),
    [selectedIds, products],
  );

  const specMatrix = useMemo(() => buildComparisonMatrix(selectedProducts), [selectedProducts]);

  function toggleCompare(id: string) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) {
        setFeedback({ tone: 'info', text: 'Você pode comparar no máximo 3 produtos por vez.' });
        return prev;
      }
      return [...prev, id];
    });
  }

  async function handleSaveComparison() {
    if (selectedProducts.length < 2) {
      setFeedback({ tone: 'warning', text: 'Selecione ao menos 2 produtos para salvar uma comparação.' });
      return;
    }
    await saveProductComparison(
      newProductComparison(vehicle.id, {
        title: cmpTitle.trim() || selectedProducts.map((p) => p.name).join(' × '),
        productIds: selectedProducts.map((p) => p.id),
        projectItemId: cmpProjectId,
        notes: cmpNotes.trim(),
      }),
    );
    setCmpTitle('');
    setCmpNotes('');
    setFeedback({ tone: 'success', text: 'Comparação salva localmente.' });
  }

  async function handleCreateCategory() {
    setCatError(null);
    try {
      await saveProductCategory(newProductCategory(vehicle.id, newCatName));
      setNewCatName('');
      setFeedback({ tone: 'success', text: 'Categoria personalizada adicionada.' });
    } catch (err) {
      setCatError((err as Error).message || 'Erro ao salvar categoria.');
    }
  }

  const countStatus = (st: PurchaseStatus[]) => products.filter((p) => st.includes(p.status)).length;
  const hasFilters = !!(search || catFilter || statusFilter || compatFilter || sellerFilter || projectFilter || minPrice !== null || maxPrice !== null);

  return (
    <>
      <PageHeader
        icon="compare"
        title="Comparar produtos"
        subtitle="Pesquise, organize, compare até 3 opções lado a lado e registre histórico de preços localmente."
        actions={
          <div class="row-wrap">
            {selectedProducts.length >= 2 && (
              <Button variant="subtle" size="sm" icon="compare" onClick={() => setTab('comparar')}>
                Comparar ({selectedProducts.length}/3)
              </Button>
            )}
            <Button variant="primary" size="sm" icon="plus" onClick={openQuickNew}>
              Novo produto
            </Button>
          </div>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      {products.length > 0 && (
        <div class="row-wrap mb">
          {countStatus(['pesquisando', 'desejado']) > 0 && (
            <Badge tone="info">{countStatus(['pesquisando', 'desejado'])} pesquisando</Badge>
          )}
          {countStatus(['verificar-compatibilidade', 'aguardando-orcamento']) > 0 && (
            <Badge tone="warning">{countStatus(['verificar-compatibilidade', 'aguardando-orcamento'])} aguardando verificação</Badge>
          )}
          {countStatus(['escolhido', 'aguardando']) > 0 && (
            <Badge tone="accent">{countStatus(['escolhido', 'aguardando'])} selecionado(s)</Badge>
          )}
          {countStatus(['comprado']) > 0 && (
            <Badge tone="success">{countStatus(['comprado'])} comprado(s)</Badge>
          )}
          {countStatus(['instalado']) > 0 && (
            <Badge tone="success">{countStatus(['instalado'])} instalado(s)</Badge>
          )}
          {countStatus(['desistido']) > 0 && (
            <Badge tone="muted">{countStatus(['desistido'])} descartado(s)</Badge>
          )}
          {products.filter((p) => !!p.projectItemId).length > 0 && (
            <Badge tone="purple">{products.filter((p) => !!p.projectItemId).length} vinculado(s) a projeto</Badge>
          )}
        </div>
      )}

      <Tabs<ProductsTab>
        value={tab}
        onChange={setTab}
        class="mb"
        tabs={[
          { value: 'catalogo', label: 'Catálogo', icon: 'list', count: products.length },
          { value: 'comparar', label: 'Comparar (até 3)', icon: 'compare', count: selectedProducts.length },
          { value: 'categorias', label: 'Categorias personalizadas', icon: 'tag', count: customCategories.length },
        ]}
      />

      {/* -------------------- ABA: CATÁLOGO -------------------- */}
      {tab === 'catalogo' && (
        <>
          <div class="stack mb">
            <div class="toolbar insp-toolbar" style={{ marginBottom: 0 }}>
              <SearchInput value={search} onInput={setSearch} placeholder="Buscar nome, marca, modelo, SKU ou spec…" />
              <Select
                value={catFilter}
                onChange={setCatFilter}
                placeholder="Todas as categorias"
                options={categoryOptions}
                aria-label="Filtrar por categoria"
              />
              <Select
                value={statusFilter}
                onChange={setStatusFilter}
                placeholder="Todos os status"
                options={PURCHASE_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                aria-label="Filtrar por status"
              />
              <Select<ProductSort>
                value={sort}
                onChange={setSort}
                options={[
                  { value: 'recent', label: 'Mais recentes' },
                  { value: 'updated', label: 'Atualizados recentemente' },
                  { value: 'price-asc', label: 'Menor preço' },
                  { value: 'price-desc', label: 'Maior preço' },
                  { value: 'name', label: 'Nome (A–Z)' },
                ]}
                aria-label="Ordenar produtos"
              />
              <Button variant="ghost" size="sm" icon={showFilters ? 'up' : 'filter'} onClick={() => setShowFilters(!showFilters)}>
                Filtros
              </Button>
              {hasFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon="x"
                  onClick={() => {
                    setSearch('');
                    setCatFilter('');
                    setStatusFilter('');
                    setCompatFilter('');
                    setSellerFilter('');
                    setProjectFilter('');
                    setMinPrice(null);
                    setMaxPrice(null);
                  }}
                >
                  Limpar
                </Button>
              )}
            </div>

            {showFilters && (
              <Card>
                <div class="form-grid">
                  <Field label="Compatibilidade">
                    <Select
                      value={compatFilter}
                      onChange={setCompatFilter}
                      placeholder="Qualquer"
                      options={COMPATIBILITY.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                  <Field label="Loja / vendedor">
                    <TextInput value={sellerFilter} onInput={setSellerFilter} placeholder="Filtrar por loja" />
                  </Field>
                  <Field label="Tarefa do projeto">
                    <Select
                      value={projectFilter}
                      onChange={setProjectFilter}
                      placeholder="Todas"
                      options={projects.map((p) => ({ value: p.id, label: p.title }))}
                    />
                  </Field>
                  <div class="form-grid">
                    <Field label="Preço mínimo">
                      <MoneyInput value={minPrice} onChange={setMinPrice} />
                    </Field>
                    <Field label="Preço máximo">
                      <MoneyInput value={maxPrice} onChange={setMaxPrice} />
                    </Field>
                  </div>
                </div>
              </Card>
            )}
          </div>

          {filtered.length === 0 ? (
            <Card>
              <EmptyState
                icon="compare"
                title={products.length === 0 ? 'Nenhum produto cadastrado' : 'Nenhum produto encontrado'}
                text={
                  products.length === 0
                    ? 'Cadastre opções de multimídia, som, pneus, rodas, peças ou acessórios manualmente — funciona 100% offline.'
                    : 'Limpe ou ajuste os filtros.'
                }
                action={
                  <Button variant="primary" size="sm" icon="plus" onClick={openQuickNew}>
                    Cadastrar primeiro produto
                  </Button>
                }
              />
            </Card>
          ) : (
            <div class="category-grid">
              {filtered.map((p) => {
                const total = totalEstimatedProductCents(p);
                const imgId = firstMediaByProduct.get(p.id) ?? null;
                const isSelected = selectedIds.includes(p.id);
                return (
                  <Card key={p.id} class="stack-sm">
                    <div class="product-card-top">
                      <a href={`#/comparar/${p.id}`} class="product-thumb">
                        <VehiclePhoto mediaId={imgId} alt={p.name} variant="thumb" />
                      </a>
                      <div class="item-row-main">
                        <a href={`#/comparar/${p.id}`} class="product-card-title">
                          {p.chosen && <Icon name="star" size={14} class="text-warning" />}
                          {p.name}
                        </a>
                        <div class="item-row-sub">
                          {[p.brand, p.model].filter(Boolean).join(' ') || 'Marca/modelo não informado'}
                        </div>
                        {p.category && (
                          <span class="field-hint">{catLabelMap.get(p.category) || p.category}</span>
                        )}
                      </div>
                    </div>

                    <div class="row-wrap">
                      <OptionBadge options={PURCHASE_STATUS} value={p.status} />
                      <OptionBadge options={COMPATIBILITY} value={p.compatibility} />
                    </div>

                    <div class="product-price-box tabular">
                      <strong>{total !== null ? formatBRL(total) : 'Preço não informado'}</strong>
                      {p.shippingCost ? <span class="field-hint">Inclui frete {formatBRL(p.shippingCost)}</span> : null}
                      {p.store && <span class="field-hint">{p.store}</span>}
                    </div>

                    {p.projectItemId && projMap.get(p.projectItemId) && (
                      <span class="field-hint">Projeto: {projMap.get(p.projectItemId)}</span>
                    )}

                    <div class="row-wrap mt-sm" style={{ justifyContent: 'space-between' }}>
                      <Checkbox
                        checked={isSelected}
                        onChange={() => toggleCompare(p.id)}
                        label="Comparar"
                      />
                      <div class="row-wrap" style={{ gap: '6px' }}>
                        <Button variant="ghost" size="sm" icon="edit" onClick={() => openQuickEdit(p)}>
                          Editar
                        </Button>
                        <a class="btn btn-secondary btn-sm" href={`#/comparar/${p.id}`}>
                          Abrir
                        </a>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* -------------------- ABA: COMPARAÇÃO (ATÉ 3) -------------------- */}
      {tab === 'comparar' && (
        <div class="stack">
          <Alert tone="info" title="Comparação objetiva (sem vencedor automático)">
            Especificações ausentes são exibidas como <strong>"Não informado"</strong>. Unidades
            diferentes são sinalizadas para evitar comparações inválidas. Preços refletem apenas os
            registros feitos por você.
          </Alert>

          {selectedProducts.length === 0 ? (
            <Card>
              <EmptyState
                icon="compare"
                title="Selecione de 1 a 3 produtos para comparar"
                text="Volte ao Catálogo e marque a caixa Comparar nos produtos desejados."
                action={
                  <Button variant="primary" size="sm" onClick={() => setTab('catalogo')}>
                    Ir para o Catálogo
                  </Button>
                }
              />
            </Card>
          ) : (
            <>
              <Card padded={false}>
                <div class="compare-table-wrap">
                  <table class="compare-table">
                    <thead>
                      <tr>
                        <th>Atributo</th>
                        {selectedProducts.map((p) => (
                          <th key={p.id}>
                            <div class="compare-head-cell">
                              <a href={`#/comparar/${p.id}`}>{p.name}</a>
                              <IconButton icon="x" size="sm" label={`Remover ${p.name}`} onClick={() => toggleCompare(p.id)} />
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ['Marca', (p: Purchase) => p.brand || 'Não informado'],
                        ['Modelo', (p: Purchase) => p.model || 'Não informado'],
                        ['Categoria', (p: Purchase) => (p.category ? catLabelMap.get(p.category) || p.category : 'Não informado')],
                        ['Preço', (p: Purchase) => (p.price !== null ? formatBRL(p.price) : 'Não informado')],
                        ['Frete', (p: Purchase) => (p.shippingCost !== null && p.shippingCost !== undefined ? formatBRL(p.shippingCost) : 'Não informado')],
                        ['Total estimado', (p: Purchase) => {
                          const t = totalEstimatedProductCents(p);
                          return t !== null ? formatBRL(t) : 'Não informado';
                        }],
                        ['Loja / vendedor', (p: Purchase) => p.store || 'Não informado'],
                        ['Compatibilidade', (p: Purchase) => labelOf(COMPATIBILITY, p.compatibility)],
                        ['Adaptações / instalação', (p: Purchase) => [p.adaptations, p.requiredModifications].filter(Boolean).join(' · ') || 'Não informado'],
                        ['Garantia', (p: Purchase) => p.warranty || 'Não informado'],
                        ['Vantagens', (p: Purchase) => p.pros || 'Não informado'],
                        ['Desvantagens', (p: Purchase) => p.cons || 'Não informado'],
                        ['Observações', (p: Purchase) => p.notes || 'Não informado'],
                      ].map(([label, getter]) => {
                        const fn = getter as (p: Purchase) => string;
                        const vals = selectedProducts.map(fn);
                        const diff = new Set(vals).size > 1;
                        return (
                          <tr key={label as string} class={diff ? 'compare-diff-row' : ''}>
                            <th scope="row">{label as string}</th>
                            {vals.map((v, i) => (
                              <td key={selectedProducts[i].id} data-label={selectedProducts[i].name}>
                                {v}
                              </td>
                            ))}
                          </tr>
                        );
                      })}

                      {specMatrix.map((row) => (
                        <tr key={row.key} class={row.hasDifference ? 'compare-diff-row' : ''}>
                          <th scope="row">
                            {row.label}
                            {row.unitMismatch && (
                              <div class="mt-sm">
                                <Badge tone="warning">Unidades distintas</Badge>
                              </div>
                            )}
                          </th>
                          {row.cells.map((cell, i) => (
                            <td key={selectedProducts[i].id} data-label={selectedProducts[i].name}>
                              {cell.missing ? <span class="muted">Não informado</span> : cell.display}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              {selectedProducts.length >= 2 && (
                <Card title="Salvar esta comparação" icon="bookmark">
                  <div class="form-grid">
                    <Field label="Título">
                      <TextInput value={cmpTitle} onInput={setCmpTitle} placeholder="Ex.: Opções de multimídia" />
                    </Field>
                    <Field label="Tarefa do projeto (opcional)">
                      <Select value={cmpProjectId} onChange={setCmpProjectId} placeholder="Nenhuma" options={projects.map((p) => ({ value: p.id, label: p.title }))} />
                    </Field>
                    <Field label="Notas" full>
                      <TextInput value={cmpNotes} onInput={setCmpNotes} placeholder="Motivo da comparação ou critérios" />
                    </Field>
                  </div>
                  <div class="form-actions mt">
                    <Button variant="primary" size="sm" icon="save" onClick={handleSaveComparison}>
                      Salvar comparação
                    </Button>
                  </div>
                </Card>
              )}
            </>
          )}

          {savedComparisons.length > 0 && (
            <Card title="Comparações salvas" icon="bookmark">
              <div class="item-list">
                {savedComparisons.map((cmp) => (
                  <div class="item-row" key={cmp.id}>
                    <div class="item-row-main">
                      <div class="item-row-title">{cmp.title}</div>
                      <div class="item-row-sub">
                        {cmp.productIds.length} produto(s)
                        {cmp.projectItemId && projMap.get(cmp.projectItemId) ? ` · ${projMap.get(cmp.projectItemId)}` : ''}
                      </div>
                    </div>
                    <div class="row-wrap">
                      <Button variant="secondary" size="sm" onClick={() => setSelectedIds(cmp.productIds)}>
                        Carregar
                      </Button>
                      <Button variant="ghost" size="sm" icon="trash" onClick={() => deleteProductComparison(cmp.id)}>
                        Excluir
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* -------------------- ABA: CATEGORIAS PERSONALIZADAS -------------------- */}
      {tab === 'categorias' && (
        <Card
          title="Categorias personalizadas de produtos"
          subtitle="Nenhuma categoria genérica 'Outros' é criada automaticamente."
          icon="tag"
        >
          {catError && <Alert tone="danger" class="mb-sm">{catError}</Alert>}
          <div class="row-wrap mb">
            <div style={{ flex: 1, minWidth: '200px' }}>
              <TextInput value={newCatName} onInput={setNewCatName} placeholder="Nome da nova categoria…" />
            </div>
            <Button variant="primary" size="sm" icon="plus" onClick={handleCreateCategory}>
              Adicionar categoria
            </Button>
          </div>

          {customCategories.length === 0 ? (
            <p class="muted">Nenhuma categoria personalizada criada ainda. As {PRODUCT_CATEGORIES.length} categorias automotivas padrão já estão disponíveis no cadastro.</p>
          ) : (
            <div class="item-list">
              {customCategories.map((c) => (
                <div class="item-row" key={c.id}>
                  <div class="item-row-title">{c.name}</div>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="trash"
                    onClick={async () => {
                      try {
                        await deleteProductCategory(c.id);
                      } catch (err) {
                        setFeedback({ tone: 'warning', text: (err as Error).message });
                      }
                    }}
                  >
                    Excluir
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Modal rápido em duas camadas: Novo / Editar produto */}
      <Modal
        open={quickOpen && !!quickDraft}
        size="md"
        title={quickIsNew ? 'Novo produto' : 'Editar produto'}
        subtitle="Preencha os dados essenciais ou use uma foto/print de anúncio."
        onClose={() => !quickSaving && setQuickOpen(false)}
        dismissable={!quickSaving}
        footer={
          <>
            <Button variant="ghost" onClick={() => setQuickOpen(false)} disabled={quickSaving}>
              Cancelar
            </Button>
            {!quickIsNew && quickDraft && (
              <a
                class="btn btn-secondary btn-sm"
                href={`#/comparar/${quickDraft.id}`}
                onClick={() => setQuickOpen(false)}
              >
                Abrir ficha completa
              </a>
            )}
            <Button variant="primary" type="submit" form="quick-product-form" icon="save" loading={quickSaving}>
              {quickIsNew ? 'Salvar produto' : 'Salvar alterações'}
            </Button>
          </>
        }
      >
        {quickDraft && (
          <form id="quick-product-form" class="stack" onSubmit={handleQuickSave}>
            <div class="ai-scan-bar">
              <div class="ai-scan-bar-copy">
                <strong>Preencher por foto ou print do anúncio</strong>
                <span>Envie um print para sugerir nome, preço, loja e categoria.</span>
              </div>
              <input
                ref={quickScanRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => void handleQuickScan((e.currentTarget as HTMLInputElement).files)}
              />
              <Button
                variant="secondary"
                size="sm"
                icon="camera"
                loading={quickScanning}
                disabled={quickSaving}
                onClick={() => quickScanRef.current?.click()}
              >
                {quickScanning ? 'Lendo imagem com IA...' : 'Ler foto ou print com IA'}
              </Button>
            </div>

            {quickScanNotice && <Alert tone={quickScanNotice.tone}>{quickScanNotice.text}</Alert>}
            {quickError && <Alert tone="danger">{quickError}</Alert>}

            {/* Camada 1: campos essenciais sempre visíveis */}
            <div class="form-grid">
              <Field label="Nome" htmlFor="qp-name" full>
                <TextInput
                  id="qp-name"
                  value={quickDraft.name}
                  onInput={(v) => setQuickDraft((d) => (d ? { ...d, name: v } : d))}
                  placeholder="Ex.: Pastilha de freio dianteira"
                  required
                  autoFocus
                />
              </Field>
              <Field label="Categoria" htmlFor="qp-cat">
                <Select
                  id="qp-cat"
                  value={quickDraft.category || ''}
                  onChange={(v) => setQuickDraft((d) => (d ? { ...d, category: v } : d))}
                  placeholder="Selecione…"
                  options={categoryOptions}
                />
              </Field>
              <Field label="Preço (R$)" htmlFor="qp-price">
                <MoneyInput
                  id="qp-price"
                  value={quickDraft.price}
                  onChange={(v) => setQuickDraft((d) => (d ? { ...d, price: v } : d))}
                  placeholder="0,00"
                />
              </Field>
              <Field label="Loja" htmlFor="qp-store">
                <TextInput
                  id="qp-store"
                  value={quickDraft.store}
                  onInput={(v) => setQuickDraft((d) => (d ? { ...d, store: v } : d))}
                  placeholder="Ex.: Mercado Livre, AutoZone…"
                />
              </Field>
              <Field label="Link (opcional)" htmlFor="qp-url">
                <TextInput
                  id="qp-url"
                  type="url"
                  value={quickDraft.url}
                  onInput={(v) => setQuickDraft((d) => (d ? { ...d, url: v } : d))}
                  placeholder="https://…"
                />
              </Field>
            </div>

            {/* Camada 2: detalhes técnicos e compatibilidade recolhidos por padrão */}
            <div>
              <button
                type="button"
                class="details-accordion-toggle"
                aria-expanded={quickDetailsOpen}
                onClick={() => setQuickDetailsOpen((v) => !v)}
              >
                <span>Detalhes técnicos e compatibilidade</span>
                <Icon name={quickDetailsOpen ? 'chevronUp' : 'chevronDown'} size={16} />
              </button>
              {quickDetailsOpen && (
                <div class="details-accordion-body">
                  <div class="form-grid">
                    <Field label="Marca">
                      <TextInput
                        value={quickDraft.brand}
                        onInput={(v) => setQuickDraft((d) => (d ? { ...d, brand: v } : d))}
                      />
                    </Field>
                    <Field label="Modelo">
                      <TextInput
                        value={quickDraft.model}
                        onInput={(v) => setQuickDraft((d) => (d ? { ...d, model: v } : d))}
                      />
                    </Field>
                    <Field label="Status">
                      <Select
                        value={quickDraft.status}
                        onChange={(v) => setQuickDraft((d) => (d ? { ...d, status: v } : d))}
                        options={PURCHASE_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                      />
                    </Field>
                    <Field label="Prioridade">
                      <Select
                        value={quickDraft.priority}
                        onChange={(v) => setQuickDraft((d) => (d ? { ...d, priority: v } : d))}
                        options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))}
                      />
                    </Field>
                    <Field label="Compatibilidade">
                      <Select
                        value={quickDraft.compatibility}
                        onChange={(v) => setQuickDraft((d) => (d ? { ...d, compatibility: v } : d))}
                        options={COMPATIBILITY.map((o) => ({ value: o.value, label: o.label }))}
                      />
                    </Field>
                    <Field label="Frete (opcional)">
                      <MoneyInput
                        value={quickDraft.shippingCost ?? null}
                        onChange={(v) => setQuickDraft((d) => (d ? { ...d, shippingCost: v } : d))}
                      />
                    </Field>
                    <Field label="Adaptações / compatibilidade" full>
                      <TextInput
                        value={quickDraft.adaptations}
                        onInput={(v) => setQuickDraft((d) => (d ? { ...d, adaptations: v } : d))}
                        placeholder="Ex.: Confirme ano/motorização ou necessidade de moldura"
                      />
                    </Field>
                    <Field label="Observações" full>
                      <TextArea
                        value={quickDraft.notes}
                        onInput={(v) => setQuickDraft((d) => (d ? { ...d, notes: v } : d))}
                        rows={2}
                      />
                    </Field>
                  </div>
                </div>
              )}
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Editor / detalhe de produto                                         */
/* ------------------------------------------------------------------ */

function ProductEditor({
  isNew,
  initial,
  categoryOptions,
  projects,
  maintenance,
  expenses,
  accounts,
}: {
  isNew: boolean;
  initial: Purchase;
  categoryOptions: { value: string; label: string }[];
  projects: ProjectItem[];
  maintenance: MaintenanceRecord[];
  expenses: Expense[];
  accounts: FinanceAccount[];
}) {
  const { vehicle } = useApp();
  const [draft, setDraft] = useState<Purchase>(initial);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'danger' | 'info'; text: string } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Especificações customizadas
  const [newSpecLabel, setNewSpecLabel] = useState('');
  const [newSpecValue, setNewSpecValue] = useState('');
  const [newSpecUnit, setNewSpecUnit] = useState('');

  // Histórico de preço
  const [phPrice, setPhPrice] = useState<number | null>(null);
  const [phShip, setPhShip] = useState<number | null>(null);
  const [phStore, setPhStore] = useState('');
  const [phDate, setPhDate] = useState(todayISO());
  const [phUrl, setPhUrl] = useState('');
  const [phNotes, setPhNotes] = useState('');

  // Criação explícita de despesa ao marcar como comprado
  const [expModalOpen, setExpModalOpen] = useState(false);
  const [expAmount, setExpAmount] = useState<number | null>(null);
  const [expDate, setExpDate] = useState(todayISO());
  const [expAccountId, setExpAccountId] = useState(accounts.find((a) => !a.archived)?.id || '');
  const [expCategory, setExpCategory] = useState<ExpenseCategory>('acessorios');
  const [expError, setExpError] = useState<string | null>(null);

  const [detailsExpanded, setDetailsExpanded] = useState(!isNew);
  const [scanningEditor, setScanningEditor] = useState(false);
  const editorScanRef = useRef<HTMLInputElement>(null);

  async function handleEditorScan(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setScanningEditor(true);
    setFeedback(null);
    try {
      const res = await extractDocumentFromImage(file, 'product');
      if (!res.ok) {
        setFeedback({ tone: 'warning', text: res.reason });
        return;
      }
      const d = res.data;
      setDraft((prev) => ({
        ...prev,
        name: d.name || prev.name,
        category: d.productCategoryKey || prev.category,
        price: d.amountCents !== null ? d.amountCents : prev.price,
        store: d.store || prev.store,
        priceDate: d.date || prev.priceDate || todayISO(),
      }));
      setFeedback({
        tone: 'info',
        text: 'Dados preenchidos pela imagem — revise todos os campos antes de salvar.',
      });
    } finally {
      setScanningEditor(false);
      if (editorScanRef.current) editorScanRef.current.value = '';
    }
  }

  useEffect(() => {
    setDraft(initial);
  }, [initial.id, initial.updatedAt]);

  function patch<K extends keyof Purchase>(key: K, val: Purchase[K]) {
    setDraft((d) => ({ ...d, [key]: val }));
    setFeedback(null);
  }

  const totalEst = totalEstimatedProductCents(draft);
  const priceStats = useMemo(() => computePriceHistoryStats(draft.priceHistory), [draft.priceHistory]);
  const linkedExpense = useMemo(() => findLinkedExpense(draft, expenses), [draft, expenses]);
  const safetySensitive = isSafetySensitiveCategory(draft.category);

  const vehicleSummary = [vehicle.make, vehicle.model, vehicle.year, vehicle.version, vehicle.engine].filter(Boolean).join(' · ');

  async function handleSave(e?: Event) {
    e?.preventDefault();
    if (!draft.name.trim()) {
      setFeedback({ tone: 'danger', text: 'Informe o nome do produto.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await savePurchase({
        ...draft,
        name: draft.name.trim(),
        brand: draft.brand.trim(),
        model: draft.model.trim(),
        store: draft.store.trim(),
        url: draft.url.trim(),
      });
      if (isNew) {
        navigate(`/comparar/${saved.id}`, true);
        return;
      }
      setDraft(saved);
      if (saved.status === 'comprado' && !findLinkedExpense(saved, expenses)) {
        setExpAmount(totalEstimatedProductCents(saved) ?? 0);
        setExpDate(todayISO());
        setExpError(null);
        setExpModalOpen(true);
      }
      setFeedback({ tone: 'success', text: 'Produto salvo localmente. Nenhuma despesa foi criada automaticamente.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao salvar produto.' });
    } finally {
      setSaving(false);
    }
  }

  function applyTemplate() {
    const preset = PRODUCT_CATEGORIES.find((c) => c.value === draft.category);
    const key = preset?.templateKey;
    if (!key) {
      setFeedback({ tone: 'info', text: 'Esta categoria não possui modelo pronto. Adicione especificações personalizadas abaixo.' });
      return;
    }
    const existingKeys = new Set((draft.specs ?? []).map((s) => s.key));
    const toAdd = createSpecsFromTemplate(key).filter((s) => !existingKeys.has(s.key));
    patch('specs', [...(draft.specs ?? []), ...toAdd]);
    setFeedback({ tone: 'info', text: `Campos do modelo "${key}" adicionados em branco para preenchimento.` });
  }

  function addCustomSpec() {
    if (!newSpecLabel.trim()) return;
    const spec: ProductSpec = {
      id: uid(),
      key: newSpecLabel.trim().toLowerCase().replace(/\s+/g, '_'),
      label: newSpecLabel.trim(),
      value: newSpecValue.trim(),
      unit: newSpecUnit.trim(),
    };
    patch('specs', [...(draft.specs ?? []), spec]);
    setNewSpecLabel('');
    setNewSpecValue('');
    setNewSpecUnit('');
  }

  function addPriceObservation() {
    if (phPrice === null || phPrice <= 0) {
      setFeedback({ tone: 'warning', text: 'Informe um preço válido para adicionar ao histórico.' });
      return;
    }
    const obs: PriceObservation = {
      id: uid(),
      price: phPrice,
      shippingCost: phShip,
      store: phStore.trim() || draft.store.trim(),
      date: phDate || todayISO(),
      url: phUrl.trim() || draft.url.trim(),
      notes: phNotes.trim(),
      source: 'manual',
    };
    patch('priceHistory', [obs, ...(draft.priceHistory ?? [])]);
    setPhPrice(null);
    setPhShip(null);
    setPhNotes('');
    setFeedback({ tone: 'info', text: 'Observação adicionada. Clique em "Salvar produto" para persistir.' });
  }

  async function handleCreateExpense() {
    setExpError(null);
    try {
      const created = await createExpenseFromPurchase({
        productId: draft.id,
        amount: expAmount ?? 0,
        date: expDate,
        accountId: expAccountId,
        category: expCategory,
        description: draft.name,
      });
      setDraft((d) => ({ ...d, expenseId: created.id }));
      setExpModalOpen(false);
      setFeedback({ tone: 'success', text: `Despesa de ${formatBRL(created.amount)} registrada e vinculada ao produto.` });
    } catch (err) {
      setExpError((err as Error).message || 'Erro ao criar despesa.');
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await deletePurchase(draft.id);
      navigate('/comparar');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader
        icon="compare"
        title={isNew ? 'Novo produto' : draft.name || 'Produto'}
        subtitle={`Contexto do veículo: ${vehicleSummary}.`}
        back="#/comparar"
        actions={
          !isNew && (
            <div class="row-wrap">
              <OptionBadge options={PURCHASE_STATUS} value={draft.status} />
              <OptionBadge options={COMPATIBILITY} value={draft.compatibility} />
            </div>
          )
        }
      />

      {feedback && <Alert tone={feedback.tone} class="mb">{feedback.text}</Alert>}

      <form onSubmit={handleSave} class="stack">
        <div class="ai-scan-bar">
          <div class="ai-scan-bar-copy">
            <strong>Preencher por foto ou print do anúncio</strong>
            <span>Envie um print para sugerir nome, preço, loja e categoria.</span>
          </div>
          <input
            ref={editorScanRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => void handleEditorScan((e.currentTarget as HTMLInputElement).files)}
          />
          <Button
            variant="secondary"
            size="sm"
            icon="camera"
            loading={scanningEditor}
            disabled={saving}
            onClick={() => editorScanRef.current?.click()}
          >
            {scanningEditor ? 'Lendo imagem com IA...' : 'Ler foto ou print com IA'}
          </Button>
        </div>

        <Card title="Informações essenciais" icon="edit">
          <div class="form-grid">
            <Field label="Nome do produto" full>
              <TextInput value={draft.name} onInput={(v) => patch('name', v)} placeholder="Ex.: Central multimídia 7 polegadas" autoFocus={isNew} />
            </Field>
            <Field label="Categoria">
              <Select value={draft.category || ''} onChange={(v) => patch('category', v)} placeholder="Selecione…" options={categoryOptions} />
            </Field>
            <Field label="Preço (R$)">
              <MoneyInput value={draft.price} onChange={(v) => patch('price', v)} />
            </Field>
            <Field label="Loja / vendedor">
              <TextInput value={draft.store} onInput={(v) => patch('store', v)} />
            </Field>
            <Field label="Link de compra (opcional)">
              <div class="row-wrap">
                <div style={{ flex: 1 }}>
                  <TextInput value={draft.url} onInput={(v) => patch('url', v)} type="url" placeholder="https://…" />
                </div>
                {draft.url && /^https?:\/\//i.test(draft.url) && (
                  <a class="btn btn-secondary btn-sm" href={draft.url} target="_blank" rel="noopener noreferrer">
                    <Icon name="external" size={14} /> Abrir
                  </a>
                )}
              </div>
            </Field>
          </div>
        </Card>

        <div>
          <button
            type="button"
            class="details-accordion-toggle"
            aria-expanded={detailsExpanded}
            onClick={() => setDetailsExpanded((v) => !v)}
          >
            <span>Detalhes técnicos e compatibilidade</span>
            <Icon name={detailsExpanded ? 'chevronUp' : 'chevronDown'} size={16} />
          </button>
          {detailsExpanded && (
            <div class="details-accordion-body stack">
              <div class="form-grid">
                <Field label="Marca">
                  <TextInput value={draft.brand} onInput={(v) => patch('brand', v)} />
                </Field>
                <Field label="Modelo">
                  <TextInput value={draft.model} onInput={(v) => patch('model', v)} />
                </Field>
                <Field label="Status">
                  <Select value={draft.status} onChange={(v) => patch('status', v)} options={PURCHASE_STATUS.map((o) => ({ value: o.value, label: o.label }))} />
                </Field>
                <Field label="Fabricante (opcional)">
                  <TextInput value={draft.manufacturer || ''} onInput={(v) => patch('manufacturer', v)} />
                </Field>
                <Field label="SKU / código (opcional)">
                  <TextInput value={draft.sku || ''} onInput={(v) => patch('sku', v)} />
                </Field>
                <Field label="Prioridade">
                  <Select value={draft.priority} onChange={(v) => patch('priority', v)} options={PRIORITY.map((o) => ({ value: o.value, label: o.label }))} />
                </Field>
                <Field label="Garantia (opcional)">
                  <TextInput value={draft.warranty || ''} onInput={(v) => patch('warranty', v)} placeholder="Ex.: 12 meses" />
                </Field>
                <Field label="Preço original (opcional)">
                  <MoneyInput value={draft.originalPrice ?? null} onChange={(v) => patch('originalPrice', v)} />
                </Field>
                <Field label="Frete (opcional)">
                  <MoneyInput value={draft.shippingCost ?? null} onChange={(v) => patch('shippingCost', v)} />
                </Field>
                <Field label="Impostos / custos extras (opcional)">
                  <MoneyInput value={draft.extraCost ?? null} onChange={(v) => patch('extraCost', v)} />
                </Field>
                <Field label="Total estimado">
                  <div class="computed-total money">{totalEst !== null ? formatBRL(totalEst) : 'Não informado'}</div>
                </Field>
                <Field label="Data do registro do preço">
                  <DateInput value={draft.priceDate || ''} onChange={(v) => patch('priceDate', v)} />
                </Field>
                <Field label="Origem da informação">
                  <Select<'manual' | 'online'>
                    value={draft.priceSource || 'manual'}
                    onChange={(v) => patch('priceSource', v)}
                    options={[
                      { value: 'manual', label: 'Informado manualmente' },
                      { value: 'online', label: 'Consultado em site externo' },
                    ]}
                  />
                </Field>
                <Field label="Notas sobre o preço" full>
                  <TextInput value={draft.priceNotes || ''} onInput={(v) => patch('priceNotes', v)} />
                </Field>
                <Field full>
                  <Toggle checked={draft.chosen} onChange={(v) => patch('chosen', v)} label="Marcar como produto preferido" />
                </Field>
                <Field label="Motivo da escolha / descarte (opcional)" full>
                  <TextInput value={draft.decisionReason || ''} onInput={(v) => patch('decisionReason', v)} />
                </Field>
                <Field label="Descrição" full>
                  <TextArea value={draft.description} onInput={(v) => patch('description', v)} rows={2} />
                </Field>
                <Field label="Vantagens">
                  <TextArea value={draft.pros} onInput={(v) => patch('pros', v)} rows={2} />
                </Field>
                <Field label="Desvantagens">
                  <TextArea value={draft.cons} onInput={(v) => patch('cons', v)} rows={2} />
                </Field>
                <Field label="Observações gerais" full>
                  <TextArea value={draft.notes} onInput={(v) => patch('notes', v)} rows={2} />
                </Field>
              </div>
            </div>
          )}
        </div>

        <Card title="Compatibilidade com o veículo" icon="shield">
          {safetySensitive && (
            <Alert tone="warning" title="Item sensível à segurança" class="mb">
              Para itens mecânicos, elétricos, freios, suspensão, direção, rodas, pneus ou iluminação,
              confirme especificações oficiais do fabricante ou consulte um profissional qualificado.
            </Alert>
          )}
          <div class="form-grid">
            <Field label="Status de compatibilidade">
              <Select value={draft.compatibility} onChange={(v) => patch('compatibility', v)} options={COMPATIBILITY.map((o) => ({ value: o.value, label: o.label }))} />
            </Field>
            <Field label="Fonte da informação">
              <Select<'fabricante' | 'vendedor' | 'dono' | ''>
                value={draft.compatibilitySource || ''}
                onChange={(v) => patch('compatibilitySource', v)}
                placeholder="Não informada"
                options={[
                  { value: 'fabricante', label: 'Confirmado pelo fabricante' },
                  { value: 'vendedor', label: 'Declaração do vendedor' },
                  { value: 'dono', label: 'Suposição / verificação do dono' },
                ]}
              />
            </Field>
            <Field label="Data da verificação">
              <DateInput value={draft.compatibilityVerifiedAt || ''} onChange={(v) => patch('compatibilityVerifiedAt', v)} />
            </Field>
            <Field label="Adaptadores necessários">
              <TextInput value={draft.adaptations} onInput={(v) => patch('adaptations', v)} placeholder="Ex.: Moldura 2DIN, chicote ISO…" />
            </Field>
            <Field label="Modificações necessárias">
              <TextInput value={draft.requiredModifications || ''} onInput={(v) => patch('requiredModifications', v)} />
            </Field>
            <Field label="Limitações conhecidas">
              <TextInput value={draft.limitations || ''} onInput={(v) => patch('limitations', v)} />
            </Field>
          </div>
        </Card>

        <Card
          title="Especificações técnicas"
          subtitle="Estruturadas e pesquisáveis. Campos vazios aparecem como 'Não informado' na comparação."
          icon="list"
          actions={
            <Button variant="secondary" size="sm" onClick={applyTemplate}>
              Aplicar modelo da categoria
            </Button>
          }
        >
          {(draft.specs ?? []).length > 0 && (
            <div class="stack-sm mb">
              {(draft.specs ?? []).map((spec) => (
                <div class="spec-edit-row" key={spec.id}>
                  <TextInput
                    value={spec.label}
                    onInput={(label) => patch('specs', (draft.specs ?? []).map((s) => (s.id === spec.id ? { ...s, label } : s)))}
                    placeholder="Atributo"
                  />
                  <TextInput
                    value={spec.value}
                    onInput={(value) => patch('specs', (draft.specs ?? []).map((s) => (s.id === spec.id ? { ...s, value } : s)))}
                    placeholder="Valor (vazio = não informado)"
                  />
                  <TextInput
                    value={spec.unit}
                    onInput={(unit) => patch('specs', (draft.specs ?? []).map((s) => (s.id === spec.id ? { ...s, unit } : s)))}
                    placeholder="Unidade (ex.: mm)"
                  />
                  <IconButton
                    icon="trash"
                    size="sm"
                    variant="danger"
                    label="Remover especificação"
                    onClick={() => patch('specs', (draft.specs ?? []).filter((s) => s.id !== spec.id))}
                  />
                </div>
              ))}
            </div>
          )}
          <div class="spec-edit-row">
            <TextInput value={newSpecLabel} onInput={setNewSpecLabel} placeholder="Novo atributo (ex.: Potência RMS)" />
            <TextInput value={newSpecValue} onInput={setNewSpecValue} placeholder="Valor" />
            <TextInput value={newSpecUnit} onInput={setNewSpecUnit} placeholder="Unidade (ex.: W RMS)" />
            <Button variant="secondary" size="sm" icon="plus" onClick={addCustomSpec}>Adicionar</Button>
          </div>
          {SPEC_TEMPLATES.multimidia && null}
        </Card>

        <Card title="Histórico local de preços" subtitle="Preços registrados manualmente por você ao longo do tempo." icon="chart">
          {priceStats.count > 0 && (
            <div class="finance-strip mb">
              <div class="finance-box">
                <span class="finance-box-label">Menor registrado</span>
                <span class="finance-box-val text-success">{formatBRL(priceStats.lowestCents)}</span>
              </div>
              <div class="finance-box">
                <span class="finance-box-label">Maior registrado</span>
                <span class="finance-box-val text-danger">{formatBRL(priceStats.highestCents)}</span>
              </div>
              <div class="finance-box">
                <span class="finance-box-label">Diferença</span>
                <span class="finance-box-val">{formatBRL(priceStats.diffCents)}</span>
              </div>
            </div>
          )}
          <div class="form-grid mb-sm">
            <Field label="Preço">
              <MoneyInput value={phPrice} onChange={setPhPrice} />
            </Field>
            <Field label="Frete (opcional)">
              <MoneyInput value={phShip} onChange={setPhShip} />
            </Field>
            <Field label="Loja">
              <TextInput value={phStore} onInput={setPhStore} placeholder={draft.store || 'Nome da loja'} />
            </Field>
            <Field label="Data">
              <DateInput value={phDate} onChange={setPhDate} />
            </Field>
            <Field label="URL (opcional)">
              <TextInput value={phUrl} onInput={setPhUrl} placeholder="https://…" />
            </Field>
            <Field label="Notas">
              <TextInput value={phNotes} onInput={setPhNotes} />
            </Field>
          </div>
          <Button variant="secondary" size="sm" icon="plus" onClick={addPriceObservation}>
            Registrar preço no histórico
          </Button>
          {priceStats.sorted.length > 0 && (
            <div class="item-list mt">
              {priceStats.sorted.map((h) => (
                <div class="item-row" key={h.id}>
                  <div class="item-row-main">
                    <div class="item-row-title tabular">
                      {formatBRL(h.price)}
                      {h.shippingCost ? ` + frete ${formatBRL(h.shippingCost)}` : ''}
                    </div>
                    <div class="item-row-sub">
                      {formatDate(h.date)} {h.store ? `· ${h.store}` : ''} {h.notes ? `· ${h.notes}` : ''}
                    </div>
                  </div>
                  <IconButton
                    icon="trash"
                    size="sm"
                    variant="danger"
                    label="Remover registro de preço"
                    onClick={() => patch('priceHistory', (draft.priceHistory ?? []).filter((x) => x.id !== h.id))}
                  />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Integração com Projeto, Manutenção e Financeiro" icon="link">
          <div class="form-grid">
            <Field label="Tarefa do projeto relacionada (opcional)">
              <Select
                value={draft.projectItemId}
                onChange={(v) => patch('projectItemId', v)}
                placeholder="Nenhuma"
                options={projects.map((p) => ({ value: p.id, label: p.title }))}
              />
            </Field>
            <Field label="Manutenção relacionada (opcional)">
              <Select
                value={draft.maintenanceId || ''}
                onChange={(v) => patch('maintenanceId', v)}
                placeholder="Nenhuma"
                options={maintenance.map((m) => ({ value: m.id, label: m.description || m.component || 'Serviço' }))}
              />
            </Field>
          </div>
          {!isNew && (
            <div class="row-wrap mt">
              {linkedExpense ? (
                <Badge tone="success" icon="checkCircle">
                  Despesa vinculada: {formatBRL(linkedExpense.amount)}
                </Badge>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  icon="money"
                  onClick={() => {
                    setExpAmount(totalEst ?? 0);
                    setExpDate(todayISO());
                    setExpError(null);
                    setExpModalOpen(true);
                  }}
                >
                  Criar despesa no Financeiro
                </Button>
              )}
              <a class="btn btn-ghost btn-sm" href={`#/projeto/novo?fromProduct=${draft.id}`}>
                <Icon name="plus" size={14} /> Criar tarefa no projeto
              </a>
            </div>
          )}
        </Card>

        <div class="form-actions">
          {!isNew && (
            <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteOpen(true)}>
              Excluir produto
            </Button>
          )}
          <Button type="submit" variant="primary" icon="save" loading={saving}>
            {isNew ? 'Cadastrar produto' : 'Salvar alterações'}
          </Button>
        </div>
      </form>

      {!isNew && (
        <Card title="Fotos e documentos do produto" subtitle="Salvos localmente no dispositivo para consulta offline." icon="camera" class="mt">
          <MediaAttachments vehicleId={draft.vehicleId} refKey={`purchase:${draft.id}`} allowVideo />
        </Card>
      )}

      <Modal
        open={expModalOpen}
        size="sm"
        title="Registrar despesa deste produto?"
        subtitle="Nenhuma despesa é criada automaticamente. Revise os dados antes de confirmar."
        onClose={() => setExpModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setExpModalOpen(false)}>Agora não</Button>
            <Button variant="primary" icon="check" onClick={handleCreateExpense}>Confirmar despesa</Button>
          </>
        }
      >
        <div class="stack">
          {expError && <Alert tone="danger">{expError}</Alert>}
          <Field label="Valor final (BRL)">
            <MoneyInput value={expAmount} onChange={setExpAmount} />
          </Field>
          <Field label="Data">
            <DateInput value={expDate} onChange={setExpDate} />
          </Field>
          <Field label="Conta">
            <Select value={expAccountId} onChange={setExpAccountId} placeholder="Sem conta" options={accounts.filter((a) => !a.archived).map((a) => ({ value: a.id, label: a.name }))} />
          </Field>
          <Field label="Categoria">
            <Select value={expCategory} onChange={setExpCategory} options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))} />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title={`Excluir "${draft.name}"?`}
        message="Os vínculos em despesas, comparações e mídias serão limpos atomicamente."
        confirmLabel="Excluir produto"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </>
  );
}
