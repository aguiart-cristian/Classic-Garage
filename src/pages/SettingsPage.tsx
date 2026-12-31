import { useEffect, useRef, useState } from 'preact/hooks';
import { saveSettings } from '../db/repo';
import { formatBytes, formatDateTime, pct, saveBlob } from '../lib/utils';
import type { BackupPreview, RestoreResult } from '../services/backup';
import {
  requestPersistence,
  storageEstimate,
  storageLevel,
  type StorageInfo,
} from '../services/media';
import { getInstallInstructions } from '../lib/pwa';
import {
  applyUpdate,
  checkForUpdates,
  getPWAState,
  promptInstall,
  subscribePWAState,
} from '../services/pwa';
import {
  checkAiSession,
  getAiAuthState,
  logoutAiSession,
  openAiAuthModal,
  subscribeAiAuth,
} from '../services/auth';
import { useApp } from '../state/hooks';
import type { AppSettings } from '../types';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Field,
  KeyValue,
  PageHeader,
  ProgressBar,
  Select,
} from '../components/ui';

const ACCENT_SWATCHES: { value: AppSettings['accent']; label: string; color: string }[] = [
  { value: 'ambar', label: 'Âmbar de painel', color: '#f59e0b' },
  { value: 'ciano', label: 'Ciano telemetria', color: '#22d3ee' },
  { value: 'azul', label: 'Azul cobalto', color: '#60a5fa' },
  { value: 'verde', label: 'Verde osciloscópio', color: '#22c55e' },
];

export function SettingsPage() {
  const { settings, online } = useApp();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Autenticação centralizada de IA (cookie HttpOnly no servidor)
  const [aiAuth, setAiAuth] = useState(getAiAuthState);
  const [aiAuthBusy, setAiAuthBusy] = useState(false);
  const [aiAuthMsg, setAiAuthMsg] = useState<{ tone: 'success' | 'info' | 'warning'; text: string } | null>(null);

  useEffect(() => {
    const unsub = subscribeAiAuth(setAiAuth);
    void checkAiSession();
    return unsub;
  }, []);

  async function handleRefreshAiSession() {
    setAiAuthBusy(true);
    setAiAuthMsg(null);
    const next = await checkAiSession();
    setAiAuthBusy(false);
    if (!next.configured) {
      setAiAuthMsg({
        tone: 'warning',
        text: 'A autenticação de IA ainda não foi configurada no servidor.',
      });
    } else if (next.status === 'authenticated') {
      setAiAuthMsg({ tone: 'success', text: 'Sessão de IA ativa neste dispositivo.' });
    } else if (!online) {
      setAiAuthMsg({ tone: 'info', text: 'Sem conexão com a internet. Os recursos locais seguem funcionando.' });
    } else {
      setAiAuthMsg({ tone: 'info', text: 'Este dispositivo ainda não está autenticado para usar a IA.' });
    }
  }

  async function handleLogoutAi() {
    setAiAuthBusy(true);
    setAiAuthMsg(null);
    const res = await logoutAiSession();
    setAiAuthBusy(false);
    if (res.ok) {
      setAiAuthMsg({
        tone: 'info',
        text: 'Sessão encerrada neste dispositivo. Os dados locais continuam intactos.',
      });
    } else {
      setAiAuthMsg({
        tone: 'warning',
        text: res.reason,
      });
    }
  }

  // Armazenamento local
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [requestingPersist, setRequestingPersist] = useState(false);
  const [persistMsg, setPersistMsg] = useState<{ tone: 'success' | 'warning' | 'info'; text: string } | null>(null);

  // Exportação de backup
  const [exporting, setExporting] = useState(false);
  const [exportStage, setExportStage] = useState('');
  const [exportPct, setExportPct] = useState(0);
  const [exportResult, setExportResult] = useState<{
    filename: string;
    size: number;
    vehicles: number;
    records: number;
    mediaCount: number;
    warnings: string[];
    mode: 'salvo' | 'baixado';
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportCanceled, setExportCanceled] = useState(false);

  // Restauração de backup
  const [inspecting, setInspecting] = useState(false);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  // PWA (instalação, offline e atualizações)
  const [pwa, setPwa] = useState(getPWAState);
  const [updateMsg, setUpdateMsg] = useState<{ tone: 'success' | 'info' | 'warning' | 'danger'; text: string } | null>(null);
  const [installMsg, setInstallMsg] = useState<{ tone: 'success' | 'info' | 'warning'; text: string } | null>(null);

  useEffect(() => subscribePWAState(setPwa), []);

  async function handleInstallApp() {
    setInstallMsg(null);
    const outcome = await promptInstall();
    if (outcome === 'accepted') {
      setInstallMsg({ tone: 'success', text: 'Instalação solicitada com sucesso. O ícone será adicionado ao seu dispositivo.' });
    } else if (outcome === 'dismissed') {
      setInstallMsg({ tone: 'info', text: 'Instalação cancelada. Você pode instalar mais tarde pelo menu do navegador.' });
    } else {
      setInstallMsg({ tone: 'warning', text: 'Este navegador não disponibilizou o botão automático de instalação. Siga as instruções manuais abaixo.' });
    }
  }

  async function handleCheckUpdates() {
    setUpdateMsg(null);
    const res = await checkForUpdates();
    if (res === 'update-found') {
      setUpdateMsg({ tone: 'info', text: 'Nova versão encontrada e pronta para ser aplicada quando você confirmar.' });
    } else if (res === 'up-to-date') {
      setUpdateMsg({ tone: 'success', text: 'Você já está usando a versão mais recente armazenada neste dispositivo.' });
    } else if (res === 'unsupported') {
      setUpdateMsg({ tone: 'warning', text: 'Verificação automática indisponível neste navegador ou fora do modo de produção.' });
    } else {
      setUpdateMsg({ tone: 'danger', text: 'Não foi possível verificar atualizações agora. Verifique sua conexão.' });
    }
  }

  async function refreshStorage() {
    const info = await storageEstimate();
    setStorage(info);
  }

  useEffect(() => {
    refreshStorage();
  }, []);

  async function handleRequestPersistence() {
    setRequestingPersist(true);
    setPersistMsg(null);
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
        setPersistMsg({
          tone: 'info',
          text: 'Este navegador não oferece suporte ao pedido de armazenamento persistente. Mantenha backups externos regulares.',
        });
        return;
      }
      const granted = await requestPersistence();
      await refreshStorage();
      if (granted) {
        setPersistMsg({
          tone: 'success',
          text: 'Armazenamento persistente concedido. O navegador evitará apagar os dados automaticamente, mas isso não substitui backups externos.',
        });
      } else {
        setPersistMsg({
          tone: 'warning',
          text: 'O navegador não concedeu armazenamento persistente neste momento (isso depende das políticas do navegador/dispositivo). Faça backups externos regularmente.',
        });
      }
    } finally {
      setRequestingPersist(false);
    }
  }

  async function handleExport() {
    setExporting(true);
    setExportError(null);
    setExportCanceled(false);
    setExportResult(null);
    setExportStage('Preparando backup…');
    setExportPct(5);
    try {
      const { exportBackup } = await import('../services/backup');
      const res = await exportBackup((stage, p) => {
        setExportStage(stage);
        if (p !== undefined) setExportPct(p);
      });
      const mode = await saveBlob(res.blob, res.filename, 'Backup Classic Garage (ZIP)');
      if (mode === 'cancelado') {
        setExportStage('');
        setExportCanceled(true);
        return;
      }
      await saveSettings({ lastBackupAt: res.manifest.createdAt });
      const totalRecords = Object.values(res.manifest.recordCounts).reduce((a, b) => a + b, 0);
      setExportResult({
        filename: res.filename,
        size: res.blob.size,
        vehicles: res.manifest.recordCounts.vehicles ?? 0,
        records: totalRecords,
        mediaCount: res.manifest.mediaCount,
        warnings: res.manifest.warnings,
        mode,
      });
    } catch (err) {
      setExportError((err as Error).message || 'Não foi possível gerar o backup.');
    } finally {
      setExporting(false);
    }
  }

  async function handleSelectRestoreFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setInspecting(true);
    setRestoreError(null);
    setRestoreResult(null);
    setPreview(null);
    try {
      const { inspectBackupZip } = await import('../services/backup');
      const inspected = await inspectBackupZip(file, file.name);
      setPreview(inspected);
    } catch (err) {
      setRestoreError((err as Error).message || 'Falha ao ler o arquivo selecionado.');
    } finally {
      setInspecting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleConfirmRestore() {
    if (!preview || !preview.canRestore) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const { restoreFromPreview } = await import('../services/backup');
      const result = await restoreFromPreview(preview);
      setRestoreConfirmOpen(false);
      setPreview(null);
      setRestoreResult(result);
      await refreshStorage();
    } catch (err) {
      setRestoreConfirmOpen(false);
      setRestoreError(
        `${(err as Error).message || 'Erro durante a restauração.'} A transação foi cancelada e os dados anteriores foram preservados.`,
      );
    } finally {
      setRestoring(false);
    }
  }

  const level = storage ? storageLevel(storage) : 'ok';
  const usedPct = storage && storage.quota ? pct(storage.usage, storage.quota) : 0;

  return (
    <>
      <PageHeader
        icon="gear"
        title="Configurações"
        subtitle="Backup completo em ZIP, restauração segura, proteção do armazenamento local e aparência."
      />

      <div class="stack">
        {/* 1. Backup completo */}
        <Card
          title="Backup completo (.zip)"
          subtitle="Exporta todos os registros e mídias originais em um único arquivo ZIP (sem chaves de API) para guardar com segurança."
          icon="archive"
          actions={
            settings.lastBackupAt ? (
              <Badge tone="success">Último backup: {formatDateTime(settings.lastBackupAt)}</Badge>
            ) : (
              <Badge tone="warning">Nenhum backup feito ainda</Badge>
            )
          }
        >
          <p class="muted mb-sm">
            O arquivo inclui veículos, categorias e itens de inspeção, histórico, projetos,
            manutenções, lembretes, despesas, compras, recomendações,
            conversas/análises de IA (se existirem), configurações e todas as fotos e vídeos
            salvos no dispositivo.
          </p>

          <div class="row-wrap">
            <Button
              variant="primary"
              icon="download"
              loading={exporting}
              onClick={handleExport}
            >
              {exporting ? 'Gerando backup…' : 'Criar e baixar backup (.zip)'}
            </Button>
          </div>

          {exporting && (
            <div class="mt">
              <ProgressBar value={exportPct} tone="accent" label={exportStage} showValue />
            </div>
          )}

          {exportError && (
            <Alert tone="danger" title="Falha ao criar backup" class="mt">
              {exportError}
            </Alert>
          )}

          {exportCanceled && (
            <Alert tone="info" class="mt">
              Exportação cancelada. Nenhum arquivo foi salvo e a data do último backup não foi alterada.
            </Alert>
          )}

          {exportResult && (
            <Alert
              tone="success"
              title={`Backup ${exportResult.mode === 'salvo' ? 'salvo' : 'baixado'}: ${exportResult.filename}`}
              class="mt"
            >
              <div>
                Tamanho: <strong>{formatBytes(exportResult.size)}</strong> ·{' '}
                {exportResult.vehicles} veículo(s) · {exportResult.records} registro(s) ·{' '}
                {exportResult.mediaCount} mídia(s).
              </div>
              {exportResult.warnings.length > 0 && (
                <ul class="backup-list mt-sm">
                  {exportResult.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </Alert>
          )}
        </Card>

        {/* 2. Restauração de backup */}
        <Card
          title="Restaurar backup"
          subtitle="Inspecione o conteúdo do arquivo ZIP antes de confirmar. Nada é sobrescrito automaticamente."
          icon="upload"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            class="sr-only"
            aria-label="Selecionar arquivo de backup ZIP"
            onChange={(e) => handleSelectRestoreFile((e.target as HTMLInputElement).files)}
          />

          <div class="row-wrap">
            <Button
              variant="secondary"
              icon="upload"
              loading={inspecting}
              onClick={() => fileInputRef.current?.click()}
            >
              {inspecting ? 'Validando arquivo…' : 'Selecionar arquivo de backup (.zip)'}
            </Button>
            {preview && (
              <Button variant="ghost" size="sm" onClick={() => setPreview(null)}>
                Cancelar seleção
              </Button>
            )}
          </div>

          {restoreError && (
            <Alert tone="danger" title="Não foi possível concluir a restauração" class="mt">
              {restoreError}
            </Alert>
          )}

          {restoreResult && (
            <Alert tone="success" title="Backup restaurado com sucesso" class="mt">
              {restoreResult.restoredRecords} registro(s), {restoreResult.restoredMedia} arquivo(s)
              de mídia e {restoreResult.restoredThumbs} miniatura(s) restaurados em{' '}
              {restoreResult.restoredStores} tabela(s). A interface foi atualizada com os dados
              restaurados.
            </Alert>
          )}

          {preview && (
            <div class="backup-preview mt">
              <div class="row-wrap mb-sm">
                <strong>Prévia: {preview.fileName}</strong>
                <Badge tone="neutral">{formatBytes(preview.fileSize)}</Badge>
                <Badge tone={preview.canRestore ? 'success' : 'danger'}>
                  {preview.canRestore ? 'Integridade verificada' : 'Restauração bloqueada'}
                </Badge>
              </div>

              {preview.errors.length > 0 && (
                <Alert tone="danger" title="Problemas críticos encontrados" class="mb-sm">
                  <ul class="backup-list">
                    {preview.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </Alert>
              )}

              {preview.warnings.length > 0 && (
                <Alert tone="warning" title="Avisos de compatibilidade e integridade" class="mb-sm">
                  <ul class="backup-list">
                    {preview.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </Alert>
              )}

              <div class="backup-preview-grid">
                <KeyValue
                  items={[
                    ['Criado em', formatDateTime(preview.manifest.createdAt)],
                    ['Formato do backup', preview.manifest.formatVersion ? `v${preview.manifest.formatVersion}` : '—'],
                    ['Versão do esquema', preview.manifest.schemaVersion ? `v${preview.manifest.schemaVersion}` : '—'],
                    ['Veículos', String(preview.summary.vehicles)],
                    ['Categorias / itens de inspeção', `${preview.summary.inspectionCategories} / ${preview.summary.inspectionItems}`],
                  ]}
                />
                <KeyValue
                  items={[
                    ['Tarefas do projeto', String(preview.summary.projectItems)],
                    ['Manutenções / lembretes', `${preview.summary.maintenance} / ${preview.summary.reminders}`],
                    ['Despesas / compras', `${preview.summary.expenses} / ${preview.summary.purchases}`],
                    ['Recomendações / análises / chats', `${preview.summary.recommendations} / ${preview.summary.analyses} / ${preview.summary.chats}`],
                    ['Mídias', `${preview.summary.mediaCount} (${formatBytes(preview.summary.mediaTotalBytes)})`],
                  ]}
                />
              </div>

              <div class="form-actions mt">
                <Button variant="ghost" onClick={() => setPreview(null)}>
                  Cancelar
                </Button>
                <Button
                  variant="danger"
                  icon="refresh"
                  disabled={!preview.canRestore}
                  onClick={() => setRestoreConfirmOpen(true)}
                >
                  Substituir dados locais
                </Button>
              </div>
            </div>
          )}
        </Card>

        {/* 3. Proteção do armazenamento local */}
        <Card
          title="Armazenamento local"
          subtitle="Todos os dados ficam salvos no armazenamento local deste navegador. Nada é enviado para a nuvem."
          icon="database"
          actions={
            storage?.supported ? (
              <Badge tone={level === 'critico' ? 'danger' : level === 'atencao' ? 'warning' : 'success'}>
                {level === 'critico' ? 'Espaço crítico' : level === 'atencao' ? 'Atenção ao espaço' : 'Espaço normal'}
              </Badge>
            ) : (
              <Badge tone="muted">Estimativa indisponível</Badge>
            )
          }
        >
          {storage?.supported ? (
            <>
              <ProgressBar
                value={usedPct}
                tone={level === 'critico' ? 'danger' : level === 'atencao' ? 'warning' : 'accent'}
                label={`Uso estimado: ${formatBytes(storage.usage)} de ${formatBytes(storage.quota)}`}
                showValue
              />
              <div class="mt">
                <KeyValue
                  items={[
                    ['Espaço utilizado', formatBytes(storage.usage)],
                    ['Cota estimada do navegador', formatBytes(storage.quota)],
                    [
                      'Armazenamento persistente',
                      storage.persisted === true ? (
                        <Badge tone="success">Ativo (persistente)</Badge>
                      ) : storage.persisted === false ? (
                        <Badge tone="warning">Não persistente (sujeito a limpeza)</Badge>
                      ) : (
                        <Badge tone="muted">Não suportado pelo navegador</Badge>
                      ),
                    ],
                  ]}
                />
              </div>
            </>
          ) : (
            <p class="muted">
              Este navegador não informa a cota de armazenamento local via Storage API.
            </p>
          )}

          {level !== 'ok' && (
            <Alert tone={level === 'critico' ? 'danger' : 'warning'} title="Pouco espaço disponível" class="mt">
              Faça um backup agora e considere remover vídeos muito grandes para evitar falhas ao salvar novos registros.
            </Alert>
          )}

          <div class="row-wrap mt">
            {storage?.persisted !== true && (
              <Button
                variant="secondary"
                icon="lock"
                loading={requestingPersist}
                onClick={handleRequestPersistence}
              >
                Solicitar armazenamento persistente
              </Button>
            )}
            <Button variant="ghost" size="sm" icon="refresh" onClick={refreshStorage}>
              Atualizar uso
            </Button>
          </div>

          {persistMsg && (
            <Alert tone={persistMsg.tone} class="mt">
              {persistMsg.text}
            </Alert>
          )}

          <Alert tone="info" class="mt" title="Importante sobre segurança dos dados">
            Mesmo com armazenamento persistente ativo, o navegador ou o sistema operacional pode
            apagar dados locais em situações específicas (limpeza manual, reinstalação ou falta de
            espaço). Isso <strong>não substitui backups externos</strong>.
          </Alert>
        </Card>

        {/* 4. Aplicativo e modo offline (PWA) */}
        <Card
          title="Aplicativo e modo offline (PWA)"
          subtitle="Instale o Classic Garage no dispositivo e gerencie atualizações seguras sem perder seus dados."
          icon="phone"
          actions={
            pwa.installed ? (
              <Badge tone="success">Instalado</Badge>
            ) : pwa.swStatus === 'active' ? (
              <Badge tone="accent">Offline pronto</Badge>
            ) : pwa.swStatus === 'update-ready' ? (
              <Badge tone="warning">Atualização pronta</Badge>
            ) : pwa.swStatus === 'unsupported' ? (
              <Badge tone="muted">SW não suportado</Badge>
            ) : (
              <Badge tone="neutral">Navegador</Badge>
            )
          }
        >
          <KeyValue
            items={[
              [
                'Status de instalação',
                pwa.installed
                  ? 'Em execução como aplicativo instalado'
                  : pwa.canPromptInstall
                    ? 'Disponível para instalação neste navegador'
                    : 'Uso pelo navegador (instalação manual quando suportada)',
              ],
              [
                'Service Worker / offline',
                pwa.swStatus === 'active'
                  ? 'Ativo — shell e ativos estáticos em cache'
                  : pwa.swStatus === 'update-ready'
                    ? 'Nova versão aguardando sua confirmação'
                    : pwa.swStatus === 'registering'
                      ? 'Registrando cache offline…'
                      : pwa.swStatus === 'error'
                        ? `Falha: ${pwa.swError || 'erro ao registrar'}`
                        : pwa.swStatus === 'unsupported'
                          ? 'Não suportado por este navegador'
                          : 'Aguardando registro',
              ],
            ]}
          />

          <div class="row-wrap mt">
            {!pwa.installed && pwa.canPromptInstall && (
              <Button variant="primary" icon="download" onClick={handleInstallApp}>
                Instalar Classic Garage
              </Button>
            )}
            {pwa.updateReady && (
              <Button variant="primary" icon="refresh" onClick={() => applyUpdate()}>
                Aplicar atualização agora
              </Button>
            )}
            {pwa.swSupported && (
              <Button
                variant="secondary"
                icon="refresh"
                loading={pwa.checkingUpdate}
                onClick={handleCheckUpdates}
              >
                Verificar atualizações
              </Button>
            )}
          </div>

          {installMsg && (
            <Alert tone={installMsg.tone} class="mt-sm">
              {installMsg.text}
            </Alert>
          )}
          {updateMsg && (
            <Alert tone={updateMsg.tone} class="mt-sm">
              {updateMsg.text}
            </Alert>
          )}

          {!pwa.installed && !pwa.canPromptInstall && (
            <div class="backup-preview mt">
              <strong>{getInstallInstructions(pwa.platform).title}</strong>
              <ol class="backup-list mt-sm">
                {getInstallInstructions(pwa.platform).steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
              <p class="field-hint mt-sm">{getInstallInstructions(pwa.platform).note}</p>
            </div>
          )}

          <p class="field-hint mt-sm">
            Atualizações nunca apagam seus dados locais e nunca recarregam a tela enquanto você edita registros. Os recursos de IA continuam exigindo conexão com a internet.
          </p>
        </Card>

        {/* 4.5. Acesso à Inteligência Artificial */}
        <Card
          title="Acesso à Inteligência Artificial"
          subtitle="Todos os recursos de IA usam a chave protegida no servidor. Nenhuma chave pessoal é pedida ou salva neste navegador."
          icon="shield"
        >
          <KeyValue
            items={[
              [
                'Status neste dispositivo',
                !online ? (
                  <Badge tone="warning">Offline — recursos locais ativos</Badge>
                ) : !aiAuth.configured ? (
                  <Badge tone="warning">Autenticação não configurada no servidor</Badge>
                ) : aiAuth.status === 'authenticated' ? (
                  <Badge tone="success">Sessão ativa neste dispositivo</Badge>
                ) : (
                  <Badge tone="muted">Desbloqueio pendente</Badge>
                ),
              ],
              [
                'Validade da sessão',
                aiAuth.status === 'authenticated' && aiAuth.expiresAt
                  ? formatDateTime(new Date(aiAuth.expiresAt * 1000).toISOString())
                  : 'Requer senha ao usar IA',
              ],
              [
                'Chave pessoal no navegador',
                'Não utilizada (centralizada no servidor)',
              ],
            ]}
          />

          <div class="row-wrap mt">
            {aiAuth.status === 'authenticated' ? (
              <Button
                variant="secondary"
                icon="shield"
                loading={aiAuthBusy}
                onClick={handleLogoutAi}
              >
                Encerrar sessão neste dispositivo
              </Button>
            ) : (
              <Button
                variant="primary"
                icon="shield"
                disabled={!online || !aiAuth.configured || aiAuthBusy}
                onClick={() => void openAiAuthModal('Informe a senha de acesso para liberar os recursos de IA neste dispositivo.')}
              >
                Autenticar este dispositivo
              </Button>
            )}
            <Button
              variant="ghost"
              icon="refresh"
              loading={aiAuthBusy}
              disabled={!online}
              onClick={handleRefreshAiSession}
            >
              Verificar status
            </Button>
          </div>

          {aiAuthMsg && (
            <Alert tone={aiAuthMsg.tone} class="mt-sm">
              {aiAuthMsg.text}
            </Alert>
          )}

          <p class="field-hint mt-sm">
            Cada navegador ou celular mantém sua própria sessão independente por até 30 dias em um cookie seguro. Os recursos locais (veículos, inspeções, manutenções, financeiro e backups) continuam funcionando sem login e mesmo sem internet.
          </p>
        </Card>

        {/* 5. Aparência */}
        <Card
          title="Aparência"
          subtitle="As preferências visuais ficam salvas localmente e são incluídas no backup."
          icon="sun"
        >
          <div class="form-grid">
            <Field label="Tema">
              <Select<AppSettings['theme']>
                value={settings.theme}
                onChange={(theme) => saveSettings({ theme })}
                options={[
                  { value: 'escuro', label: 'Painel Noturno (escuro)' },
                  { value: 'claro', label: 'Manual Técnico (claro)' },
                  { value: 'sistema', label: 'Seguir o sistema' },
                ]}
              />
            </Field>
            <Field label="Cor de destaque">
              <div class="accent-swatch-grid" role="group" aria-label="Cor de destaque">
                {ACCENT_SWATCHES.map((sw) => {
                  const active = settings.accent === sw.value;
                  return (
                    <button
                      key={sw.value}
                      type="button"
                      class={`accent-swatch-btn ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      onClick={() => saveSettings({ accent: sw.value })}
                    >
                      <span
                        class="accent-swatch-dot"
                        style={{ background: sw.color }}
                        aria-hidden="true"
                      />
                      <span>{sw.label}</span>
                    </button>
                  );
                })}
              </div>
            </Field>
          </div>
          <p class="field-hint mt-sm">
            Para configurar o provedor opcional de IA, acesse{' '}
            <a href="#/assistente">Assistente IA</a>. Chaves de API ficam apenas na memória da sessão
            e nunca são gravadas no dispositivo ou incluídas em backups.
          </p>
        </Card>
      </div>

      <ConfirmDialog
        open={restoreConfirmOpen}
        title="Substituir todos os dados locais?"
        message={
          `Ao confirmar, TODOS os dados atuais deste dispositivo (veículos, inspeções, projetos, manutenções, despesas, fotos e vídeos) serão substituídos pelo conteúdo do backup "${preview?.fileName || ''}".\n\n` +
          `A restauração é feita em uma única transação atômica: se ocorrer qualquer erro, os dados atuais serão mantidos intactos. Recomendamos fazer um backup dos dados atuais antes de substituir.`
        }
        confirmLabel="Sim, substituir dados locais"
        loading={restoring}
        onCancel={() => setRestoreConfirmOpen(false)}
        onConfirm={handleConfirmRestore}
      />
    </>
  );
}
