import { useEffect, useRef, useState } from 'preact/hooks';
import { MEDIA_PHASE, labelOf } from '../data/options';
import { formatBytes, formatDate, formatDuration } from '../lib/utils';
import { getComparablePhotos } from '../lib/inspection';
import {
  addMediaFiles,
  detachMediaFromRef,
  getMediaBlob,
  hasOtherMediaReferences,
  mediaByRef,
  updateMedia,
} from '../services/media';
import { useLive } from '../state/hooks';
import type { ID, MediaPhase, MediaRecord, RefKey } from '../types';
import { Icon } from './Icon';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  DateInput,
  EmptyState,
  Field,
  Modal,
  OptionBadge,
  Select,
  TextArea,
} from './ui';
import { VehiclePhoto } from './VehiclePhoto';

function FullMediaViewer({ media }: { media: MediaRecord }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let mounted = true;
    let created: string | null = null;
    setBlobUrl(null);
    setFailed(false);

    getMediaBlob(media.id)
      .then((blob) => {
        if (!mounted) return;
        if (!blob) {
          setFailed(true);
          return;
        }
        created = URL.createObjectURL(blob);
        setBlobUrl(created);
      })
      .catch(() => {
        if (mounted) setFailed(true);
      });

    return () => {
      mounted = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [media.id]);

  if (failed) {
    return (
      <Alert tone="warning" title="Arquivo indisponível">
        Não foi possível carregar este arquivo no navegador. Ele pode estar em formato não suportado.
      </Alert>
    );
  }
  if (!blobUrl) {
    return (
      <div
        class="photo-skeleton photo-skeleton-viewer"
        role="status"
        aria-label="Carregando mídia local"
      />
    );
  }
  if (media.kind === 'video') {
    return (
      <video
        class="media-viewer-el"
        src={blobUrl}
        controls
        playsInline
        preload="metadata"
      />
    );
  }
  return <img class="media-viewer-el" src={blobUrl} alt={media.description || media.name} />;
}

export interface MediaAttachmentsProps {
  vehicleId: ID;
  refKey: RefKey;
  categoryId?: ID | '';
  allowVideo?: boolean;
  emptyTitle?: string;
  emptyText?: string;
  mainPhotoId?: ID | null;
  onSetMainPhoto?: (mediaId: ID) => void | Promise<void>;
  onMediaAdded?: (added: MediaRecord[]) => void | Promise<void>;
  onMediaRemoved?: (removed: MediaRecord, deletedBlob: boolean) => void | Promise<void>;
  /** Filtra uma mídia específica da grade (ex.: foto principal exibida separadamente). */
  excludeIds?: ID[];
  uploadButtonLabel?: string;
}

export function MediaAttachments({
  vehicleId,
  refKey,
  categoryId = '',
  allowVideo = true,
  emptyTitle = 'Nenhuma mídia anexada',
  emptyText = 'Adicione fotos ou vídeos para registrar o estado atual e acompanhar a evolução.',
  mainPhotoId,
  onSetMainPhoto,
  onMediaAdded,
  onMediaRemoved,
  excludeIds = [],
  uploadButtonLabel,
}: MediaAttachmentsProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadPhase, setUploadPhase] = useState<MediaPhase>('geral');
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [selected, setSelected] = useState<MediaRecord | null>(null);
  const [editDesc, setEditDesc] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editPhase, setEditPhase] = useState<MediaPhase>('geral');
  const [savingMeta, setSavingMeta] = useState(false);

  const [removeTarget, setRemoveTarget] = useState<MediaRecord | null>(null);
  const [removeHasOthers, setRemoveHasOthers] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareBeforeId, setCompareBeforeId] = useState<ID>('');
  const [compareAfterId, setCompareAfterId] = useState<ID>('');

  const { data: rawMedia = [] } = useLive<MediaRecord[]>(
    () => mediaByRef(refKey),
    [refKey],
    ['media'],
  );

  const media = rawMedia.filter((m) => !excludeIds.includes(m.id));
  const comparable = getComparablePhotos(rawMedia);
  const canCompare = comparable.before.length > 0 && comparable.after.length > 0;

  useEffect(() => {
    if (selected) {
      setEditDesc(selected.description);
      setEditDate(selected.takenAt);
      setEditPhase(selected.phase);
    }
  }, [selected]);

  useEffect(() => {
    if (compareOpen) {
      if (!compareBeforeId && comparable.before[0]) setCompareBeforeId(comparable.before[0].id);
      if (!compareAfterId && comparable.after[0]) setCompareAfterId(comparable.after[comparable.after.length - 1].id);
    }
  }, [compareOpen, comparable.before, comparable.after]);

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setErrors([]);
    setFeedback(null);
    try {
      const res = await addMediaFiles(files, {
        vehicleId,
        refs: [refKey],
        categoryId,
        phase: uploadPhase,
      });
      if (res.errors.length) setErrors(res.errors);
      if (res.added.length) {
        setFeedback(`${res.added.length} arquivo(s) salvo(s) localmente.`);
        await onMediaAdded?.(res.added);
      }
    } catch (err) {
      setErrors([(err as Error).message || 'Falha ao adicionar mídia.']);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function handleSaveMeta() {
    if (!selected) return;
    setSavingMeta(true);
    try {
      const updated = await updateMedia({
        ...selected,
        description: editDesc.trim(),
        takenAt: editDate || selected.takenAt,
        phase: editPhase,
      });
      setSelected(updated);
      setFeedback('Informações da mídia atualizadas.');
    } catch (err) {
      setErrors([(err as Error).message || 'Erro ao atualizar mídia.']);
    } finally {
      setSavingMeta(false);
    }
  }

  async function askRemove(m: MediaRecord) {
    setRemoveTarget(m);
    const shared = await hasOtherMediaReferences(m.id, refKey);
    setRemoveHasOthers(shared);
  }

  async function confirmRemove() {
    if (!removeTarget) return;
    setRemoving(true);
    setErrors([]);
    try {
      const target = removeTarget;
      const res = await detachMediaFromRef(target.id, refKey);
      setRemoveTarget(null);
      if (selected?.id === target.id) setSelected(null);
      setFeedback(
        res.deleted
          ? 'Anexo removido e arquivo excluído do armazenamento local.'
          : 'Anexo desvinculado. O arquivo foi mantido porque ainda é usado em outro registro.',
      );
      await onMediaRemoved?.(target, res.deleted);
    } catch (err) {
      setErrors([(err as Error).message || 'Falha ao remover anexo.']);
    } finally {
      setRemoving(false);
    }
  }

  const accept = allowVideo ? 'image/*,video/*' : 'image/*';
  const beforeRec = comparable.before.find((m) => m.id === compareBeforeId) || comparable.before[0];
  const afterRec = comparable.after.find((m) => m.id === compareAfterId) || comparable.after[comparable.after.length - 1];

  return (
    <div class="media-panel">
      <div class="media-toolbar">
        <div class="media-upload-controls">
          <div class="media-phase-select">
            <Select
              value={uploadPhase}
              onChange={(v) => setUploadPhase(v)}
              options={MEDIA_PHASE.map((o) => ({ value: o.value, label: o.label }))}
              aria-label="Etapa da foto ou vídeo"
            />
          </div>
          <input
            ref={inputRef}
            type="file"
            accept={accept}
            multiple
            class="sr-only"
            aria-label={allowVideo ? 'Selecionar fotos ou vídeos' : 'Selecionar fotos'}
            onChange={(e) => handleFiles((e.target as HTMLInputElement).files)}
          />
          <Button
            variant="secondary"
            size="sm"
            icon="camera"
            loading={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploadButtonLabel || (allowVideo ? 'Adicionar fotos/vídeos' : 'Adicionar fotos')}
          </Button>
        </div>

        {canCompare && (
          <Button variant="subtle" size="sm" icon="compare" onClick={() => setCompareOpen(true)}>
            Comparar antes/depois
          </Button>
        )}
      </div>

      {errors.length > 0 && (
        <Alert tone="danger" title="Não foi possível salvar alguns arquivos" class="mt-sm">
          {errors.map((e, i) => (
            <div key={i}>{e}</div>
          ))}
        </Alert>
      )}
      {feedback && (
        <Alert tone="success" class="mt-sm">
          {feedback}
        </Alert>
      )}

      {media.length === 0 ? (
        <EmptyState icon="image" title={emptyTitle} text={emptyText} />
      ) : (
        <div class="media-grid mt-sm">
          {media.map((m) => {
            const isMain = mainPhotoId === m.id;
            return (
              <figure class="media-card" key={m.id}>
                <button
                  type="button"
                  class="media-thumb-btn"
                  onClick={() => setSelected(m)}
                  aria-label={`Abrir ${m.description || m.name}`}
                >
                  {m.kind === 'video' ? (
                    <div class="media-video-thumb">
                      <VehiclePhoto mediaId={m.id} alt={m.description || m.name} variant="thumb" />
                      <span class="media-play-badge" aria-hidden="true">
                        <Icon name="play" size={16} />
                      </span>
                      {m.duration !== null && (
                        <span class="media-duration">{formatDuration(m.duration)}</span>
                      )}
                    </div>
                  ) : (
                    <VehiclePhoto mediaId={m.id} alt={m.description || m.name} variant="thumb" />
                  )}
                </button>
                <figcaption class="media-card-body">
                  <div class="media-card-badges">
                    <OptionBadge options={MEDIA_PHASE} value={m.phase} />
                    {isMain && <Badge tone="accent">Principal</Badge>}
                  </div>
                  <div class="media-card-title" title={m.description || m.name}>
                    {m.description || m.name}
                  </div>
                  <div class="media-card-meta">
                    <span>{formatDate(m.takenAt)}</span>
                    <span>{formatBytes(m.size)}</span>
                  </div>
                  <div class="media-card-actions">
                    {onSetMainPhoto && m.kind === 'image' && !isMain && (
                      <Button variant="ghost" size="sm" icon="star" onClick={() => onSetMainPhoto(m.id)}>
                        Definir principal
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" icon="trash" onClick={() => askRemove(m)}>
                      Remover
                    </Button>
                  </div>
                </figcaption>
              </figure>
            );
          })}
        </div>
      )}

      {/* Visualizador / edição de metadados */}
      <Modal
        open={!!selected}
        size="lg"
        title={selected?.kind === 'video' ? 'Vídeo anexado' : 'Foto anexada'}
        subtitle={selected ? `${selected.name} · ${formatBytes(selected.size)}` : ''}
        onClose={() => setSelected(null)}
        footer={
          selected && (
            <>
              <Button variant="danger" icon="trash" onClick={() => askRemove(selected)}>
                Remover anexo
              </Button>
              {onSetMainPhoto && selected.kind === 'image' && mainPhotoId !== selected.id && (
                <Button
                  variant="secondary"
                  icon="star"
                  onClick={async () => {
                    await onSetMainPhoto(selected.id);
                    setSelected(null);
                  }}
                >
                  Usar como principal
                </Button>
              )}
              <Button variant="primary" icon="save" loading={savingMeta} onClick={handleSaveMeta}>
                Salvar detalhes
              </Button>
            </>
          )
        }
      >
        {selected && (
          <div class="stack">
            <div class="media-viewer-wrap">
              <FullMediaViewer media={selected} />
            </div>
            <div class="form-grid">
              <Field label="Data do registro">
                <DateInput value={editDate} onChange={setEditDate} />
              </Field>
              <Field label="Etapa">
                <Select
                  value={editPhase}
                  onChange={setEditPhase}
                  options={MEDIA_PHASE.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Descrição" full>
                <TextArea
                  value={editDesc}
                  onInput={setEditDesc}
                  rows={2}
                  placeholder="Descreva o detalhe mostrado nesta foto ou vídeo…"
                />
              </Field>
            </div>
          </div>
        )}
      </Modal>

      {/* Comparação lado a lado */}
      <Modal
        open={compareOpen}
        size="xl"
        title="Comparação antes e depois"
        subtitle="Compare registros marcados como condição original/antes com fotos marcadas como depois."
        onClose={() => setCompareOpen(false)}
      >
        <div class="compare-grid">
          <div class="compare-col">
            <Field label="Foto anterior (original / antes)">
              <Select
                value={beforeRec?.id || ''}
                onChange={setCompareBeforeId}
                options={comparable.before.map((m) => ({
                  value: m.id,
                  label: `${formatDate(m.takenAt)} · ${labelOf(MEDIA_PHASE, m.phase)} · ${m.description || m.name}`,
                }))}
              />
            </Field>
            {beforeRec && (
              <div class="media-viewer-wrap mt-sm">
                <FullMediaViewer media={beforeRec} />
              </div>
            )}
          </div>
          <div class="compare-col">
            <Field label="Foto atual (depois)">
              <Select
                value={afterRec?.id || ''}
                onChange={setCompareAfterId}
                options={comparable.after.map((m) => ({
                  value: m.id,
                  label: `${formatDate(m.takenAt)} · ${labelOf(MEDIA_PHASE, m.phase)} · ${m.description || m.name}`,
                }))}
              />
            </Field>
            {afterRec && (
              <div class="media-viewer-wrap mt-sm">
                <FullMediaViewer media={afterRec} />
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* Confirmação segura de remoção */}
      <ConfirmDialog
        open={!!removeTarget}
        title="Remover anexo?"
        message={
          removeHasOthers
            ? `Este arquivo também está vinculado a outro registro do aplicativo. Ele será apenas desvinculado daqui e permanecerá salvo nos demais locais.`
            : `Este arquivo não possui outros vínculos. Ao confirmar, o anexo e o arquivo local ("${removeTarget?.name || ''}") serão excluídos definitivamente do dispositivo.`
        }
        confirmLabel={removeHasOthers ? 'Desvincular' : 'Remover arquivo'}
        loading={removing}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={confirmRemove}
      />
    </div>
  );
}
