/**
 * Assistente IA e Recomendações Inteligentes (opcional, offline-safe, chave apenas em memória).
 *
 * Garantias:
 * - Conversas ficam EXCLUSIVAMENTE em memória nesta sessão (não grava em IndexedDB nem backups).
 * - Chave de API fica EXCLUSIVAMENTE em memória nesta sessão (sem opção "lembrar chave").
 * - Nenhuma foto ou vídeo é enviado sem seleção explícita do usuário.
 * - Vídeo local é processado via extração de quadros com confirmação manual antes do envio.
 * - Sugestões da IA NUNCA alteram dados automaticamente; exigem revisão e aprovação manual.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  Modal,
  PageHeader,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';
import { PRIORITY, labelOf } from '../data/options';
import { clearSessionApiKey, saveSettings, setSessionApiKey } from '../db/repo';
import {
  CLASSIC_GARAGE_SYSTEM_PROMPT,
  DEFAULT_AI_CONTEXT_SCOPE,
  QUICK_PROMPTS,
  buildAIContext,
  type AIContextScope,
} from '../lib/ai-context';
import {
  SUGGESTION_KIND_LABEL,
  applyApprovedSuggestion,
  findDuplicateForSuggestion,
  parseAISuggestions,
  type AISuggestion,
  type SuggestionKind,
} from '../lib/ai-suggestions';
import { consumePendingAssistantAudio } from '../lib/obd';
import { formatDate, uid } from '../lib/utils';
import {
  getAIProvider,
  listAIProviders,
  sendAIProxyRequest,
  sendAIRequest,
  type AIAudioAttachment,
  type AIImageAttachment,
} from '../services/ai';
import { blobToBase64, extractVideoFrames, getMediaBlob, getThumbBlob, resizeImage } from '../services/media';
import { useApp, useCollection } from '../state/hooks';
import type {
  AIProviderId,
  Expense,
  FinanceAccount,
  ID,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaRecord,
  ObdLog,
  Priority,
  ProjectItem,
  Purchase,
  Reminder,
} from '../types';

interface SessionMessage {
  id: ID;
  role: 'user' | 'assistant' | 'error';
  content: string;
  at: string;
  provider?: string;
  model?: string;
  imageLabels?: string[];
  includedSections?: string[];
  missingInfo?: string[];
  suggestions?: AISuggestion[];
}

function SmallThumb({ mediaId, alt }: { mediaId: ID; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    let createdUrl: string | null = null;
    setLoading(true);
    setSrc(null);

    getThumbBlob(mediaId)
      .then((b) => b ?? getMediaBlob(mediaId))
      .then((blob) => {
        if (!alive) return;
        if (blob) {
          createdUrl = URL.createObjectURL(blob);
          setSrc(createdUrl);
        }
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [mediaId]);

  if (loading) return <div class="photo-skeleton" aria-label="Carregando foto" />;
  if (!src) return <Icon name="image" size={16} />;
  return <img src={src} alt={alt} loading="lazy" />;
}

export function AssistantPage() {
  const { vehicle, settings, online } = useApp();

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const financeAccounts = useCollection<FinanceAccount>('financeAccounts', vehicle.id);
  const products = useCollection<Purchase>('purchases', vehicle.id);
  const media = useCollection<MediaRecord>('media', vehicle.id);
  const obdLogs = useCollection<ObdLog>('obdLogs', vehicle.id);

  const providers = useMemo(() => listAIProviders(), []);
  const activeAdapter = getAIProvider(settings.ai.provider);
  const hasKey = Boolean(settings.ai.apiKey && settings.ai.apiKey.trim().length > 0);
  const usingCustomKey = Boolean(activeAdapter && hasKey);
  const aiReady = online;

  // Histórico EXCLUSIVAMENTE em memória (sessão atual)
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Configuração avançada opcional da chave pessoal em memória (sempre recolhida por padrão)
  const [keyInput, setKeyInput] = useState(settings.ai.apiKey || '');
  const [modelInput, setModelInput] = useState(settings.ai.model || activeAdapter?.info.defaultModel || '');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [configMsg, setConfigMsg] = useState<{ tone: 'info' | 'warning' | 'success' | 'danger'; text: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  // Escopo controlado de contexto
  const [scope, setScope] = useState<AIContextScope>(DEFAULT_AI_CONTEXT_SCOPE);

  // Seleção explícita de imagens (galeria ou upload temporário em memória)
  const [selectedGalleryIds, setSelectedGalleryIds] = useState<ID[]>([]);
  const [uploadedImages, setUploadedImages] = useState<AIImageAttachment[]>([]);
  const [pendingFrames, setPendingFrames] = useState<{ id: string; label: string; base64: string; time: number }[]>([]);
  const [attachedAudio, setAttachedAudio] = useState<AIAudioAttachment | null>(null);
  const [extractingVideo, setExtractingVideo] = useState(false);

  // Consume optional short audio clip handed off from the OBD-II journal (in memory only)
  useEffect(() => {
    const handoff = consumePendingAssistantAudio();
    if (handoff) {
      setAttachedAudio({
        id: handoff.id,
        label: handoff.label,
        mimeType: handoff.mimeType,
        base64: handoff.base64,
        durationSec: handoff.durationSec,
      });
      if (handoff.suggestedPrompt) setDraft(handoff.suggestedPrompt);
    }
  }, []);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [mediaModalOpen, setMediaModalOpen] = useState(false);

  // Modal de revisão/aprovação de sugestão
  const [reviewTarget, setReviewTarget] = useState<{ msgId: ID; suggestion: AISuggestion } | null>(null);
  const [reviewForm, setReviewForm] = useState<{
    kind: SuggestionKind;
    title: string;
    description: string;
    priority: Priority;
  } | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setKeyInput(settings.ai.apiKey || '');
  }, [settings.ai.apiKey]);

  useEffect(() => {
    setModelInput(settings.ai.model || activeAdapter?.info.defaultModel || '');
  }, [settings.ai.provider, settings.ai.model]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const galleryImages = useMemo(
    () => media.filter((m) => m.kind === 'image').sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1)),
    [media],
  );
  const galleryVideos = useMemo(
    () => media.filter((m) => m.kind === 'video').sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1)),
    [media],
  );

  const builtContext = useMemo(
    () =>
      buildAIContext(
        {
          vehicle,
          settings,
          categories,
          inspectionItems,
          projectItems,
          maintenance,
          reminders,
          expenses,
          financeAccounts,
          products,
          obdLogs,
        },
        scope,
      ),
    [vehicle, settings, categories, inspectionItems, projectItems, maintenance, reminders, expenses, financeAccounts, products, obdLogs, scope],
  );

  const totalSelectedImages = selectedGalleryIds.length + uploadedImages.length;

  const handleSelectProvider = async (nextId: AIProviderId) => {
    const adapter = getAIProvider(nextId);
    setAvailableModels([]);
    setConfigMsg(null);
    await saveSettings({
      ai: {
        ...settings.ai,
        provider: nextId,
        model: adapter?.info.defaultModel ?? '',
      },
    });
  };

  const handleSaveMemoryKey = async () => {
    const trimmed = keyInput.trim();
    if (!trimmed) {
      clearSessionApiKey();
      setConfigMsg({ tone: 'info', text: 'Chave removida da memória da sessão.' });
      return;
    }
    setSessionApiKey(trimmed);
    await saveSettings({
      ai: {
        ...settings.ai,
        apiKey: trimmed,
        rememberKey: false,
        model: modelInput.trim() || activeAdapter?.info.defaultModel || '',
      },
    });
    setConfigMsg({
      tone: 'success',
      text: 'Chave aplicada apenas na memória desta sessão. Ela não é gravada no banco local nem em backups.',
    });
  };

  const handleClearKey = async () => {
    setKeyInput('');
    clearSessionApiKey();
    setAvailableModels([]);
    setConfigMsg({ tone: 'info', text: 'Chave de API removida da memória.' });
  };

  const handleSaveModel = async () => {
    await saveSettings({
      ai: {
        ...settings.ai,
        model: modelInput.trim() || activeAdapter?.info.defaultModel || '',
      },
    });
    setConfigMsg({ tone: 'success', text: 'Modelo atualizado para esta sessão.' });
  };

  const handleListModels = async () => {
    if (!activeAdapter?.listModels || !settings.ai.apiKey.trim()) return;
    setLoadingModels(true);
    setConfigMsg(null);
    try {
      const list = await activeAdapter.listModels(settings.ai.apiKey.trim());
      setAvailableModels(list.slice(0, 40));
      setConfigMsg({
        tone: 'info',
        text: list.length ? `${list.length} modelo(s) retornado(s) pelo provedor.` : 'Nenhum modelo retornado.',
      });
    } catch (err) {
      setConfigMsg({ tone: 'danger', text: (err as Error)?.message || 'Falha ao consultar modelos.' });
    } finally {
      setLoadingModels(false);
    }
  };

  const handleToggleGalleryImage = (id: ID, checked: boolean) => {
    setMediaError(null);
    setSelectedGalleryIds((prev) => {
      if (!checked) return prev.filter((x) => x !== id);
      if (prev.length + uploadedImages.length >= settings.ai.maxImages) {
        setMediaError(`Limite de ${settings.ai.maxImages} imagem(ns) por mensagem atingido.`);
        return prev;
      }
      return [...prev, id];
    });
  };

  const handleUploadImages = async (files: FileList | null) => {
    if (!files) return;
    setMediaError(null);
    const list = Array.from(files);
    const added: AIImageAttachment[] = [];
    for (const file of list) {
      if (!file.type.startsWith('image/')) {
        setMediaError(`"${file.name}" não é uma imagem suportada.`);
        continue;
      }
      if (selectedGalleryIds.length + uploadedImages.length + added.length >= settings.ai.maxImages) {
        setMediaError(`Limite máximo de ${settings.ai.maxImages} imagem(ns) por mensagem.`);
        break;
      }
      try {
        const resized = await resizeImage(file, settings.ai.imageMaxSide || 1280, 0.82);
        const base64 = await blobToBase64(resized.blob);
        added.push({
          id: uid(),
          label: file.name,
          mimeType: 'image/jpeg',
          base64,
        });
      } catch (err) {
        setMediaError(`Falha ao preparar "${file.name}": ${(err as Error)?.message || 'formato inválido'}.`);
      }
    }
    if (added.length) setUploadedImages((prev) => [...prev, ...added]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleExtractGalleryVideo = async (mediaId: ID, name: string) => {
    setExtractingVideo(true);
    setMediaError(null);
    setPendingFrames([]);
    try {
      const frames = await extractVideoFrames(mediaId, Math.min(4, settings.ai.framesPerVideo || 4), 1024);
      const converted = await Promise.all(
        frames.map(async (f, idx) => ({
          id: uid(),
          label: `${name} · quadro ${idx + 1} (${f.time.toFixed(1)}s)`,
          base64: await blobToBase64(f.blob),
          time: f.time,
        })),
      );
      setPendingFrames(converted);
    } catch (err) {
      setMediaError((err as Error)?.message || 'Não foi possível extrair quadros deste vídeo.');
    } finally {
      setExtractingVideo(false);
    }
  };

  const handleExtractUploadedVideo = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      setMediaError('Selecione um arquivo de vídeo válido (MP4, WEBM, MOV).');
      return;
    }
    setExtractingVideo(true);
    setMediaError(null);
    setPendingFrames([]);
    const url = URL.createObjectURL(file);
    try {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.muted = true;
      video.playsInline = true;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Tempo esgotado ao carregar o vídeo.')), 20000);
        video.onloadeddata = () => {
          clearTimeout(timer);
          resolve();
        };
        video.onerror = () => {
          clearTimeout(timer);
          reject(new Error('Formato de vídeo não suportado por este navegador.'));
        };
        video.src = url;
      });
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const count = Math.min(4, settings.ai.framesPerVideo || 4);
      const times = duration ? Array.from({ length: count }, (_, i) => (duration * (i + 0.5)) / count) : [0];
      const extracted: { id: string; label: string; base64: string; time: number }[] = [];
      for (let i = 0; i < times.length; i++) {
        await new Promise<void>((resolve) => {
          const done = () => {
            video.removeEventListener('seeked', done);
            resolve();
          };
          video.addEventListener('seeked', done);
          video.currentTime = times[i];
          setTimeout(done, 4000);
        });
        const scale = Math.min(1, 1024 / Math.max(video.videoWidth || 640, video.videoHeight || 360));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((video.videoWidth || 640) * scale));
        canvas.height = Math.max(1, Math.round((video.videoHeight || 360) * scale));
        canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar quadro.'))), 'image/jpeg', 0.8),
        );
        extracted.push({
          id: uid(),
          label: `${file.name} · quadro ${i + 1} (${times[i].toFixed(1)}s)`,
          base64: await blobToBase64(blob),
          time: times[i],
        });
      }
      setPendingFrames(extracted);
    } catch (err) {
      setMediaError((err as Error)?.message || 'Falha ao extrair quadros do vídeo.');
    } finally {
      URL.revokeObjectURL(url);
      setExtractingVideo(false);
      if (videoInputRef.current) videoInputRef.current.value = '';
    }
  };

  const handleConfirmPendingFrames = () => {
    const remaining = Math.max(0, settings.ai.maxImages - (selectedGalleryIds.length + uploadedImages.length));
    if (remaining === 0) {
      setMediaError(`Limite máximo de ${settings.ai.maxImages} imagem(ns) atingido. Remova alguma imagem antes de confirmar os quadros.`);
      return;
    }
    const toAdd: AIImageAttachment[] = pendingFrames.slice(0, remaining).map((f) => ({
      id: f.id,
      label: f.label,
      mimeType: 'image/jpeg',
      base64: f.base64,
    }));
    setUploadedImages((prev) => [...prev, ...toAdd]);
    setPendingFrames([]);
  };

  const handleSend = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? draft).trim();
    if (!prompt || sending) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setSending(true);
    setMediaError(null);

    const attachedLabels: string[] = [];
    const attachments: AIImageAttachment[] = [...uploadedImages];
    try {
      for (const id of selectedGalleryIds) {
        const rec = media.find((m) => m.id === id);
        if (!rec) continue;
        const blob = await getMediaBlob(id);
        if (!blob) continue;
        const resized = await resizeImage(blob, settings.ai.imageMaxSide || 1280, 0.82);
        const base64 = await blobToBase64(resized.blob);
        attachments.push({
          id: rec.id,
          label: rec.description || rec.name,
          mimeType: 'image/jpeg',
          base64,
        });
      }
      for (const a of attachments) attachedLabels.push(a.label);

      const userMsg: SessionMessage = {
        id: uid(),
        role: 'user',
        content: prompt,
        at: new Date().toISOString(),
        imageLabels: attachedLabels.length ? attachedLabels : undefined,
      };
      setMessages((prev) => [...prev, userMsg]);
      if (!promptOverride) setDraft('');

      const historyTurns = messages
        .filter((m): m is SessionMessage & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content }));

      const res = usingCustomKey
        ? await sendAIRequest(
            settings.ai.provider,
            {
              apiKey: settings.ai.apiKey,
              model: modelInput.trim() || activeAdapter?.info.defaultModel || '',
              systemPrompt: CLASSIC_GARAGE_SYSTEM_PROMPT,
              contextText: builtContext.text,
              history: historyTurns,
              prompt,
              images: attachments,
              audio: attachedAudio ?? undefined,
              temperature: settings.ai.temperature,
              signal: controller.signal,
            },
            { online },
          )
        : await sendAIProxyRequest(
            {
              systemPrompt: CLASSIC_GARAGE_SYSTEM_PROMPT,
              contextText: builtContext.text,
              history: historyTurns,
              prompt,
              images: attachments,
              audio: attachedAudio ?? undefined,
              temperature: settings.ai.temperature,
              signal: controller.signal,
            },
            { online },
          );

      const { cleanText, suggestions } = parseAISuggestions(res.text);
      setMessages((prev) => [
        ...prev,
        {
          id: uid(),
          role: 'assistant',
          content: cleanText,
          at: new Date().toISOString(),
          provider: usingCustomKey ? activeAdapter?.info.name ?? 'Assistente' : 'Assistente Classic Garage',
          model: usingCustomKey ? res.model : undefined,
          includedSections: builtContext.includedSections,
          missingInfo: builtContext.missingInfo,
          suggestions,
        },
      ]);
      // Limpa anexos enviados para não reenviar automaticamente na próxima mensagem
      setSelectedGalleryIds([]);
      setUploadedImages([]);
      setAttachedAudio(null);
    } catch (err) {
      // Preserva a mensagem do usuário no campo de entrada em caso de erro
      if (!promptOverride) setDraft(prompt);
      setMessages((prev) => [
        ...prev,
        {
          id: uid(),
          role: 'error',
          content: (err as Error)?.message || 'Não foi possível concluir a solicitação ao provedor de IA.',
          at: new Date().toISOString(),
        },
      ]);
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleClearChat = () => {
    abortRef.current?.abort();
    setMessages([]);
    setSelectedGalleryIds([]);
    setUploadedImages([]);
    setPendingFrames([]);
  };

  const openSuggestionReview = (msgId: ID, s: AISuggestion) => {
    setReviewTarget({ msgId, suggestion: s });
    setReviewForm({
      kind: s.kind,
      title: s.title,
      description: s.description,
      priority: s.priority,
    });
    setReviewError(
      findDuplicateForSuggestion(s, {
        reminders,
        projectItems,
        maintenance,
        products,
        inspectionItems,
      }),
    );
  };

  const handleApproveSuggestion = async () => {
    if (!reviewTarget || !reviewForm) return;
    setApplying(true);
    setReviewError(null);
    try {
      const candidate: AISuggestion = {
        ...reviewTarget.suggestion,
        ...reviewForm,
      };
      const applied = await applyApprovedSuggestion(candidate, vehicle.id, {
        reminders,
        projectItems,
        maintenance,
        products,
        inspectionItems,
        categories,
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== reviewTarget.msgId
            ? m
            : {
                ...m,
                suggestions: m.suggestions?.map((sg) =>
                  sg.id === reviewTarget.suggestion.id
                    ? { ...candidate, decision: 'aprovada', appliedRecordId: applied.recordId }
                    : sg,
                ),
              },
        ),
      );
      setReviewTarget(null);
      setReviewForm(null);
    } catch (err) {
      setReviewError((err as Error)?.message || 'Não foi possível salvar a sugestão.');
    } finally {
      setApplying(false);
    }
  };

  const handleRejectSuggestion = (msgId: ID, sugId: ID) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id !== msgId
          ? m
          : {
              ...m,
              suggestions: m.suggestions?.map((sg) =>
                sg.id === sugId ? { ...sg, decision: 'rejeitada' } : sg,
              ),
            },
      ),
    );
  };

  return (
    <div class="stack">
      <PageHeader
        title="Assistente IA"
        subtitle={`Consultas contextuais e sugestões com aprovação manual para ${vehicle.make} ${vehicle.model}${vehicle.year ? ' ' + vehicle.year : ''}.`}
        icon="ai"
        actions={
          <div class="row-wrap">
            {messages.length > 0 && (
              <Button variant="ghost" size="sm" icon="trash" onClick={handleClearChat}>
                Limpar conversa
              </Button>
            )}
          </div>
        }
      />

      {/* Alerta claro apenas quando offline */}
      {!online && (
        <Alert tone="warning" title="Sem conexão com a internet">
          O assistente automático precisa de internet para responder. Todo o restante do Classic Garage continua funcionando normalmente offline.
        </Alert>
      )}

      {/* Acordeão recolhido por padrão para Configurações Avançadas (chave pessoal opcional) */}
      <Card padded={false} class="ai-advanced-card">
        <button
          type="button"
          class="triage-group-toggle"
          aria-expanded={showSettings}
          onClick={() => setShowSettings((v) => !v)}
        >
          <div class="triage-group-title-wrap">
            <Icon name="gear" size={16} class="muted" />
            <strong style={{ fontSize: '13.5px' }}>Configurações Avançadas</strong>
            {usingCustomKey ? (
              <Badge tone="success">Chave pessoal ativa</Badge>
            ) : (
              <Badge tone="muted">Opcional</Badge>
            )}
          </div>
          <span class="triage-group-hint">
            {showSettings ? 'Ocultar' : 'Usar chave própria'}
            <Icon name={showSettings ? 'up' : 'down'} size={15} class="muted" />
          </span>
        </button>

        {showSettings && (
          <div class="ai-advanced-body">
            <p class="muted" style={{ fontSize: '12.5px', marginBottom: '12px' }}>
              Por padrão, o Classic Garage usa o serviço protegido do próprio aplicativo. Só preencha abaixo se preferir informar sua própria chave pessoal — ela fica apenas na memória desta sessão e nunca é salva em disco ou backups.
            </p>
            <div class="form-grid">
              <Field label="Serviço de IA">
                <Select<AIProviderId>
                  value={settings.ai.provider}
                  onChange={handleSelectProvider}
                  options={[
                    { value: 'nenhum', label: 'Usar assistente padrão do app' },
                    ...providers.map((p) => ({ value: p.id, label: p.name })),
                  ]}
                />
              </Field>

              <Field label="Modelo (opcional)">
                <TextInput
                  value={modelInput}
                  onInput={setModelInput}
                  list="ai-models-list"
                  placeholder={activeAdapter?.info.defaultModel || 'Padrão do serviço'}
                />
                {availableModels.length > 0 && (
                  <datalist id="ai-models-list">
                    {availableModels.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                )}
              </Field>

              <Field
                label="Chave de acesso pessoal (somente nesta sessão)"
                hint="Não fica gravada no navegador nem em backups."
                full
              >
                <div class="ai-key-row">
                  <TextInput
                    type="password"
                    autocomplete="off"
                    value={keyInput}
                    onInput={setKeyInput}
                    placeholder={activeAdapter?.info.keyPlaceholder || 'Selecione um serviço acima primeiro'}
                    disabled={!activeAdapter}
                  />
                  <Button variant="primary" size="sm" onClick={handleSaveMemoryKey} disabled={!activeAdapter}>
                    Usar nesta sessão
                  </Button>
                  {hasKey && (
                    <Button variant="danger" size="sm" onClick={handleClearKey}>
                      Remover chave
                    </Button>
                  )}
                </div>
              </Field>
            </div>

            <div class="row-wrap mt-sm">
              {activeAdapter && (
                <Button variant="secondary" size="sm" onClick={handleSaveModel}>
                  Aplicar modelo
                </Button>
              )}
              {activeAdapter?.info.capabilities.listModels && hasKey && (
                <Button variant="ghost" size="sm" icon="refresh" loading={loadingModels} onClick={handleListModels}>
                  Listar modelos disponíveis
                </Button>
              )}
            </div>

            {configMsg && (
              <Alert tone={configMsg.tone} class="mt-sm">
                {configMsg.text}
              </Alert>
            )}

            {activeAdapter && (
              <Alert tone="warning" title="Privacidade e uso responsável" class="mt-sm">
                <div class="stack-sm">
                  <span>{activeAdapter.info.privacyNote}</span>
                  <span>{activeAdapter.info.browserNote}</span>
                </div>
              </Alert>
            )}
          </div>
        )}
      </Card>

      <div class="ai-layout">
        {/* Coluna lateral: Escopo controlado do contexto */}
        <Card
          title="Contexto enviado"
          subtitle="Somente os blocos marcados serão resumidos e enviados ao provedor."
          icon="shield"
        >
          <div class="stack-sm">
            <Checkbox
              checked={scope.vehicle}
              onChange={(v) => setScope((s) => ({ ...s, vehicle: v }))}
              label="Perfil do veículo e km"
            />
            <Checkbox
              checked={scope.inspections}
              onChange={(v) => setScope((s) => ({ ...s, inspections: v }))}
              label="Resumo de inspeções e pendências"
            />
            <Checkbox
              checked={scope.maintenance}
              onChange={(v) => setScope((s) => ({ ...s, maintenance: v }))}
              label="Manutenção e lembretes"
            />
            <Checkbox
              checked={scope.projects}
              onChange={(v) => setScope((s) => ({ ...s, projects: v }))}
              label="Projetos e tarefas abertas"
            />
            <Checkbox
              checked={scope.finance}
              onChange={(v) => setScope((s) => ({ ...s, finance: v }))}
              label="Resumo financeiro (sem dados bancários)"
            />
            <Checkbox
              checked={scope.products}
              onChange={(v) => setScope((s) => ({ ...s, products: v }))}
              label="Produtos pesquisados e compatibilidade"
            />
            <hr class="ai-divider" />
            <Checkbox
              checked={scope.includeSensitiveVehicleIds}
              onChange={(v) => setScope((s) => ({ ...s, includeSensitiveVehicleIds: v }))}
              label="Incluir placa, chassi (VIN) e RENAVAM"
              hint="Desmarcado por padrão para sua privacidade."
            />
            <div class="ai-ctx-meta muted">
              <span>{builtContext.charCount} caracteres no resumo</span>
              {builtContext.missingInfo.length > 0 && (
                <span>· {builtContext.missingInfo.length} lacuna(s) local(is)</span>
              )}
            </div>
          </div>
        </Card>

        {/* Área principal de conversa */}
        <Card class="ai-chat-card" padded={false}>
          <div class="ai-chat-head">
            <div class="row-wrap">
              <strong>Conversa desta sessão</strong>
              <Badge tone="muted">Somente em memória</Badge>
              <Badge tone="accent">
                {usingCustomKey ? activeAdapter?.info.name : 'Assistente Classic Garage'}
              </Badge>
            </div>
            <small class="muted">
              A IA não altera seus registros automaticamente e não faz diagnóstico mecânico por fotos.
            </small>
          </div>

          <div class="ai-chat-body" role="log" aria-live="polite">
            {messages.length === 0 ? (
              <div class="ai-empty">
                <Icon name="ai" size={28} />
                <h3>Pergunte sobre o seu {vehicle.make} {vehicle.model}</h3>
                <p class="muted">
                  Escolha uma pergunta rápida abaixo ou escreva sua dúvida. Você também pode anexar fotos selecionadas ou quadros extraídos de vídeo.
                </p>
                <div class="ai-quick-prompts">
                  {QUICK_PROMPTS.map((qp) => (
                    <button
                      key={qp.label}
                      type="button"
                      class="chip"
                      onClick={() => {
                        if (qp.recommendedScope) setScope((s) => ({ ...s, ...qp.recommendedScope }));
                        setDraft(qp.prompt);
                      }}
                    >
                      {qp.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div class="ai-msg-list">
                {messages.map((m) => (
                  <div key={m.id} class={`ai-msg ai-msg-${m.role}`}>
                    <div class="ai-msg-meta">
                      <strong>
                        {m.role === 'user'
                          ? 'Você'
                          : m.role === 'error'
                            ? 'Erro na consulta'
                            : m.model
                              ? `${m.provider || 'Assistente'} (${m.model})`
                              : m.provider || 'Assistente Classic Garage'}
                      </strong>
                      {m.imageLabels && m.imageLabels.length > 0 && (
                        <Badge tone="info">{m.imageLabels.length} imagem(ns)</Badge>
                      )}
                    </div>
                    <p class="multiline ai-msg-text">{m.content}</p>

                    {m.missingInfo && m.missingInfo.length > 0 && (
                      <p class="ai-msg-note">
                        Lacunas nos dados locais considerados: {m.missingInfo.join(' ')}
                      </p>
                    )}

                    {m.suggestions && m.suggestions.length > 0 && (
                      <div class="ai-suggestions">
                        <strong class="ai-sug-head">Sugestões para sua revisão (nada foi salvo ainda):</strong>
                        {m.suggestions.map((sg) => (
                          <div key={sg.id} class="ai-sug-card">
                            <div class="ai-sug-main">
                              <div class="row-wrap">
                                <Badge tone="accent">{SUGGESTION_KIND_LABEL[sg.kind]}</Badge>
                                <Badge tone="neutral">{labelOf(PRIORITY, sg.priority)}</Badge>
                                {sg.decision !== 'pendente' && (
                                  <Badge tone={sg.decision === 'aprovada' ? 'success' : 'muted'}>
                                    {sg.decision === 'aprovada' ? 'Aprovada e salva' : 'Rejeitada'}
                                  </Badge>
                                )}
                              </div>
                              <strong>{sg.title}</strong>
                              {sg.description && <small class="muted">{sg.description}</small>}
                            </div>
                            {sg.decision === 'pendente' && (
                              <div class="row-wrap">
                                <Button size="sm" variant="primary" onClick={() => openSuggestionReview(m.id, sg)}>
                                  Revisar e aprovar
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => handleRejectSuggestion(m.id, sg.id)}>
                                  Rejeitar
                                </Button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {sending && (
                  <div class="ai-msg ai-msg-assistant ai-msg-loading">
                    <span class="spinner sm" /> Aguardando resposta do provedor…
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          <div class="ai-chat-foot">
            {(totalSelectedImages > 0 || attachedAudio) && (
              <div class="row-wrap mb-sm">
                {totalSelectedImages > 0 && (
                  <Badge tone="info">{totalSelectedImages} imagem(ns) pronta(s) para envio</Badge>
                )}
                {attachedAudio && (
                  <Badge tone="warning">Áudio anexado: {attachedAudio.label}</Badge>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSelectedGalleryIds([]);
                    setUploadedImages([]);
                    setAttachedAudio(null);
                  }}
                >
                  Limpar anexos
                </Button>
              </div>
            )}
            {mediaError && (
              <Alert tone="danger" class="mb-sm">
                {mediaError}
              </Alert>
            )}
            <TextArea
              rows={2}
              value={draft}
              onInput={setDraft}
              placeholder="Pergunte sobre manutenção, inspeções, gastos, projetos ou produtos…"
              disabled={sending}
            />
            <div class="ai-composer-actions">
              <div class="row-wrap">
                <Button
                  variant="secondary"
                  size="sm"
                  icon="image"
                  onClick={() => setMediaModalOpen(true)}
                  disabled={sending}
                >
                  Fotos / quadros de vídeo ({totalSelectedImages})
                </Button>
              </div>
              <div class="row-wrap">
                {sending ? (
                  <Button variant="danger" size="sm" icon="stop" onClick={handleCancel}>
                    Cancelar
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    icon="send"
                    disabled={!draft.trim() || !aiReady}
                    onClick={() => handleSend()}
                  >
                    Enviar
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* Modal de seleção manual de fotos e extração de quadros de vídeo */}
      <Modal
        open={mediaModalOpen}
        size="lg"
        title="Selecionar imagens para análise visual"
        subtitle="Nenhuma imagem ou vídeo é enviado automaticamente. Vídeos têm quadros extraídos localmente para confirmação."
        onClose={() => setMediaModalOpen(false)}
        footer={
          <Button variant="primary" onClick={() => setMediaModalOpen(false)}>
            Concluir seleção ({totalSelectedImages})
          </Button>
        }
      >
        <div class="stack">
          <Alert tone="warning" title="Limitação de segurança na análise visual">
            A IA analisa apenas o que está visivelmente na imagem. Não substitui inspeção presencial de motor, freios, suspensão, direção ou sistema elétrico por profissional qualificado.
          </Alert>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            class="sr-only"
            onChange={(e) => handleUploadImages((e.target as HTMLInputElement).files)}
          />
          <input
            ref={videoInputRef}
            type="file"
            accept="video/*"
            class="sr-only"
            onChange={(e) => handleExtractUploadedVideo((e.target as HTMLInputElement).files)}
          />

          <div class="row-wrap">
            <Button variant="secondary" size="sm" icon="upload" onClick={() => fileInputRef.current?.click()}>
              Adicionar foto do dispositivo
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon="video"
              loading={extractingVideo}
              onClick={() => videoInputRef.current?.click()}
            >
              Extrair quadros de vídeo local
            </Button>
          </div>

          {pendingFrames.length > 0 && (
            <div class="backup-preview">
              <strong class="mb-sm">Confirmar quadros extraídos do vídeo (o vídeo original NÃO será enviado):</strong>
              <div class="ai-frame-grid mt-sm">
                {pendingFrames.map((f) => (
                  <figure key={f.id} class="ai-frame-card">
                    <img src={`data:image/jpeg;base64,${f.base64}`} alt={f.label} />
                    <figcaption>{f.label}</figcaption>
                  </figure>
                ))}
              </div>
              <div class="form-actions mt-sm">
                <Button variant="ghost" size="sm" onClick={() => setPendingFrames([])}>
                  Descartar quadros
                </Button>
                <Button variant="primary" size="sm" onClick={handleConfirmPendingFrames}>
                  Confirmar e anexar {pendingFrames.length} quadro(s)
                </Button>
              </div>
            </div>
          )}

          {uploadedImages.length > 0 && (
            <div>
              <strong>Anexos temporários ({uploadedImages.length}):</strong>
              <div class="row-wrap mt-sm">
                {uploadedImages.map((u) => (
                  <Badge key={u.id} tone="info">
                    {u.label}{' '}
                    <button
                      type="button"
                      class="ai-chip-x"
                      aria-label={`Remover ${u.label}`}
                      onClick={() => setUploadedImages((prev) => prev.filter((x) => x.id !== u.id))}
                    >
                      ×
                    </button>
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <div>
            <strong>Fotos da sua Galeria ({galleryImages.length}):</strong>
            {galleryImages.length === 0 ? (
              <p class="muted mt-sm">Nenhuma foto cadastrada na galeria local.</p>
            ) : (
              <div class="report-picker-grid mt-sm">
                {galleryImages.map((m) => {
                  const selected = selectedGalleryIds.includes(m.id);
                  return (
                    <label key={m.id} class={`report-picker-card ${selected ? 'selected' : ''}`}>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={(e) => handleToggleGalleryImage(m.id, (e.target as HTMLInputElement).checked)}
                      />
                      <div class="report-picker-thumb">
                        <SmallThumb mediaId={m.id} alt={m.description || m.name} />
                      </div>
                      <div class="report-picker-info">
                        <strong>{m.description || m.name}</strong>
                        <small>{formatDate(m.takenAt)}</small>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {galleryVideos.length > 0 && (
            <div>
              <strong>Vídeos da sua Galeria (extração local de quadros):</strong>
              <div class="stack-sm mt-sm">
                {galleryVideos.map((v) => (
                  <div key={v.id} class="ai-video-row">
                    <span>{v.description || v.name}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon="film"
                      loading={extractingVideo}
                      onClick={() => handleExtractGalleryVideo(v.id, v.description || v.name)}
                    >
                      Extrair quadros
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Modal de revisão e aprovação obrigatória de sugestão da IA */}
      <Modal
        open={Boolean(reviewTarget && reviewForm)}
        size="md"
        title="Revisar sugestão antes de salvar"
        subtitle="A IA nunca altera seus dados automaticamente. Confira e edite os campos abaixo."
        onClose={() => {
          setReviewTarget(null);
          setReviewForm(null);
          setReviewError(null);
        }}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setReviewTarget(null);
                setReviewForm(null);
              }}
              disabled={applying}
            >
              Cancelar
            </Button>
            <Button variant="primary" loading={applying} onClick={handleApproveSuggestion}>
              Aprovar e criar registro
            </Button>
          </>
        }
      >
        {reviewForm && (
          <div class="stack">
            {reviewError && <Alert tone="danger">{reviewError}</Alert>}
            <Field label="Destino do registro">
              <Select<SuggestionKind>
                value={reviewForm.kind}
                onChange={(kind) => {
                  setReviewForm((f) => (f ? { ...f, kind } : f));
                  setReviewError(
                    findDuplicateForSuggestion(
                      { kind, title: reviewForm.title },
                      { reminders, projectItems, maintenance, products, inspectionItems },
                    ),
                  );
                }}
                options={[
                  { value: 'lembrete', label: SUGGESTION_KIND_LABEL.lembrete },
                  { value: 'projeto', label: SUGGESTION_KIND_LABEL.projeto },
                  { value: 'manutencao', label: SUGGESTION_KIND_LABEL.manutencao },
                  { value: 'produto', label: SUGGESTION_KIND_LABEL.produto },
                  { value: 'inspecao', label: SUGGESTION_KIND_LABEL.inspecao },
                ]}
              />
            </Field>
            <Field label="Título">
              <TextInput
                value={reviewForm.title}
                onInput={(title) => {
                  setReviewForm((f) => (f ? { ...f, title } : f));
                  setReviewError(
                    findDuplicateForSuggestion(
                      { kind: reviewForm.kind, title },
                      { reminders, projectItems, maintenance, products, inspectionItems },
                    ),
                  );
                }}
              />
            </Field>
            <Field label="Descrição / observações">
              <TextArea
                rows={3}
                value={reviewForm.description}
                onInput={(description) => setReviewForm((f) => (f ? { ...f, description } : f))}
              />
            </Field>
            <Field label="Prioridade">
              <Select<Priority>
                value={reviewForm.priority}
                onChange={(priority) => setReviewForm((f) => (f ? { ...f, priority } : f))}
                options={PRIORITY.map((p) => ({ value: p.value, label: p.label }))}
              />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
