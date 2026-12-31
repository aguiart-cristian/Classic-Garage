/**
 * Offline viewer for imported electrical schematics (PDF or image) stored in IndexedDB.
 * Manages Object URL lifecycle strictly to prevent memory leaks on Safari/iPadOS.
 */
import { useEffect, useState } from 'preact/hooks';
import { formatBytes, saveBlob } from '../lib/utils';
import { getMediaBlob } from '../services/media';
import type { ElectricalSchematicRecord } from '../types';
import { Alert, Button, IconButton, Modal } from './ui';

export function SchematicViewerModal({
  schematic,
  onClose,
}: {
  schematic: ElectricalSchematicRecord | null;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    setZoom(1);
    setError(null);
    if (!schematic) {
      setUrl(null);
      setBlob(null);
      return;
    }

    let alive = true;
    let createdUrl: string | null = null;
    setLoading(true);

    getMediaBlob(schematic.mediaId)
      .then((b) => {
        if (!alive) return;
        if (!b) {
          setError('Arquivo não encontrado no armazenamento local.');
          setLoading(false);
          return;
        }
        createdUrl = URL.createObjectURL(b);
        setBlob(b);
        setUrl(createdUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setError('Não foi possível abrir este esquema offline.');
        setLoading(false);
      });

    return () => {
      alive = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [schematic?.id, schematic?.mediaId]);

  if (!schematic) return null;
  const isPdf = schematic.mimeType === 'application/pdf' || /\.pdf$/i.test(schematic.fileName);

  return (
    <Modal
      open={Boolean(schematic)}
      size="xl"
      title={schematic.title || schematic.fileName}
      subtitle={[
        schematic.circuitTag ? `Circuito: ${schematic.circuitTag}` : '',
        formatBytes(schematic.size),
        'Disponível offline',
      ]
        .filter(Boolean)
        .join(' · ')}
      onClose={onClose}
      footer={
        <>
          {!isPdf && url && (
            <div class="row-wrap">
              <IconButton
                icon="minus"
                label="Reduzir zoom"
                variant="secondary"
                size="sm"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              />
              <Button variant="ghost" size="sm" onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </Button>
              <IconButton
                icon="plus"
                label="Aumentar zoom"
                variant="secondary"
                size="sm"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
              />
            </div>
          )}
          <div class="row-wrap">
            {blob && (
              <Button
                variant="secondary"
                size="sm"
                icon="download"
                onClick={() => saveBlob(blob, schematic.fileName)}
              >
                Baixar arquivo
              </Button>
            )}
            <Button variant="primary" size="sm" onClick={onClose}>
              Fechar
            </Button>
          </div>
        </>
      }
    >
      {loading && (
        <div class="photo-skeleton" style={{ height: '320px', borderRadius: '10px' }} aria-label="Carregando esquema" />
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {!loading && !error && url && (
        isPdf ? (
          <div class="schematic-pdf-wrap">
            <iframe
              src={url}
              title={schematic.title || schematic.fileName}
              class="schematic-pdf-frame"
            />
            <p class="field-hint mt-sm">
              Se o Safari/iPad exibir apenas a primeira página do PDF aqui, toque em “Baixar arquivo” para abrir com zoom nativo.
            </p>
          </div>
        ) : (
          <div class="schematic-img-stage">
            <img
              src={url}
              alt={schematic.title || schematic.fileName}
              style={{
                width: `${Math.round(zoom * 100)}%`,
                maxWidth: zoom === 1 ? '100%' : 'none',
                height: 'auto',
              }}
            />
          </div>
        )
      )}
      {schematic.notes && <p class="field-hint mt-sm multiline">{schematic.notes}</p>}
    </Modal>
  );
}
