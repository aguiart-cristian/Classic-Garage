/**
 * Central de Análise — Motor híbrido (Modo Manual com prompt/JSON + Modo Direto via API Vercel).
 *
 * - 100% em português do Brasil (pt-BR) na interface, prompts e mensagens de validação.
 * - Salva sessões e recomendações por veículo no IndexedDB (`analysisSessions`).
 * - Promove recomendações para o Plano de Ação sem duplicidade (`promotedToActionId`).
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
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
  ConfirmDialog,
  EmptyState,
  Field,
  MoneyInput,
  PageHeader,
  Select,
  TextArea,
  Toggle,
} from '../components/ui';
import {
  deleteAnalysisSession,
  promoteAllRecommendationsToActions,
  promoteRecommendationToAction,
  saveAnalysisSession,
  saveInspectionSnapshot,
} from '../db/repo';
import {
  ANALYSIS_SCOPE_OPTIONS,
  ANALYSIS_SEVERITY_OPTIONS,
  buildAnalysisPrompt,
  buildTriageSummary,
  createInspectionSnapshotPayload,
  filterTriageItemsForAnalysis,
  getActionPriorityMeta,
  getScopeLabel,
  parseAndValidateAnalysisJson,
} from '../lib/workflow';
import { formatObdLogsForContext } from '../lib/obd';
import { formatBRL, formatDateTime, nowISO, sumCents, uid } from '../lib/utils';
import { runDirectVehicleAnalysis } from '../services/vehicleAnalysis';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  AnalysisRecommendation,
  AnalysisScope,
  AnalysisSession,
  AnalysisSeverityFilter,
  Cents,
  ID,
  InspectionCategory,
  InspectionItem,
  ObdLog,
} from '../types';

export function AnalysisCenterPage() {
  const { vehicle } = useApp();
  const { showToast } = useToast();

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const sessions = useCollection<AnalysisSession>('analysisSessions', vehicle.id);
  const obdLogs = useCollection<ObdLog>('obdLogs', vehicle.id);

  // Configurator state
  const [scope, setScope] = useState<AnalysisScope>('complete');
  const [severityFilter, setSeverityFilter] = useState<AnalysisSeverityFilter>('critical_and_attention');
  const [budgetLimit, setBudgetLimit] = useState<Cents | null>(null);
  const [includeObdData, setIncludeObdData] = useState(false);
  const [obdNotes, setObdNotes] = useState('');

  const formattedObdLogs = useMemo(() => formatObdLogsForContext(obdLogs), [obdLogs]);
  const combinedObdNotes = useMemo(() => {
    const parts = [formattedObdLogs, obdNotes.trim()].filter(Boolean);
    return parts.join('\n');
  }, [formattedObdLogs, obdNotes]);

  // Engine & feedback state
  const [runningApi, setRunningApi] = useState(false);
  const [apiWarning, setApiWarning] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  const [importingJson, setImportingJson] = useState(false);
  const [promptVisible, setPromptVisible] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'danger'; text: string } | null>(null);

  // Selected session & promotion state
  const [selectedSessionId, setSelectedSessionId] = useState<ID | ''>('');
  const [promotingRecId, setPromotingRecId] = useState<ID | null>(null);
  const [promotingAll, setPromotingAll] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AnalysisSession | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [genFeedback, setGenFeedback] = useState<GenerationFeedbackData | null>(null);
  const [lastErrorOrigin, setLastErrorOrigin] = useState<'api' | 'manual_json'>('api');

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [sessions],
  );

  // Automatically select most recent session if none selected or active vehicle changed
  useEffect(() => {
    if (sortedSessions.length === 0) {
      setSelectedSessionId('');
      return;
    }
    if (!selectedSessionId || !sortedSessions.some((s) => s.id === selectedSessionId)) {
      setSelectedSessionId(sortedSessions[0].id);
    }
  }, [sortedSessions, selectedSessionId]);

  const activeSession = useMemo(
    () => sortedSessions.find((s) => s.id === selectedSessionId) ?? null,
    [sortedSessions, selectedSessionId],
  );

  const triage = useMemo(() => buildTriageSummary(categories, inspectionItems), [categories, inspectionItems]);

  const filteredItems = useMemo(
    () => filterTriageItemsForAnalysis(triage, scope, severityFilter),
    [triage, scope, severityFilter],
  );

  const itemNameMap = useMemo(
    () => new Map(inspectionItems.map((i) => [i.id, i.name])),
    [inspectionItems],
  );

  const validItemIds = useMemo(
    () => new Set(inspectionItems.map((i) => i.id)),
    [inspectionItems],
  );

  const generatedPrompt = useMemo(
    () =>
      buildAnalysisPrompt({
        vehicle,
        scope,
        severityFilter,
        flaggedItems: filteredItems,
        budgetLimit,
        includeObdData,
        obdNotes: combinedObdNotes,
      }),
    [vehicle, scope, severityFilter, filteredItems, budgetLimit, includeObdData, combinedObdNotes],
  );

  async function handleCopyPrompt() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(generatedPrompt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = generatedPrompt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setFeedback({
        tone: 'success',
        text: 'Prompt em português copiado! Cole no ChatGPT, Gemini ou Claude e depois cole a resposta JSON abaixo.',
      });
    } catch {
      setPromptVisible(true);
      setFeedback({
        tone: 'info',
        text: 'Não foi possível copiar automaticamente. O prompt foi expandido abaixo para cópia manual.',
      });
    }
  }

  async function createAndSelectSession(
    source: 'vercel_api' | 'manual_json',
    summary: string,
    recommendations: AnalysisRecommendation[],
  ) {
    const snapshot = await saveInspectionSnapshot(createInspectionSnapshotPayload(vehicle, triage));
    const session: AnalysisSession = {
      id: uid(),
      vehicleId: vehicle.id,
      snapshotId: snapshot.id,
      createdAt: nowISO(),
      scope,
      severityFilter,
      budgetLimit: budgetLimit ?? null,
      includedObdData: includeObdData,
      obdNotes: includeObdData && combinedObdNotes ? combinedObdNotes : undefined,
      source,
      summary,
      generatedPrompt,
      recommendations,
    };
    const saved = await saveAnalysisSession(session);
    setSelectedSessionId(saved.id);
    return saved;
  }

  async function handleRunDirectApi() {
    setRunningApi(true);
    setApiWarning(null);
    setValidationErrors([]);
    setValidationWarnings([]);
    setFeedback(null);
    try {
      const res = await runDirectVehicleAnalysis(generatedPrompt, validItemIds);
      if (!res.ok) {
        setApiWarning(res.reason);
        setLastErrorOrigin('api');
        setGenFeedback({
          variant: 'error',
          context: 'analysis',
          errorReason: res.reason,
        });
        return;
      }
      const saved = await createAndSelectSession('vercel_api', res.summary, res.recommendations);
      setValidationWarnings(res.warnings);
      const totalCents = sumCents(
        saved.recommendations.map((r) => sumCents([r.estimatedPartsCost, r.estimatedLaborCost])),
      );
      setGenFeedback({
        variant: 'success',
        context: 'analysis',
        title: 'Análise concluída!',
        summary: saved.summary,
        itemCount: saved.recommendations.length,
        totalEstimatedCents: totalCents,
      });
    } catch (err) {
      const msg =
        (err as Error).message || 'Falha ao executar análise direta. Você pode continuar pelo Modo Manual.';
      setApiWarning(msg);
      setLastErrorOrigin('api');
      setGenFeedback({
        variant: 'error',
        context: 'analysis',
        errorReason: msg,
      });
    } finally {
      setRunningApi(false);
    }
  }

  async function handleImportManualJson() {
    setValidationErrors([]);
    setValidationWarnings([]);
    setFeedback(null);

    if (!pasteText.trim()) {
      const msg = 'Cole a resposta da IA (texto completo ou bloco JSON) antes de importar.';
      setValidationErrors([msg]);
      setLastErrorOrigin('manual_json');
      setGenFeedback({ variant: 'error', context: 'analysis', errorReason: msg });
      return;
    }

    const parsed = parseAndValidateAnalysisJson(pasteText, validItemIds);
    if (!parsed.ok) {
      setValidationErrors(parsed.errors);
      setLastErrorOrigin('manual_json');
      setGenFeedback({
        variant: 'error',
        context: 'analysis',
        errorReason: parsed.errors[0],
      });
      return;
    }

    setImportingJson(true);
    try {
      const saved = await createAndSelectSession('manual_json', parsed.summary, parsed.recommendations);
      setPasteText('');
      setValidationWarnings(parsed.warnings);
      const totalCents = sumCents(
        saved.recommendations.map((r) => sumCents([r.estimatedPartsCost, r.estimatedLaborCost])),
      );
      setGenFeedback({
        variant: 'success',
        context: 'analysis',
        title: 'Análise concluída!',
        summary: saved.summary,
        itemCount: saved.recommendations.length,
        totalEstimatedCents: totalCents,
      });
    } catch (err) {
      const msg =
        (err as Error).message || 'Erro ao salvar a sessão de análise no armazenamento local.';
      setValidationErrors([msg]);
      showToast('Erro ao salvar no navegador', 'error');
      setLastErrorOrigin('manual_json');
      setGenFeedback({ variant: 'error', context: 'analysis', errorReason: msg });
    } finally {
      setImportingJson(false);
    }
  }

  async function handlePromoteOne(rec: AnalysisRecommendation) {
    if (!activeSession) return;
    setPromotingRecId(rec.id);
    setFeedback(null);
    try {
      const res = await promoteRecommendationToAction(activeSession.id, rec.id);
      if (res.alreadyPromoted) {
        showToast('Tarefa já está no Plano de Ação', 'info');
      } else {
        showToast('Tarefa adicionada ao Plano de Ação', 'success');
      }
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível adicionar a recomendação ao Plano de Ação.',
      });
    } finally {
      setPromotingRecId(null);
    }
  }

  async function handlePromoteAll() {
    if (!activeSession) return;
    setPromotingAll(true);
    setFeedback(null);
    try {
      const res = await promoteAllRecommendationsToActions(activeSession.id);
      if (res.createdCount === 0) {
        showToast('Todas as recomendações já estão no Plano', 'info');
      } else {
        showToast('Tarefa adicionada ao Plano de Ação', 'success');
      }
    } catch (err) {
      showToast('Erro ao salvar no navegador', 'error');
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Falha ao enviar recomendações em lote.',
      });
    } finally {
      setPromotingAll(false);
    }
  }

  async function handleDeleteSession() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteAnalysisSession(deleteTarget.id);
      if (selectedSessionId === deleteTarget.id) setSelectedSessionId('');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const unpromotedCount = activeSession
    ? activeSession.recommendations.filter((r) => !r.promotedToActionId).length
    : 0;

  return (
    <>
      <WorkflowHeader activeStep="analysis" />

      <PageHeader
        icon="sparkle"
        title="Central de Análise"
        subtitle="Gere diagnósticos priorizados com estimativa de custos em reais — via Modo Direto (API) ou Modo Manual (copiar prompt e colar JSON)."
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

      <div class="analysis-two-col">
        {/* LEFT COLUMN: Configurator */}
        <aside class="analysis-config-col">
          <Card
            title="Configuração da análise"
            subtitle="Defina escopo, severidade e restrições antes de consultar a IA."
            icon="gear"
          >
            <div class="stack">
              <Field label="Escopo da análise" htmlFor="analysis-scope">
                <div class="scope-pill-grid" role="group" aria-label="Selecionar escopo da análise">
                  {ANALYSIS_SCOPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      class={`scope-pill ${scope === opt.value ? 'is-active' : ''}`}
                      aria-pressed={scope === opt.value}
                      onClick={() => setScope(opt.value)}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
                <p class="field-hint">
                  {ANALYSIS_SCOPE_OPTIONS.find((o) => o.value === scope)?.hint}
                </p>
              </Field>

              <Field label="Filtro de severidade" htmlFor="analysis-severity">
                <Select<AnalysisSeverityFilter>
                  id="analysis-severity"
                  value={severityFilter}
                  onChange={(v) => setSeverityFilter(v || 'critical_and_attention')}
                  options={ANALYSIS_SEVERITY_OPTIONS}
                />
              </Field>

              <Field
                label="Teto de orçamento (opcional)"
                htmlFor="analysis-budget"
                hint="Ajuda a IA a priorizar o que cabe no orçamento planejado."
              >
                <MoneyInput
                  id="analysis-budget"
                  value={budgetLimit}
                  onChange={setBudgetLimit}
                  placeholder="Ex.: 1.500,00"
                />
              </Field>

              <div class="analysis-obd-box">
                <Toggle
                  checked={includeObdData}
                  onChange={setIncludeObdData}
                  label="Incluir leituras OBD-II e sintomas"
                  hint={
                    obdLogs.length > 0
                      ? `${obdLogs.length} registro(s) salvo(s) no diário OBD-II serão incluídos automaticamente.`
                      : 'Adiciona códigos de falha e sintomas registrados no diário ao contexto.'
                  }
                />
                {includeObdData && (
                  <div class="mt-sm stack-sm">
                    {obdLogs.length > 0 ? (
                      <div class="row-wrap" style={{ justifyContent: 'space-between' }}>
                        <Badge tone="info">{obdLogs.length} leitura(s) carregada(s) do diário</Badge>
                        <a class="btn btn-ghost btn-sm" href="#/obd">
                          Abrir diário OBD-II
                        </a>
                      </div>
                    ) : (
                      <div class="row-wrap" style={{ justifyContent: 'space-between' }}>
                        <span class="field-hint">Nenhum código salvo ainda no diário.</span>
                        <a class="btn btn-ghost btn-sm" href="#/obd">
                          Registrar códigos
                        </a>
                      </div>
                    )}
                    <Field
                      label="Observações extras de scanner (opcional)"
                      htmlFor="analysis-obd-notes"
                    >
                      <TextArea
                        id="analysis-obd-notes"
                        rows={2}
                        value={obdNotes}
                        onInput={setObdNotes}
                        placeholder="Ex.: temperatura estável em 92 °C, mistura pobre em marcha lenta."
                      />
                    </Field>
                  </div>
                )}
              </div>

              <div class="analysis-scope-summary" role="status">
                <Icon name="checkCircle" size={15} />
                <span>
                  <strong>{filteredItems.length} item(ns)</strong> sinalizado(s) entram nesta análise
                  <span class="muted">
                    {' '}
                    ({triage.critical.length} crítico(s), {triage.attention.length} em atenção no total)
                  </span>
                </span>
              </div>
            </div>
          </Card>

          {/* Session History */}
          <Card
            title={`Histórico de análises (${sortedSessions.length})`}
            subtitle="Selecione qualquer rodada anterior para revisar ou enviar recomendações."
            icon="history"
          >
            {sortedSessions.length === 0 ? (
              <p class="muted" style={{ margin: 0, fontSize: '13px' }}>
                Nenhuma rodada salva ainda para este veículo.
              </p>
            ) : (
              <div class="session-history-list">
                {sortedSessions.map((sess) => {
                  const selected = sess.id === activeSession?.id;
                  const promoted = sess.recommendations.filter((r) => r.promotedToActionId).length;
                  return (
                    <div
                      key={sess.id}
                      class={`session-history-item ${selected ? 'is-selected' : ''}`}
                    >
                      <button
                        type="button"
                        class="session-history-btn"
                        onClick={() => setSelectedSessionId(sess.id)}
                      >
                        <div class="session-history-head">
                          <strong>{getScopeLabel(sess.scope)}</strong>
                          <Badge tone={sess.source === 'vercel_api' ? 'accent' : 'info'}>
                            {sess.source === 'vercel_api' ? 'Automática' : 'Manual'}
                          </Badge>
                        </div>
                        <div class="session-history-meta">
                          <span>{formatDateTime(sess.createdAt)}</span>
                          <span>
                            {sess.recommendations.length} rec. · {promoted} no plano
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        class="session-history-del"
                        aria-label="Excluir sessão de análise"
                        title="Excluir sessão"
                        onClick={() => setDeleteTarget(sess)}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </aside>

        {/* RIGHT COLUMN: Hybrid Engine + Recommendation Cards */}
        <div class="analysis-main-col">
          {/* Hybrid Engine Card */}
          <Card
            title="Análise inteligente do veículo"
            subtitle="Analise automaticamente com um clique ou use o modo manual com a sua IA preferida."
            icon="ai"
          >
            <div class="stack">
              {(runningApi || importingJson) && (
                <div class="gen-loading-bar" role="status" aria-live="polite">
                  <span class="spinner" aria-hidden="true" />
                  <span>Analisando veículo...</span>
                </div>
              )}

              {/* Automated Analysis */}
              <div class="analysis-direct-row">
                <div>
                  <h3 class="analysis-sub-title">Análise Automática</h3>
                  <p class="muted" style={{ margin: '2px 0 0', fontSize: '13px' }}>
                    Analisa os dados do veículo automaticamente e gera recomendações priorizadas.
                  </p>
                </div>
                <Button
                  variant="primary"
                  icon="sparkle"
                  loading={runningApi}
                  disabled={importingJson}
                  onClick={() => void handleRunDirectApi()}
                >
                  {runningApi ? 'Analisando veículo...' : 'Analisar com IA agora'}
                </Button>
              </div>

              {apiWarning && (
                <Alert tone="warning" title="Análise automática indisponível no momento — use o Modo Manual abaixo">
                  {apiWarning}
                </Alert>
              )}

              <hr class="analysis-divider" />

              {/* Manual Mode (Mandatory) */}
              <div class="stack">
                <div class="analysis-manual-head">
                  <div>
                    <h3 class="analysis-sub-title">Modo Manual (usar sua própria IA)</h3>
                    <p class="muted" style={{ margin: '2px 0 0', fontSize: '13px' }}>
                      1. Copie a pergunta com os dados da vistoria · 2. Envie ao ChatGPT, Gemini ou Claude · 3. Cole a resposta abaixo.
                    </p>
                  </div>
                  <div class="row-wrap">
                    <Button variant="secondary" size="sm" icon="copy" onClick={() => void handleCopyPrompt()}>
                      Copiar prompt completo
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={promptVisible ? 'up' : 'eye'}
                      onClick={() => setPromptVisible((v) => !v)}
                    >
                      {promptVisible ? 'Ocultar prompt' : 'Visualizar prompt'}
                    </Button>
                  </div>
                </div>

                {promptVisible && (
                  <pre class="analysis-prompt-pre" aria-label="Prompt gerado em português do Brasil">
                    {generatedPrompt}
                  </pre>
                )}

                <Field
                  label="Colar resposta da IA"
                  htmlFor="manual-json-input"
                >
                  <TextArea
                    id="manual-json-input"
                    rows={5}
                    value={pasteText}
                    onInput={(v) => {
                      setPasteText(v);
                      if (validationErrors.length > 0) setValidationErrors([]);
                    }}
                    placeholder='Cole aqui a resposta completa da sua IA preferida'
                  />
                </Field>

                {validationErrors.length > 0 && (
                  <Alert tone="danger" title="Não foi possível interpretar a resposta colada">
                    <ul class="validation-error-list">
                      {validationErrors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </Alert>
                )}

                {validationWarnings.length > 0 && (
                  <Alert tone="info" title="Avisos da importação">
                    <ul class="validation-error-list">
                      {validationWarnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </Alert>
                )}

                <div class="row-end">
                  <Button
                    variant="primary"
                    icon="upload"
                    loading={importingJson}
                    disabled={runningApi || !pasteText.trim()}
                    onClick={() => void handleImportManualJson()}
                  >
                    {importingJson ? 'Analisando veículo...' : 'Importar recomendações'}
                  </Button>
                </div>
              </div>
            </div>
          </Card>

          {/* Active Session Recommendations */}
          <div id="analysis-recommendations-list">
          {activeSession ? (
            <Card
              title="Recomendações da rodada"
              subtitle={`${getScopeLabel(activeSession.scope)} · ${formatDateTime(activeSession.createdAt)} · ${
                activeSession.source === 'vercel_api' ? 'Análise automática' : 'Modo Manual'
              }`}
              icon="checkCircle"
              actions={
                <div class="row-wrap">
                  <Button
                    variant="primary"
                    size="sm"
                    icon="roadmap"
                    loading={promotingAll}
                    disabled={unpromotedCount === 0}
                    onClick={() => void handlePromoteAll()}
                  >
                    {unpromotedCount === 0
                      ? 'Todas já no Plano'
                      : `Enviar todas para o Plano (${unpromotedCount})`}
                  </Button>
                </div>
              }
            >
              <div class="analysis-summary-box mb">
                <strong>Resumo técnico:</strong> {activeSession.summary}
              </div>

              <div class="rec-card-list">
                {activeSession.recommendations.map((rec) => {
                  const prio = getActionPriorityMeta(rec.priority);
                  const totalEst = sumCents([rec.estimatedPartsCost, rec.estimatedLaborCost]);
                  const promoted = Boolean(rec.promotedToActionId);
                  const busy = promotingRecId === rec.id;

                  return (
                    <article key={rec.id} class={`rec-card priority-${rec.priority}`}>
                      <div class="rec-card-top">
                        <div class="rec-card-badges">
                          <Badge tone={prio.tone}>{prio.label}</Badge>
                          <Badge tone="muted">{rec.category}</Badge>
                          {rec.legalNote && <Badge tone="danger">Atenção CTB / CONTRAN</Badge>}
                        </div>
                        <div class="rec-card-cta">
                          {promoted ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              icon="checkCircle"
                              onClick={() => navigate('/plano-de-acao')}
                            >
                              Já no Plano
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              size="sm"
                              icon="plus"
                              loading={busy}
                              onClick={() => void handlePromoteOne(rec)}
                            >
                              Adicionar ao Plano
                            </Button>
                          )}
                        </div>
                      </div>

                      <h3 class="rec-card-title">{rec.title}</h3>
                      <p class="rec-card-diag">{rec.diagnosis}</p>

                      {rec.legalNote && (
                        <div class="rec-legal-note" role="note">
                          <Icon name="shield" size={14} />
                          <span>
                            <strong>Nota legal (CTB/CONTRAN):</strong> {rec.legalNote}
                          </span>
                        </div>
                      )}

                      <div class="rec-card-foot">
                        <div class="rec-cost-split">
                          <span>
                            Peças: <strong class="tabular">{formatBRL(rec.estimatedPartsCost)}</strong>
                          </span>
                          <span>
                            Mão de obra: <strong class="tabular">{formatBRL(rec.estimatedLaborCost)}</strong>
                          </span>
                          <span>
                            Total estimado: <strong class="tabular">{formatBRL(totalEst)}</strong>
                          </span>
                        </div>

                        {rec.linkedInspectionItemIds.length > 0 && (
                          <div class="rec-linked-items">
                            <span class="muted">Itens vinculados:</span>
                            {rec.linkedInspectionItemIds.map((id) => (
                              <a key={id} class="rec-linked-pill" href={`#/inspecao/item/${id}`}>
                                {itemNameMap.get(id) || id}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </Card>
          ) : (
            <Card>
              <EmptyState
                icon="sparkle"
                title="Nenhuma análise importada ainda"
                text="Configure o escopo ao lado, clique em 'Analisar com IA agora' ou copie o prompt no Modo Manual e cole o JSON retornado para gerar os cartões de recomendação."
              />
            </Card>
          )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir rodada de análise?"
        message="Esta sessão será removida do histórico da Central de Análise. Tarefas que já foram enviadas ao Plano de Ação permanecerão salvas."
        confirmLabel="Excluir rodada"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteSession()}
      />

      <GenerationFeedbackModal
        feedback={genFeedback}
        onClose={() => setGenFeedback(null)}
        onPrimarySuccess={() => {
          setGenFeedback(null);
          const el = document.getElementById('analysis-recommendations-list');
          el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
        onRetry={() => {
          setGenFeedback(null);
          if (lastErrorOrigin === 'api') {
            void handleRunDirectApi();
          } else {
            const ta = document.getElementById('manual-json-input');
            ta?.focus();
          }
        }}
        onSwitchToManual={() => {
          setGenFeedback(null);
          setTimeout(() => {
            const ta = document.getElementById('manual-json-input');
            ta?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            ta?.focus();
          }, 60);
        }}
      />
    </>
  );
}
