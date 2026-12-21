/**
 * Central de Análises — Gerador offline de dossiês em Markdown (.md).
 *
 * - 100% local-first: zero API de IA, zero rede, zero backend.
 * - Gera um arquivo .md estruturado e pronto para ChatGPT, Gemini, Claude etc.
 * - Salva apenas configurações/metadados leves no IndexedDB (sem duplicar Blobs nem cópias de texto).
 * - Exclui placa, chassi (VIN) e RENAVAM por padrão.
 * - Exige autorização granular para incluir dados financeiros.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Field,
  MoneyInput,
  PageHeader,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';
import { MEDIA_PHASE, labelOf } from '../data/options';
import { deleteAnalysisDossier, newAnalysisDossier, saveAnalysisDossier } from '../db/repo';
import {
  DOSSIER_BUDGET_MODES,
  DOSSIER_CATEGORIES,
  DOSSIER_DEPTHS,
  DOSSIER_INSTALL_PREFS,
  DOSSIER_OBJECTIVES,
  DOSSIER_PARTS_PREFS,
  DOSSIER_PRIORITIES,
  DOSSIER_STYLES,
  buildAnalysisDossier,
  createDefaultDossierConfig,
} from '../lib/dossier';
import { formatDate, formatNumber, saveBlob } from '../lib/utils';
import { getMediaBlob, mediaUrl } from '../services/media';
import { useApp, useCollection } from '../state/hooks';
import type {
  AnalysisBudgetMode,
  AnalysisDepth,
  AnalysisDossierCategory,
  AnalysisDossierConfig,
  AnalysisDossierRecord,
  AnalysisInstallPref,
  AnalysisObjective,
  AnalysisPartsPref,
  AnalysisPriorityKey,
  AnalysisStyleKey,
  Expense,
  ID,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaComparison,
  MediaRecord,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  Purchase,
  Reminder,
} from '../types';

function DossierThumb({ mediaId, alt }: { mediaId: ID; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    mediaUrl(mediaId, 'thumb').then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [mediaId]);
  if (!src) return <Icon name="image" size={16} />;
  return <img src={src} alt={alt} loading="lazy" />;
}

export function AnalysisCenterPage() {
  const { vehicle, settings } = useApp();

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const products = useCollection<Purchase>('purchases', vehicle.id);
  const productCategories = useCollection<ProductCategory>('productCategories', vehicle.id);
  const productComparisons = useCollection<ProductComparison>('productComparisons', vehicle.id);
  const media = useCollection<MediaRecord>('media', vehicle.id);
  const mediaComparisons = useCollection<MediaComparison>('mediaComparisons', vehicle.id);
  const history = useCollection<AnalysisDossierRecord>('analysisDossiers', vehicle.id);

  const [config, setConfig] = useState<AnalysisDossierConfig>(() => createDefaultDossierConfig());
  const [view, setView] = useState<'config' | 'preview'>('config');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);
  const [savingHistory, setSavingHistory] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AnalysisDossierRecord | null>(null);
  const [exportingMedia, setExportingMedia] = useState(false);

  const imageMedia = useMemo(
    () => media.filter((m) => m.kind === 'image').sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1)),
    [media],
  );

  const sortedHistory = useMemo(
    () => [...history].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [history],
  );

  const dossier = useMemo(
    () =>
      buildAnalysisDossier(config, {
        vehicle,
        settings,
        categories,
        inspectionItems,
        projectItems,
        maintenance,
        reminders,
        expenses,
        products,
        productCategories,
        productComparisons,
        media,
        mediaComparisons,
      }),
    [
      config,
      vehicle,
      settings,
      categories,
      inspectionItems,
      projectItems,
      maintenance,
      reminders,
      expenses,
      products,
      productCategories,
      productComparisons,
      media,
      mediaComparisons,
    ],
  );

  const patch = (updates: Partial<AnalysisDossierConfig>) => {
    setConfig((prev) => ({ ...prev, ...updates }));
    setFeedback(null);
  };

  const toggleCategory = (cat: AnalysisDossierCategory) => {
    setConfig((prev) => {
      if (cat === 'completa') {
        return { ...prev, categories: ['completa'] };
      }
      const withoutComplete = prev.categories.filter((c) => c !== 'completa');
      const exists = withoutComplete.includes(cat);
      const next = exists ? withoutComplete.filter((c) => c !== cat) : [...withoutComplete, cat];
      return { ...prev, categories: next.length ? next : ['completa'] };
    });
    setFeedback(null);
  };

  const togglePriority = (p: AnalysisPriorityKey) => {
    setConfig((prev) => {
      const exists = prev.priorities.includes(p);
      return {
        ...prev,
        priorities: exists ? prev.priorities.filter((x) => x !== p) : [...prev.priorities, p],
      };
    });
  };

  const toggleMedia = (id: ID, checked: boolean) => {
    setConfig((prev) => ({
      ...prev,
      selectedMediaIds: checked
        ? [...new Set([...prev.selectedMediaIds, id])]
        : prev.selectedMediaIds.filter((x) => x !== id),
    }));
  };

  const handleDownloadMd = async () => {
    setFeedback(null);
    try {
      const blob = new Blob([dossier.markdown], { type: 'text/markdown;charset=utf-8' });
      const mode = await saveBlob(blob, dossier.filename, 'Dossiê Markdown (.md)');
      if (mode === 'cancelado') {
        setFeedback({ tone: 'info', text: 'Download cancelado. Nenhum arquivo foi salvo.' });
      } else {
        setFeedback({
          tone: 'success',
          text: `Arquivo "${dossier.filename}" gerado com sucesso (${formatNumber(dossier.charCount)} caracteres).`,
        });
      }
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error)?.message || 'Falha ao baixar o arquivo Markdown.' });
    }
  };

  const handleCopyMd = async () => {
    setFeedback(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(dossier.markdown);
      } else {
        const ta = document.createElement('textarea');
        ta.value = dossier.markdown;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setFeedback({
        tone: 'success',
        text: 'Markdown completo copiado! Cole no ChatGPT, Google Gemini, Claude ou outra IA de sua escolha.',
      });
    } catch {
      setFeedback({
        tone: 'danger',
        text: 'Não foi possível copiar automaticamente. Selecione o texto na pré-visualização ou baixe o arquivo .md.',
      });
    }
  };

  const handleSaveToHistory = async () => {
    setSavingHistory(true);
    setFeedback(null);
    try {
      const rec = newAnalysisDossier(vehicle.id, {
        title: dossier.title,
        generatedDate: dossier.generatedDate,
        filename: dossier.filename,
        config,
        charCount: dossier.charCount,
        mediaCount: dossier.selectedMediaCount,
      });
      await saveAnalysisDossier(rec);
      setFeedback({
        tone: 'success',
        text: 'Configuração salva no histórico local (incluída no backup ZIP, sem duplicar arquivos).',
      });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error)?.message || 'Falha ao salvar configuração.' });
    } finally {
      setSavingHistory(false);
    }
  };

  const handleExportSelectedImages = async () => {
    if (config.selectedMediaIds.length === 0) return;
    setExportingMedia(true);
    setFeedback(null);
    try {
      let exported = 0;
      for (const id of config.selectedMediaIds) {
        const rec = media.find((m) => m.id === id);
        const blob = await getMediaBlob(id);
        if (!rec || !blob) continue;
        const mode = await saveBlob(blob, rec.name || `foto-${id}.jpg`, 'Imagem selecionada');
        if (mode !== 'cancelado') exported += 1;
      }
      setFeedback({
        tone: 'success',
        text: `${exported} imagem(ns) exportada(s) separadamente para você anexar junto com o arquivo .md.`,
      });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error)?.message || 'Falha ao exportar imagens.' });
    } finally {
      setExportingMedia(false);
    }
  };

  const loadFromHistory = (rec: AnalysisDossierRecord) => {
    setConfig({
      ...createDefaultDossierConfig(),
      ...rec.config,
    });
    setView('config');
    setFeedback({
      tone: 'info',
      text: `Configuração "${rec.title}" carregada. O Markdown foi atualizado com os dados mais recentes do veículo.`,
    });
  };

  return (
    <div class="stack">
      <PageHeader
        title="Central de Análises"
        subtitle="Gere um dossiê completo em Markdown (.md) com prompt pronto para ChatGPT, Gemini, Claude ou qualquer IA externa — 100% offline."
        icon="sparkle"
        actions={
          <div class="row-wrap">
            {view === 'preview' ? (
              <>
                <Button variant="secondary" icon="left" onClick={() => setView('config')}>
                  Editar configuração
                </Button>
                <Button variant="secondary" icon="copy" onClick={handleCopyMd}>
                  Copiar Markdown
                </Button>
                <Button variant="primary" icon="download" onClick={handleDownloadMd}>
                  Baixar .md
                </Button>
              </>
            ) : (
              <Button variant="primary" icon="eye" onClick={() => setView('preview')}>
                Gerar Markdown e visualizar
              </Button>
            )}
          </div>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} title={feedback.tone === 'success' ? 'Concluído' : feedback.tone === 'danger' ? 'Erro' : 'Aviso'}>
          {feedback.text}
        </Alert>
      )}

      {view === 'config' ? (
        <div class="dossier-layout">
          <div class="stack">
            {/* 1. Categorias */}
            <Card
              title="Categorias de análise"
              subtitle="Selecione uma ou mais áreas. 'Análise completa' cruza todas as categorias relevantes."
              icon="layers"
            >
              <div class="dossier-cat-grid">
                {DOSSIER_CATEGORIES.map((c) => {
                  const active = config.categories.includes(c.value);
                  return (
                    <button
                      key={c.value}
                      type="button"
                      class={`report-type-card ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      onClick={() => toggleCategory(c.value)}
                    >
                      <span class="report-type-icon">
                        <Icon name={active ? 'check' : 'sparkle'} size={16} />
                      </span>
                      <span class="report-type-body">
                        <strong>{c.label}</strong>
                        <small>{c.description}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            </Card>

            {/* 2. Objetivo, orçamento e preferências */}
            <Card title="Objetivo, orçamento e preferências" icon="edit">
              <div class="form-grid">
                <Field label="Título do dossiê (opcional)" full>
                  <TextInput
                    value={config.title}
                    onInput={(title) => patch({ title })}
                    placeholder="Deixe em branco para gerar automaticamente"
                  />
                </Field>
                <Field label="Objetivo da análise">
                  <Select<AnalysisObjective>
                    value={config.objective}
                    onChange={(objective) => patch({ objective })}
                    options={DOSSIER_OBJECTIVES.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>
                <Field label="Profundidade da análise">
                  <Select<AnalysisDepth>
                    value={config.depth}
                    onChange={(depth) => patch({ depth })}
                    options={DOSSIER_DEPTHS.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>
                <Field label="Orçamento (BRL)">
                  <Select<AnalysisBudgetMode>
                    value={config.budgetMode}
                    onChange={(budgetMode) => patch({ budgetMode })}
                    options={DOSSIER_BUDGET_MODES.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>
                <Field label="Estilo preferido">
                  <Select<AnalysisStyleKey>
                    value={config.style}
                    onChange={(style) => patch({ style })}
                    options={DOSSIER_STYLES.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>

                {config.budgetMode === 'maximo' && (
                  <Field label="Valor máximo total (R$)">
                    <MoneyInput value={config.budgetMax} onChange={(budgetMax) => patch({ budgetMax })} />
                  </Field>
                )}
                {config.budgetMode === 'faixa' && (
                  <>
                    <Field label="Valor mínimo (R$)">
                      <MoneyInput value={config.budgetMin} onChange={(budgetMin) => patch({ budgetMin })} />
                    </Field>
                    <Field label="Valor máximo (R$)">
                      <MoneyInput value={config.budgetMax} onChange={(budgetMax) => patch({ budgetMax })} />
                    </Field>
                  </>
                )}

                {config.budgetMode !== 'nao-definido' && (
                  <div class="field-full">
                    <Checkbox
                      checked={config.budgetIncludesLabor}
                      onChange={(budgetIncludesLabor) => patch({ budgetIncludesLabor })}
                      label="O orçamento inclui instalação e mão de obra"
                    />
                  </div>
                )}

                <Field label="Preferência de peças">
                  <Select<AnalysisPartsPref>
                    value={config.partsPreference}
                    onChange={(partsPreference) => patch({ partsPreference })}
                    options={DOSSIER_PARTS_PREFS.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>
                <Field label="Preferência de instalação">
                  <Select<AnalysisInstallPref>
                    value={config.installPreference}
                    onChange={(installPreference) => patch({ installPreference })}
                    options={DOSSIER_INSTALL_PREFS.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>

                <Field label="Prioridades (múltipla escolha)" full>
                  <div class="chips">
                    {DOSSIER_PRIORITIES.map((p) => {
                      const active = config.priorities.includes(p.value);
                      return (
                        <button
                          key={p.value}
                          type="button"
                          class={`chip ${active ? 'active' : ''}`}
                          aria-pressed={active}
                          onClick={() => togglePriority(p.value)}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </Field>

                <div class="field-full">
                  <Checkbox
                    checked={config.internetResearch}
                    onChange={(internetResearch) => patch({ internetResearch })}
                    label="Instruir a IA externa a pesquisar na internet (recomendado)"
                    hint="Ativado por padrão. A pesquisa será realizada pela IA externa escolhida por você após enviar o arquivo .md."
                  />
                </div>

                <Field label="Instruções ou dúvidas adicionais (opcional)" full>
                  <TextArea
                    rows={3}
                    value={config.additionalInstructions}
                    onInput={(additionalInstructions) => patch({ additionalInstructions })}
                    placeholder="Descreva sintomas, ideias, dúvidas ou objetivos específicos…"
                  />
                </Field>
              </div>
            </Card>

            {/* 3. Seleção opcional de imagens */}
            <Card
              title="Imagens da galeria (opcional)"
              subtitle="O Markdown inclui apenas descrições e notas — as imagens selecionadas devem ser anexadas separadamente na IA externa."
              icon="image"
              actions={
                config.selectedMediaIds.length > 0 && (
                  <div class="row-wrap">
                    <Badge tone="info">{config.selectedMediaIds.length} selecionada(s)</Badge>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon="download"
                      loading={exportingMedia}
                      onClick={handleExportSelectedImages}
                    >
                      Exportar fotos
                    </Button>
                  </div>
                )
              }
            >
              {imageMedia.length === 0 ? (
                <p class="muted">Nenhuma foto cadastrada na galeria local.</p>
              ) : (
                <div class="report-picker-grid">
                  {imageMedia.map((m) => {
                    const selected = config.selectedMediaIds.includes(m.id);
                    return (
                      <label key={m.id} class={`report-picker-card ${selected ? 'selected' : ''}`}>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(e) => toggleMedia(m.id, (e.target as HTMLInputElement).checked)}
                        />
                        <div class="report-picker-thumb">
                          <DossierThumb mediaId={m.id} alt={m.description || m.name} />
                        </div>
                        <div class="report-picker-info">
                          <strong>{m.description || m.name}</strong>
                          <small>
                            {formatDate(m.takenAt)} · {labelOf(MEDIA_PHASE, m.phase)}
                          </small>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          {/* Coluna lateral: Privacidade, resumo e histórico */}
          <div class="stack">
            <Card title="Privacidade dos dados" subtitle="Escolha exatamente o que pode entrar no arquivo .md." icon="shield">
              <div class="stack-sm">
                <Checkbox
                  checked={config.includeBudget}
                  onChange={(includeBudget) => patch({ includeBudget })}
                  label="Incluir orçamento geral"
                />
                <Checkbox
                  checked={config.includeProjectCosts}
                  onChange={(includeProjectCosts) => patch({ includeProjectCosts })}
                  label="Incluir custos estimados/reais de projetos"
                />
                <Checkbox
                  checked={config.includeMaintenanceCosts}
                  onChange={(includeMaintenanceCosts) => patch({ includeMaintenanceCosts })}
                  label="Incluir custos de manutenção"
                />
                <Checkbox
                  checked={config.includeProductPrices}
                  onChange={(includeProductPrices) => patch({ includeProductPrices })}
                  label="Incluir preços pesquisados de produtos"
                />
                <hr class="ai-divider" />
                <Checkbox
                  checked={config.includeSensitiveVehicleIds}
                  onChange={(includeSensitiveVehicleIds) => patch({ includeSensitiveVehicleIds })}
                  label="Incluir placa, chassi (VIN) e RENAVAM"
                  hint="Desmarcado por padrão. Contas bancárias, cartões e chaves de API nunca são incluídos."
                />
              </div>
            </Card>

            <Card title="Resumo do arquivo (.md)" icon="doc">
              <div class="stack-sm">
                <div class="report-meta-line">
                  <span class="muted">Arquivo sugerido</span>
                  <code class="report-filename">{dossier.filename}</code>
                </div>
                <div class="report-meta-line">
                  <span class="muted">Seções incluídas</span>
                  <strong>{dossier.sectionsIncluded.length}</strong>
                </div>
                <div class="report-meta-line">
                  <span class="muted">Tamanho estimado</span>
                  <strong>{formatNumber(dossier.charCount)} caracteres</strong>
                </div>
                {dossier.missingInfo.length > 0 && (
                  <Alert tone="info" title={`${dossier.missingInfo.length} informação(ões) ausente(s)`}>
                    O dossiê avisará a IA externa para não inventar esses dados e pedir esclarecimento se necessário.
                  </Alert>
                )}
                <div class="stack-sm mt-sm">
                  <Button variant="primary" icon="eye" block onClick={() => setView('preview')}>
                    Gerar e visualizar Markdown
                  </Button>
                  <Button variant="secondary" icon="copy" block onClick={handleCopyMd}>
                    Copiar Markdown
                  </Button>
                  <Button variant="secondary" icon="download" block onClick={handleDownloadMd}>
                    Baixar .md
                  </Button>
                  <Button variant="ghost" icon="save" block loading={savingHistory} onClick={handleSaveToHistory}>
                    Salvar configuração no histórico
                  </Button>
                </div>
              </div>
            </Card>

            <Card title="Histórico salvo" subtitle="Configurações reutilizáveis (não duplica arquivos)." icon="history">
              {sortedHistory.length === 0 ? (
                <EmptyState
                  icon="history"
                  title="Nenhuma configuração salva"
                  text="Salve suas configurações favoritas para regerar dossiês atualizados rapidamente."
                />
              ) : (
                <div class="stack-sm">
                  {sortedHistory.map((rec) => (
                    <div key={rec.id} class="dossier-hist-row">
                      <div class="dossier-hist-main">
                        <strong>{rec.title}</strong>
                        <small class="muted">
                          {formatDate(rec.generatedDate)} · {rec.filename}
                        </small>
                      </div>
                      <div class="row-wrap">
                        <Button size="sm" variant="secondary" onClick={() => loadFromHistory(rec)}>
                          Carregar
                        </Button>
                        <Button size="sm" variant="ghost" icon="trash" onClick={() => setDeleteTarget(rec)} aria-label="Excluir configuração" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      ) : (
        <div class="stack">
          <Card>
            <div class="report-preview-bar">
              <div class="row-wrap">
                <Badge tone="accent">{formatNumber(dossier.charCount)} caracteres</Badge>
                <Badge tone="neutral">{dossier.sectionsIncluded.length} seções</Badge>
                {dossier.selectedMediaCount > 0 && (
                  <Badge tone="warning">{dossier.selectedMediaCount} foto(s) para anexar à parte</Badge>
                )}
                <code class="report-filename">{dossier.filename}</code>
              </div>
              <div class="row-wrap">
                <Button variant="secondary" icon="left" onClick={() => setView('config')}>
                  Voltar e editar
                </Button>
                <Button variant="secondary" icon="save" loading={savingHistory} onClick={handleSaveToHistory}>
                  Salvar config.
                </Button>
                <Button variant="secondary" icon="copy" onClick={handleCopyMd}>
                  Copiar tudo
                </Button>
                <Button variant="primary" icon="download" onClick={handleDownloadMd}>
                  Baixar .md
                </Button>
              </div>
            </div>
          </Card>

          <Card title="Pré-visualização do Markdown (.md)" subtitle="Revise antes de baixar ou copiar para sua IA externa favorita.">
            <pre class="dossier-pre" aria-label="Conteúdo do dossiê em Markdown">
              {dossier.markdown}
            </pre>
          </Card>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir configuração salva?"
        message={`Remover "${deleteTarget?.title || ''}" do histórico da Central de Análises? Isso não apaga nenhum dado do veículo nem arquivos já baixados.`}
        confirmLabel="Excluir"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (deleteTarget) await deleteAnalysisDossier(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </div>
  );
}
