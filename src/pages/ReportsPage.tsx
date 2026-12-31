/**
 * Relatório — Painel de triagem da vistoria com acesso rápido ao Plano de Ação,
 * dossiê completo em gaveta lateral (CG-YYYYMMDD-...) e exportação PDF opcional.
 */
import { useMemo, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import { useToast } from '../components/ToastProvider';
import { WorkflowHeader } from '../components/WorkflowHeader';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Modal,
  PageHeader,
  Select,
} from '../components/ui';
import { AREA_GROUPS } from '../data/options';
import {
  createActionFromReportItem,
  createActionsFromReportItems,
  saveInspectionSnapshot,
} from '../db/repo';
import { buildReportDocument, createDefaultReportConfig } from '../lib/reports';
import {
  buildTriageSummary,
  createInspectionSnapshotPayload,
  findActiveActionForInspectionItem,
  type TriageItemView,
} from '../lib/workflow';
import { formatBRL, formatDate, formatKm, formatNumber, saveBlob, todayISO } from '../lib/utils';
import { VirtualList } from '../components/VirtualList';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  ActionItem,
  AreaGroup,
  Expense,
  ID,
  InspectionCategory,
  InspectionItem,
  InspectionSnapshot,
  MaintenanceRecord,
  MediaComparison,
  MediaRecord,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  Purchase,
  Reminder,
} from '../types';

export function ReportsPage() {
  const { vehicle, settings } = useApp();
  const { showToast } = useToast();

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const items = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const actionItems = useCollection<ActionItem>('actionItems', vehicle.id);
  const snapshots = useCollection<InspectionSnapshot>('inspectionSnapshots', vehicle.id);

  // Additional collections kept only for optional PDF export
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const purchases = useCollection<Purchase>('purchases', vehicle.id);
  const productCategories = useCollection<ProductCategory>('productCategories', vehicle.id);
  const productComparisons = useCollection<ProductComparison>('productComparisons', vehicle.id);
  const media = useCollection<MediaRecord>('media', vehicle.id);
  const mediaComparisons = useCollection<MediaComparison>('mediaComparisons', vehicle.id);

  const triage = useMemo(() => buildTriageSummary(categories, items), [categories, items]);

  const sortedSnapshots = useMemo(
    () => [...snapshots].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [snapshots],
  );

  // Gravity & Area filters
  const [gravityFilter, setGravityFilter] = useState<'all' | 'critical' | 'attention' | 'approved'>('all');
  const [areaFilter, setAreaFilter] = useState<AreaGroup | ''>('');

  // Batch selection for critical items
  const [selectedCriticalIds, setSelectedCriticalIds] = useState<Set<ID>>(new Set());
  const [batchSending, setBatchSending] = useState(false);

  // Severity groups: Críticos & Atenção open by default; Aprovados collapsed by default
  const [criticalOpen, setCriticalOpen] = useState(true);
  const [attentionOpen, setAttentionOpen] = useState(true);
  const [approvedOpen, setApprovedOpen] = useState(false);

  // Available area groups present in the current vehicle's inspection categories
  const availableAreas = useMemo(() => {
    const present = new Set(categories.map((c) => c.group));
    return AREA_GROUPS.filter((g) => present.has(g.value));
  }, [categories]);

  const visibleCritical = useMemo(
    () => (areaFilter ? triage.critical.filter((e) => e.category?.group === areaFilter) : triage.critical),
    [triage.critical, areaFilter],
  );
  const visibleAttention = useMemo(
    () => (areaFilter ? triage.attention.filter((e) => e.category?.group === areaFilter) : triage.attention),
    [triage.attention, areaFilter],
  );
  const visibleApprovedByCategory = useMemo(
    () =>
      areaFilter
        ? triage.approvedByCategory.filter((grp) => grp.category.group === areaFilter)
        : triage.approvedByCategory,
    [triage.approvedByCategory, areaFilter],
  );
  const visibleApprovedCount = useMemo(
    () => visibleApprovedByCategory.reduce((acc, g) => acc + g.items.length, 0),
    [visibleApprovedByCategory],
  );

  const promotedItemIds = useMemo(() => {
    const set = new Set<ID>();
    for (const entry of [...triage.critical, ...triage.attention]) {
      if (findActiveActionForInspectionItem(actionItems, entry.item.id)) {
        set.add(entry.item.id);
      }
    }
    return set;
  }, [triage.critical, triage.attention, actionItems]);

  const unpromotedVisibleCritical = useMemo(
    () => visibleCritical.filter((e) => !promotedItemIds.has(e.item.id)),
    [visibleCritical, promotedItemIds],
  );

  const validSelectedCritical = useMemo(
    () => unpromotedVisibleCritical.filter((e) => selectedCriticalIds.has(e.item.id)),
    [unpromotedVisibleCritical, selectedCriticalIds],
  );

  const allUnpromotedCriticalSelected =
    unpromotedVisibleCritical.length > 0 &&
    validSelectedCritical.length === unpromotedVisibleCritical.length;

  function toggleCriticalSelection(itemId: ID) {
    setSelectedCriticalIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  function toggleAllVisibleCritical() {
    if (allUnpromotedCriticalSelected) {
      setSelectedCriticalIds(new Set());
    } else {
      setSelectedCriticalIds(new Set(unpromotedVisibleCritical.map((e) => e.item.id)));
    }
  }

  async function handleBatchSendCritical(entries: TriageItemView[]) {
    if (entries.length === 0) return;
    setBatchSending(true);
    setFeedback(null);
    try {
      const res = await createActionsFromReportItems(vehicle.id, entries);
      setSelectedCriticalIds(new Set());
      if (res.created.length === 0) {
        showToast('Todos os itens selecionados já estão no Plano de Ação', 'info');
      } else {
        const msg =
          res.created.length === 1
            ? '1 item crítico enviado ao Plano de Ação'
            : `${res.created.length} itens críticos enviados ao Plano de Ação`;
        showToast(msg, 'success');
        setFeedback({ tone: 'success', text: msg + '.' });
      }
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível enviar os itens selecionados ao Plano de Ação.',
      });
    } finally {
      setBatchSending(false);
    }
  }

  // Slide-over dossier drawer state
  const [dossierOpen, setDossierOpen] = useState(false);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<ID | 'live'>('live');
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [sendingItemId, setSendingItemId] = useState<ID | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);

  const liveSnapshot = useMemo(
    () => createInspectionSnapshotPayload(vehicle, triage),
    [vehicle, triage],
  );

  const displayedSnapshot = useMemo(() => {
    if (selectedSnapshotId === 'live') return liveSnapshot;
    return sortedSnapshots.find((s) => s.id === selectedSnapshotId) ?? liveSnapshot;
  }, [selectedSnapshotId, sortedSnapshots, liveSnapshot]);

  async function handleSendToActionPlan(entry: TriageItemView) {
    setSendingItemId(entry.item.id);
    setFeedback(null);
    try {
      const res = await createActionFromReportItem(vehicle.id, entry);
      if (res.alreadyExisted) {
        showToast('Item já está no Plano de Ação', 'info');
      } else {
        showToast('Tarefa adicionada ao Plano de Ação', 'success');
      }
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível enviar o item para o Plano de Ação.',
      });
    } finally {
      setSendingItemId(null);
    }
  }

  async function handleCopyDossier() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(displayedSnapshot.rawDossierText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = displayedSnapshot.rawDossierText;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setFeedback({
        tone: 'success',
        text: `Dossiê ${displayedSnapshot.dossierCode} copiado para a área de transferência.`,
      });
    } catch {
      setFeedback({
        tone: 'danger',
        text: 'Não foi possível copiar automaticamente. Selecione o texto do dossiê e copie manualmente.',
      });
    }
  }

  function handleDownloadDossier() {
    const filename = `${displayedSnapshot.dossierCode.toLowerCase()}.txt`;
    const blob = new Blob([displayedSnapshot.rawDossierText], { type: 'text/plain;charset=utf-8' });
    saveBlob(blob, filename);
    setFeedback({ tone: 'success', text: `Arquivo "${filename}" baixado com sucesso.` });
  }

  async function handleSaveSnapshot() {
    setSavingSnapshot(true);
    try {
      const saved = await saveInspectionSnapshot(liveSnapshot);
      setSelectedSnapshotId(saved.id);
      setFeedback({
        tone: 'success',
        text: `Registro ${saved.dossierCode} salvo no histórico local do veículo.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Falha ao salvar o registro do relatório.',
      });
    } finally {
      setSavingSnapshot(false);
    }
  }

  async function handleExportPdf() {
    setExportingPdf(true);
    setFeedback(null);
    try {
      const cfg = createDefaultReportConfig('inspecoes');
      const doc = buildReportDocument(cfg, {
        vehicle,
        settings,
        categories,
        inspectionItems: items,
        maintenance,
        reminders,
        projectItems,
        expenses,
        financeAccounts: [],
        financeCategories: [],
        creditCards: [],
        creditInvoices: [],
        products: purchases,
        productCategories,
        productComparisons,
        media,
        mediaComparisons,
      });
      const { generateReportPdf } = await import('../services/pdf');
      const { blob } = await generateReportPdf(doc);
      const name = `relatorio-vistoria-${todayISO()}.pdf`;
      saveBlob(blob, name);
      setFeedback({ tone: 'success', text: `PDF "${name}" gerado e baixado localmente.` });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível gerar o PDF agora.',
      });
    } finally {
      setExportingPdf(false);
    }
  }

  function renderTriageItemRow(entry: TriageItemView, allowBatchSelect = false) {
    const isPromoted = promotedItemIds.has(entry.item.id);
    const busy = sendingItemId === entry.item.id;
    const isChecked = isPromoted || selectedCriticalIds.has(entry.item.id);
    return (
      <div
        key={entry.item.id}
        class={`triage-item-row ${isPromoted ? 'is-promoted' : ''}`}
      >
        {allowBatchSelect && (
          <label
            class={`triage-row-check ${isPromoted ? 'is-disabled' : ''}`}
            title={
              isPromoted
                ? 'Já enviado ao Plano de Ação'
                : 'Selecionar item para envio em lote'
            }
          >
            <input
              type="checkbox"
              checked={isChecked}
              disabled={isPromoted || batchSending}
              aria-label={`Selecionar ${entry.item.name}`}
              onChange={() => toggleCriticalSelection(entry.item.id)}
            />
          </label>
        )}

        <div class="triage-item-main">
          <div class="triage-item-head">
            <a class="triage-item-title" href={`#/inspecao/item/${entry.item.id}`}>
              {entry.item.name}
            </a>
            {entry.category && <Badge tone="muted">{entry.category.name}</Badge>}
            {entry.item.estimatedCost !== null && (
              <Badge tone="info">Estimado: {formatBRL(entry.item.estimatedCost)}</Badge>
            )}
          </div>

          <div class="triage-item-diag">
            {entry.defects.length > 0 ? (
              <div class="triage-defect-tags">
                {entry.defects.map((defect) => (
                  <span key={defect} class={`triage-defect-pill tone-${entry.severity}`}>
                    {defect}
                  </span>
                ))}
              </div>
            ) : (
              <span class="muted">{entry.diagnosisSummary}</span>
            )}
          </div>

          {entry.item.notes.trim() && (
            <p class="triage-item-notes">Observação: {entry.item.notes.trim()}</p>
          )}
        </div>

        <div class="triage-item-actions">
          {isPromoted ? (
            <Button
              variant="ghost"
              size="sm"
              icon="checkCircle"
              disabled
              class="triage-promoted-btn"
              title="Este item já foi adicionado ao Plano de Ação"
            >
              No Plano
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              icon="plus"
              class="triage-send-btn"
              loading={busy}
              title="Enviar item para o Plano de Ação"
              onClick={() => void handleSendToActionPlan(entry)}
            >
              Ao Plano
            </Button>
          )}
        </div>
      </div>
    );
  }

  const lastInspectionLabel = triage.lastInspectionDate
    ? formatDate(triage.lastInspectionDate)
    : 'Nenhuma avaliação';

  return (
    <>
      <WorkflowHeader
        activeStep="report"
        actions={
          <div class="row-wrap">
            <Button
              variant="secondary"
              size="sm"
              icon="doc"
              onClick={() => {
                setSelectedSnapshotId('live');
                setDossierOpen(true);
              }}
            >
              Ver Dossiê Completo
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="download"
              loading={exportingPdf}
              onClick={() => void handleExportPdf()}
            >
              Baixar PDF
            </Button>
          </div>
        }
      />

      <PageHeader
        icon="doc"
        title="Relatório"
        subtitle="Triagem rápida da vistoria atual. Envie pendências direto para o Plano de Ação ou avance para a Central de Análise."
        actions={
          <Button variant="primary" size="sm" icon="sparkle" onClick={() => navigate('/analises')}>
            Analisar na Central
          </Button>
        }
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

      {/* 4 compact summary cards */}
      <section class="triage-kpi-strip mb" aria-label="Resumo da triagem da vistoria">
        <div class="triage-kpi-card tone-danger">
          <span class="triage-kpi-label">Críticos</span>
          <strong class="triage-kpi-value tabular">{formatNumber(triage.critical.length)}</strong>
          <span class="triage-kpi-hint">Prioridade imediata</span>
        </div>
        <div class="triage-kpi-card tone-warning">
          <span class="triage-kpi-label">Atenção</span>
          <strong class="triage-kpi-value tabular">{formatNumber(triage.attention.length)}</strong>
          <span class="triage-kpi-hint">Manutenção e ajustes</span>
        </div>
        <div class="triage-kpi-card tone-success">
          <span class="triage-kpi-label">Aprovados</span>
          <strong class="triage-kpi-value tabular">{formatNumber(triage.approved.length)}</strong>
          <span class="triage-kpi-hint">Íntegros ou concluídos</span>
        </div>
        <div class="triage-kpi-card tone-neutral">
          <span class="triage-kpi-label">Última inspeção</span>
          <strong class="triage-kpi-value triage-kpi-date">{lastInspectionLabel}</strong>
          <span class="triage-kpi-hint tabular">
            {vehicle.mileage !== null ? formatKm(vehicle.mileage) : 'Quilometragem não informada'}
          </span>
        </div>
      </section>

      {triage.critical.length === 0 && triage.attention.length === 0 && triage.approved.length === 0 ? (
        <Card>
          <EmptyState
            icon="checkCircle"
            title="Nenhum item avaliado ainda"
            text="Preencha os itens na tela de Inspeções para acompanhar a triagem por severidade, gerar dossiês e enviar tarefas ao Plano de Ação."
            action={
              <Button variant="primary" size="sm" icon="checkCircle" onClick={() => navigate('/inspecao')}>
                Abrir Inspeções
              </Button>
            }
          />
        </Card>
      ) : (
        <div class="stack">
          {/* Gravity & Area Filter Bar */}
          <div class="report-triage-filters" role="region" aria-label="Filtros do relatório">
            <div class="chips" role="group" aria-label="Filtrar por gravidade">
              <button
                type="button"
                class={`chip ${gravityFilter === 'all' ? 'active' : ''}`}
                aria-pressed={gravityFilter === 'all'}
                onClick={() => setGravityFilter('all')}
              >
                Todas
                <span class="chip-count">
                  {visibleCritical.length + visibleAttention.length + visibleApprovedCount}
                </span>
              </button>
              <button
                type="button"
                class={`chip ${gravityFilter === 'critical' ? 'active' : ''}`}
                aria-pressed={gravityFilter === 'critical'}
                onClick={() => setGravityFilter('critical')}
              >
                Críticos
                <span class="chip-count">{visibleCritical.length}</span>
              </button>
              <button
                type="button"
                class={`chip ${gravityFilter === 'attention' ? 'active' : ''}`}
                aria-pressed={gravityFilter === 'attention'}
                onClick={() => setGravityFilter('attention')}
              >
                Atenção
                <span class="chip-count">{visibleAttention.length}</span>
              </button>
              <button
                type="button"
                class={`chip ${gravityFilter === 'approved' ? 'active' : ''}`}
                aria-pressed={gravityFilter === 'approved'}
                onClick={() => setGravityFilter('approved')}
              >
                Aprovados
                <span class="chip-count">{visibleApprovedCount}</span>
              </button>
            </div>

            <div class="report-triage-filters-end">
              <Select<AreaGroup | ''>
                value={areaFilter}
                onChange={(val) => setAreaFilter(val || '')}
                placeholder="Todas as áreas"
                options={availableAreas.map((g) => ({ value: g.value, label: g.label }))}
                aria-label="Filtrar por área do veículo"
              />
              {(gravityFilter !== 'all' || areaFilter !== '') && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon="x"
                  onClick={() => {
                    setGravityFilter('all');
                    setAreaFilter('');
                  }}
                >
                  Limpar
                </Button>
              )}
            </div>
          </div>

          {/* Grupo 1: Críticos (aberto por padrão, com envio em lote) */}
          {(gravityFilter === 'all' || gravityFilter === 'critical') && (
            <Card class="triage-group-card">
              <button
                type="button"
                class="triage-group-toggle"
                aria-expanded={criticalOpen}
                onClick={() => setCriticalOpen((v) => !v)}
              >
                <div class="triage-group-title-wrap">
                  <Icon name="alert" size={18} class="tone-danger-icon" />
                  <h2 class="triage-group-title">Críticos</h2>
                  <Badge tone="danger">{visibleCritical.length}</Badge>
                </div>
                <Icon name={criticalOpen ? 'up' : 'down'} size={16} class="muted" />
              </button>

              {criticalOpen && (
                <div class="triage-group-body">
                  {visibleCritical.length === 0 ? (
                    <p class="muted triage-empty-line">
                      Nenhum item crítico pendente {areaFilter ? 'nesta área' : 'no momento'}.
                    </p>
                  ) : (
                    <>
                      <div class="triage-batch-bar">
                        <label class="triage-batch-master">
                          <input
                            type="checkbox"
                            checked={allUnpromotedCriticalSelected}
                            disabled={unpromotedVisibleCritical.length === 0 || batchSending}
                            onChange={toggleAllVisibleCritical}
                          />
                          <span>
                            {unpromotedVisibleCritical.length > 0
                              ? `Selecionar pendentes (${unpromotedVisibleCritical.length})`
                              : 'Todos os críticos já estão no Plano'}
                          </span>
                        </label>

                        <div class="row-wrap">
                          {validSelectedCritical.length > 0 && (
                            <Button
                              variant="secondary"
                              size="sm"
                              icon="roadmap"
                              loading={batchSending}
                              onClick={() => void handleBatchSendCritical(validSelectedCritical)}
                            >
                              Enviar selecionados ({validSelectedCritical.length})
                            </Button>
                          )}
                          {unpromotedVisibleCritical.length > 0 && (
                            <Button
                              variant="primary"
                              size="sm"
                              icon="roadmap"
                              loading={batchSending}
                              onClick={() => void handleBatchSendCritical(unpromotedVisibleCritical)}
                            >
                              Enviar todos os críticos ({unpromotedVisibleCritical.length})
                            </Button>
                          )}
                          {unpromotedVisibleCritical.length === 0 && (
                            <Badge tone="success">100% no Plano</Badge>
                          )}
                        </div>
                      </div>

                      <VirtualList
                        items={visibleCritical}
                        getItemKey={(entry) => entry.item.id}
                        class="triage-item-list"
                        ariaLabel="Itens críticos"
                        estimateSize={86}
                        renderItem={(entry) => renderTriageItemRow(entry, true)}
                      />
                    </>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Grupo 2: Atenção (aberto por padrão) */}
          {(gravityFilter === 'all' || gravityFilter === 'attention') && (
            <Card class="triage-group-card">
              <button
                type="button"
                class="triage-group-toggle"
                aria-expanded={attentionOpen}
                onClick={() => setAttentionOpen((v) => !v)}
              >
                <div class="triage-group-title-wrap">
                  <Icon name="wrench" size={18} class="tone-warning-icon" />
                  <h2 class="triage-group-title">Atenção</h2>
                  <Badge tone="warning">{visibleAttention.length}</Badge>
                </div>
                <Icon name={attentionOpen ? 'up' : 'down'} size={16} class="muted" />
              </button>

              {attentionOpen && (
                <div class="triage-group-body">
                  {visibleAttention.length === 0 ? (
                    <p class="muted triage-empty-line">
                      Nenhum item em atenção pendente {areaFilter ? 'nesta área' : 'no momento'}.
                    </p>
                  ) : (
                    <VirtualList
                      items={visibleAttention}
                      getItemKey={(entry) => entry.item.id}
                      class="triage-item-list"
                      ariaLabel="Itens em atenção"
                      estimateSize={86}
                      renderItem={(entry) => renderTriageItemRow(entry, false)}
                    />
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Grupo 3: Aprovados (recolhido por padrão, agrupado por categoria) */}
          {(gravityFilter === 'all' || gravityFilter === 'approved') && (
            <Card class="triage-group-card">
              <button
                type="button"
                class="triage-group-toggle"
                aria-expanded={approvedOpen}
                onClick={() => setApprovedOpen((v) => !v)}
              >
                <div class="triage-group-title-wrap">
                  <Icon name="checkCircle" size={18} class="tone-success-icon" />
                  <h2 class="triage-group-title">Aprovados</h2>
                  <Badge tone="success">{visibleApprovedCount}</Badge>
                </div>
                <span class="triage-group-hint">
                  {approvedOpen ? 'Ocultar lista' : 'Expandir por categoria'}
                  <Icon name={approvedOpen ? 'up' : 'down'} size={16} class="muted" />
                </span>
              </button>

              {approvedOpen && (
                <div class="triage-group-body">
                  {visibleApprovedByCategory.length === 0 ? (
                    <p class="muted triage-empty-line">
                      Nenhum item aprovado registrado {areaFilter ? 'nesta área' : 'ainda'}.
                    </p>
                  ) : (
                    <div class="triage-approved-grid">
                      {visibleApprovedByCategory.map(({ category, items: catItems }) => (
                        <div key={category.id} class="triage-approved-cat">
                          <div class="triage-approved-cat-head">
                            <strong>{category.name}</strong>
                            <Badge tone="success">{catItems.length}</Badge>
                          </div>
                          <ul class="triage-approved-list">
                            {catItems.map((entry) => (
                              <li key={entry.item.id}>
                                <a href={`#/inspecao/item/${entry.item.id}`}>{entry.item.name}</a>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* Slide-over / Modal do Dossiê Completo (CG-YYYYMMDD-...) */}
      <Modal
        open={dossierOpen}
        onClose={() => setDossierOpen(false)}
        title={`Dossiê Completo · ${displayedSnapshot.dossierCode}`}
        subtitle="Texto estruturado pronto para arquivar, copiar ou baixar."
        size="lg"
        footer={
          <div class="wizard-footer-row">
            <div class="wizard-footer-left">
              <Button
                variant="secondary"
                size="sm"
                icon="save"
                loading={savingSnapshot}
                onClick={() => void handleSaveSnapshot()}
              >
                Salvar registro
              </Button>
            </div>
            <div class="wizard-footer-right">
              <Button variant="secondary" size="sm" icon="copy" onClick={() => void handleCopyDossier()}>
                Copiar
              </Button>
              <Button variant="primary" size="sm" icon="download" onClick={handleDownloadDossier}>
                Baixar
              </Button>
            </div>
          </div>
        }
      >
        {sortedSnapshots.length > 0 && (
          <div class="dossier-snap-bar mb">
            <span class="dossier-snap-label">Versão exibida:</span>
            <div class="chips">
              <button
                type="button"
                class={`chip ${selectedSnapshotId === 'live' ? 'active' : ''}`}
                onClick={() => setSelectedSnapshotId('live')}
              >
                Atual ({liveSnapshot.dossierCode})
              </button>
              {sortedSnapshots.slice(0, 6).map((snap) => (
                <button
                  key={snap.id}
                  type="button"
                  class={`chip ${selectedSnapshotId === snap.id ? 'active' : ''}`}
                  onClick={() => setSelectedSnapshotId(snap.id)}
                >
                  {snap.dossierCode} · {formatDate(snap.createdAt)}
                </button>
              ))}
            </div>
          </div>
        )}

        <pre class="dossier-raw-pre" aria-label="Conteúdo completo do dossiê técnico">
          {displayedSnapshot.rawDossierText}
        </pre>
      </Modal>
    </>
  );
}
