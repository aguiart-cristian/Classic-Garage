/**
 * Phase 1 — Elétrica: Fusíveis, Relés e Esquemas Online/Offline.
 *
 * - Generates an equipment-filtered initial table in background or on demand via `/api/electrical-lookup`.
 * - Every AI item starts as `pendente_conferencia` until the owner confirms it on the real fuse box cover.
 * - Full manual CRUD, box cover photo upload (Canvas compressed), grounded references (no fake pinouts),
 *   and offline local PDF/image schematic vault with zoom viewer.
 */
import { Suspense, lazy } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from '../components/Icon';
const SchematicViewerModal = lazy(() =>
  import('../components/SchematicViewerModal').then((m) => ({ default: m.SchematicViewerModal })),
);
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
  SearchInput,
  Select,
  Tabs,
  TextArea,
  TextInput,
} from '../components/ui';
import {
  deleteElectricalFuse,
  deleteElectricalSchematic,
  newElectricalFuse,
  saveElectricalFuse,
  saveElectricalMeta,
  saveElectricalSchematic,
} from '../db/repo';
import { resolveVehicleEquipmentFlags } from '../lib/equipment';
import { useSearchHighlight } from '../lib/scroll-highlight';
import { formatBytes, formatDate, normalize } from '../lib/utils';
import { getAiAuthState } from '../services/auth';
import { runElectricalLookupForVehicle } from '../services/electricalLookup';
import { addMediaFiles } from '../services/media';
import { useApp, useCollection } from '../state/hooks';
import type {
  ElectricalBox,
  ElectricalFuseItem,
  ElectricalItemKind,
  ElectricalMetaRecord,
  ElectricalSchematicRecord,
  VehicleEquipmentRecord,
} from '../types';

export function ElectricalPage({ query }: { query?: URLSearchParams }) {
  const { vehicle, online } = useApp();
  const { showToast } = useToast();

  const fuses = useCollection<ElectricalFuseItem>('electricalFuses', vehicle.id);
  const metaList = useCollection<ElectricalMetaRecord>('electricalMeta', vehicle.id);
  const schematics = useCollection<ElectricalSchematicRecord>('electricalSchematics', vehicle.id);
  const equipRecords = useCollection<VehicleEquipmentRecord>('vehicleEquipment', vehicle.id);

  const meta = metaList[0] ?? null;
  const equipmentFlags = useMemo(
    () => resolveVehicleEquipmentFlags(vehicle, equipRecords[0] ?? null),
    [vehicle, equipRecords],
  );

  const [boxTab, setBoxTab] = useState<'todas' | ElectricalBox>('todas');
  const [searchText, setSearchText] = useState(() => query?.get('circuit') || '');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'pendente_conferencia' | 'confirmado'>('todos');
  const [runningLookup, setRunningLookup] = useState(false);

  // Sync circuit query parameter when arriving from Scanner Visual
  useEffect(() => {
    const qCircuit = query?.get('circuit');
    if (qCircuit) {
      setSearchText(qCircuit);
      setBoxTab('todas');
      setStatusFilter('todos');
    }
  }, [query]);

  useSearchHighlight(query);

  // Auto-run first lookup once if online & already authenticated & never queried before
  const autoTriedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!online) return;
    if (autoTriedRef.current === vehicle.id) return;
    if (meta && (meta.status === 'ready' || meta.status === 'loading')) return;
    if (fuses.length > 0) return;
    if (getAiAuthState().status !== 'authenticated') return;
    autoTriedRef.current = vehicle.id;
    void handleLookup(false);
  }, [vehicle.id, online, meta, fuses.length]);

  // Fuse CRUD modal
  const [fuseModalOpen, setFuseModalOpen] = useState(false);
  const [draftFuse, setDraftFuse] = useState<ElectricalFuseItem>(() => newElectricalFuse(vehicle.id));
  const [savingFuse, setSavingFuse] = useState(false);
  const [fuseError, setFuseError] = useState<string | null>(null);
  const [deleteFuseTarget, setDeleteFuseTarget] = useState<ElectricalFuseItem | null>(null);

  // Cover photo inputs
  const cofreCoverRef = useRef<HTMLInputElement>(null);
  const cabineCoverRef = useRef<HTMLInputElement>(null);
  const [uploadingCover, setUploadingCover] = useState<ElectricalBox | null>(null);

  // Schematic vault state
  const schematicFileRef = useRef<HTMLInputElement>(null);
  const [schematicFilter, setSchematicFilter] = useState('');
  const [schematicModalOpen, setSchematicModalOpen] = useState(false);
  const [pendingSchematicFile, setPendingSchematicFile] = useState<File | null>(null);
  const [schematicTitle, setSchematicTitle] = useState('');
  const [schematicCircuit, setSchematicCircuit] = useState('');
  const [schematicNotes, setSchematicNotes] = useState('');
  const [savingSchematic, setSavingSchematic] = useState(false);
  const [viewerSchematic, setViewerSchematic] = useState<ElectricalSchematicRecord | null>(null);
  const [deleteSchematicTarget, setDeleteSchematicTarget] = useState<ElectricalSchematicRecord | null>(null);

  const pendingCount = useMemo(
    () => fuses.filter((f) => f.status === 'pendente_conferencia').length,
    [fuses],
  );
  const cofreCount = useMemo(() => fuses.filter((f) => f.box === 'cofre').length, [fuses]);
  const cabineCount = useMemo(() => fuses.filter((f) => f.box === 'cabine').length, [fuses]);

  const filteredFuses = useMemo(() => {
    const q = normalize(searchText);
    return fuses
      .filter((f) => (boxTab === 'todas' ? true : f.box === boxTab))
      .filter((f) => (statusFilter === 'todos' ? true : f.status === statusFilter))
      .filter((f) => {
        if (!q) return true;
        return normalize(`${f.position} ${f.amperage} ${f.circuit} ${f.notes} ${f.box} ${f.kind}`).includes(q);
      })
      .sort((a, b) => {
        if (a.box !== b.box) return a.box === 'cofre' ? -1 : 1;
        return a.position.localeCompare(b.position, 'pt-BR', { numeric: true });
      });
  }, [fuses, boxTab, statusFilter, searchText]);

  const filteredSchematics = useMemo(() => {
    const q = normalize(schematicFilter);
    return schematics
      .filter((s) =>
        !q ? true : normalize(`${s.title} ${s.circuitTag} ${s.fileName} ${s.notes}`).includes(q),
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }, [schematics, schematicFilter]);

  async function handleLookup(force: boolean) {
    setRunningLookup(true);
    const res = await runElectricalLookupForVehicle(vehicle, equipmentFlags, { online, force });
    setRunningLookup(false);
    if (res.ok) {
      showToast(
        res.addedCount > 0
          ? `${res.addedCount} posição(ões) adicionada(s) para conferência na tampa real.`
          : 'Tabela elétrica atualizada (nenhuma nova posição pendente).',
        'success',
      );
    } else if (!res.authCanceled) {
      showToast(res.reason, 'error');
    }
  }

  function openNewFuse(defaultBox: ElectricalBox = 'cofre') {
    setDraftFuse(newElectricalFuse(vehicle.id, { box: defaultBox, source: 'manual', status: 'confirmado' }));
    setFuseError(null);
    setFuseModalOpen(true);
  }

  function openEditFuse(item: ElectricalFuseItem) {
    setDraftFuse({ ...item });
    setFuseError(null);
    setFuseModalOpen(true);
  }

  async function handleSaveFuse(e: Event) {
    e.preventDefault();
    if (!draftFuse.position.trim() || !draftFuse.circuit.trim()) {
      setFuseError('Preencha pelo menos a posição (ex.: F12) e o circuito/função.');
      return;
    }
    setSavingFuse(true);
    setFuseError(null);
    try {
      await saveElectricalFuse(draftFuse);
      setFuseModalOpen(false);
      showToast('Posição salva com sucesso.', 'success');
    } catch (err) {
      setFuseError((err as Error)?.message || 'Erro ao salvar posição.');
    } finally {
      setSavingFuse(false);
    }
  }

  async function handleToggleConfirm(item: ElectricalFuseItem) {
    const nextStatus = item.status === 'confirmado' ? 'pendente_conferencia' : 'confirmado';
    await saveElectricalFuse({ ...item, status: nextStatus });
    showToast(
      nextStatus === 'confirmado'
        ? `${item.position} confirmado na tampa real.`
        : `${item.position} marcado como pendente de conferência.`,
      'success',
    );
  }

  async function handleUploadCover(box: ElectricalBox, files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setUploadingCover(box);
    try {
      const res = await addMediaFiles([file], {
        vehicleId: vehicle.id,
        refs: [`vehicle:${vehicle.id}`],
        tags: ['motor'],
        description: `Tampa da caixa de fusíveis (${box === 'cofre' ? 'cofre do motor' : 'cabine'})`,
      });
      if (res.added[0]) {
        await saveElectricalMeta(
          vehicle.id,
          box === 'cofre'
            ? { coverPhotoCofreId: res.added[0].id }
            : { coverPhotoCabineId: res.added[0].id },
        );
        showToast('Foto da tampa salva localmente.', 'success');
      } else if (res.errors[0]) {
        showToast(res.errors[0], 'error');
      }
    } finally {
      setUploadingCover(null);
      if (cofreCoverRef.current) cofreCoverRef.current.value = '';
      if (cabineCoverRef.current) cabineCoverRef.current.value = '';
    }
  }

  function onSelectSchematicFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setPendingSchematicFile(file);
    setSchematicTitle(file.name.replace(/\.[^.]+$/, ''));
    setSchematicCircuit('');
    setSchematicNotes('');
    setSchematicModalOpen(true);
    if (schematicFileRef.current) schematicFileRef.current.value = '';
  }

  async function handleSaveSchematic(e: Event) {
    e.preventDefault();
    if (!pendingSchematicFile || !schematicTitle.trim()) return;
    setSavingSchematic(true);
    try {
      const res = await addMediaFiles([pendingSchematicFile], {
        vehicleId: vehicle.id,
        refs: [`vehicle:${vehicle.id}`],
        tags: [],
        description: `Esquema elétrico: ${schematicTitle.trim()}`,
        allowFiles: true,
      });
      const mediaRec = res.added[0];
      if (!mediaRec) {
        showToast(res.errors[0] || 'Não foi possível importar este arquivo.', 'error');
        return;
      }
      await saveElectricalSchematic({
        vehicleId: vehicle.id,
        title: schematicTitle.trim(),
        circuitTag: schematicCircuit.trim(),
        mediaId: mediaRec.id,
        mimeType: mediaRec.mime || pendingSchematicFile.type || 'application/octet-stream',
        fileName: pendingSchematicFile.name,
        size: mediaRec.size || pendingSchematicFile.size,
        notes: schematicNotes.trim(),
      });
      setSchematicModalOpen(false);
      setPendingSchematicFile(null);
      showToast('Esquema salvo no cofre offline.', 'success');
    } finally {
      setSavingSchematic(false);
    }
  }

  return (
    <div class="stack">
      <PageHeader
        title="Elétrica — Fusíveis, Relés e Esquemas"
        subtitle={`Mapeamento de caixas do cofre e da cabine para ${vehicle.make} ${vehicle.model}${vehicle.year ? ' ' + vehicle.year : ''}.`}
        icon="bolt"
        actions={
          <div class="row-wrap">
            <Button
              variant="secondary"
              size="sm"
              icon="refresh"
              loading={runningLookup || meta?.status === 'loading'}
              disabled={!online}
              onClick={() => void handleLookup(true)}
            >
              {fuses.length > 0 ? 'Reprocessar com IA' : 'Gerar tabela inicial com IA'}
            </Button>
            <Button variant="primary" size="sm" icon="plus" onClick={() => openNewFuse(boxTab === 'cabine' ? 'cabine' : 'cofre')}>
              Nova posição
            </Button>
          </div>
        }
      />

      {pendingCount > 0 && (
        <Alert tone="warning" title={`${pendingCount} posição(ões) pendente(s) de conferência`}>
          {meta?.safetyNote ||
            'Todo item gerado pela IA nasce como pendente até você confirmar na tampa real do veículo. Nunca substitua um fusível por outro de amperagem superior.'}
        </Alert>
      )}

      {!online && (
        <Alert tone="info" title="Modo offline ativo">
          A tabela salva, fotos das tampas e o cofre de esquemas elétricos funcionam normalmente sem internet.
        </Alert>
      )}

      {/* Tampas das caixas (cofre e cabine) */}
      <div class="grid-2">
        <Card
          title="Caixa do Cofre (Motor)"
          subtitle={`${cofreCount} posição(ões)`}
          icon="engine"
          actions={
            <>
              <input
                ref={cofreCoverRef}
                type="file"
                accept="image/*"
                class="sr-only"
                onChange={(e) => void handleUploadCover('cofre', (e.target as HTMLInputElement).files)}
              />
              <Button
                variant="secondary"
                size="sm"
                icon="camera"
                loading={uploadingCover === 'cofre'}
                onClick={() => cofreCoverRef.current?.click()}
              >
                {meta?.coverPhotoCofreId ? 'Trocar foto' : 'Foto da tampa'}
              </Button>
            </>
          }
        >
          <div class="electrical-cover-box">
            <VehiclePhoto
              mediaId={meta?.coverPhotoCofreId ?? null}
              alt="Foto da tampa da caixa de fusíveis do cofre"
              placeholderLabel="Sem foto da tampa do cofre"
            />
          </div>
        </Card>

        <Card
          title="Caixa da Cabine (Painel)"
          subtitle={`${cabineCount} posição(ões)`}
          icon="dashboard"
          actions={
            <>
              <input
                ref={cabineCoverRef}
                type="file"
                accept="image/*"
                class="sr-only"
                onChange={(e) => void handleUploadCover('cabine', (e.target as HTMLInputElement).files)}
              />
              <Button
                variant="secondary"
                size="sm"
                icon="camera"
                loading={uploadingCover === 'cabine'}
                onClick={() => cabineCoverRef.current?.click()}
              >
                {meta?.coverPhotoCabineId ? 'Trocar foto' : 'Foto da tampa'}
              </Button>
            </>
          }
        >
          <div class="electrical-cover-box">
            <VehiclePhoto
              mediaId={meta?.coverPhotoCabineId ?? null}
              alt="Foto da tampa da caixa de fusíveis da cabine"
              placeholderLabel="Sem foto da tampa da cabine"
            />
          </div>
        </Card>
      </div>

      {/* Tabela de fusíveis e relés */}
      <Card title="Fusíveis e Relés" icon="bolt">
        <div class="stack">
          <div class="row-wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <Tabs
              value={boxTab}
              onChange={setBoxTab}
              tabs={[
                { value: 'todas', label: 'Todas', count: fuses.length },
                { value: 'cofre', label: 'Cofre', count: cofreCount },
                { value: 'cabine', label: 'Cabine', count: cabineCount },
              ]}
            />
            <div class="row-wrap" style={{ flex: '1 1 280px', justifyContent: 'flex-end' }}>
              <SearchInput
                value={searchText}
                onInput={setSearchText}
                placeholder="Buscar posição, amperagem ou circuito…"
              />
              <Select<'todos' | 'pendente_conferencia' | 'confirmado'>
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { value: 'todos', label: 'Todos os status' },
                  { value: 'pendente_conferencia', label: 'Pendentes' },
                  { value: 'confirmado', label: 'Confirmados' },
                ]}
              />
            </div>
          </div>

          {filteredFuses.length === 0 ? (
            <EmptyState
              icon="bolt"
              title={fuses.length === 0 ? 'Nenhum fusível ou relé cadastrado' : 'Nenhuma posição encontrada'}
              text={
                fuses.length === 0
                  ? 'Gere uma tabela inicial filtrada pelos equipamentos do seu carro ou cadastre manualmente a partir da tampa real.'
                  : 'Ajuste o filtro ou termo de busca para ver outras posições.'
              }
              action={
                fuses.length === 0 ? (
                  <div class="row-wrap">
                    <Button variant="primary" size="sm" icon="sparkle" loading={runningLookup} disabled={!online} onClick={() => void handleLookup(true)}>
                      Gerar com IA
                    </Button>
                    <Button variant="secondary" size="sm" icon="plus" onClick={() => openNewFuse('cofre')}>
                      Cadastrar manualmente
                    </Button>
                  </div>
                ) : undefined
              }
            />
          ) : (
            <div class="electrical-list">
              {filteredFuses.map((item) => {
                const confirmed = item.status === 'confirmado';
                return (
                  <article
                    key={item.id}
                    data-search-id={item.id}
                    class={`electrical-row ${confirmed ? 'confirmed' : 'pending'}`}
                  >
                    <div class="electrical-row-pos">
                      <strong>{item.position}</strong>
                      <span class="badge tone-neutral">{item.amperage}</span>
                    </div>
                    <div class="electrical-row-main">
                      <div class="row-wrap">
                        <strong>{item.circuit}</strong>
                        <Badge tone={item.box === 'cofre' ? 'info' : 'accent'}>
                          {item.box === 'cofre' ? 'Cofre' : 'Cabine'}
                        </Badge>
                        <Badge tone="muted">{item.kind === 'rele' ? 'Relé' : 'Fusível'}</Badge>
                        <Badge tone={confirmed ? 'success' : 'warning'}>
                          {confirmed ? 'Confirmado' : 'Pendente de conferência'}
                        </Badge>
                      </div>
                      {item.notes && <small class="muted">{item.notes}</small>}
                    </div>
                    <div class="row-wrap">
                      <Button
                        size="sm"
                        variant={confirmed ? 'ghost' : 'primary'}
                        icon="check"
                        onClick={() => void handleToggleConfirm(item)}
                      >
                        {confirmed ? 'Marcar pendente' : 'Confirmar'}
                      </Button>
                      <Button size="sm" variant="secondary" icon="edit" onClick={() => openEditFuse(item)}>
                        Editar
                      </Button>
                      <Button size="sm" variant="ghost" icon="trash" onClick={() => setDeleteFuseTarget(item)}>
                        Excluir
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      {/* Referências reais encontradas na busca online */}
      <Card
        title="Referências de Manuais e Esquemas (Online)"
        subtitle="Apenas links reais retornados pela busca — sem cores de fios ou pinagens inventadas."
        icon="link"
      >
        {meta?.references && meta.references.length > 0 ? (
          <div class="stack-sm">
            {meta.references.map((ref, idx) => (
              <a
                key={`${ref.url}-${idx}`}
                href={ref.url}
                target="_blank"
                rel="noopener noreferrer"
                class="electrical-ref-link"
              >
                <div>
                  <strong>{ref.title}</strong>
                  <small class="muted" style={{ display: 'block' }}>
                    {ref.source} {ref.snippet ? `· ${ref.snippet}` : ''}
                  </small>
                </div>
                <Icon name="external" size={16} />
              </a>
            ))}
          </div>
        ) : (
          <p class="muted" style={{ fontSize: '13.5px' }}>
            Nenhum link verificado salvo ainda. Use “Reprocessar com IA” conectado à internet para pesquisar manuais reais do seu modelo.
          </p>
        )}
      </Card>

      {/* Cofre offline de esquemas elétricos */}
      <Card
        title="Cofre Offline de Esquemas Elétricos"
        subtitle="Importe PDFs ou imagens do manual elétrico para abrir sem internet com zoom e filtro por circuito."
        icon="archive"
        actions={
          <>
            <input
              ref={schematicFileRef}
              type="file"
              accept="application/pdf,image/*"
              class="sr-only"
              onChange={(e) => onSelectSchematicFile((e.target as HTMLInputElement).files)}
            />
            <Button variant="primary" size="sm" icon="upload" onClick={() => schematicFileRef.current?.click()}>
              Importar PDF ou imagem
            </Button>
          </>
        }
      >
        <div class="stack">
          {schematics.length > 0 && (
            <SearchInput
              value={schematicFilter}
              onInput={setSchematicFilter}
              placeholder="Filtrar esquemas por circuito ou título…"
            />
          )}
          {filteredSchematics.length === 0 ? (
            <EmptyState
              icon="doc"
              title="Nenhum esquema elétrico salvo offline"
              text="Importe o PDF ou foto do esquema do seu carro para consultá-lo mesmo sem sinal na garagem."
            />
          ) : (
            <div class="stack-sm">
              {filteredSchematics.map((s) => (
                <article key={s.id} data-search-id={s.id} class="electrical-row">
                  <div class="electrical-row-main">
                    <div class="row-wrap">
                      <strong>{s.title}</strong>
                      {s.circuitTag && <Badge tone="accent">{s.circuitTag}</Badge>}
                      <Badge tone="muted">{s.mimeType === 'application/pdf' ? 'PDF' : 'Imagem'}</Badge>
                    </div>
                    <small class="muted">
                      {s.fileName} · {formatBytes(s.size)} · {formatDate(s.createdAt)}
                    </small>
                  </div>
                  <div class="row-wrap">
                    <Button size="sm" variant="primary" icon="eye" onClick={() => setViewerSchematic(s)}>
                      Abrir offline
                    </Button>
                    <Button size="sm" variant="ghost" icon="trash" onClick={() => setDeleteSchematicTarget(s)}>
                      Excluir
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* Modal CRUD posição */}
      <Modal
        open={fuseModalOpen}
        size="md"
        title={fuses.some((f) => f.id === draftFuse.id) ? 'Editar posição' : 'Nova posição elétrica'}
        onClose={() => setFuseModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setFuseModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="electrical-fuse-form" variant="primary" loading={savingFuse}>
              Salvar posição
            </Button>
          </>
        }
      >
        <form id="electrical-fuse-form" class="form-grid" onSubmit={handleSaveFuse}>
          {fuseError && <Alert tone="danger" class="field-full">{fuseError}</Alert>}
          <Field label="Caixa">
            <Select<ElectricalBox>
              value={draftFuse.box}
              onChange={(box) => setDraftFuse((d) => ({ ...d, box }))}
              options={[
                { value: 'cofre', label: 'Cofre do motor' },
                { value: 'cabine', label: 'Cabine / painel' },
              ]}
            />
          </Field>
          <Field label="Tipo">
            <Select<ElectricalItemKind>
              value={draftFuse.kind}
              onChange={(kind) => setDraftFuse((d) => ({ ...d, kind }))}
              options={[
                { value: 'fusivel', label: 'Fusível' },
                { value: 'rele', label: 'Relé' },
              ]}
            />
          </Field>
          <Field label="Posição">
            <TextInput
              value={draftFuse.position}
              onInput={(position) => setDraftFuse((d) => ({ ...d, position }))}
              placeholder="Ex.: F12 ou R3"
            />
          </Field>
          <Field label="Amperagem / especificação">
            <TextInput
              value={draftFuse.amperage}
              onInput={(amperage) => setDraftFuse((d) => ({ ...d, amperage }))}
              placeholder="Ex.: 15A ou Relé 40A"
            />
          </Field>
          <Field label="Circuito / função" full>
            <TextInput
              value={draftFuse.circuit}
              onInput={(circuit) => setDraftFuse((d) => ({ ...d, circuit }))}
              placeholder="Ex.: Ventoinha do radiador, bomba de combustível…"
            />
          </Field>
          <Field label="Observações" full>
            <TextArea
              rows={2}
              value={draftFuse.notes}
              onInput={(notes) => setDraftFuse((d) => ({ ...d, notes }))}
              placeholder="Opcional: detalhes vistos na tampa real."
            />
          </Field>
        </form>
      </Modal>

      {/* Modal importar esquema */}
      <Modal
        open={schematicModalOpen}
        size="sm"
        title="Salvar esquema no cofre offline"
        onClose={() => {
          setSchematicModalOpen(false);
          setPendingSchematicFile(null);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setSchematicModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="schematic-import-form" variant="primary" loading={savingSchematic}>
              Salvar offline
            </Button>
          </>
        }
      >
        <form id="schematic-import-form" class="stack" onSubmit={handleSaveSchematic}>
          <Field label="Título do esquema">
            <TextInput value={schematicTitle} onInput={setSchematicTitle} placeholder="Ex.: Diagrama de partida e ignição" />
          </Field>
          <Field label="Circuito / tag (opcional)">
            <TextInput value={schematicCircuit} onInput={setSchematicCircuit} placeholder="Ex.: Iluminação, Injeção, Arrefecimento" />
          </Field>
          <Field label="Observações (opcional)">
            <TextArea rows={2} value={schematicNotes} onInput={setSchematicNotes} />
          </Field>
        </form>
      </Modal>

      {viewerSchematic && (
        <Suspense fallback={null}>
          <SchematicViewerModal schematic={viewerSchematic} onClose={() => setViewerSchematic(null)} />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(deleteFuseTarget)}
        title="Excluir posição"
        message={`Deseja remover "${deleteFuseTarget?.position} — ${deleteFuseTarget?.circuit}" da lista?`}
        confirmLabel="Excluir"
        onConfirm={async () => {
          if (deleteFuseTarget) await deleteElectricalFuse(deleteFuseTarget.id);
          setDeleteFuseTarget(null);
        }}
        onCancel={() => setDeleteFuseTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteSchematicTarget)}
        title="Excluir esquema offline"
        message={`Deseja remover "${deleteSchematicTarget?.title}" do cofre local?`}
        confirmLabel="Excluir"
        onConfirm={async () => {
          if (deleteSchematicTarget) await deleteElectricalSchematic(deleteSchematicTarget.id);
          setDeleteSchematicTarget(null);
        }}
        onCancel={() => setDeleteSchematicTarget(null)}
      />
    </div>
  );
}
