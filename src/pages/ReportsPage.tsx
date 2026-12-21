/**
 * Página de Relatórios do Classic Garage.
 *
 * - 100% local-first: lê exclusivamente o IndexedDB existente e gera PDFs no navegador.
 * - Não armazena PDFs no IndexedDB e não envia nenhum dado para fora do dispositivo.
 * - Reutiliza `buildReportDocument` (src/lib/reports.ts) e `generateReportPdf` (src/services/pdf.ts).
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  DateInput,
  EmptyState,
  Field,
  PageHeader,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';
import {
  EXPENSE_CATEGORY,
  INSPECTION_STATUS,
  MAINTENANCE_TYPE,
  MEDIA_PHASE,
  OPERATION_KINDS,
  PAYMENT_STATUS,
  PROJECT_STATUS,
  PURCHASE_STATUS,
  labelOf,
} from '../data/options';
import { PRODUCT_CATEGORIES } from '../data/productTemplates';
import {
  REPORT_TYPES,
  buildReportDocument,
  createDefaultReportConfig,
  getReportTypeMeta,
  type ReportConfig,
  type ReportDocument,
  type ReportSection,
  type ReportType,
} from '../lib/reports';
import { formatDate, formatNumber, saveBlob, todayISO } from '../lib/utils';
import { getMediaBlob, mediaUrl } from '../services/media';
import { blobToPdfJpeg, generateReportPdf } from '../services/pdf';
import { useApp, useCollection } from '../state/hooks';
import type {
  CreditCard,
  CreditInvoice,
  Expense,
  ExpenseCategory,
  FinanceAccount,
  FinanceCategory,
  ID,
  InspectionCategory,
  InspectionItem,
  InspectionStatus,
  MaintenanceRecord,
  MaintenanceStatus,
  MaintenanceType,
  MediaComparison,
  MediaRecord,
  OperationKind,
  PaymentStatus,
  ProductCategory,
  ProductComparison,
  ProjectItem,
  ProjectStatus,
  Purchase,
  PurchaseStatus,
  Reminder,
} from '../types';

/** Miniatura leve (carrega apenas thumb do cache LRU, sem carregar a imagem original). */
function ReportPhotoThumb({ mediaId, alt }: { mediaId: ID; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    mediaUrl(mediaId, 'thumb').then((u) => {
      if (alive) setSrc(u);
    });
    return () => {
      alive = false;
    };
  }, [mediaId]);
  if (!src) return <Icon name="image" size={18} />;
  return <img src={src} alt={alt} loading="lazy" />;
}

/** Visualização HTML fiel à estrutura do PDF antes de exportar. */
function ReportPreviewSheet({ doc }: { doc: ReportDocument }) {
  return (
    <article class="report-sheet" aria-label="Pré-visualização do relatório">
      <header class="report-sheet-head">
        <div class="report-sheet-brand">CLASSIC GARAGE</div>
        <div class="report-sheet-head-row">
          <div>
            <h2 class="report-sheet-title">{doc.title}</h2>
            <p class="report-sheet-sub">
              {[doc.subtitle, doc.vehicleLabel, doc.periodLabel].filter(Boolean).join(' · ')}
            </p>
          </div>
          <span class="report-sheet-date">Gerado em {formatDate(doc.generatedDate)}</span>
        </div>
      </header>

      {doc.warnings.map((w, i) => (
        <div key={i} class="report-sheet-warn">
          <Icon name="alert" size={14} />
          <span>{w}</span>
        </div>
      ))}

      {doc.sections.map((section, idx) => (
        <ReportPreviewSection key={idx} section={section} />
      ))}

      <footer class="report-sheet-foot">
        <span>Classic Garage · {doc.vehicleLabel} · Dados locais do dispositivo</span>
        <span>~{doc.estimatedPages} página(s)</span>
      </footer>
    </article>
  );
}

function ReportPreviewSection({ section }: { section: ReportSection }) {
  if (section.kind === 'summary') {
    return (
      <section class="report-sec">
        <h3 class="report-sec-title">{section.title}</h3>
        <div class="report-kpi-grid">
          {section.cards.map((c, i) => (
            <div key={i} class="report-kpi-box">
              <span class="report-kpi-label">{c.label}</span>
              <strong class={`report-kpi-value tone-txt-${c.tone ?? 'neutral'}`}>{c.value}</strong>
              {c.hint && <span class="report-kpi-hint">{c.hint}</span>}
            </div>
          ))}
        </div>
        {section.note && <p class="report-sec-note">{section.note}</p>}
      </section>
    );
  }

  if (section.kind === 'kv') {
    return (
      <section class="report-sec">
        <h3 class="report-sec-title">{section.title}</h3>
        <dl class="report-kv">
          {section.rows.map(([k, v], i) => (
            <div key={i} class="report-kv-row">
              <dt>{k}</dt>
              <dd>{v || '—'}</dd>
            </div>
          ))}
        </dl>
        {section.note && <p class="report-sec-note">{section.note}</p>}
      </section>
    );
  }

  if (section.kind === 'note') {
    return (
      <section class="report-sec">
        <h3 class="report-sec-title">{section.title}</h3>
        <p class="report-note-box multiline">{section.text}</p>
      </section>
    );
  }

  if (section.kind === 'table') {
    return (
      <section class="report-sec">
        <h3 class="report-sec-title">{section.title}</h3>
        {section.rows.length === 0 ? (
          <div class="report-empty-box">{section.emptyText || 'Sem registros para exibir.'}</div>
        ) : (
          <div class="report-table-wrap">
            <table class="report-table">
              <thead>
                <tr>
                  {section.columns.map((col, ci) => (
                    <th key={ci} style={{ textAlign: col.align ?? 'left' }}>
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.rows.map((row, ri) => (
                  <tr key={ri}>
                    {section.columns.map((col, ci) => (
                      <td
                        key={ci}
                        style={{ textAlign: col.align ?? 'left' }}
                        class={col.align === 'right' ? 'report-cell-num' : 'multiline'}
                      >
                        {row[ci] ?? '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {section.note && <p class="report-sec-note">{section.note}</p>}
      </section>
    );
  }

  return (
    <section class="report-sec">
      <h3 class="report-sec-title">{section.title}</h3>
      {section.photos.length === 0 ? (
        <div class="report-empty-box">{section.note || 'Nenhuma foto selecionada.'}</div>
      ) : (
        <div class="report-photo-grid">
          {section.photos.map((p) => (
            <figure key={p.mediaId} class="report-photo-card">
              <div class="report-photo-frame">
                <ReportPhotoThumb mediaId={p.mediaId} alt={p.title} />
              </div>
              <figcaption>
                <strong>{p.title}</strong>
                <span>{p.meta}</span>
                {p.notes && <small>{p.notes}</small>}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {section.photos.length > 0 && section.note && <p class="report-sec-note">{section.note}</p>}
    </section>
  );
}

export function ReportsPage() {
  const { vehicle, settings } = useApp();

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const financeAccounts = useCollection<FinanceAccount>('financeAccounts', vehicle.id);
  const financeCategories = useCollection<FinanceCategory>('financeCategories', vehicle.id);
  const creditCards = useCollection<CreditCard>('creditCards', vehicle.id);
  const creditInvoices = useCollection<CreditInvoice>('creditInvoices', vehicle.id);
  const products = useCollection<Purchase>('purchases', vehicle.id);
  const productCategories = useCollection<ProductCategory>('productCategories', vehicle.id);
  const productComparisons = useCollection<ProductComparison>('productComparisons', vehicle.id);
  const media = useCollection<MediaRecord>('media', vehicle.id);
  const mediaComparisons = useCollection<MediaComparison>('mediaComparisons', vehicle.id);

  const [config, setConfig] = useState<ReportConfig>(() => createDefaultReportConfig('veiculo', todayISO()));
  const [step, setStep] = useState<'config' | 'preview'>('config');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger' | 'info'; message: string } | null>(null);

  const meta = getReportTypeMeta(config.type);

  const imageMedia = useMemo(
    () =>
      media
        .filter((m) => m.kind === 'image')
        .sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1)),
    [media],
  );

  const doc = useMemo(
    () =>
      buildReportDocument(config, {
        vehicle,
        settings,
        categories,
        inspectionItems,
        projectItems,
        maintenance,
        reminders,
        expenses,
        financeAccounts,
        financeCategories,
        creditCards,
        creditInvoices,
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
      financeAccounts,
      financeCategories,
      creditCards,
      creditInvoices,
      products,
      productCategories,
      productComparisons,
      media,
      mediaComparisons,
    ],
  );

  const selectType = (type: ReportType) => {
    setConfig(createDefaultReportConfig(type, todayISO()));
    setFeedback(null);
    setStep('config');
  };

  const patch = (updates: Partial<ReportConfig>) => {
    setConfig((prev) => ({ ...prev, ...updates }));
    setFeedback(null);
  };

  const toggleSection = (key: string, checked: boolean) => {
    setConfig((prev) => ({
      ...prev,
      sections: { ...prev.sections, [key]: checked },
    }));
  };

  const toggleMedia = (mediaId: ID, checked: boolean) => {
    setConfig((prev) => {
      const next = checked
        ? [...new Set([...prev.selectedMediaIds, mediaId])]
        : prev.selectedMediaIds.filter((id) => id !== mediaId);
      // Garante que a seção de fotos esteja ativa quando o usuário seleciona imagens
      const sections = checked && 'fotos' in prev.sections ? { ...prev.sections, fotos: true } : prev.sections;
      return { ...prev, selectedMediaIds: next, sections };
    });
  };

  const hasDateRangeFilter =
    config.type === 'inspecoes' || config.type === 'manutencao' || config.type === 'financeiro';

  const productCategoryOptions = useMemo(() => {
    const preset = PRODUCT_CATEGORIES.map((c) => ({ value: c.value, label: c.label }));
    const custom = productCategories.map((c) => ({ value: c.id, label: c.name }));
    return [...preset, ...custom];
  }, [productCategories]);

  const handleExportPdf = async () => {
    setExporting(true);
    setFeedback(null);
    setExportProgress('Montando documento PDF…');
    try {
      const photoCache = new Map<ID, ReturnType<typeof blobToPdfJpeg>>();
      const hasPhotosSection = doc.sections.some((s) => s.kind === 'photos' && s.photos.length > 0);
      if (hasPhotosSection) setExportProgress('Processando fotos selecionadas…');

      const { blob, pageCount } = await generateReportPdf(doc, {
        loadPhoto: hasPhotosSection
          ? async (mediaId) => {
              let promise = photoCache.get(mediaId);
              if (!promise) {
                promise = (async () => {
                  const raw = await getMediaBlob(mediaId);
                  if (!raw) return null;
                  return blobToPdfJpeg(raw, 960, 0.8);
                })();
                photoCache.set(mediaId, promise);
              }
              return promise;
            }
          : undefined,
      });

      const result = await saveBlob(blob, doc.filename, 'Relatório PDF');
      if (result === 'cancelado') {
        setFeedback({ tone: 'info', message: 'Exportação cancelada. Nenhum arquivo foi salvo.' });
      } else {
        setFeedback({
          tone: 'success',
          message: `PDF "${doc.filename}" gerado com sucesso (${pageCount} ${pageCount === 1 ? 'página' : 'páginas'}).`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message: `Não foi possível gerar o PDF: ${(err as Error)?.message || 'erro inesperado.'}`,
      });
    } finally {
      setExporting(false);
      setExportProgress('');
    }
  };

  return (
    <div class="stack">
      <PageHeader
        title="Relatórios"
        subtitle="Monte relatórios do seu veículo, revise a pré-visualização e baixe o PDF gerado neste dispositivo."
        icon="print"
        actions={
          step === 'preview' ? (
            <div class="row-wrap">
              <Button variant="secondary" icon="left" onClick={() => setStep('config')} disabled={exporting}>
                Ajustar configuração
              </Button>
              <Button variant="primary" icon="download" loading={exporting} onClick={handleExportPdf}>
                {exporting ? exportProgress || 'Gerando PDF…' : 'Exportar PDF'}
              </Button>
            </div>
          ) : (
            <Button variant="primary" icon="eye" onClick={() => setStep('preview')}>
              Ver pré-visualização
            </Button>
          )
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} title={feedback.tone === 'success' ? 'PDF pronto' : feedback.tone === 'danger' ? 'Erro na exportação' : 'Exportação'}>
          {feedback.message}
        </Alert>
      )}

      {/* Seletor dos 7 tipos de relatório */}
      <Card title="Tipo de relatório" subtitle="Escolha qual conjunto de dados deseja consolidar." icon="doc">
        <div class="report-type-grid" role="radiogroup" aria-label="Tipos de relatório">
          {REPORT_TYPES.map((rt) => {
            const active = config.type === rt.id;
            return (
              <button
                key={rt.id}
                type="button"
                role="radio"
                aria-checked={active}
                class={`report-type-card ${active ? 'active' : ''}`}
                onClick={() => selectType(rt.id)}
              >
                <span class="report-type-icon">
                  <Icon name={rt.icon} size={18} />
                </span>
                <span class="report-type-body">
                  <strong>{rt.label}</strong>
                  <small>{rt.description}</small>
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      {step === 'config' ? (
        <div class="report-config-grid">
          <Card title={`Configuração: ${meta.label}`} subtitle="Personalize título, período, filtros e observações." icon="edit">
            <div class="form-grid">
              <Field label="Título do relatório" full>
                <TextInput
                  value={config.title}
                  onInput={(v) => patch({ title: v })}
                  placeholder={meta.defaultTitle}
                />
              </Field>
              <Field label="Subtítulo (opcional)">
                <TextInput
                  value={config.subtitle}
                  onInput={(v) => patch({ subtitle: v })}
                  placeholder="Ex.: Avaliação pré-viagem"
                />
              </Field>
              <Field label="Data de emissão">
                <DateInput value={config.generatedDate} onChange={(v) => patch({ generatedDate: v })} />
              </Field>

              {hasDateRangeFilter && (
                <>
                  <Field label="Período inicial (opcional)">
                    <DateInput value={config.fromDate} onChange={(v) => patch({ fromDate: v })} />
                  </Field>
                  <Field label="Período final (opcional)">
                    <DateInput value={config.toDate} onChange={(v) => patch({ toDate: v })} />
                  </Field>
                </>
              )}

              {/* Filtros adaptativos por tipo */}
              {config.type === 'inspecoes' && (
                <>
                  <Field label="Categoria de inspeção">
                    <Select
                      value={config.inspectionCategoryId}
                      onChange={(v) => patch({ inspectionCategoryId: v })}
                      placeholder="Todas as categorias"
                      options={categories
                        .sort((a, b) => a.order - b.order)
                        .map((c) => ({ value: c.id, label: c.name }))}
                    />
                  </Field>
                  <Field label="Status do item">
                    <Select<InspectionStatus | ''>
                      value={config.inspectionStatus}
                      onChange={(v) => patch({ inspectionStatus: v })}
                      placeholder="Todos os status"
                      options={INSPECTION_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                </>
              )}

              {config.type === 'manutencao' && (
                <>
                  <Field label="Área / tipo de serviço">
                    <Select<MaintenanceType | ''>
                      value={config.maintenanceType}
                      onChange={(v) => patch({ maintenanceType: v })}
                      placeholder="Todas as áreas"
                      options={MAINTENANCE_TYPE.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                  <Field label="Status da manutenção">
                    <Select<MaintenanceStatus | ''>
                      value={config.maintenanceStatus}
                      onChange={(v) => patch({ maintenanceStatus: v })}
                      placeholder="Concluídas e planejadas"
                      options={[
                        { value: 'concluida', label: 'Concluída' },
                        { value: 'planejada', label: 'Planejada' },
                      ]}
                    />
                  </Field>
                </>
              )}

              {config.type === 'projeto' && (
                <>
                  <Field label="Projeto específico (opcional)">
                    <Select
                      value={config.projectId}
                      onChange={(v) => patch({ projectId: v })}
                      placeholder="Todos os projetos"
                      options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                    />
                  </Field>
                  <Field label="Status do projeto">
                    <Select<ProjectStatus | ''>
                      value={config.projectStatus}
                      onChange={(v) => patch({ projectStatus: v })}
                      placeholder="Todos os status"
                      options={PROJECT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                </>
              )}

              {config.type === 'financeiro' && (
                <>
                  <Field label="Conta">
                    <Select
                      value={config.accountId}
                      onChange={(v) => patch({ accountId: v })}
                      placeholder="Todas as contas"
                      options={financeAccounts.map((a) => ({ value: a.id, label: a.name }))}
                    />
                  </Field>
                  <Field label="Cartão de crédito">
                    <Select
                      value={config.cardId}
                      onChange={(v) => patch({ cardId: v })}
                      placeholder="Todos os cartões"
                      options={creditCards.map((c) => ({ value: c.id, label: c.name }))}
                    />
                  </Field>
                  <Field label="Categoria">
                    <Select<ExpenseCategory | ''>
                      value={config.expenseCategory}
                      onChange={(v) => patch({ expenseCategory: v })}
                      placeholder="Todas as categorias"
                      options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                  <Field label="Status de pagamento">
                    <Select<PaymentStatus | ''>
                      value={config.paymentStatus}
                      onChange={(v) => patch({ paymentStatus: v })}
                      placeholder="Todos os status"
                      options={PAYMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                  <Field label="Tipo de operação">
                    <Select<OperationKind | ''>
                      value={config.operationKind}
                      onChange={(v) => patch({ operationKind: v })}
                      placeholder="Todas as operações"
                      options={OPERATION_KINDS.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                </>
              )}

              {config.type === 'produtos' && (
                <>
                  <Field label="Categoria do produto">
                    <Select
                      value={config.productCategory}
                      onChange={(v) => patch({ productCategory: v })}
                      placeholder="Todas as categorias"
                      options={productCategoryOptions}
                    />
                  </Field>
                  <Field label="Status de compra">
                    <Select<PurchaseStatus | ''>
                      value={config.purchaseStatus}
                      onChange={(v) => patch({ purchaseStatus: v })}
                      placeholder="Todos os status"
                      options={PURCHASE_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </Field>
                </>
              )}

              <Field label="Observações adicionais (opcional)" full>
                <TextArea
                  rows={3}
                  value={config.notes}
                  onInput={(v) => patch({ notes: v })}
                  placeholder="Notas que aparecerão ao final do relatório…"
                />
              </Field>
            </div>

            {config.type === 'veiculo' && (
              <div class="mt">
                <Alert tone="info" title="Privacidade dos identificadores">
                  <Checkbox
                    checked={config.includeSensitiveVehicleIds}
                    onChange={(v) => patch({ includeSensitiveVehicleIds: v })}
                    label="Incluir placa, chassi (VIN) e RENAVAM neste relatório"
                    hint="Desmarcado por padrão. Marque apenas se precisar gerar um documento completo para uso privado."
                  />
                </Alert>
              </div>
            )}
          </Card>

          <div class="stack">
            <Card title="Seções incluídas" subtitle="Escolha exatamente o que entrar no PDF." icon="layers">
              <div class="stack-sm">
                {meta.sections.map((s) => (
                  <Checkbox
                    key={s.key}
                    checked={!!config.sections[s.key]}
                    onChange={(v) => toggleSection(s.key, v)}
                    label={s.label}
                  />
                ))}
              </div>
            </Card>

            <Card title="Resumo do arquivo" icon="doc">
              <div class="stack-sm">
                <div class="report-meta-line">
                  <span class="muted">Arquivo sugerido</span>
                  <code class="report-filename">{doc.filename}</code>
                </div>
                <div class="report-meta-line">
                  <span class="muted">Registros no recorte</span>
                  <strong>{formatNumber(doc.recordCount)}</strong>
                </div>
                <div class="report-meta-line">
                  <span class="muted">Estimativa de páginas</span>
                  <Badge tone="accent">~{doc.estimatedPages} página(s)</Badge>
                </div>
                {doc.isEmpty && (
                  <Alert tone="warning" title="Poucos dados no recorte">
                    Nenhum registro corresponde aos filtros atuais. Você ainda pode abrir a pré-visualização ou ajustar os filtros.
                  </Alert>
                )}
                <div class="form-actions mt-sm">
                  <Button variant="primary" icon="eye" block onClick={() => setStep('preview')}>
                    Gerar pré-visualização
                  </Button>
                </div>
              </div>
            </Card>
          </div>

          {/* Seleção manual de fotos (somente Inspeções e Galeria) */}
          {(config.type === 'galeria' || config.type === 'inspecoes') && (
            <Card
              title="Seleção manual de fotos"
              subtitle="Nenhuma foto é adicionada automaticamente. Escolha apenas as que devem entrar no PDF."
              icon="image"
              class="report-span-all"
              actions={
                imageMedia.length > 0 && (
                  <div class="row-wrap">
                    <Badge tone="info">{config.selectedMediaIds.length} selecionada(s)</Badge>
                    {config.selectedMediaIds.length > 0 && (
                      <Button variant="ghost" size="sm" onClick={() => patch({ selectedMediaIds: [] })}>
                        Limpar seleção
                      </Button>
                    )}
                  </div>
                )
              }
            >
              {imageMedia.length === 0 ? (
                <EmptyState
                  icon="camera"
                  title="Nenhuma foto cadastrada na galeria"
                  text="Adicione fotos no módulo Galeria ou nos itens de inspeção para incluí-las neste relatório."
                />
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
                          <ReportPhotoThumb mediaId={m.id} alt={m.description || m.name} />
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
          )}
        </div>
      ) : (
        <div class="stack">
          <Card>
            <div class="report-preview-bar">
              <div class="row-wrap">
                <Badge tone="accent">~{doc.estimatedPages} página(s)</Badge>
                <Badge tone="neutral">{formatNumber(doc.recordCount)} registro(s)</Badge>
                <span class="muted report-filename">{doc.filename}</span>
              </div>
              <div class="row-wrap">
                <Button variant="secondary" icon="left" onClick={() => setStep('config')} disabled={exporting}>
                  Voltar e editar
                </Button>
                <Button variant="primary" icon="download" loading={exporting} onClick={handleExportPdf}>
                  {exporting ? exportProgress || 'Gerando PDF…' : 'Baixar PDF'}
                </Button>
              </div>
            </div>
          </Card>

          {doc.isEmpty && (
            <Alert tone="warning" title="Relatório sem registros no filtro atual">
              Não há registros suficientes para o período ou filtros selecionados. Ajuste a configuração para incluir mais dados.
            </Alert>
          )}

          <ReportPreviewSheet doc={doc} />
        </div>
      )}
    </div>
  );
}
