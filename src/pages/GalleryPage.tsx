import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MEDIA_PHASE, MEDIA_TAGS, labelOf } from '../data/options';
import {
  deleteMediaComparison,
  newMediaComparison,
  saveMediaComparison,
} from '../db/repo';
import {
  MEDIA_ORIGIN_OPTIONS,
  filterAndSortMedia,
  groupMediaByTimeline,
  parseMediaRefs,
  resolveMediaOrigins,
  validateComparisonSelection,
  type GallerySort,
  type MediaOrigin,
} from '../lib/gallery';
import { formatBytes, formatDate, formatDateTime, formatDuration, pct } from '../lib/utils';
import {
  addMediaFiles,
  deleteMedia,
  getMediaBlob,
  storageEstimate,
  storageLevel,
  updateMedia,
  type StorageInfo,
} from '../services/media';
import { useApp, useCollection } from '../state/hooks';
import type {
  Expense,
  ID,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaComparison,
  MediaKind,
  MediaPhase,
  MediaRecord,
  MediaTag,
  ProjectItem,
  RefKey,
} from '../types';
import { Icon } from '../components/Icon';
import { VehiclePhoto } from '../components/VehiclePhoto';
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
  OptionBadge,
  PageHeader,
  ProgressBar,
  SearchInput,
  Select,
  Tabs,
  TextArea,
  TextInput,
} from '../components/ui';

type GalleryTab = 'grade' | 'linha-do-tempo' | 'comparar';
const PAGE_SIZE = 24;

function OriginalMediaView({ media, zoom = 1 }: { media: MediaRecord; zoom?: number }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    setBlobUrl(null);
    setMissing(false);

    getMediaBlob(media.id)
      .then((blob) => {
        if (!active) return;
        if (!blob) {
          setMissing(true);
          return;
        }
        url = URL.createObjectURL(blob);
        setBlobUrl(url);
      })
      .catch(() => {
        if (active) setMissing(true);
      });

    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [media.id]);

  if (missing) {
    return (
      <Alert tone="warning" title="Arquivo ausente">
        O registro de metadados existe, mas o arquivo binário não foi encontrado neste navegador.
      </Alert>
    );
  }
  if (!blobUrl) {
    return (
      <div
        class="photo-skeleton photo-skeleton-viewer"
        role="status"
        aria-label="Carregando mídia original"
      />
    );
  }
  if (media.kind === 'video') {
    return <video class="media-viewer-el" src={blobUrl} controls playsInline preload="metadata" />;
  }
  return (
    <div class="zoom-stage">
      <img
        class="media-viewer-el zoom-img"
        src={blobUrl}
        alt={media.description || media.name}
        style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center center' } : undefined}
      />
    </div>
  );
}

export function GalleryPage() {
  const { vehicle } = useApp();

  const media = useCollection<MediaRecord>('media', vehicle.id);
  const comparisons = useCollection<MediaComparison>('mediaComparisons', vehicle.id);
  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);

  const [tab, setTab] = useState<GalleryTab>('grade');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'danger' | 'info'; text: string } | null>(null);

  // Filtros
  const [query, setQuery] = useState('');
  const [originFilter, setOriginFilter] = useState<MediaOrigin>('');
  const [tagFilter, setTagFilter] = useState<MediaTag | ''>('');
  const [kindFilter, setKindFilter] = useState<MediaKind | ''>('');
  const [phaseFilter, setPhaseFilter] = useState<MediaPhase | ''>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [inspFilter, setInspFilter] = useState('');
  const [projFilter, setProjFilter] = useState('');
  const [maintFilter, setMaintFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [sort, setSort] = useState<GallerySort>('newest');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Lightbox em tela cheia
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  // Upload
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [upPhase, setUpPhase] = useState<MediaPhase>('geral');
  const [upTags, setUpTags] = useState<MediaTag[]>([]);
  const [upCategoryId, setUpCategoryId] = useState('');
  const [upInspId, setUpInspId] = useState('');
  const [upProjId, setUpProjId] = useState('');
  const [upMaintId, setUpMaintId] = useState('');
  const [upDesc, setUpDesc] = useState('');
  const [upNotes, setUpNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);

  // Detalhe / edição
  const [selected, setSelected] = useState<MediaRecord | null>(null);
  const [editDesc, setEditDesc] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editPhase, setEditPhase] = useState<MediaPhase>('geral');
  const [editTags, setEditTags] = useState<MediaTag[]>([]);
  const [editCatId, setEditCatId] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MediaRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Comparação antes/depois
  const [beforeId, setBeforeId] = useState('');
  const [afterId, setAfterId] = useState('');
  const [zoom, setZoom] = useState(1);
  const [cmpTitle, setCmpTitle] = useState('');
  const [cmpNotes, setCmpNotes] = useState('');
  const [cmpInspId, setCmpInspId] = useState('');
  const [cmpProjId, setCmpProjId] = useState('');
  const [cmpError, setCmpError] = useState<string | null>(null);
  const [savingCmp, setSavingCmp] = useState(false);

  useEffect(() => {
    storageEstimate().then(setStorage);
  }, [media.length]);

  useEffect(() => {
    if (selected) {
      setEditDesc(selected.description);
      setEditNotes(selected.notes || '');
      setEditDate(selected.takenAt);
      setEditPhase(selected.phase);
      setEditTags(selected.tags ?? []);
      setEditCatId(selected.categoryId);
    }
  }, [selected]);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const inspMap = useMemo(() => new Map(inspectionItems.map((i) => [i.id, i.name])), [inspectionItems]);
  const projMap = useMemo(() => new Map(projectItems.map((p) => [p.id, p.title])), [projectItems]);
  const maintMap = useMemo(() => new Map(maintenance.map((m) => [m.id, m.description || m.component || 'Manutenção'])), [maintenance]);
  const expMap = useMemo(() => new Map(expenses.map((e) => [e.id, e.description])), [expenses]);

  const originCounts = useMemo(() => {
    const counts: Record<Exclude<MediaOrigin, ''>, number> = {
      vehicle: 0,
      inspection: 0,
      maintenance: 0,
      finance: 0,
      other: 0,
    };
    for (const m of media) {
      for (const o of resolveMediaOrigins(m, vehicle.mainPhotoId)) {
        counts[o] += 1;
      }
    }
    return counts;
  }, [media, vehicle.mainPhotoId]);

  const filtered = useMemo(
    () =>
      filterAndSortMedia(
        media,
        {
          query,
          origin: originFilter,
          tag: tagFilter,
          kind: kindFilter,
          phase: phaseFilter,
          categoryId: categoryFilter,
          inspectionItemId: inspFilter,
          projectItemId: projFilter,
          maintenanceId: maintFilter,
          fromDate,
          toDate,
        },
        sort,
        vehicle.mainPhotoId,
      ),
    [media, query, originFilter, tagFilter, kindFilter, phaseFilter, categoryFilter, inspFilter, projFilter, maintFilter, fromDate, toDate, sort, vehicle.mainPhotoId],
  );

  // Atalhos de teclado no Lightbox (Esc fecha, setas navegam)
  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
      } else if (e.key === 'ArrowRight') {
        setLightboxIndex((idx) => (idx === null ? null : (idx + 1) % Math.max(1, filtered.length)));
      } else if (e.key === 'ArrowLeft') {
        setLightboxIndex((idx) =>
          idx === null ? null : (idx - 1 + filtered.length) % Math.max(1, filtered.length),
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, filtered.length]);

  const visibleGridItems = filtered.slice(0, visibleLimit);
  const timelineGroups = useMemo(() => groupMediaByTimeline(filtered), [filtered]);
  const photosOnly = useMemo(() => filtered.filter((m) => m.kind === 'image'), [filtered]);
  const allPhotos = useMemo(() => media.filter((m) => m.kind === 'image'), [media]);

  const beforePhoto = allPhotos.find((m) => m.id === beforeId);
  const afterPhoto = allPhotos.find((m) => m.id === afterId);

  const hasFilters = !!(query.trim() || originFilter || tagFilter || kindFilter || phaseFilter || categoryFilter || inspFilter || projFilter || maintFilter || fromDate || toDate);

  function toggleTag(list: MediaTag[], tag: MediaTag): MediaTag[] {
    return list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag];
  }

  async function handleUploadFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadErrors([]);
    try {
      const refs: RefKey[] = [];
      if (upInspId) refs.push(`inspection:${upInspId}`);
      if (upProjId) refs.push(`project:${upProjId}`);
      if (upMaintId) refs.push(`maintenance:${upMaintId}`);
      if (upCategoryId) refs.push(`category:${upCategoryId}`);
      if (refs.length === 0) refs.push(`vehicle:${vehicle.id}`);

      const res = await addMediaFiles(files, {
        vehicleId: vehicle.id,
        refs,
        categoryId: upCategoryId,
        phase: upPhase,
        tags: upTags,
        description: upDesc.trim(),
      });

      if (res.added.length > 0 && upNotes.trim()) {
        for (const rec of res.added) {
          await updateMedia({ ...rec, notes: upNotes.trim() });
        }
      }

      if (res.errors.length > 0) setUploadErrors(res.errors);
      if (res.added.length > 0) {
        setFeedback({ tone: 'success', text: `${res.added.length} arquivo(s) salvo(s) no dispositivo.` });
        if (res.errors.length === 0) {
          setUploadOpen(false);
          setUpDesc('');
          setUpNotes('');
          setUpTags([]);
        }
      }
    } catch (err) {
      setUploadErrors([(err as Error).message || 'Falha ao salvar arquivos.']);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  }

  async function handleSaveMeta() {
    if (!selected) return;
    setSavingMeta(true);
    try {
      const updated = await updateMedia({
        ...selected,
        description: editDesc.trim(),
        notes: editNotes.trim(),
        takenAt: editDate || selected.takenAt,
        phase: editPhase,
        tags: editTags,
        categoryId: editCatId,
      });
      setSelected(updated);
      setFeedback({ tone: 'success', text: 'Metadados atualizados sem duplicar o arquivo.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Erro ao salvar metadados.' });
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteMedia(deleteTarget.id);
      if (selected?.id === deleteTarget.id) setSelected(null);
      setDeleteTarget(null);
      setFeedback({ tone: 'info', text: 'Mídia removida do dispositivo e vínculos atualizados.' });
    } finally {
      setDeleting(false);
    }
  }

  async function handleSaveComparison() {
    setCmpError(null);
    const err = validateComparisonSelection(beforePhoto, afterPhoto);
    if (err) {
      setCmpError(err);
      return;
    }
    setSavingCmp(true);
    try {
      await saveMediaComparison(
        newMediaComparison(vehicle.id, {
          title: cmpTitle.trim(),
          beforeMediaId: beforePhoto!.id,
          afterMediaId: afterPhoto!.id,
          categoryId: beforePhoto!.categoryId || afterPhoto!.categoryId || '',
          inspectionItemId: cmpInspId,
          projectItemId: cmpProjId,
          notes: cmpNotes.trim(),
        }),
      );
      setCmpTitle('');
      setCmpNotes('');
      setFeedback({ tone: 'success', text: 'Comparação salva localmente (referenciando apenas as fotos originais).' });
    } catch (e) {
      setCmpError((e as Error).message || 'Erro ao salvar comparação.');
    } finally {
      setSavingCmp(false);
    }
  }

  function clearFilters() {
    setQuery('');
    setOriginFilter('');
    setTagFilter('');
    setKindFilter('');
    setPhaseFilter('');
    setCategoryFilter('');
    setInspFilter('');
    setProjFilter('');
    setMaintFilter('');
    setFromDate('');
    setToDate('');
  }

  const level = storage ? storageLevel(storage) : 'ok';
  const usedPct = storage?.quota ? pct(storage.usage, storage.quota) : 0;

  return (
    <>
      <PageHeader
        icon="image"
        title="Galeria"
        subtitle="Fotos e vídeos salvos localmente no dispositivo, organizados por área, data e antes/depois."
        actions={
          <div class="row-wrap">
            <Button variant="secondary" size="sm" icon="compare" onClick={() => setTab('comparar')}>
              Comparar fotos
            </Button>
            <Button variant="primary" size="sm" icon="camera" onClick={() => {
              setUploadErrors([]);
              setUploadOpen(true);
            }}>
              Adicionar mídia
            </Button>
          </div>
        }
      />

      {storage?.supported && (
        <div class="card mb gallery-storage-strip">
          <div class="gallery-storage-main">
            <ProgressBar
              value={usedPct}
              tone={level === 'critico' ? 'danger' : level === 'atencao' ? 'warning' : 'accent'}
              label={`Armazenamento local estimado: ${formatBytes(storage.usage)} de ${formatBytes(storage.quota)} (não é permanente nem ilimitado)`}
              showValue
            />
          </div>
          <a class="btn btn-ghost btn-sm" href="#/configuracoes">
            Backup e espaço <Icon name="right" size={14} />
          </a>
        </div>
      )}

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <Tabs<GalleryTab>
        value={tab}
        onChange={setTab}
        class="mb"
        tabs={[
          { value: 'grade', label: 'Grade', icon: 'grid', count: filtered.length },
          { value: 'linha-do-tempo', label: 'Linha do tempo', icon: 'history', count: timelineGroups.length },
          { value: 'comparar', label: 'Antes e depois', icon: 'compare', count: comparisons.length },
        ]}
      />

      {tab !== 'comparar' && (
        <div class="stack mb">
          {/* Filtro unificado por origem (sem duplicar arquivos no banco) */}
          <div class="chips" role="group" aria-label="Filtrar mídia por origem">
            <button
              type="button"
              class={`chip ${originFilter === '' ? 'active' : ''}`}
              onClick={() => setOriginFilter('')}
            >
              Todas ({media.length})
            </button>
            {MEDIA_ORIGIN_OPTIONS.filter((o) => o.value !== 'other' || originCounts.other > 0).map((o) => (
              <button
                key={o.value}
                type="button"
                class={`chip ${originFilter === o.value ? 'active' : ''}`}
                onClick={() => setOriginFilter(originFilter === o.value ? '' : o.value)}
              >
                {o.label} ({originCounts[o.value]})
              </button>
            ))}
          </div>

          <div class="toolbar insp-toolbar" style={{ marginBottom: 0 }}>
            <SearchInput value={query} onInput={setQuery} placeholder="Buscar por descrição, etiqueta, nota ou arquivo…" />
            <Select<MediaTag | ''>
              value={tagFilter}
              onChange={(v) => setTagFilter(v || '')}
              placeholder="Todas as etiquetas"
              options={MEDIA_TAGS.map((t) => ({ value: t.value, label: t.label }))}
              aria-label="Etiqueta da foto"
            />
            <Select
              value={kindFilter}
              onChange={setKindFilter}
              placeholder="Fotos e vídeos"
              options={[
                { value: 'image', label: 'Somente fotos' },
                { value: 'video', label: 'Somente vídeos' },
              ]}
              aria-label="Tipo de mídia"
            />
            <Select
              value={phaseFilter}
              onChange={setPhaseFilter}
              placeholder="Todas as etapas"
              options={MEDIA_PHASE.map((o) => ({ value: o.value, label: o.label }))}
              aria-label="Etapa antes/depois"
            />
            <Select<GallerySort>
              value={sort}
              onChange={setSort}
              options={[
                { value: 'newest', label: 'Mais recentes primeiro' },
                { value: 'oldest', label: 'Mais antigas primeiro' },
              ]}
              aria-label="Ordenação"
            />
            <Button variant="ghost" size="sm" icon={showAdvanced ? 'up' : 'filter'} onClick={() => setShowAdvanced(!showAdvanced)}>
              Filtros
            </Button>
            {hasFilters && (
              <Button variant="ghost" size="sm" icon="x" onClick={clearFilters}>
                Limpar
              </Button>
            )}
          </div>

          {showAdvanced && (
            <Card>
              <div class="form-grid">
                <Field label="Área / categoria">
                  <Select
                    value={categoryFilter}
                    onChange={setCategoryFilter}
                    placeholder="Todas as áreas"
                    options={categories.map((c) => ({ value: c.id, label: c.name }))}
                  />
                </Field>
                <Field label="Item de inspeção">
                  <Select
                    value={inspFilter}
                    onChange={setInspFilter}
                    placeholder="Todos os itens"
                    options={inspectionItems.map((i) => ({ value: i.id, label: i.name }))}
                  />
                </Field>
                <Field label="Tarefa do projeto">
                  <Select
                    value={projFilter}
                    onChange={setProjFilter}
                    placeholder="Todas as tarefas"
                    options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                  />
                </Field>
                <Field label="Manutenção">
                  <Select
                    value={maintFilter}
                    onChange={setMaintFilter}
                    placeholder="Todos os registros"
                    options={maintenance.map((m) => ({ value: m.id, label: m.description || m.component || 'Serviço' }))}
                  />
                </Field>
                <Field label="Data inicial">
                  <DateInput value={fromDate} onChange={setFromDate} />
                </Field>
                <Field label="Data final">
                  <DateInput value={toDate} onChange={setToDate} />
                </Field>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* -------------------- ABA: GRADE -------------------- */}
      {tab === 'grade' && (
        filtered.length === 0 ? (
          <Card>
            <EmptyState
              icon="image"
              title={media.length === 0 ? 'Nenhuma foto ou vídeo ainda' : 'Nenhuma mídia encontrada'}
              text={
                media.length === 0
                  ? 'Adicione fotos da frente, traseira, interior, cofre do motor ou detalhes de reparos. Tudo fica salvo localmente no dispositivo.'
                  : 'Ajuste a busca ou limpe os filtros para ver outros registros.'
              }
              action={
                <Button variant="primary" size="sm" icon="camera" onClick={() => setUploadOpen(true)}>
                  Adicionar primeira mídia
                </Button>
              }
            />
          </Card>
        ) : (
          <>
            <div class="media-grid">
              {visibleGridItems.map((m, idx) => {
                const parsed = parseMediaRefs(m.refs);
                const origins = resolveMediaOrigins(m, vehicle.mainPhotoId);
                const originLabel = MEDIA_ORIGIN_OPTIONS.find((o) => o.value === origins[0])?.label || 'Galeria';
                const areaLabel = m.categoryId ? catMap.get(m.categoryId) : parsed.vehicleIds.length ? 'Veículo' : originLabel;
                return (
                  <figure class="media-card" key={m.id}>
                    <button
                      type="button"
                      class="media-thumb-btn"
                      onClick={() => setLightboxIndex(idx)}
                      aria-label={`Ampliar ${m.description || m.name}`}
                    >
                      {m.kind === 'video' ? (
                        <div class="media-video-thumb">
                          <VehiclePhoto mediaId={m.id} alt={m.description || m.name} variant="thumb" />
                          <span class="media-play-badge" aria-hidden="true">
                            <Icon name="play" size={16} />
                          </span>
                          {m.duration !== null && <span class="media-duration">{formatDuration(m.duration)}</span>}
                        </div>
                      ) : (
                        <VehiclePhoto mediaId={m.id} alt={m.description || m.name} variant="thumb" />
                      )}
                    </button>
                    <figcaption class="media-card-body">
                      <div class="media-card-badges">
                        <Badge tone={m.kind === 'video' ? 'info' : 'neutral'}>
                          {originLabel}
                        </Badge>
                        <OptionBadge options={MEDIA_PHASE} value={m.phase} />
                      </div>
                      <button
                        type="button"
                        class="media-card-title media-card-title-btn"
                        title={m.description || m.name}
                        onClick={() => setSelected(m)}
                      >
                        {m.description || m.name}
                      </button>
                      {(m.tags ?? []).length > 0 && (
                        <div class="row-wrap" style={{ gap: '4px' }}>
                          {(m.tags ?? []).slice(0, 3).map((t) => (
                            <span class="gallery-tag-pill" key={t}>{labelOf(MEDIA_TAGS, t)}</span>
                          ))}
                        </div>
                      )}
                      <div class="media-card-meta">
                        <span>{formatDate(m.takenAt)}</span>
                        <span>{areaLabel || formatBytes(m.size)}</span>
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>

            {filtered.length > visibleLimit && (
              <div class="row-wrap mt" style={{ justifyContent: 'center' }}>
                <Button variant="secondary" onClick={() => setVisibleLimit((l) => l + PAGE_SIZE)}>
                  Carregar mais ({filtered.length - visibleLimit} restante(s))
                </Button>
              </div>
            )}
          </>
        )
      )}

      {/* -------------------- ABA: LINHA DO TEMPO -------------------- */}
      {tab === 'linha-do-tempo' && (
        timelineGroups.length === 0 ? (
          <Card>
            <EmptyState
              icon="history"
              title="Sem registros na linha do tempo"
              text="As fotos e vídeos aparecerão organizados cronologicamente aqui."
            />
          </Card>
        ) : (
          <div class="stack">
            {timelineGroups.map((group) => (
              <Card key={group.date} title={formatDate(group.date)} subtitle={`${group.items.length} registro(s)`} icon="calendar">
                <div class="timeline-list">
                  {group.items.map((m) => {
                    const parsed = parseMediaRefs(m.refs);
                    return (
                      <button type="button" class="timeline-row" key={m.id} onClick={() => setSelected(m)}>
                        <div class="timeline-thumb">
                          <VehiclePhoto mediaId={m.id} alt={m.description || m.name} variant="thumb" />
                          {m.kind === 'video' && (
                            <span class="media-play-badge sm" aria-hidden="true">
                              <Icon name="play" size={12} />
                            </span>
                          )}
                        </div>
                        <div class="item-row-main">
                          <div class="item-row-title">{m.description || m.name}</div>
                          <div class="item-row-sub">
                            {formatDateTime(m.createdAt)}
                            {m.categoryId && catMap.get(m.categoryId) ? ` · ${catMap.get(m.categoryId)}` : ''}
                            {parsed.inspectionIds[0] && inspMap.get(parsed.inspectionIds[0]) ? ` · ${inspMap.get(parsed.inspectionIds[0])}` : ''}
                            {parsed.projectIds[0] && projMap.get(parsed.projectIds[0]) ? ` · ${projMap.get(parsed.projectIds[0])}` : ''}
                            {parsed.maintenanceIds[0] && maintMap.get(parsed.maintenanceIds[0]) ? ` · ${maintMap.get(parsed.maintenanceIds[0])}` : ''}
                          </div>
                          {m.notes && <p class="field-hint mt-sm">{m.notes}</p>}
                        </div>
                        <div class="row-wrap">
                          <OptionBadge options={MEDIA_PHASE} value={m.phase} />
                          <Icon name="right" size={16} class="muted" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {/* -------------------- ABA: ANTES E DEPOIS -------------------- */}
      {tab === 'comparar' && (
        <div class="stack">
          <Alert tone="info" title="Comparação visual apenas">
            A comparação usa as fotos originais (<strong>sem copiar Blobs</strong>). Diferenças
            visuais documentam aparência e evolução estética — <strong>não comprovam sucesso de reparo mecânico</strong>.
          </Alert>

          <Card title="Nova comparação lado a lado" icon="compare">
            {allPhotos.length < 2 ? (
              <EmptyState
                icon="compare"
                title="Adicione pelo menos 2 fotos"
                text="Envie duas fotos diferentes do veículo ou de um componente para compará-las lado a lado."
              />
            ) : (
              <div class="stack">
                {cmpError && <Alert tone="danger">{cmpError}</Alert>}
                <div class="form-grid">
                  <Field label="Foto Antes">
                    <Select
                      value={beforeId}
                      onChange={setBeforeId}
                      placeholder="Selecione a foto anterior…"
                      options={(photosOnly.length ? photosOnly : allPhotos).map((p) => ({
                        value: p.id,
                        label: `${formatDate(p.takenAt)} · ${labelOf(MEDIA_PHASE, p.phase)} · ${p.description || p.name}`,
                      }))}
                    />
                  </Field>
                  <Field label="Foto Depois">
                    <Select
                      value={afterId}
                      onChange={setAfterId}
                      placeholder="Selecione a foto atual…"
                      options={(photosOnly.length ? photosOnly : allPhotos).map((p) => ({
                        value: p.id,
                        label: `${formatDate(p.takenAt)} · ${labelOf(MEDIA_PHASE, p.phase)} · ${p.description || p.name}`,
                      }))}
                    />
                  </Field>
                </div>

                {(beforePhoto || afterPhoto) && (
                  <>
                    <div class="zoom-bar">
                      <span class="field-label">Zoom sincronizado: {Math.round(zoom * 100)}%</span>
                      <input
                        type="range"
                        min="1"
                        max="2.5"
                        step="0.1"
                        value={zoom}
                        onInput={(e) => setZoom(Number((e.target as HTMLInputElement).value))}
                        aria-label="Zoom sincronizado das fotos"
                      />
                      {zoom !== 1 && (
                        <Button variant="ghost" size="sm" onClick={() => setZoom(1)}>
                          100%
                        </Button>
                      )}
                    </div>

                    <div class="compare-grid">
                      <div class="compare-col">
                        <div class="row-wrap mb-sm" style={{ justifyContent: 'space-between' }}>
                          <Badge tone="warning">Antes</Badge>
                          <span class="field-hint">{beforePhoto ? formatDate(beforePhoto.takenAt) : '—'}</span>
                        </div>
                        <div class="media-viewer-wrap">
                          {beforePhoto ? <OriginalMediaView media={beforePhoto} zoom={zoom} /> : <p class="muted">Selecione uma foto</p>}
                        </div>
                      </div>
                      <div class="compare-col">
                        <div class="row-wrap mb-sm" style={{ justifyContent: 'space-between' }}>
                          <Badge tone="success">Depois</Badge>
                          <span class="field-hint">{afterPhoto ? formatDate(afterPhoto.takenAt) : '—'}</span>
                        </div>
                        <div class="media-viewer-wrap">
                          {afterPhoto ? <OriginalMediaView media={afterPhoto} zoom={zoom} /> : <p class="muted">Selecione uma foto</p>}
                        </div>
                      </div>
                    </div>
                  </>
                )}

                <div class="form-grid">
                  <Field label="Título da comparação (opcional)">
                    <TextInput value={cmpTitle} onInput={setCmpTitle} placeholder="Ex.: Polimento do capô" />
                  </Field>
                  <Field label="Item de inspeção relacionado (opcional)">
                    <Select
                      value={cmpInspId}
                      onChange={setCmpInspId}
                      placeholder="Nenhum"
                      options={inspectionItems.map((i) => ({ value: i.id, label: i.name }))}
                    />
                  </Field>
                  <Field label="Tarefa do projeto relacionada (opcional)">
                    <Select
                      value={cmpProjId}
                      onChange={setCmpProjId}
                      placeholder="Nenhuma"
                      options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                    />
                  </Field>
                  <Field label="Notas (opcional)">
                    <TextInput value={cmpNotes} onInput={setCmpNotes} placeholder="Observações sobre o resultado" />
                  </Field>
                </div>

                <div class="form-actions">
                  <Button variant="primary" icon="save" loading={savingCmp} onClick={handleSaveComparison}>
                    Salvar comparação
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {comparisons.length > 0 && (
            <Card title="Comparações Antes / Depois salvas" subtitle="Pares vinculados a reparos e seleções manuais." icon="bookmark">
              <div class="compare-saved-grid">
                {comparisons.map((cmp) => {
                  const b = media.find((m) => m.id === cmp.beforeMediaId);
                  const a = media.find((m) => m.id === cmp.afterMediaId);
                  return (
                    <div class="compare-saved-card" key={cmp.id}>
                      <div class="compare-saved-pair">
                        <div class="compare-saved-slot">
                          <span class="compare-saved-label tone-warning">Antes</span>
                          <VehiclePhoto mediaId={cmp.beforeMediaId} alt={`Antes — ${cmp.title}`} variant="thumb" />
                        </div>
                        <div class="compare-saved-slot">
                          <span class="compare-saved-label tone-success">Depois</span>
                          <VehiclePhoto mediaId={cmp.afterMediaId} alt={`Depois — ${cmp.title}`} variant="thumb" />
                        </div>
                      </div>
                      <div class="compare-saved-body">
                        <div class="item-row-title">{cmp.title || 'Comparação de reparo'}</div>
                        <div class="item-row-sub">
                          {b ? formatDate(b.takenAt) : 'Foto ausente'} → {a ? formatDate(a.takenAt) : 'Foto ausente'}
                          {cmp.inspectionItemId && inspMap.get(cmp.inspectionItemId) ? ` · ${inspMap.get(cmp.inspectionItemId)}` : ''}
                          {cmp.maintenanceId && maintMap.get(cmp.maintenanceId) ? ` · ${maintMap.get(cmp.maintenanceId)}` : ''}
                          {cmp.projectItemId && projMap.get(cmp.projectItemId) ? ` · ${projMap.get(cmp.projectItemId)}` : ''}
                        </div>
                        <div class="row-wrap mt-sm">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setBeforeId(cmp.beforeMediaId);
                              setAfterId(cmp.afterMediaId);
                              setZoom(1);
                            }}
                          >
                            Ampliar par
                          </Button>
                          <Button variant="ghost" size="sm" icon="trash" onClick={() => deleteMediaComparison(cmp.id)}>
                            Excluir
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ==================== MODAL UPLOAD / CAPTURA ==================== */}
      <Modal
        open={uploadOpen}
        size="md"
        title="Adicionar fotos e vídeos"
        subtitle="Armazenado localmente no dispositivo. Nenhum arquivo é enviado para servidores externos."
        onClose={() => setUploadOpen(false)}
      >
        <div class="stack">
          {uploadErrors.length > 0 && (
            <Alert tone="danger" title="Erros ao adicionar arquivos">
              {uploadErrors.map((e, i) => <div key={i}>{e}</div>)}
            </Alert>
          )}
          <div class="form-grid">
            <Field label="Etapa">
              <Select value={upPhase} onChange={setUpPhase} options={MEDIA_PHASE.map((o) => ({ value: o.value, label: o.label }))} />
            </Field>
            <Field label="Área / categoria (opcional)">
              <Select value={upCategoryId} onChange={setUpCategoryId} placeholder="Nenhuma" options={categories.map((c) => ({ value: c.id, label: c.name }))} />
            </Field>
            <Field label="Item de inspeção (opcional)">
              <Select value={upInspId} onChange={setUpInspId} placeholder="Nenhum" options={inspectionItems.map((i) => ({ value: i.id, label: i.name }))} />
            </Field>
            <Field label="Tarefa do projeto (opcional)">
              <Select value={upProjId} onChange={setUpProjId} placeholder="Nenhuma" options={projectItems.map((p) => ({ value: p.id, label: p.title }))} />
            </Field>
            <Field label="Manutenção (opcional)" full>
              <Select value={upMaintId} onChange={setUpMaintId} placeholder="Nenhuma" options={maintenance.map((m) => ({ value: m.id, label: m.description || m.component || 'Serviço' }))} />
            </Field>
            <Field label="Descrição (opcional)" full>
              <TextInput value={upDesc} onInput={setUpDesc} placeholder="Ex.: Farol dianteiro esquerdo" />
            </Field>
            <Field label="Notas (opcional)" full>
              <TextArea value={upNotes} onInput={setUpNotes} rows={2} placeholder="Anotações adicionais sobre a imagem ou vídeo" />
            </Field>
            <Field label="Etiquetas (opcional)" full>
              <div class="chips">
                {MEDIA_TAGS.map((t) => {
                  const active = upTags.includes(t.value);
                  return (
                    <button
                      type="button"
                      key={t.value}
                      class={`chip ${active ? 'active' : ''}`}
                      onClick={() => setUpTags((prev) => toggleTag(prev, t.value))}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </Field>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*"
            multiple
            class="sr-only"
            onChange={(e) => handleUploadFiles((e.target as HTMLInputElement).files)}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            class="sr-only"
            onChange={(e) => handleUploadFiles((e.target as HTMLInputElement).files)}
          />

          <div class="row-wrap">
            <Button variant="primary" icon="upload" loading={uploading} onClick={() => fileInputRef.current?.click()}>
              Escolher arquivos
            </Button>
            <Button variant="secondary" icon="camera" loading={uploading} onClick={() => cameraInputRef.current?.click()}>
              Usar câmera (celular)
            </Button>
          </div>
        </div>
      </Modal>

      {/* ==================== MODAL DETALHE DA MÍDIA ==================== */}
      <Modal
        open={!!selected}
        size="lg"
        title={selected?.kind === 'video' ? 'Vídeo da galeria' : 'Foto da galeria'}
        subtitle={selected ? `${selected.name} · ${formatBytes(selected.size)}${selected.width && selected.height ? ` · ${selected.width}×${selected.height}` : ''}` : ''}
        onClose={() => setSelected(null)}
        footer={
          selected && (
            <>
              <Button variant="danger" icon="trash" onClick={() => setDeleteTarget(selected)}>
                Excluir mídia
              </Button>
              <Button variant="primary" icon="save" loading={savingMeta} onClick={handleSaveMeta}>
                Salvar metadados
              </Button>
            </>
          )
        }
      >
        {selected && (() => {
          const parsed = parseMediaRefs(selected.refs);
          return (
            <div class="stack">
              <div class="media-viewer-wrap">
                <OriginalMediaView media={selected} />
              </div>

              {(parsed.inspectionIds.length > 0 || parsed.projectIds.length > 0 || parsed.maintenanceIds.length > 0 || parsed.expenseIds.length > 0) && (
                <div class="row-wrap">
                  {parsed.inspectionIds.map((id) => (
                    <a class="badge tone-info" href={`#/inspecao/item/${id}`} key={`i-${id}`}>
                      Inspeção: {inspMap.get(id) || id.slice(0, 6)}
                    </a>
                  ))}
                  {parsed.projectIds.map((id) => (
                    <a class="badge tone-purple" href={`#/projeto/${id}`} key={`p-${id}`}>
                      Projeto: {projMap.get(id) || id.slice(0, 6)}
                    </a>
                  ))}
                  {parsed.maintenanceIds.map((id) => (
                    <a class="badge tone-success" href={`#/manutencao/${id}`} key={`m-${id}`}>
                      Manutenção: {maintMap.get(id) || id.slice(0, 6)}
                    </a>
                  ))}
                  {parsed.expenseIds.map((id) => (
                    <a class="badge tone-warning" href="#/financeiro" key={`e-${id}`}>
                      Financeiro: {expMap.get(id) || 'Comprovante'}
                    </a>
                  ))}
                </div>
              )}

              <div class="form-grid">
                <Field label="Data">
                  <DateInput value={editDate} onChange={setEditDate} />
                </Field>
                <Field label="Etapa">
                  <Select value={editPhase} onChange={setEditPhase} options={MEDIA_PHASE.map((o) => ({ value: o.value, label: o.label }))} />
                </Field>
                <Field label="Área / categoria" full>
                  <Select
                    value={editCatId}
                    onChange={setEditCatId}
                    placeholder="Nenhuma"
                    options={categories.map((c) => ({ value: c.id, label: c.name }))}
                  />
                </Field>
                <Field label="Etiquetas" full>
                  <div class="chips">
                    {MEDIA_TAGS.map((t) => {
                      const active = editTags.includes(t.value);
                      return (
                        <button
                          type="button"
                          key={t.value}
                          class={`chip ${active ? 'active' : ''}`}
                          onClick={() => setEditTags((prev) => toggleTag(prev, t.value))}
                        >
                          {t.label}
                        </button>
                      );
                    })}
                  </div>
                </Field>
                <Field label="Descrição" full>
                  <TextInput value={editDesc} onInput={setEditDesc} />
                </Field>
                <Field label="Notas" full>
                  <TextArea value={editNotes} onInput={setEditNotes} rows={2} />
                </Field>
              </div>
              <p class="field-hint">Criado em: {formatDateTime(selected.createdAt)}</p>
            </div>
          );
        })()}
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Excluir esta mídia definitivamente?"
        message={
          deleteTarget
            ? `Esta ação exclui o arquivo "${deleteTarget.name}" do armazenamento local e remove referências em veículos, comparações, análises e conversas.` +
              (deleteTarget.refs.length > 0 ? `\n\nAtenção: existem ${deleteTarget.refs.length} vínculo(s) registrado(s) neste item.` : '')
            : ''
        }
        confirmLabel="Excluir definitivamente"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />

      {/* Lightbox em tela cheia com navegação por teclado e toque */}
      {lightboxIndex !== null && filtered[lightboxIndex] && (() => {
        const current = filtered[lightboxIndex];
        const origins = resolveMediaOrigins(current, vehicle.mainPhotoId);
        return (
          <div
            class="gallery-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={current.description || current.name}
            onClick={(e) => {
              if (e.target === e.currentTarget) setLightboxIndex(null);
            }}
          >
            <div class="gallery-lightbox-top">
              <div class="gallery-lightbox-meta">
                <strong>{current.description || current.name}</strong>
                <span>
                  {formatDate(current.takenAt)} · {origins.map((o) => MEDIA_ORIGIN_OPTIONS.find((x) => x.value === o)?.label || 'Galeria').join(', ')}
                  {' '}· {lightboxIndex + 1}/{filtered.length}
                </span>
              </div>
              <div class="row-wrap">
                <Button
                  variant="secondary"
                  size="sm"
                  icon="edit"
                  onClick={() => {
                    const target = current;
                    setLightboxIndex(null);
                    setSelected(target);
                  }}
                >
                  Detalhes
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon="x"
                  aria-label="Fechar visualização"
                  onClick={() => setLightboxIndex(null)}
                >
                  Fechar
                </Button>
              </div>
            </div>

            <div class="gallery-lightbox-stage">
              {filtered.length > 1 && (
                <button
                  type="button"
                  class="lightbox-nav-btn is-prev"
                  aria-label="Foto anterior"
                  onClick={() =>
                    setLightboxIndex((lightboxIndex - 1 + filtered.length) % filtered.length)
                  }
                >
                  <Icon name="left" size={22} />
                </button>
              )}
              <OriginalMediaView media={current} />
              {filtered.length > 1 && (
                <button
                  type="button"
                  class="lightbox-nav-btn is-next"
                  aria-label="Próxima foto"
                  onClick={() => setLightboxIndex((lightboxIndex + 1) % filtered.length)}
                >
                  <Icon name="right" size={22} />
                </button>
              )}
            </div>

            {((current.tags ?? []).length > 0 || current.notes) && (
              <div class="gallery-lightbox-foot">
                {(current.tags ?? []).map((t) => (
                  <Badge key={t} tone="neutral">{labelOf(MEDIA_TAGS, t)}</Badge>
                ))}
                {current.notes && <span class="muted">{current.notes}</span>}
              </div>
            )}
          </div>
        );
      })()}
    </>
  );
}
