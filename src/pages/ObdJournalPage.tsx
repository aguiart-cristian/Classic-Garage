/**
 * OBD-II & Symptom Journal page.
 *
 * - Records DTC fault codes (e.g., P0300, P0171) and vehicle symptoms per vehicle.
 * - Includes short noise recorder (capped at 18s) using MediaRecorder (Safari audio/mp4 or Chromium audio/webm)
 *   with local playback and strict URL.revokeObjectURL cleanup, plus direct handoff to Assistente IA.
 * - Includes Web Bluetooth (ELM327) feature-detected scaffold with clean pt-BR fallback notice.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import { useToast } from '../components/ToastProvider';
import { WorkflowHeader } from '../components/WorkflowHeader';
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
  NumberInput,
  PageHeader,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';
import { deleteObdLog, newObdLog, saveObdLog } from '../db/repo';
import {
  MAX_AUDIO_BASE64_LENGTH,
  MAX_AUDIO_RECORD_SECONDS,
  OBD_CONDITION_OPTIONS,
  OBD_STATUS_OPTIONS,
  connectAndReadElm327,
  formatObdLogsForContext,
  getObdConditionLabel,
  isWebBluetoothSupported,
  normalizeDtcCode,
  pickSupportedAudioMime,
  setPendingAssistantAudio,
} from '../lib/obd';
import { formatDate, formatKm, todayISO, uid } from '../lib/utils';
import { blobToBase64 } from '../services/media';
import { navigate, useApp, useCollection } from '../state/hooks';
import type { ObdCondition, ObdLog, ObdLogStatus } from '../types';

export function ObdJournalPage() {
  const { vehicle } = useApp();
  const { showToast } = useToast();

  const logs = useCollection<ObdLog>('obdLogs', vehicle.id);
  const [statusFilter, setStatusFilter] = useState<'all' | ObdLogStatus>('all');

  // Create / Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ObdLog | null>(null);
  const [draft, setDraft] = useState<ObdLog>(() => newObdLog(vehicle.id));
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ObdLog | null>(null);

  // Web Bluetooth ELM327 state
  const bluetoothSupported = useMemo(() => isWebBluetoothSupported(), []);
  const [btBusy, setBtBusy] = useState(false);
  const [btNotice, setBtNotice] = useState<{ tone: 'info' | 'warning' | 'success'; text: string } | null>(null);

  // Short audio noise recorder (15–18 seconds max)
  const supportedAudioMime = useMemo(() => pickSupportedAudioMime(), []);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedMime, setRecordedMime] = useState<string>('audio/mp4');
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [recordedDuration, setRecordedDuration] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [sendingAudio, setSendingAudio] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  // Guaranteed cleanup of object URLs and active recording streams
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          /* ignore */
        }
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    return () => {
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    };
  }, [recordedUrl]);

  const sortedLogs = useMemo(() => {
    const base = statusFilter === 'all' ? logs : logs.filter((l) => l.status === statusFilter);
    return [...base].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'ativo' ? -1 : 1;
      return a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : -1;
    });
  }, [logs, statusFilter]);

  const activeCount = useMemo(() => logs.filter((l) => l.status === 'ativo').length, [logs]);

  function openNew() {
    setEditing(null);
    setDraft(
      newObdLog(vehicle.id, {
        date: todayISO(),
        mileageKm: vehicle.mileage,
      }),
    );
    setFormError(null);
    setModalOpen(true);
  }

  function openEdit(log: ObdLog) {
    setEditing(log);
    setDraft({ ...log });
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSave(e: Event) {
    e.preventDefault();
    const dtcCode = normalizeDtcCode(draft.dtcCode);
    const title = draft.title.trim();
    if (!dtcCode && !title) {
      setFormError('Informe um código de falha (ex.: P0300) ou descreva o sintoma.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await saveObdLog({
        ...draft,
        dtcCode,
        title: title || `Código ${dtcCode}`,
        date: draft.date || todayISO(),
      });
      setModalOpen(false);
      showToast(editing ? 'Registro atualizado.' : 'Código/sintoma registrado.', 'success');
    } catch (err) {
      setFormError((err as Error).message || 'Não foi possível salvar o registro.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleStatus(log: ObdLog) {
    const next: ObdLogStatus = log.status === 'ativo' ? 'resolvido' : 'ativo';
    await saveObdLog({ ...log, status: next });
    showToast(next === 'resolvido' ? 'Marcado como resolvido.' : 'Reaberto como ativo.', 'info');
  }

  async function handleBluetoothScan() {
    setBtBusy(true);
    setBtNotice(null);
    try {
      const res = await connectAndReadElm327();
      if (!res.ok) {
        setBtNotice({ tone: 'warning', text: res.reason });
      } else {
        setBtNotice({ tone: 'info', text: res.message });
      }
    } finally {
      setBtBusy(false);
    }
  }

  function stopRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        /* ignore */
      }
    }
    setRecording(false);
  }

  async function startRecording() {
    setAudioError(null);
    if (!supportedAudioMime || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setAudioError('Este navegador não oferece gravação de áudio integrada. Você ainda pode descrever o ruído em texto.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream, { mimeType: supportedAudioMime });
      mediaRecorderRef.current = recorder;

      const startedAt = Date.now();
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const mime = recorder.mimeType || supportedAudioMime;
        const blob = new Blob(chunksRef.current, { type: mime });
        const secs = Math.max(1, Math.min(MAX_AUDIO_RECORD_SECONDS, Math.round((Date.now() - startedAt) / 1000)));
        if (blob.size > 0) {
          setRecordedBlob(blob);
          setRecordedMime(mime.split(';')[0] || 'audio/mp4');
          setRecordedDuration(secs);
          setRecordedUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return URL.createObjectURL(blob);
          });
        }
      };

      setRecordSeconds(0);
      setRecording(true);
      recorder.start();

      timerRef.current = setInterval(() => {
        setRecordSeconds((s) => {
          const next = s + 1;
          if (next >= MAX_AUDIO_RECORD_SECONDS) {
            stopRecording();
          }
          return next;
        });
      }, 1000);
    } catch {
      setAudioError('Permissão de microfone negada ou microfone indisponível neste dispositivo.');
      setRecording(false);
    }
  }

  function clearRecordedAudio() {
    setRecordedBlob(null);
    setRecordedDuration(0);
    setRecordedUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setAudioError(null);
  }

  async function handleSendAudioToAssistant() {
    if (!recordedBlob) return;
    setSendingAudio(true);
    setAudioError(null);
    try {
      const base64 = await blobToBase64(recordedBlob);
      if (base64.length > MAX_AUDIO_BASE64_LENGTH) {
        setAudioError('O áudio ficou grande demais para envio. Grave um trecho mais curto (até 12–15 segundos).');
        return;
      }
      const symptomContext = formatObdLogsForContext(logs, 6);
      setPendingAssistantAudio({
        id: uid(),
        label: `Ruído gravado (${recordedDuration}s)`,
        mimeType: recordedMime,
        base64,
        durationSec: recordedDuration,
        suggestedPrompt: symptomContext
          ? `Ouça este ruído gravado do meu carro (${recordedDuration}s) e analise junto com estes sintomas/códigos registrados:\n${symptomContext}\n\nQuais possíveis causas valem investigar com meu mecânico?`
          : `Ouça este ruído gravado do meu carro (${recordedDuration}s) e me ajude a entender o que pode estar acontecendo e quais verificações pedir ao mecânico.`,
      });
      navigate('/assistente');
    } catch {
      setAudioError('Não foi possível preparar o áudio para envio agora.');
    } finally {
      setSendingAudio(false);
    }
  }

  return (
    <>
      <WorkflowHeader
        activeStep="obd"
        actions={
          <div class="row-wrap">
            <Button
              variant="secondary"
              size="sm"
              icon="bolt"
              loading={btBusy}
              onClick={() => void handleBluetoothScan()}
            >
              Ler via adaptador Bluetooth (ELM327)
            </Button>
            <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
              Novo registro
            </Button>
          </div>
        }
      />

      <PageHeader
        icon="bolt"
        title="OBD-II e Sintomas"
        subtitle="Anote códigos de falha, sintomas do dia a dia e grave ruídos curtos para análise."
      />

      {btNotice && (
        <div class="mb">
          <Alert
            tone={btNotice.tone}
            action={
              <Button variant="ghost" size="sm" icon="x" onClick={() => setBtNotice(null)}>
                Fechar
              </Button>
            }
          >
            {btNotice.text}
          </Alert>
        </div>
      )}

      {!bluetoothSupported && !btNotice && (
        <div class="mb">
          <Alert tone="info">
            A leitura direta por adaptador Bluetooth não está disponível neste navegador (por exemplo, no Safari do iPhone/iPad). Você pode registrar qualquer código manualmente abaixo.
          </Alert>
        </div>
      )}

      {/* Gravador curto de ruídos (motor / suspensão) */}
      <Card
        class="mb"
        title="Gravador de ruído curto"
        subtitle={`Grave até ${MAX_AUDIO_RECORD_SECONDS} segundos do motor ou suspensão para ouvir depois ou enviar ao Assistente IA.`}
        icon="bolt"
      >
        <div class="stack">
          {audioError && <Alert tone="warning">{audioError}</Alert>}

          <div class="obd-recorder-bar">
            {!recording ? (
              <Button
                variant="secondary"
                icon="bolt"
                disabled={!supportedAudioMime}
                onClick={() => void startRecording()}
              >
                {recordedUrl ? 'Gravar novo áudio' : 'Gravar ruído (até 18s)'}
              </Button>
            ) : (
              <Button variant="danger" icon="x" onClick={stopRecording}>
                Parar gravação ({recordSeconds}s / {MAX_AUDIO_RECORD_SECONDS}s)
              </Button>
            )}

            {!supportedAudioMime && (
              <span class="field-hint">
                Gravação de áudio não suportada neste navegador.
              </span>
            )}
          </div>

          {recordedUrl && (
            <div class="obd-audio-preview">
              <audio src={recordedUrl} controls preload="metadata" class="obd-audio-player" />
              <div class="row-wrap">
                <Button
                  variant="primary"
                  size="sm"
                  icon="ai"
                  loading={sendingAudio}
                  onClick={() => void handleSendAudioToAssistant()}
                >
                  Enviar áudio e sintomas para o Assistente IA
                </Button>
                <Button variant="ghost" size="sm" icon="trash" onClick={clearRecordedAudio}>
                  Descartar áudio
                </Button>
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Diário de códigos e sintomas */}
      <Card
        title={`Diário registrado (${logs.length})`}
        subtitle={`${activeCount} ativo(s) · integrado automaticamente à Central de Análise quando a opção OBD-II estiver marcada.`}
        icon="list"
        actions={
          <div class="chips">
            <button
              type="button"
              class={`chip ${statusFilter === 'all' ? 'active' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              Todos ({logs.length})
            </button>
            <button
              type="button"
              class={`chip ${statusFilter === 'ativo' ? 'active' : ''}`}
              onClick={() => setStatusFilter('ativo')}
            >
              Ativos ({activeCount})
            </button>
            <button
              type="button"
              class={`chip ${statusFilter === 'resolvido' ? 'active' : ''}`}
              onClick={() => setStatusFilter('resolvido')}
            >
              Resolvidos ({logs.length - activeCount})
            </button>
          </div>
        }
      >
        {sortedLogs.length === 0 ? (
          <EmptyState
            icon="bolt"
            title={logs.length === 0 ? 'Nenhum código ou sintoma registrado' : 'Nenhum registro neste filtro'}
            text="Anote códigos como P0300, P0171 ou sintomas como marcha lenta irregular e barulhos ao frear."
            action={
              <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
                Adicionar primeiro registro
              </Button>
            }
          />
        ) : (
          <div class="item-list">
            {sortedLogs.map((log) => (
              <div class="item-row" key={log.id}>
                <div class="item-row-main">
                  <div class="item-row-title">
                    {log.dtcCode && <Badge tone={log.status === 'ativo' ? 'danger' : 'muted'}>{log.dtcCode}</Badge>}
                    <span>{log.title}</span>
                    <Badge tone={log.status === 'ativo' ? 'warning' : 'success'}>
                      {log.status === 'ativo' ? 'Ativo' : 'Resolvido'}
                    </Badge>
                  </div>
                  <div class="item-row-sub tabular">
                    {formatDate(log.date)}
                    {log.mileageKm !== null ? ` · ${formatKm(log.mileageKm)}` : ''}
                    {` · ${getObdConditionLabel(log.condition)}`}
                    {log.notes ? ` — ${log.notes}` : ''}
                  </div>
                </div>
                <div class="row-wrap">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={log.status === 'ativo' ? 'check' : 'clock'}
                    onClick={() => void handleToggleStatus(log)}
                  >
                    {log.status === 'ativo' ? 'Resolver' : 'Reabrir'}
                  </Button>
                  <Button variant="ghost" size="sm" icon="edit" onClick={() => openEdit(log)}>
                    Editar
                  </Button>
                  <Button variant="ghost" size="sm" icon="trash" onClick={() => setDeleteTarget(log)}>
                    Excluir
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Modal Criar / Editar registro */}
      <Modal
        open={modalOpen}
        size="md"
        title={editing ? 'Editar código ou sintoma' : 'Novo código ou sintoma'}
        subtitle="Os dados ficam salvos apenas neste dispositivo e alimentam a Central de Análise."
        onClose={() => !saving && setModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" form="obd-log-form" icon="save" loading={saving}>
              Salvar registro
            </Button>
          </>
        }
      >
        <form id="obd-log-form" class="stack" onSubmit={handleSave}>
          {formError && <Alert tone="danger">{formError}</Alert>}
          <div class="form-grid">
            <Field label="Código DTC (opcional)">
              <TextInput
                value={draft.dtcCode}
                onInput={(v) => setDraft((d) => ({ ...d, dtcCode: v.toUpperCase() }))}
                placeholder="Ex.: P0300, P0171"
              />
            </Field>
            <Field label="Situação">
              <Select<ObdLogStatus>
                value={draft.status}
                onChange={(v) => setDraft((d) => ({ ...d, status: v || 'ativo' }))}
                options={OBD_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>
            <Field label="Descrição / sintoma *" full>
              <TextInput
                value={draft.title}
                onInput={(v) => setDraft((d) => ({ ...d, title: v }))}
                placeholder="Ex.: Falha de ignição aleatória ou barulho na partida fria"
              />
            </Field>
            <Field label="Data">
              <DateInput value={draft.date} onChange={(v) => setDraft((d) => ({ ...d, date: v }))} />
            </Field>
            <Field label="Quilometragem (opcional)">
              <NumberInput
                value={draft.mileageKm}
                onChange={(v) => setDraft((d) => ({ ...d, mileageKm: v }))}
                min={0}
                step={1}
                suffix="km"
              />
            </Field>
            <Field label="Condição de uso" full>
              <Select<ObdCondition>
                value={draft.condition}
                onChange={(v) => setDraft((d) => ({ ...d, condition: v || 'intermitente' }))}
                options={OBD_CONDITION_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>
            <Field label="Anotações (opcional)" full>
              <TextArea
                rows={3}
                value={draft.notes}
                onInput={(v) => setDraft((d) => ({ ...d, notes: v }))}
                placeholder="Quando começou, se a luz de injeção acendeu fixa ou piscando, o que já foi checado..."
              />
            </Field>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Excluir registro OBD-II?"
        message="Este registro será removido do diário deste veículo."
        confirmLabel="Excluir"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await deleteObdLog(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </>
  );
}
