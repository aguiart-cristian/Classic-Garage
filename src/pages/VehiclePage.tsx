import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CONDITION, PROJECT_PHASE } from '../data/options';
import {
  deleteConfirmedPart,
  deleteVehicle,
  logActivity,
  newConfirmedPart,
  pinConfirmedPart,
  saveConfirmedPart,
  saveSettings,
  saveVehicle,
  saveVehicleEquipment,
} from '../db/repo';
import { WORKSHOP_SPEC_FIELDS, resolveWorkshopSpecs } from '../lib/vehicle-specs';
import { formatVehicleTitle } from '../lib/catalog-filter';
import { UNIFIED_EQUIPMENT_REGISTRY, resolveVehicleEquipmentFlags } from '../lib/equipment';
import { computeSimpleExpensesSummary } from '../lib/finance';
import { computeInspectionProgress, validateVehicle, type VehicleValidationErrors } from '../lib/inspection';
import { formatBRL, formatDate, formatKm, formatNumber } from '../lib/utils';
import {
  addMediaFiles,
  hasOtherMediaReferences,
  setVehicleMainPhoto,
} from '../services/media';
import { useApp, useCollection } from '../state/hooks';
import type {
  ConfirmedPart,
  Expense,
  InspectionCategory,
  InspectionItem,
  MediaRecord,
  ProjectItem,
  Vehicle,
  VehicleEquipmentFlags,
  VehicleEquipmentRecord,
  VehicleWorkshopSpecs,
} from '../types';
import { Icon } from '../components/Icon';
import { MediaAttachments } from '../components/MediaAttachments';
import { VehiclePhoto } from '../components/VehiclePhoto';
import { VehicleWizardModal, type VehicleWizardResult } from '../components/VehicleWizardModal';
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
  MoneyInput,
  NumberInput,
  OptionBadge,
  PageHeader,
  Select,
  TextArea,
  TextInput,
} from '../components/ui';

function describeWindowSetup(eq: VehicleEquipmentFlags): string {
  if (eq.hasFrontPowerWindows && eq.hasRearPowerWindows) {
    return 'Vidros elétricos nas 4 portas (oculta manivelas manuais na inspeção).';
  }
  if (eq.hasFrontPowerWindows && !eq.hasRearPowerWindows) {
    return 'Vidros elétricos na dianteira e manuais na traseira.';
  }
  if (!eq.hasFrontPowerWindows && eq.hasRearPowerWindows) {
    return 'Vidros elétricos na traseira e manuais na dianteira.';
  }
  return 'Vidros manuais nas 4 portas (oculta botões e motores elétricos na inspeção).';
}

export function VehiclePage({ emptyGarage = false }: { emptyGarage?: boolean }) {
  const { vehicle, vehicles } = useApp();
  const mainPhotoInputRef = useRef<HTMLInputElement>(null);

  const [draft, setDraft] = useState<Vehicle>(vehicle);
  const [errors, setErrors] = useState<VehicleValidationErrors>({});
  const [saving, setSaving] = useState(false);
  const [equipSaveState, setEquipSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const [removeMainOpen, setRemoveMainOpen] = useState(false);
  const [removeMainShared, setRemoveMainShared] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const categories = useCollection<InspectionCategory>('inspectionCategories', emptyGarage ? null : vehicle.id);
  const items = useCollection<InspectionItem>('inspectionItems', emptyGarage ? null : vehicle.id);
  const projects = useCollection<ProjectItem>('projectItems', emptyGarage ? null : vehicle.id);
  const expenses = useCollection<Expense>('expenses', emptyGarage ? null : vehicle.id);
  const media = useCollection<MediaRecord>('media', emptyGarage ? null : vehicle.id);
  const equipmentRecords = useCollection<VehicleEquipmentRecord>('vehicleEquipment', emptyGarage ? null : vehicle.id);
  const confirmedParts = useCollection<ConfirmedPart>('confirmedParts', emptyGarage ? null : vehicle.id);

  // Ficha rápida de oficina (especificações de consulta rápida)
  const [specsDraft, setSpecsDraft] = useState<VehicleWorkshopSpecs>(() => resolveWorkshopSpecs(vehicle));
  const [savingSpecs, setSavingSpecs] = useState(false);
  const [specsSaved, setSpecsSaved] = useState(false);

  // Peças confirmadas na prática
  const [partModalOpen, setPartModalOpen] = useState(false);
  const [editingPart, setEditingPart] = useState<ConfirmedPart | null>(null);
  const [partDraft, setPartDraft] = useState<ConfirmedPart>(() => newConfirmedPart(vehicle.id));
  const [partError, setPartError] = useState<string | null>(null);
  const [savingPart, setSavingPart] = useState(false);
  const [deletePartTarget, setDeletePartTarget] = useState<ConfirmedPart | null>(null);

  useEffect(() => {
    setSpecsDraft(resolveWorkshopSpecs(vehicle));
    setSpecsSaved(false);
  }, [vehicle.id, vehicle.workshopSpecs]);

  async function handleSaveWorkshopSpecs() {
    setSavingSpecs(true);
    setSpecsSaved(false);
    try {
      const cleaned: VehicleWorkshopSpecs = {
        oilViscosity: specsDraft.oilViscosity.trim(),
        oilCapacity: specsDraft.oilCapacity.trim(),
        frontTirePsi: specsDraft.frontTirePsi.trim(),
        rearTirePsi: specsDraft.rearTirePsi.trim(),
        frontWiperSize: specsDraft.frontWiperSize.trim(),
        rearWiperSize: specsDraft.rearWiperSize.trim(),
        headlightBulb: specsDraft.headlightBulb.trim(),
        tailBulb: specsDraft.tailBulb.trim(),
        coolantSpec: specsDraft.coolantSpec.trim(),
        sparkPlugSpec: specsDraft.sparkPlugSpec.trim(),
      };
      await saveVehicle({ ...vehicle, workshopSpecs: cleaned });
      setSpecsSaved(true);
    } finally {
      setSavingSpecs(false);
    }
  }

  function openNewPart() {
    setEditingPart(null);
    setPartDraft(newConfirmedPart(vehicle.id));
    setPartError(null);
    setPartModalOpen(true);
  }

  function openEditPart(part: ConfirmedPart) {
    setEditingPart(part);
    setPartDraft({ ...part });
    setPartError(null);
    setPartModalOpen(true);
  }

  async function handleSavePart(e: Event) {
    e.preventDefault();
    if (!partDraft.partName.trim()) {
      setPartError('Informe o nome da peça.');
      return;
    }
    setSavingPart(true);
    setPartError(null);
    try {
      if (editingPart) {
        await saveConfirmedPart(partDraft);
      } else {
        const res = await pinConfirmedPart(vehicle.id, {
          system: partDraft.system,
          partName: partDraft.partName,
          oemCode: partDraft.oemCode,
          aftermarketCode: partDraft.aftermarketCode,
          brand: partDraft.brand,
          notes: partDraft.notes,
        });
        if (res.alreadyExisted) {
          setPartError('Essa peça e código já estão cadastrados na ficha do veículo.');
          setSavingPart(false);
          return;
        }
      }
      setPartModalOpen(false);
    } catch (err) {
      setPartError((err as Error).message || 'Não foi possível salvar a peça.');
    } finally {
      setSavingPart(false);
    }
  }

  const equipmentFlags = useMemo(
    () => resolveVehicleEquipmentFlags(vehicle, equipmentRecords[0]),
    [vehicle, equipmentRecords],
  );
  const inspectionProgress = useMemo(
    () => computeInspectionProgress(items, categories),
    [items, categories],
  );
  const activeEquipmentCount = useMemo(
    () => UNIFIED_EQUIPMENT_REGISTRY.filter((entry) => equipmentFlags[entry.flagKey]).length,
    [equipmentFlags],
  );

  // Sincroniza rascunho quando o veículo ativo muda
  useEffect(() => {
    setDraft(vehicle);
    setErrors({});
  }, [vehicle.id, vehicle.updatedAt]);

  function handleWizardCreated(result: VehicleWizardResult) {
    setFeedback({
      tone: 'success',
      text: `Veículo ${formatVehicleTitle(result.vehicle)} cadastrado com ${result.itemCount} itens de inspeção adaptados.`,
    });
  }

  if (emptyGarage) {
    return (
      <>
        <PageHeader
          icon="car"
          title="Meu veículo"
          subtitle="Cadastre o veículo que deseja gerenciar no Classic Garage."
        />
        <Card>
          <EmptyState
            icon="car"
            title="Nenhum veículo cadastrado"
            text="Cadastre seu carro para começar a registrar inspeções, fotos, manutenções, melhorias e despesas localmente."
            action={
              <Button variant="primary" icon="plus" onClick={() => setCreateOpen(true)}>
                Cadastrar veículo
              </Button>
            }
          />
        </Card>
        <VehicleWizardModal
          open={createOpen}
          mode="create"
          navigateOnCreate={false}
          onClose={() => setCreateOpen(false)}
          onSaved={handleWizardCreated}
        />
      </>
    );
  }

  const paidTotalCents = computeSimpleExpensesSummary(expenses).paidCents;
  const completedTasks = projects.filter((p) => p.status === 'concluido').length;
  const pendingTasks = projects.filter((p) => p.status !== 'concluido' && p.status !== 'desisti').length;

  function patch<K extends keyof Vehicle>(key: K, value: Vehicle[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    setFeedback(null);
  }

  async function setEquipmentFlag(flagKey: keyof VehicleEquipmentFlags, present: boolean) {
    if (equipmentFlags[flagKey] === present) return;
    const nextFlags: VehicleEquipmentFlags = { ...equipmentFlags, [flagKey]: present };
    setEquipSaveState('saving');
    try {
      const res = await saveVehicleEquipment(vehicle.id, nextFlags, { syncChecklist: true });
      setDraft((d) => ({
        ...d,
        equipmentProfile: res.record.flags,
        equipment: res.vehicle.equipment,
        missingEquipment: res.vehicle.missingEquipment,
      }));
      setEquipSaveState('saved');
    } catch {
      setEquipSaveState('idle');
    }
  }

  async function handleSave(e: Event) {
    e.preventDefault();
    const errs = validateVehicle(draft);
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      setFeedback({ tone: 'danger', text: 'Revise os campos destacados antes de salvar.' });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const confirmed = {
        ...draft.confirmed,
        version: !!draft.version.trim(),
        engine: !!draft.engine.trim(),
        fuel: !!draft.fuel.trim(),
        transmission: !!draft.transmission.trim(),
      };
      const saved = await saveVehicle({
        ...vehicle,
        ...draft,
        equipment: vehicle.equipment,
        missingEquipment: vehicle.missingEquipment,
        equipmentProfile: vehicle.equipmentProfile,
        make: draft.make.trim(),
        model: draft.model.trim(),
        version: draft.version.trim(),
        engine: draft.engine.trim(),
        fuel: draft.fuel.trim(),
        transmission: draft.transmission.trim(),
        color: draft.color.trim(),
        plate: draft.plate.trim().toUpperCase(),
        vin: draft.vin.trim().toUpperCase(),
        renavam: draft.renavam.trim(),
        notes: draft.notes.trim(),
        confirmed,
      });
      await logActivity(saved.id, `Dados do veículo ${saved.make} ${saved.model} atualizados`, 'car', '#/veiculo');
      setDraft(saved);
      setFeedback({ tone: 'success', text: 'Dados do veículo salvos com sucesso.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Não foi possível salvar os dados do veículo.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleMainPhotoUpload(files: FileList | null) {
    if (!files || !files[0]) return;
    setPhotoBusy(true);
    setFeedback(null);
    try {
      const res = await addMediaFiles([files[0]], {
        vehicleId: vehicle.id,
        refs: [`vehicle:${vehicle.id}`],
        phase: 'original',
        description: 'Foto principal do veículo',
      });
      if (res.errors.length) {
        setFeedback({ tone: 'danger', text: res.errors.join(' ') });
        return;
      }
      if (res.added[0]) {
        await setVehicleMainPhoto(vehicle.id, res.added[0].id, { removeOldIfUnreferenced: true });
        await logActivity(vehicle.id, 'Foto principal do veículo atualizada', 'camera', '#/veiculo');
        setFeedback({ tone: 'success', text: 'Foto principal atualizada.' });
      }
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao atualizar foto principal.' });
    } finally {
      setPhotoBusy(false);
      if (mainPhotoInputRef.current) mainPhotoInputRef.current.value = '';
    }
  }

  async function askRemoveMainPhoto() {
    if (!vehicle.mainPhotoId) return;
    const shared = await hasOtherMediaReferences(vehicle.mainPhotoId, `vehicle:${vehicle.id}`);
    setRemoveMainShared(shared);
    setRemoveMainOpen(true);
  }

  async function confirmRemoveMainPhoto() {
    if (!vehicle.mainPhotoId) return;
    setPhotoBusy(true);
    try {
      const res = await setVehicleMainPhoto(vehicle.id, null, { removeOldIfUnreferenced: true });
      setRemoveMainOpen(false);
      await logActivity(vehicle.id, 'Foto principal do veículo removida', 'camera', '#/veiculo');
      setFeedback({
        tone: 'info',
        text: res.removedOldBlob
          ? 'Foto principal removida e arquivo excluído do armazenamento local.'
          : 'Foto principal removida do perfil. O arquivo foi preservado porque ainda está vinculado a outro registro.',
      });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Erro ao remover foto principal.' });
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handlePromoteAdditionalPhoto(mediaId: string) {
    try {
      await setVehicleMainPhoto(vehicle.id, mediaId, { removeOldIfUnreferenced: false });
      await logActivity(vehicle.id, 'Foto principal do veículo alterada', 'camera', '#/veiculo');
      setFeedback({ tone: 'success', text: 'Foto definida como principal.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Erro ao definir foto principal.' });
    }
  }

  async function handleDeleteVehicle() {
    setDeleting(true);
    try {
      await deleteVehicle(vehicle.id);
      setDeleteOpen(false);
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao excluir veículo.' });
    } finally {
      setDeleting(false);
    }
  }

  const dirty = JSON.stringify({
    make: draft.make,
    model: draft.model,
    year: draft.year,
    modelYear: draft.modelYear,
    version: draft.version,
    engine: draft.engine,
    fuel: draft.fuel,
    transmission: draft.transmission,
    color: draft.color,
    plate: draft.plate,
    vin: draft.vin,
    renavam: draft.renavam,
    mileage: draft.mileage,
    purchaseDate: draft.purchaseDate,
    purchaseValue: draft.purchaseValue,
    condition: draft.condition,
    projectPhase: draft.projectPhase,
    notes: draft.notes,
  }) !== JSON.stringify({
    make: vehicle.make,
    model: vehicle.model,
    year: vehicle.year,
    modelYear: vehicle.modelYear,
    version: vehicle.version,
    engine: vehicle.engine,
    fuel: vehicle.fuel,
    transmission: vehicle.transmission,
    color: vehicle.color,
    plate: vehicle.plate,
    vin: vehicle.vin,
    renavam: vehicle.renavam,
    mileage: vehicle.mileage,
    purchaseDate: vehicle.purchaseDate,
    purchaseValue: vehicle.purchaseValue,
    condition: vehicle.condition,
    projectPhase: vehicle.projectPhase,
    notes: vehicle.notes,
  });

  return (
    <>
      <PageHeader
        icon="car"
        title="Meu veículo"
        subtitle="Perfil técnico, equipamentos confirmados e fotos do seu carro."
        actions={
          <div class="row-wrap">
            {vehicles.length > 1 && (
              <Select
                value={vehicle.id}
                onChange={(id) => saveSettings({ activeVehicleId: id })}
                options={vehicles.map((v) => ({
                  value: v.id,
                  label: `${v.make} ${v.model}${v.year ? ' ' + v.year : ''}`,
                }))}
                aria-label="Selecionar veículo ativo"
              />
            )}
            <Button variant="secondary" size="sm" icon="plus" onClick={() => setCreateOpen(true)}>
              Novo veículo
            </Button>
          </div>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      {/* Cabeçalho com foto principal e resumo rápido */}
      <Card class="mb">
        <div class="vehicle-profile-top">
          <div class="vehicle-main-photo-box">
            <div class="hero-photo vehicle-main-photo">
              <VehiclePhoto
                mediaId={vehicle.mainPhotoId}
                alt={`${vehicle.make} ${vehicle.model}`}
                variant="full"
                placeholderLabel="Sem foto principal"
              />
            </div>
            <input
              ref={mainPhotoInputRef}
              type="file"
              accept="image/*"
              class="sr-only"
              aria-label="Selecionar foto principal"
              onChange={(e) => handleMainPhotoUpload((e.target as HTMLInputElement).files)}
            />
            <div class="row-wrap mt-sm">
              <Button
                variant="secondary"
                size="sm"
                icon="camera"
                loading={photoBusy}
                onClick={() => mainPhotoInputRef.current?.click()}
              >
                {vehicle.mainPhotoId ? 'Trocar foto' : 'Enviar foto principal'}
              </Button>
              {vehicle.mainPhotoId && (
                <Button variant="ghost" size="sm" icon="trash" disabled={photoBusy} onClick={askRemoveMainPhoto}>
                  Remover
                </Button>
              )}
            </div>
          </div>

          <div class="vehicle-summary-col">
            <div class="row-wrap">
              <h2>
                {vehicle.make} {vehicle.model}
                {vehicle.year ? ` · ${vehicle.year}${vehicle.modelYear && vehicle.modelYear !== vehicle.year ? `/${vehicle.modelYear}` : ''}` : ''}
              </h2>
              <OptionBadge options={PROJECT_PHASE} value={vehicle.projectPhase} icon="flag" />
              <OptionBadge options={CONDITION} value={vehicle.condition} />
            </div>

            <p class="muted mt-sm">
              As especificações exatas (versão, motor, câmbio e equipamentos) não são presumidas automaticamente.
              Preencha apenas o que você confirmar no carro ou no documento.
            </p>

            <div class="vehicle-mini-stats mt">
              <div class="finance-box">
                <span class="finance-box-label">Quilometragem</span>
                <span class="finance-box-val">{vehicle.mileage !== null ? formatKm(vehicle.mileage) : '—'}</span>
              </div>
              <div class="finance-box">
                <span class="finance-box-label">Valor pago registrado</span>
                <span class="finance-box-val">{formatBRL(paidTotalCents)}</span>
              </div>
              <div class="finance-box">
                <span class="finance-box-label">Tarefas concluídas / pendentes</span>
                <span class="finance-box-val">
                  {completedTasks} / {pendingTasks}
                </span>
              </div>
              <div class="finance-box">
                <span class="finance-box-label">Progresso da inspeção</span>
                <span class="finance-box-val tabular">
                  {inspectionProgress.evaluated} / {inspectionProgress.applicable}
                  <span class="muted"> · {inspectionProgress.completionPct}%</span>
                </span>
              </div>
            </div>
            <p class="field-hint mt-sm">
              Total de mídias do veículo: {formatNumber(media.length)} · Atualizado em {formatDate(vehicle.updatedAt)}.
            </p>
          </div>
        </div>
      </Card>

      {/* Formulário editável */}
      <form onSubmit={handleSave} class="stack">
        <Card
          title="Identificação e dados técnicos"
          subtitle="Campos opcionais podem ficar em branco sem impedir o uso do aplicativo."
          icon="doc"
          actions={dirty ? <Badge tone="warning">Alterações não salvas</Badge> : <Badge tone="success">Salvo</Badge>}
        >
          <div class="form-grid">
            <Field label="Marca" error={errors.make}>
              <TextInput value={draft.make} onInput={(v) => patch('make', v)} placeholder="Ex.: Chevrolet" />
            </Field>
            <Field label="Modelo" error={errors.model}>
              <TextInput value={draft.model} onInput={(v) => patch('model', v)} placeholder="Ex.: Classic" />
            </Field>
            <Field label="Ano de fabricação" error={errors.year}>
              <NumberInput value={draft.year} onChange={(v) => patch('year', v)} min={1900} max={new Date().getFullYear() + 2} placeholder="Ex.: 2013" />
            </Field>
            <Field label="Ano-modelo (opcional)" error={errors.modelYear}>
              <NumberInput value={draft.modelYear} onChange={(v) => patch('modelYear', v)} min={1900} max={new Date().getFullYear() + 2} placeholder="Ex.: 2013" />
            </Field>
            <Field label="Versão (manual)" hint="Ex.: LS, Spirit, Life — só preencha quando confirmar.">
              <TextInput value={draft.version} onInput={(v) => patch('version', v)} placeholder="Não confirmada" />
            </Field>
            <Field label="Motor e cilindrada (manual)" hint="Ex.: 1.0 VHCE — não é preenchido por suposição.">
              <TextInput value={draft.engine} onInput={(v) => patch('engine', v)} placeholder="Não informado" />
            </Field>
            <Field label="Combustível">
              <TextInput value={draft.fuel} onInput={(v) => patch('fuel', v)} placeholder="Ex.: Flex (gasolina/etanol)" />
            </Field>
            <Field label="Câmbio">
              <TextInput value={draft.transmission} onInput={(v) => patch('transmission', v)} placeholder="Ex.: Manual de 5 marchas" />
            </Field>
            <Field label="Cor da carroceria">
              <TextInput value={draft.color} onInput={(v) => patch('color', v)} placeholder="Ex.: Prata, Preto, Branco…" />
            </Field>
            <Field label="Quilometragem atual" error={errors.mileage}>
              <NumberInput value={draft.mileage} onChange={(v) => patch('mileage', v)} min={0} step={1} suffix="km" placeholder="Ex.: 125000" />
            </Field>
            <Field label="Placa (opcional)">
              <TextInput value={draft.plate} onInput={(v) => patch('plate', v)} placeholder="Opcional" maxLength={10} />
            </Field>
            <Field label="Chassi / VIN (opcional)">
              <TextInput value={draft.vin} onInput={(v) => patch('vin', v)} placeholder="Opcional" maxLength={24} />
            </Field>
            <Field label="RENAVAM (opcional)">
              <TextInput value={draft.renavam} onInput={(v) => patch('renavam', v)} placeholder="Opcional" maxLength={20} />
            </Field>
            <Field label="Data da compra (opcional)">
              <DateInput value={draft.purchaseDate} onChange={(v) => patch('purchaseDate', v)} />
            </Field>
            <Field label="Valor de aquisição (opcional)" error={errors.purchaseValue}>
              <MoneyInput value={draft.purchaseValue} onChange={(v) => patch('purchaseValue', v)} />
            </Field>
            <Field label="Condição geral percebida">
              <Select
                value={draft.condition}
                onChange={(v) => patch('condition', v)}
                options={CONDITION.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>
            <Field label="Fase atual do projeto">
              <Select
                value={draft.projectPhase}
                onChange={(v) => patch('projectPhase', v)}
                options={PROJECT_PHASE.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>
            <Field label="Observações gerais" full>
              <TextArea
                value={draft.notes}
                onInput={(v) => patch('notes', v)}
                rows={4}
                placeholder="Histórico conhecido, detalhes do dia a dia, objetivos com o carro…"
              />
            </Field>
          </div>
          <div class="form-actions mt">
            <Button
              variant="ghost"
              disabled={!dirty || saving}
              onClick={() => {
                setDraft(vehicle);
                setErrors({});
                setFeedback(null);
              }}
            >
              Descartar alterações
            </Button>
            <Button type="submit" variant="primary" icon="save" loading={saving}>
              Salvar dados do veículo
            </Button>
          </div>
        </Card>

        <Card
          title="Equipamentos do veículo"
          subtitle={`Registro único sincronizado automaticamente com o checklist de inspeção. ${describeWindowSetup(equipmentFlags)}`}
          icon="layers"
          actions={
            <div class="row-wrap">
              <Badge tone="accent">
                {activeEquipmentCount} de {UNIFIED_EQUIPMENT_REGISTRY.length} ativos
              </Badge>
              {equipSaveState === 'saving' ? (
                <Badge tone="info">Salvando…</Badge>
              ) : equipSaveState === 'saved' ? (
                <Badge tone="success">Sincronizado</Badge>
              ) : undefined}
            </div>
          }
        >
          <div class="equipment-grid" role="group" aria-label="Equipamentos unificados do veículo">
            {UNIFIED_EQUIPMENT_REGISTRY.map((eq) => {
              const present = equipmentFlags[eq.flagKey];
              return (
                <div class="equipment-row" key={eq.id}>
                  <div class="equipment-name">
                    <span>{eq.label}</span>
                    {eq.hint && <small class="muted">{eq.hint}</small>}
                  </div>
                  <div class="segmented" role="group" aria-label={eq.label}>
                    <button
                      type="button"
                      class={present ? 'active-yes' : ''}
                      aria-pressed={present}
                      onClick={() => void setEquipmentFlag(eq.flagKey, true)}
                    >
                      Tem
                    </button>
                    <button
                      type="button"
                      class={!present ? 'active-no' : ''}
                      aria-pressed={!present}
                      onClick={() => void setEquipmentFlag(eq.flagKey, false)}
                    >
                      Não tem
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </form>

      {/* Ficha rápida de oficina */}
      <Card
        title="Ficha rápida de oficina"
        subtitle="Consulte rapidamente óleo, pneus, palhetas, lâmpadas e velas confirmados para este veículo."
        icon="wrench"
        class="mt"
        actions={
          <div class="row-wrap">
            {specsSaved && <Badge tone="success">Salvo</Badge>}
            <Button
              variant="primary"
              size="sm"
              icon="save"
              loading={savingSpecs}
              onClick={() => void handleSaveWorkshopSpecs()}
            >
              Salvar ficha rápida
            </Button>
          </div>
        }
      >
        <div class="workshop-specs-grid">
          {WORKSHOP_SPEC_FIELDS.map((field) => (
            <Field key={field.key} label={field.label}>
              <TextInput
                value={specsDraft[field.key]}
                onInput={(val) => {
                  setSpecsSaved(false);
                  setSpecsDraft((prev) => ({ ...prev, [field.key]: val }));
                }}
                placeholder={field.placeholder}
              />
            </Field>
          ))}
        </div>
      </Card>

      {/* Peças confirmadas na prática */}
      <Card
        title="Peças confirmadas na prática"
        subtitle="Códigos originais e paralelos que serviram perfeitamente neste veículo."
        icon="gear"
        class="mt"
        actions={
          <Button variant="secondary" size="sm" icon="plus" onClick={openNewPart}>
            Adicionar peça
          </Button>
        }
      >
        {confirmedParts.length === 0 ? (
          <EmptyState
            icon="gear"
            title="Nenhuma peça confirmada ainda"
            text="Adicione códigos que funcionaram na prática ou fixe automaticamente ao concluir uma tarefa no Plano de Ação."
            action={
              <Button variant="secondary" size="sm" icon="plus" onClick={openNewPart}>
                Registrar primeira peça
              </Button>
            }
          />
        ) : (
          <div class="item-list">
            {confirmedParts.map((part) => (
              <div class="item-row" key={part.id}>
                <div class="item-row-main">
                  <div class="item-row-title">
                    {part.partName}
                    {part.system && <Badge tone="neutral">{part.system}</Badge>}
                    {part.brand && <Badge tone="info">{part.brand}</Badge>}
                  </div>
                  <div class="item-row-sub">
                    {part.oemCode ? `Original: ${part.oemCode}` : ''}
                    {part.oemCode && part.aftermarketCode ? ' · ' : ''}
                    {part.aftermarketCode ? `Paralelo: ${part.aftermarketCode}` : ''}
                    {part.notes ? ` — ${part.notes}` : ''}
                  </div>
                </div>
                <div class="row-wrap">
                  <Button variant="ghost" size="sm" icon="edit" onClick={() => openEditPart(part)}>
                    Editar
                  </Button>
                  <Button variant="ghost" size="sm" icon="trash" onClick={() => setDeletePartTarget(part)}>
                    Excluir
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Fotos adicionais */}
      <Card
        title="Fotos adicionais do veículo"
        subtitle="Armazenadas localmente no dispositivo para consulta offline."
        icon="image"
        class="mt"
      >
        <MediaAttachments
          vehicleId={vehicle.id}
          refKey={`vehicle:${vehicle.id}`}
          allowVideo={false}
          excludeIds={vehicle.mainPhotoId ? [vehicle.mainPhotoId] : []}
          mainPhotoId={vehicle.mainPhotoId}
          onSetMainPhoto={handlePromoteAdditionalPhoto}
          uploadButtonLabel="Adicionar fotos do veículo"
          emptyTitle="Nenhuma foto adicional"
          emptyText="Adicione fotos da frente, traseira, laterais, interior e cofre do motor para documentar o carro."
        />
      </Card>

      {/* Zona de perigo (único local permitido para exclusão do veículo) */}
      <Card
        title="Zona de perigo · Excluir veículo"
        subtitle="Excluir um veículo remove permanentemente todos os registros e mídias vinculados a ele."
        icon="alert"
        class="mt danger-zone-card"
      >
        <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteOpen(true)}>
          Excluir este veículo
        </Button>
      </Card>

      {/* Modais */}
      <VehicleWizardModal
        open={createOpen}
        mode="create"
        navigateOnCreate={false}
        onClose={() => setCreateOpen(false)}
        onSaved={handleWizardCreated}
      />

      <ConfirmDialog
        open={removeMainOpen}
        title="Remover foto principal?"
        message={
          removeMainShared
            ? 'A foto principal será removida do perfil, mas o arquivo será preservado porque ainda é usado em outro registro.'
            : 'A foto principal será removida do perfil e excluída do armazenamento local para não deixar arquivos órfãos.'
        }
        confirmLabel="Remover foto"
        loading={photoBusy}
        onCancel={() => setRemoveMainOpen(false)}
        onConfirm={confirmRemoveMainPhoto}
      />

      <Modal
        open={partModalOpen}
        size="md"
        title={editingPart ? 'Editar peça confirmada' : 'Nova peça confirmada'}
        subtitle="Salve códigos testados e aprovados neste veículo."
        onClose={() => !savingPart && setPartModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPartModalOpen(false)} disabled={savingPart}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" form="confirmed-part-form" icon="save" loading={savingPart}>
              Salvar peça
            </Button>
          </>
        }
      >
        <form id="confirmed-part-form" class="stack" onSubmit={handleSavePart}>
          {partError && <Alert tone="danger">{partError}</Alert>}
          <div class="form-grid">
            <Field label="Peça / componente *" full>
              <TextInput
                value={partDraft.partName}
                onInput={(v) => setPartDraft((p) => ({ ...p, partName: v }))}
                placeholder="Ex.: Filtro de óleo do motor"
                required
              />
            </Field>
            <Field label="Sistema">
              <TextInput
                value={partDraft.system}
                onInput={(v) => setPartDraft((p) => ({ ...p, system: v }))}
                placeholder="Ex.: Motor, Freios, Suspensão"
              />
            </Field>
            <Field label="Marca">
              <TextInput
                value={partDraft.brand}
                onInput={(v) => setPartDraft((p) => ({ ...p, brand: v }))}
                placeholder="Ex.: Bosch, Cobreq, Cofap"
              />
            </Field>
            <Field label="Código original">
              <TextInput
                value={partDraft.oemCode}
                onInput={(v) => setPartDraft((p) => ({ ...p, oemCode: v }))}
                placeholder="Ex.: 93380421"
              />
            </Field>
            <Field label="Código paralelo / fabricante">
              <TextInput
                value={partDraft.aftermarketCode}
                onInput={(v) => setPartDraft((p) => ({ ...p, aftermarketCode: v }))}
                placeholder="Ex.: Wega WO-130"
              />
            </Field>
            <Field label="Notas de encaixe (opcional)" full>
              <TextArea
                rows={2}
                value={partDraft.notes}
                onInput={(v) => setPartDraft((p) => ({ ...p, notes: v }))}
                placeholder="Observações práticas sobre encaixe, medidas ou adaptação."
              />
            </Field>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!deletePartTarget}
        title={`Remover "${deletePartTarget?.partName || ''}"?`}
        message="O registro será removido da lista de peças confirmadas deste veículo."
        confirmLabel="Remover"
        onCancel={() => setDeletePartTarget(null)}
        onConfirm={async () => {
          if (!deletePartTarget) return;
          await deleteConfirmedPart(deletePartTarget.id);
          setDeletePartTarget(null);
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={`Excluir ${vehicle.make} ${vehicle.model}?`}
        message="Esta ação é irreversível e apaga inspeções, projetos, manutenções, despesas, mídias e demais dados vinculados apenas a este veículo."
        confirmLabel="Excluir definitivamente"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDeleteVehicle}
      />
    </>
  );
}
