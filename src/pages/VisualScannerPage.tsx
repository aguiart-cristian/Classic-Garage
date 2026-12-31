/**
 * Phase 2 — Scanner Visual de Cofre e Garagem.
 *
 * - Captures from camera (`capture="environment"` on mobile/iPad) or gallery.
 * - Compresses client-side via Canvas (<= 1024px, <= 400 KB) before uploading to `/api/visual-scan`.
 * - Saves photo + diagnosis per `vehicleId` in IndexedDB with loading skeletons & URL cleanup.
 * - Provides 3 one-tap actions: "Registrar na Inspeção", "Criar tarefa no Plano de Ação",
 *   and "Abrir circuito nos Fusíveis" (when electrical).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import { useToast } from '../components/ToastProvider';
import { VehiclePhoto } from '../components/VehiclePhoto';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Modal,
  PageHeader,
  Select,
  TextArea,
} from '../components/ui';
import { getOne, putOne } from '../db/idb';
import {
  deleteVisualScan,
  newActionItem,
  saveActionItem,
  saveInspectionItem,
  saveVisualScan,
} from '../db/repo';
import { useSearchHighlight } from '../lib/scroll-highlight';
import { formatBytes, formatDateTime, normalize, nowISO, todayISO } from '../lib/utils';
import { addMediaFiles, compressImageForVisualScan } from '../services/media';
import { runVisualScan } from '../services/visualScan';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  ActionItem,
  ActionPriority,
  InspectionItem,
  MediaRecord,
  VisualScanRecord,
  VisualScanUrgency,
} from '../types';

function urgencyTone(u: VisualScanUrgency): 'success' | 'warning' | 'danger' {
  if (u === 'crítico') return 'danger';
  if (u === 'atenção') return 'warning';
  return 'success';
}

function urgencyToActionPriority(u: VisualScanUrgency): ActionPriority {
  if (u === 'crítico') return 'safety';
  if (u === 'atenção') return 'mechanical';
  return 'preventive';
}

export function VisualScannerPage({ query }: { query?: URLSearchParams }) {
  const { vehicle, online } = useApp();
  const { showToast } = useToast();

  const scans = useCollection<VisualScanRecord>('visualScans', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const actionItems = useCollection<ActionItem>('actionItems', vehicle.id);

  useSearchHighlight(query);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [compressedInfo, setCompressedInfo] = useState<{
    originalBytes: number;
    bytes: number;
    mimeType: string;
    base64: string;
    blob: Blob;
  } | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [userNote, setUserNote] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [activeScan, setActiveScan] = useState<VisualScanRecord | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // One-tap "Registrar na Inspeção" picker modal
  const [inspModalScan, setInspModalScan] = useState<VisualScanRecord | null>(null);
  const [selectedInspId, setSelectedInspId] = useState('');
  const [registeringInsp, setRegisteringInsp] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<VisualScanRecord | null>(null);

  // Guaranteed Object URL cleanup for local preview
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const sortedScans = useMemo(
    () => [...scans].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [scans],
  );

  async function handlePickedFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Selecione uma foto válida (imagem).');
      return;
    }

    setErrorMsg(null);
    setCompressing(true);
    setSelectedFile(file);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const nextUrl = URL.createObjectURL(file);
    setPreviewUrl(nextUrl);

    try {
      const compressed = await compressImageForVisualScan(file, 400 * 1024);
      setCompressedInfo(compressed);
    } catch {
      setErrorMsg('Não foi possível preparar esta foto no navegador. Tente outra imagem.');
      setCompressedInfo(null);
    } finally {
      setCompressing(false);
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      if (galleryInputRef.current) galleryInputRef.current.value = '';
    }
  }

  async function handleAnalyze() {
    if (!compressedInfo || !selectedFile || analyzing) return;
    setErrorMsg(null);
    setAnalyzing(true);

    try {
      const apiRes = await runVisualScan(
        {
          image: { mimeType: compressedInfo.mimeType, base64: compressedInfo.base64 },
          userNote,
          vehicle,
        },
        { online },
      );

      if (!apiRes.ok) {
        if (!apiRes.authCanceled) setErrorMsg(apiRes.reason);
        return;
      }

      // Persist the compressed photo cleanly in the existing media store
      const mediaFile = new File(
        [compressedInfo.blob],
        `scanner-${todayISO()}.${compressedInfo.mimeType.includes('webp') ? 'webp' : 'jpg'}`,
        { type: compressedInfo.mimeType },
      );
      const savedMedia = await addMediaFiles([mediaFile], {
        vehicleId: vehicle.id,
        refs: [`vehicle:${vehicle.id}`],
        tags: ['motor', 'avaria'],
        description: `Scanner Visual: ${apiRes.data.identifiedComponent}`,
      });
      const mediaId = savedMedia.added[0]?.id ?? '';

      const record = await saveVisualScan({
        vehicleId: vehicle.id,
        mediaId,
        userNote,
        ...apiRes.data,
      });

      setActiveScan(record);
      setSelectedFile(null);
      setCompressedInfo(null);
      setUserNote('');
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        setPreviewUrl(null);
      }
      showToast('Diagnóstico visual salvo no histórico.', 'success');
    } catch (err) {
      setErrorMsg((err as Error)?.message || 'Falha ao salvar o diagnóstico visual.');
    } finally {
      setAnalyzing(false);
    }
  }

  function openRegisterInspection(scan: VisualScanRecord) {
    setInspModalScan(scan);
    // Pick best matching inspection item automatically by normalized title overlap
    const needle = normalize(scan.identifiedComponent);
    const best = inspectionItems.find(
      (it) => needle && (normalize(it.name).includes(needle) || needle.includes(normalize(it.name))),
    );
    setSelectedInspId(best?.id || inspectionItems[0]?.id || '');
  }

  async function handleConfirmRegisterInspection() {
    if (!inspModalScan || !selectedInspId) return;
    const targetItem = inspectionItems.find((i) => i.id === selectedInspId);
    if (!targetItem) return;

    setRegisteringInsp(true);
    try {
      // Link existing media record to this inspection item without duplicating Blobs
      if (inspModalScan.mediaId) {
        const mediaRec = await getOne<MediaRecord>('media', inspModalScan.mediaId);
        if (mediaRec) {
          const refKey = `inspection:${targetItem.id}` as const;
          if (!mediaRec.refs.includes(refKey)) {
            await putOne('media', {
              ...mediaRec,
              refs: [...mediaRec.refs, refKey],
              updatedAt: nowISO(),
            });
          }
        }
      }

      const noteAddition = `[Scanner Visual · ${inspModalScan.urgency.toUpperCase()}] ${inspModalScan.identifiedComponent}: ${inspModalScan.visualObservations}${inspModalScan.recommendedAction ? ` | Ação sugerida: ${inspModalScan.recommendedAction}` : ''}`;
      const nextNotes = targetItem.notes ? `${targetItem.notes}\n${noteAddition}` : noteAddition;
      const nextStatus =
        inspModalScan.urgency === 'crítico'
          ? 'reparo'
          : inspModalScan.urgency === 'atenção'
            ? 'inspecionar'
            : targetItem.status === 'nao-avaliado'
              ? 'inspecionar'
              : targetItem.status;

      await saveInspectionItem({
        ...targetItem,
        status: nextStatus,
        notes: nextNotes,
        inspectedAt: todayISO(),
      });

      const updatedScan = await saveVisualScan({
        ...inspModalScan,
        createdInspectionItemId: targetItem.id,
      });
      if (activeScan?.id === updatedScan.id) setActiveScan(updatedScan);
      setInspModalScan(null);
      showToast(`Registrado em "${targetItem.name}".`, 'success');
    } finally {
      setRegisteringInsp(false);
    }
  }

  async function handleCreateActionTask(scan: VisualScanRecord) {
    const title = `Verificar: ${scan.identifiedComponent}`;
    const existing = actionItems.find(
      (a) => a.status !== 'done' && normalize(a.title) === normalize(title),
    );
    if (existing) {
      showToast('Esta tarefa já existe no Plano de Ação.', 'info');
      return;
    }

    const created = await saveActionItem(
      newActionItem(vehicle.id, {
        title,
        category: scan.relatedElectricalCircuit ? 'Elétrica' : 'Mecânica',
        priority: urgencyToActionPriority(scan.urgency),
        source: 'manual',
        linkedInspectionItemIds: scan.createdInspectionItemId ? [scan.createdInspectionItemId] : [],
        notes: [
          scan.visualObservations,
          scan.probableCauses.length ? `Causas prováveis: ${scan.probableCauses.join('; ')}` : '',
          scan.recommendedAction ? `Recomendação: ${scan.recommendedAction}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      }),
    );

    const updatedScan = await saveVisualScan({
      ...scan,
      createdActionItemId: created.id,
    });
    if (activeScan?.id === updatedScan.id) setActiveScan(updatedScan);
    showToast('Tarefa criada no Plano de Ação.', 'success');
  }

  function renderScanCard(scan: VisualScanRecord, isFeatured = false) {
    return (
      <article
        key={scan.id}
        data-search-id={scan.id}
        class={`card scan-result-card ${isFeatured ? 'featured' : ''}`}
      >
        <div class="scan-result-grid">
          <div class="scan-photo-wrap">
            <VehiclePhoto
              mediaId={scan.mediaId || null}
              alt={scan.identifiedComponent}
              placeholderLabel="Sem imagem"
            />
          </div>
          <div class="stack-sm" style={{ minWidth: 0 }}>
            <div class="row-wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div class="stack-sm" style={{ gap: '4px', minWidth: 0 }}>
                <strong style={{ fontSize: '16px' }}>{scan.identifiedComponent}</strong>
                <div class="row-wrap">
                  <Badge tone={urgencyTone(scan.urgency)}>Urgência: {scan.urgency}</Badge>
                  <Badge tone="muted">Confiança: {scan.confidence}</Badge>
                  {scan.relatedElectricalCircuit && (
                    <Badge tone="info">Elétrica: {scan.relatedElectricalCircuit}</Badge>
                  )}
                </div>
              </div>
              <small class="muted">{formatDateTime(scan.createdAt)}</small>
            </div>

            {scan.userNote && (
              <p class="muted" style={{ fontSize: '12.5px' }}>
                Sua nota: {scan.userNote}
              </p>
            )}

            <p style={{ fontSize: '13.5px' }}>{scan.visualObservations}</p>

            {scan.safetyAlert && (
              <Alert tone="danger" title="Alerta de segurança">
                {scan.safetyAlert}
              </Alert>
            )}

            {scan.probableCauses.length > 0 && (
              <div>
                <strong style={{ fontSize: '12.5px' }}>Causas prováveis:</strong>
                <ul class="backup-list mt-sm">
                  {scan.probableCauses.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </div>
            )}

            {scan.recommendedAction && (
              <p class="muted" style={{ fontSize: '13px' }}>
                <strong>Próximo passo:</strong> {scan.recommendedAction}
              </p>
            )}

            <div class="row-wrap mt-sm">
              <Button
                size="sm"
                variant="primary"
                icon="checkCircle"
                onClick={() => openRegisterInspection(scan)}
              >
                {scan.createdInspectionItemId ? 'Atualizar Inspeção' : 'Registrar na Inspeção'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon="roadmap"
                onClick={() => void handleCreateActionTask(scan)}
              >
                {scan.createdActionItemId ? 'No Plano de Ação' : 'Criar tarefa no Plano de Ação'}
              </Button>
              {scan.relatedElectricalCircuit && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon="bolt"
                  onClick={() =>
                    navigate(`/eletrica?circuit=${encodeURIComponent(scan.relatedElectricalCircuit)}`)
                  }
                >
                  Abrir circuito nos Fusíveis
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                onClick={() => setDeleteTarget(scan)}
              >
                Excluir
              </Button>
            </div>
          </div>
        </div>
      </article>
    );
  }

  return (
    <div class="stack">
      <PageHeader
        title="Scanner Visual"
        subtitle={`Fotografe o cofre, manchas no piso, velas ou conectores do seu ${vehicle.make} ${vehicle.model} para triagem rápida.`}
        icon="camera"
      />

      {!online && (
        <Alert tone="warning" title="Sem conexão com a internet">
          A análise visual automática requer internet, mas o histórico de scans já realizados continua acessível offline.
        </Alert>
      )}

      <Card
        title="Nova leitura visual"
        subtitle="A imagem é comprimida no próprio navegador (até 1024px e abaixo de 400 KB) antes do envio."
        icon="camera"
      >
        <div class="stack">
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            class="sr-only"
            onChange={(e) => void handlePickedFile((e.target as HTMLInputElement).files)}
          />
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            class="sr-only"
            onChange={(e) => void handlePickedFile((e.target as HTMLInputElement).files)}
          />

          <div class="row-wrap">
            <Button
              variant="primary"
              icon="camera"
              onClick={() => cameraInputRef.current?.click()}
              disabled={analyzing || compressing}
            >
              Fotografar agora
            </Button>
            <Button
              variant="secondary"
              icon="image"
              onClick={() => galleryInputRef.current?.click()}
              disabled={analyzing || compressing}
            >
              Escolher da galeria
            </Button>
          </div>

          {compressing && (
            <div class="photo-skeleton" style={{ height: '180px', borderRadius: '10px' }} aria-label="Comprimindo imagem" />
          )}

          {previewUrl && !compressing && (
            <div class="scan-preview-row">
              <img src={previewUrl} alt="Prévia da foto selecionada" class="scan-preview-img" />
              <div class="stack-sm" style={{ flex: 1, minWidth: 0 }}>
                {compressedInfo && (
                  <div class="row-wrap">
                    <Badge tone="info">Original: {formatBytes(compressedInfo.originalBytes)}</Badge>
                    <Badge tone={compressedInfo.bytes <= 400 * 1024 ? 'success' : 'warning'}>
                      Otimizada: {formatBytes(compressedInfo.bytes)}
                    </Badge>
                  </div>
                )}
                <Field label="Nota curta (opcional)">
                  <TextArea
                    rows={2}
                    value={userNote}
                    onInput={setUserNote}
                    placeholder="Ex.: mancha escura abaixo do cárter, vela cilindro 2, conector do farol…"
                  />
                </Field>
                <div class="row-wrap">
                  <Button
                    variant="primary"
                    icon="sparkle"
                    loading={analyzing}
                    disabled={!compressedInfo || !online}
                    onClick={() => void handleAnalyze()}
                  >
                    {analyzing ? 'Analisando imagem…' : 'Analisar com IA'}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={analyzing}
                    onClick={() => {
                      if (previewUrl) URL.revokeObjectURL(previewUrl);
                      setPreviewUrl(null);
                      setSelectedFile(null);
                      setCompressedInfo(null);
                    }}
                  >
                    Remover foto
                  </Button>
                </div>
              </div>
            </div>
          )}

          {errorMsg && <Alert tone="danger">{errorMsg}</Alert>}
        </div>
      </Card>

      {activeScan && renderScanCard(activeScan, true)}

      <Card
        title="Histórico de Scans"
        subtitle={`${sortedScans.length} registro(s) salvo(s) para este veículo`}
        icon="history"
      >
        {sortedScans.length === 0 ? (
          <EmptyState
            icon="camera"
            title="Nenhum scan registrado ainda"
            text="Fotografe qualquer componente ou vestígio de vazamento para gerar uma triagem inicial e salvar no histórico."
          />
        ) : (
          <div class="stack">
            {sortedScans
              .filter((s) => s.id !== activeScan?.id)
              .map((s) => renderScanCard(s, false))}
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(inspModalScan)}
        size="sm"
        title="Registrar na Inspeção"
        subtitle="A foto original do scan será vinculada ao item sem duplicar espaço no dispositivo."
        onClose={() => setInspModalScan(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setInspModalScan(null)}>
              Cancelar
            </Button>
            <Button
              variant="primary"
              loading={registeringInsp}
              disabled={!selectedInspId}
              onClick={() => void handleConfirmRegisterInspection()}
            >
              Vincular ao item
            </Button>
          </>
        }
      >
        <Field label="Selecione o item de inspeção">
          <Select<string>
            value={selectedInspId}
            onChange={setSelectedInspId}
            options={inspectionItems.map((it) => ({ value: it.id, label: it.name }))}
            placeholder="Escolha um item…"
          />
        </Field>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir scan visual"
        message={`Deseja remover o registro "${deleteTarget?.identifiedComponent}" do histórico?`}
        confirmLabel="Excluir"
        onConfirm={async () => {
          if (deleteTarget) {
            await deleteVisualScan(deleteTarget.id);
            if (activeScan?.id === deleteTarget.id) setActiveScan(null);
          }
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
