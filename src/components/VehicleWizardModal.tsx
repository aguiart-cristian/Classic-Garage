import { useEffect, useMemo, useState } from 'preact/hooks';
import { INSPECTION_CATALOG, TOTAL_CATALOG_ITEMS } from '../data/inspectionCatalog';
import { createVehicleFromProfile, deleteVehicle, updateVehicleProfile } from '../db/repo';
import {
  DEFAULT_MANUAL_EQUIPMENT,
  VEHICLE_EQUIPMENT_OPTIONS,
  countCatalogItems,
  filterCatalogForVehicle,
  formatVehicleTitle,
  vehicleToProfile,
} from '../lib/catalog-filter';
import { lookupCarSpec } from '../services/carLookup';
import { navigate, useCollection } from '../state/hooks';
import type {
  TimingSystemType,
  Vehicle,
  VehicleEquipmentFlags,
  VehicleEquipmentRecord,
  VehicleProfile,
  VehicleTransmissionType,
} from '../types';
import { Icon } from './Icon';
import { Alert, Badge, Button, Card, ConfirmDialog, Field, Modal, Select, TextInput } from './ui';

export interface VehicleWizardResult {
  vehicle: Vehicle;
  mode: 'create' | 'edit';
  itemCount: number;
  added?: number;
  removed?: number;
}

export interface VehicleWizardModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  initialVehicle?: Vehicle;
  onClose: () => void;
  onSaved?: (result: VehicleWizardResult) => void;
  onDeleted?: (info: { deletedTitle: string; remainingCount: number }) => void;
}

interface DraftProfileState {
  nickname: string;
  brand: string;
  model: string;
  version: string;
  year: string;
  engine: string;
  fuel: string;
  transmission: VehicleTransmissionType;
  timingSystem: TimingSystemType;
  equipment: VehicleEquipmentFlags;
  summary: string;
}

const EXAMPLE_QUERIES = [
  'Classic LS 2013',
  'Gol G5 1.6 Power 2011',
  'Corolla XEi 2015 Automático',
  'Uno Mille Economy 2010',
];

const KNOWN_BRANDS: { pattern: RegExp; name: string }[] = [
  { pattern: /\b(chevrolet|gm)\b/i, name: 'Chevrolet' },
  { pattern: /\b(volkswagen|vw)\b/i, name: 'Volkswagen' },
  { pattern: /\bfiat\b/i, name: 'Fiat' },
  { pattern: /\bford\b/i, name: 'Ford' },
  { pattern: /\btoyota\b/i, name: 'Toyota' },
  { pattern: /\bhonda\b/i, name: 'Honda' },
  { pattern: /\bhyundai\b/i, name: 'Hyundai' },
  { pattern: /\brenault\b/i, name: 'Renault' },
  { pattern: /\bnissan\b/i, name: 'Nissan' },
  { pattern: /\bpeugeot\b/i, name: 'Peugeot' },
  { pattern: /\bcitro[eë]n\b/i, name: 'Citroën' },
  { pattern: /\bjeep\b/i, name: 'Jeep' },
  { pattern: /\bmitsubishi\b/i, name: 'Mitsubishi' },
  { pattern: /\bkia\b/i, name: 'Kia' },
  { pattern: /\bsuzuki\b/i, name: 'Suzuki' },
  { pattern: /\bchery\b/i, name: 'CAOA Chery' },
  { pattern: /\bbyd\b/i, name: 'BYD' },
];

const MODEL_TO_BRAND: { pattern: RegExp; brand: string }[] = [
  { pattern: /\b(classic|corsa|celta|onix|prisma|astra|vectra|monza|kadett|spin|cobalt|cruze|s10|montana)\b/i, brand: 'Chevrolet' },
  { pattern: /\b(gol|fox|voyage|polo|virtus|golf|saveiro|parati|santana|up|nivus|t-cross|jetta)\b/i, brand: 'Volkswagen' },
  { pattern: /\b(uno|palio|siena|strada|punto|bravo|argo|cronos|mobi|toro|idea|linea|doblo|fiorino)\b/i, brand: 'Fiat' },
  { pattern: /\b(ka|fiesta|focus|ecosport|fusion|ranger)\b/i, brand: 'Ford' },
  { pattern: /\b(corolla|etios|yaris|hilux|sw4|rav4)\b/i, brand: 'Toyota' },
  { pattern: /\b(civic|fit|city|hr-v|hrv|cr-v|crv|wr-v)\b/i, brand: 'Honda' },
  { pattern: /\b(hb20|hb20s|creta|i30|tucson|elantra|azera)\b/i, brand: 'Hyundai' },
  { pattern: /\b(sandero|logan|clio|duster|kwid|fluence|captur|megane)\b/i, brand: 'Renault' },
  { pattern: /\b(march|versa|sentra|kicks|livina|tiida|frontier)\b/i, brand: 'Nissan' },
];

function emptyDraft(): DraftProfileState {
  return {
    nickname: '',
    brand: '',
    model: '',
    version: '',
    year: '',
    engine: '',
    fuel: 'Flex',
    transmission: 'manual',
    timingSystem: 'belt',
    equipment: { ...DEFAULT_MANUAL_EQUIPMENT },
    summary: '',
  };
}

function draftFromVehicle(
  vehicle: Vehicle,
  equipmentRecord?: VehicleEquipmentRecord | null,
): DraftProfileState {
  const p = vehicleToProfile(vehicle, equipmentRecord);
  return {
    nickname: p.nickname ?? '',
    brand: p.brand,
    model: p.model,
    version: p.version,
    year: p.year ? String(p.year) : '',
    engine: p.engine,
    fuel: p.fuel,
    transmission: p.transmission,
    timingSystem: p.timingSystem,
    equipment: { ...p.equipment },
    summary: p.summary ?? '',
  };
}

/**
 * Extrai pistas básicas de uma consulta digitada quando o usuário cai no modo manual,
 * facilitando o preenchimento sem inventar equipamentos.
 */
function draftFromManualQuery(rawQuery: string): DraftProfileState {
  const base = emptyDraft();
  const text = rawQuery.trim();
  if (!text) return base;

  let remaining = text;

  const yearMatch = remaining.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
  if (yearMatch) {
    base.year = yearMatch[1];
    remaining = remaining.replace(yearMatch[0], ' ');
  }

  if (/\b(autom[aá]tic[oa]|cvt|tiptronic|dsg|at\d?)\b/i.test(remaining)) {
    base.transmission = 'automatic';
    remaining = remaining.replace(/\b(autom[aá]tic[oa]|cvt|tiptronic|dsg|at\d?)\b/gi, ' ');
  }

  const engineMatch = remaining.match(/\b([1-6]\.\d(?:\s*(?:8v|16v|turbo|tsi|tfsi|flex|vhc-?e|mpfi|vvt-?i))?)\b/i);
  if (engineMatch) {
    base.engine = engineMatch[1].trim();
    remaining = remaining.replace(engineMatch[0], ' ');
  }

  for (const b of KNOWN_BRANDS) {
    if (b.pattern.test(remaining)) {
      base.brand = b.name;
      remaining = remaining.replace(b.pattern, ' ');
      break;
    }
  }
  if (!base.brand) {
    for (const m of MODEL_TO_BRAND) {
      if (m.pattern.test(remaining)) {
        base.brand = m.brand;
        break;
      }
    }
  }

  const tokens = remaining.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (tokens.length > 0) {
    base.model = tokens[0];
    if (tokens.length > 1) {
      base.version = tokens.slice(1).join(' ');
    }
  }

  return base;
}

function describeWindowSetup(eq: VehicleEquipmentFlags): string {
  if (eq.hasFrontPowerWindows && eq.hasRearPowerWindows) {
    return 'Vidros elétricos nas 4 portas (oculta manivelas manuais).';
  }
  if (eq.hasFrontPowerWindows && !eq.hasRearPowerWindows) {
    return 'Vidros elétricos na dianteira e manuais na traseira (mantém os dois itens sinalizados).';
  }
  if (!eq.hasFrontPowerWindows && eq.hasRearPowerWindows) {
    return 'Vidros elétricos na traseira e manuais na dianteira (mantém os dois itens sinalizados).';
  }
  return 'Vidros manuais nas 4 portas (oculta botões e motores de vidro elétrico).';
}

function formatFallbackNotice(reason?: string, httpStatus?: number): string {
  const base =
    reason ||
    'Não foi possível consultar a ficha técnica automaticamente. Você pode preencher e confirmar os dados manualmente.';
  if (httpStatus && !base.includes(String(httpStatus))) {
    return `${base} (HTTP ${httpStatus})`;
  }
  return base;
}

interface WizardControllerProps {
  resetKey: string | number;
  mode: 'create' | 'edit';
  initialVehicle?: Vehicle;
  isOnboarding?: boolean;
  onClose?: () => void;
  onSaved?: (result: VehicleWizardResult) => void;
  onDeleted?: (info: { deletedTitle: string; remainingCount: number }) => void;
}

function useVehicleWizard({
  resetKey,
  mode,
  initialVehicle,
  onClose,
  onSaved,
  onDeleted,
}: WizardControllerProps) {
  const equipmentRecords = useCollection<VehicleEquipmentRecord>(
    'vehicleEquipment',
    mode === 'edit' && initialVehicle ? initialVehicle.id : null,
  );
  const equipmentRecord = equipmentRecords[0] ?? null;

  const [step, setStep] = useState<'search' | 'confirm'>(mode === 'edit' ? 'confirm' : 'search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [lookupSource, setLookupSource] = useState<'manual' | 'api' | 'local-cache' | 'server-cache'>('manual');
  const [lookupNotice, setLookupNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftProfileState>(() =>
    mode === 'edit' && initialVehicle ? draftFromVehicle(initialVehicle, equipmentRecord) : emptyDraft(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setError(null);
    setLookupNotice(null);
    setSearching(false);
    setSaving(false);
    setDeleteOpen(false);
    setDeleting(false);
    if (mode === 'edit' && initialVehicle) {
      setStep('confirm');
      setLookupSource('manual');
      setDraft(draftFromVehicle(initialVehicle, equipmentRecord));
    } else {
      setStep('search');
      setSearchQuery('');
      setLookupSource('manual');
      setDraft(emptyDraft());
    }
  }, [resetKey, mode, initialVehicle?.id, equipmentRecord?.updatedAt]);

  const previewProfile: VehicleProfile = useMemo(() => {
    const parsedYear = Number.parseInt(draft.year, 10);
    return {
      id: initialVehicle?.id ?? 'preview',
      nickname: draft.nickname.trim() || undefined,
      brand: draft.brand.trim() || 'Veículo',
      model: draft.model.trim() || '',
      version: draft.version.trim(),
      year: Number.isFinite(parsedYear) ? parsedYear : null,
      engine: draft.engine.trim(),
      fuel: draft.fuel.trim(),
      transmission: draft.transmission,
      timingSystem: draft.timingSystem,
      equipment: draft.equipment,
      summary: draft.summary.trim() || undefined,
      createdAt: initialVehicle?.createdAt ?? '',
    };
  }, [draft, initialVehicle]);

  const previewItemCount = useMemo(
    () => countCatalogItems(filterCatalogForVehicle(INSPECTION_CATALOG, previewProfile)),
    [previewProfile],
  );

  const selectedEquipmentCount = useMemo(
    () => Object.values(draft.equipment).filter(Boolean).length,
    [draft.equipment],
  );

  function toggleEquipment(key: keyof VehicleEquipmentFlags) {
    setDraft((prev) => ({
      ...prev,
      equipment: {
        ...prev.equipment,
        [key]: !prev.equipment[key],
      },
    }));
  }

  /** Pesquisa a partir da Etapa 1 (texto livre) */
  async function handleSearchFromStep1(overrideQuery?: string) {
    const q = (overrideQuery ?? searchQuery).trim();
    if (q.length < 2) {
      setError('Digite pelo menos o modelo e o ano (ex.: Classic LS 2013 ou Gol G5 1.6 2011).');
      return;
    }
    setError(null);
    setLookupNotice(null);
    setSearching(true);
    try {
      const result = await lookupCarSpec(q);
      if (!result.fallbackManual && result.data) {
        const d = result.data;
        setDraft({
          nickname: '',
          brand: d.brand,
          model: d.model,
          version: d.version,
          year: d.year ? String(d.year) : '',
          engine: d.engine,
          fuel: d.fuel,
          transmission: d.transmission,
          timingSystem: d.timingSystem,
          equipment: { ...d.equipment },
          summary: d.summary,
        });
        setLookupSource(result.source === 'local-cache' ? 'local-cache' : result.cached ? 'server-cache' : 'api');
        setLookupNotice(null);
        setStep('confirm');
      } else {
        setDraft(draftFromManualQuery(q));
        setLookupSource('manual');
        setLookupNotice(formatFallbackNotice(result.reason, result.httpStatus));
        setStep('confirm');
      }
    } finally {
      setSearching(false);
    }
  }

  /** Pesquisa a partir da Etapa 2 usando Marca, Modelo, Versão e Ano preenchidos */
  async function handleLookupFromStep2() {
    const queryParts = [
      draft.brand.trim(),
      draft.model.trim(),
      draft.version.trim(),
      draft.year.trim(),
    ].filter(Boolean);
    const composed = queryParts.join(' ');
    if (composed.length < 2) {
      setError('Informe ao menos a marca e o modelo (e o ano, se souber) para buscar a ficha técnica com IA.');
      return;
    }

    setError(null);
    setLookupNotice(null);
    setSearching(true);
    try {
      const result = await lookupCarSpec(composed);
      if (!result.fallbackManual && result.data) {
        const d = result.data;
        setDraft((prev) => ({
          ...prev,
          brand: d.brand || prev.brand,
          model: d.model || prev.model,
          version: d.version || prev.version,
          year: d.year ? String(d.year) : prev.year,
          engine: d.engine || prev.engine,
          fuel: d.fuel || prev.fuel,
          transmission: d.transmission,
          timingSystem: d.timingSystem,
          equipment: { ...d.equipment },
          summary: d.summary,
        }));
        setLookupSource(result.source === 'local-cache' ? 'local-cache' : result.cached ? 'server-cache' : 'api');
        setLookupNotice(null);
      } else {
        setLookupSource('manual');
        setLookupNotice(formatFallbackNotice(result.reason, result.httpStatus));
      }
    } finally {
      setSearching(false);
    }
  }

  function handleOpenManual() {
    setError(null);
    setLookupNotice(null);
    setLookupSource('manual');
    setDraft(draftFromManualQuery(searchQuery));
    setStep('confirm');
  }

  async function handleConfirmSave() {
    const brand = draft.brand.trim();
    const model = draft.model.trim();
    if (!brand || !model) {
      setError('Informe pelo menos a marca e o modelo do veículo.');
      return;
    }

    let yearNum: number | null = null;
    if (draft.year.trim()) {
      const parsed = Number.parseInt(draft.year.trim(), 10);
      if (!Number.isInteger(parsed) || parsed < 1920 || parsed > 2035) {
        setError('Informe um ano válido (entre 1920 e 2035) ou deixe em branco.');
        return;
      }
      yearNum = parsed;
    }

    setError(null);
    setSaving(true);
    try {
      const payload: Omit<VehicleProfile, 'id' | 'createdAt'> = {
        nickname: draft.nickname.trim() || undefined,
        brand,
        model,
        version: draft.version.trim(),
        year: yearNum,
        engine: draft.engine.trim(),
        fuel: draft.fuel.trim(),
        transmission: draft.transmission,
        timingSystem: draft.timingSystem,
        equipment: { ...draft.equipment },
        summary: draft.summary.trim() || undefined,
      };

      if (mode === 'edit' && initialVehicle) {
        const res = await updateVehicleProfile(initialVehicle.id, payload);
        onSaved?.({
          vehicle: res.vehicle,
          mode: 'edit',
          itemCount: previewItemCount,
          added: res.added,
          removed: res.removed,
        });
        onClose?.();
      } else {
        const created = await createVehicleFromProfile(payload);
        onSaved?.({
          vehicle: created,
          mode: 'create',
          itemCount: previewItemCount,
        });
        onClose?.();
        navigate('/inspecao');
      }
    } catch (err) {
      setError((err as Error).message || 'Não foi possível salvar a ficha do veículo.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!initialVehicle) return;
    setDeleting(true);
    setError(null);
    try {
      const deletedTitle = formatVehicleTitle(initialVehicle);
      const res = await deleteVehicle(initialVehicle.id);
      setDeleteOpen(false);
      onDeleted?.({ deletedTitle, remainingCount: res.remainingCount });
      onClose?.();
    } catch (err) {
      setError((err as Error).message || 'Não foi possível excluir o veículo.');
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  }

  const canLookupFromStep2 = Boolean(draft.brand.trim() || draft.model.trim());

  return {
    step,
    setStep,
    searchQuery,
    setSearchQuery,
    searching,
    lookupSource,
    lookupNotice,
    draft,
    setDraft,
    saving,
    error,
    setError,
    deleteOpen,
    setDeleteOpen,
    deleting,
    previewItemCount,
    selectedEquipmentCount,
    canLookupFromStep2,
    toggleEquipment,
    handleSearchFromStep1,
    handleLookupFromStep2,
    handleOpenManual,
    handleConfirmSave,
    handleConfirmDelete,
  };
}

function WizardStepBody({
  w,
  mode,
  isOnboarding = false,
}: {
  w: ReturnType<typeof useVehicleWizard>;
  mode: 'create' | 'edit';
  isOnboarding?: boolean;
}) {
  return (
    <>
      {w.error && (
        <div class="mb">
          <Alert tone="danger" title="Verifique os dados">
            {w.error}
          </Alert>
        </div>
      )}

      {w.step === 'search' ? (
        <form
          class="wizard-search-step"
          onSubmit={(e) => {
            e.preventDefault();
            void w.handleSearchFromStep1();
          }}
        >
          <Field
            label={isOnboarding ? 'Qual é o seu carro?' : 'Qual carro você quer adicionar?'}
            htmlFor={isOnboarding ? 'onboarding-car-query' : 'car-lookup-query'}
            hint="Digite marca, modelo, versão e ano em texto livre. Não usamos Tabela FIPE."
          >
            <TextInput
              id={isOnboarding ? 'onboarding-car-query' : 'car-lookup-query'}
              value={w.searchQuery}
              onInput={w.setSearchQuery}
              placeholder="Ex.: Gol G5 1.6 Power 2011, Corolla XEi 2015, Classic LS 2013…"
              disabled={w.searching}
            />
          </Field>

          {w.searching && (
            <div class="wizard-loading-strip" role="status" aria-live="polite">
              <span class="spinner" aria-hidden="true" />
              <span>Consultando ficha técnica e equipamentos prováveis com IA…</span>
            </div>
          )}

          <div class="wizard-examples">
            <span class="wizard-examples-label">Exemplos rápidos:</span>
            <div class="chips">
              {EXAMPLE_QUERIES.map((example) => (
                <button
                  key={example}
                  type="button"
                  class="chip"
                  disabled={w.searching}
                  onClick={() => {
                    w.setSearchQuery(example);
                    w.setError(null);
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>

          <Alert tone="info" title="Como funciona">
            A pesquisa sugere os dados técnicos e equipamentos prováveis da versão consultada e salva em cache local
            para economizar consultas. Na próxima etapa você confirma ou ajusta cada item antes de gerar a inspeção.
          </Alert>
        </form>
      ) : (
        <div class="wizard-confirm-step">
          {w.searching && (
            <div class="wizard-loading-strip mb" role="status" aria-live="polite">
              <span class="spinner" aria-hidden="true" />
              <span>Buscando ficha técnica com IA para preencher os dados automaticamente…</span>
            </div>
          )}

          {w.lookupNotice && !w.searching && (
            <div class="mb">
              <Alert tone="warning" title="Modo manual — detalhe da pesquisa automática">
                {w.lookupNotice}
              </Alert>
            </div>
          )}

          {w.draft.summary && w.lookupSource !== 'manual' && !w.searching && (
            <div class="mb">
              <Alert
                tone="info"
                title={
                  w.lookupSource === 'local-cache'
                    ? 'Ficha recuperada do cache local'
                    : w.lookupSource === 'server-cache'
                      ? 'Ficha encontrada no cache da pesquisa'
                      : 'Ficha preenchida pela pesquisa automática'
                }
              >
                {w.draft.summary}
              </Alert>
            </div>
          )}

          <div class="wizard-section-head">
            <div>
              <h3 class="wizard-section-title">Dados técnicos do veículo</h3>
              <p class="wizard-section-hint">
                Preencha marca, modelo e ano e clique para puxar o restante automaticamente, ou ajuste manualmente.
              </p>
            </div>
            <div class="row-wrap">
              <Button
                variant="secondary"
                size="sm"
                icon="sparkle"
                loading={w.searching}
                disabled={w.saving || !w.canLookupFromStep2}
                onClick={() => void w.handleLookupFromStep2()}
              >
                {w.searching ? 'Buscando com IA…' : 'Buscar ficha técnica com IA'}
              </Button>
            </div>
          </div>

          <div class="form-grid mb">
            <Field label="Marca *" htmlFor="wiz-brand">
              <TextInput
                id="wiz-brand"
                required
                disabled={w.searching}
                value={w.draft.brand}
                onInput={(v) => w.setDraft((p) => ({ ...p, brand: v }))}
                placeholder="Ex.: Chevrolet, Volkswagen, Toyota"
              />
            </Field>
            <Field label="Modelo *" htmlFor="wiz-model">
              <TextInput
                id="wiz-model"
                required
                disabled={w.searching}
                value={w.draft.model}
                onInput={(v) => w.setDraft((p) => ({ ...p, model: v }))}
                placeholder="Ex.: Classic, Gol, Corolla"
              />
            </Field>
            <Field label="Versão" htmlFor="wiz-version">
              <TextInput
                id="wiz-version"
                disabled={w.searching}
                value={w.draft.version}
                onInput={(v) => w.setDraft((p) => ({ ...p, version: v }))}
                placeholder="Ex.: LS, G5 Power, XEi"
              />
            </Field>
            <Field label="Ano" htmlFor="wiz-year">
              <TextInput
                id="wiz-year"
                inputMode="numeric"
                disabled={w.searching}
                value={w.draft.year}
                onInput={(v) => w.setDraft((p) => ({ ...p, year: v.replace(/[^\d]/g, '').slice(0, 4) }))}
                placeholder="Ex.: 2013"
              />
            </Field>
            <Field label="Motor" htmlFor="wiz-engine">
              <TextInput
                id="wiz-engine"
                disabled={w.searching}
                value={w.draft.engine}
                onInput={(v) => w.setDraft((p) => ({ ...p, engine: v }))}
                placeholder="Ex.: 1.0 VHC-E, 1.6 8V, 2.0 16V"
              />
            </Field>
            <Field label="Combustível" htmlFor="wiz-fuel">
              <TextInput
                id="wiz-fuel"
                disabled={w.searching}
                value={w.draft.fuel}
                onInput={(v) => w.setDraft((p) => ({ ...p, fuel: v }))}
                placeholder="Ex.: Flex, Gasolina, Diesel"
              />
            </Field>
            <Field label="Câmbio" htmlFor="wiz-transmission">
              <Select<VehicleTransmissionType>
                id="wiz-transmission"
                disabled={w.searching}
                value={w.draft.transmission}
                onChange={(v) => w.setDraft((p) => ({ ...p, transmission: v || 'manual' }))}
                options={[
                  { value: 'manual', label: 'Manual (com pedal de embreagem)' },
                  { value: 'automatic', label: 'Automático / CVT (oculta embreagem)' },
                ]}
              />
            </Field>
            <Field label="Sincronismo do motor" htmlFor="wiz-timing">
              <Select<TimingSystemType>
                id="wiz-timing"
                disabled={w.searching}
                value={w.draft.timingSystem}
                onChange={(v) => w.setDraft((p) => ({ ...p, timingSystem: v || 'belt' }))}
                options={[
                  { value: 'belt', label: 'Correia dentada' },
                  { value: 'chain', label: 'Corrente de comando' },
                ]}
              />
            </Field>
            <Field label="Apelido na garagem (opcional)" htmlFor="wiz-nickname" class="span-2">
              <TextInput
                id="wiz-nickname"
                disabled={w.searching}
                value={w.draft.nickname}
                onInput={(v) => w.setDraft((p) => ({ ...p, nickname: v }))}
                placeholder="Ex.: Meu carro do dia a dia, Carro da família"
              />
            </Field>
          </div>

          <div class="wizard-section-head">
            <div>
              <h3 class="wizard-section-title">Equipamentos deste exemplar</h3>
              <p class="wizard-section-hint">{describeWindowSetup(w.draft.equipment)}</p>
            </div>
            <Badge tone="accent">
              {w.selectedEquipmentCount} de {VEHICLE_EQUIPMENT_OPTIONS.length} ativos
            </Badge>
          </div>

          <div class="equip-toggle-grid mb" role="group" aria-label="Equipamentos do veículo">
            {VEHICLE_EQUIPMENT_OPTIONS.map((opt) => {
              const checked = w.draft.equipment[opt.key];
              return (
                <label
                  key={opt.key}
                  class={`equip-toggle-card ${checked ? 'is-checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    class="equip-toggle-input"
                    checked={checked}
                    disabled={w.searching}
                    onChange={() => w.toggleEquipment(opt.key)}
                  />
                  <span class="equip-toggle-check" aria-hidden="true">
                    {checked && <Icon name="check" size={12} strokeWidth={2.6} />}
                  </span>
                  <span class="equip-toggle-body">
                    <span class="equip-toggle-label">{opt.label}</span>
                    <span class="equip-toggle-hint">{opt.hint}</span>
                  </span>
                </label>
              );
            })}
          </div>

          <div class="wizard-preview-bar" role="status" aria-live="polite">
            <div class="wizard-preview-main">
              <Icon name="checkCircle" size={16} />
              <span>
                <strong>{w.previewItemCount} itens</strong> serão exibidos no checklist de inspeção
                <span class="muted"> (de {TOTAL_CATALOG_ITEMS} no catálogo completo)</span>
              </span>
            </div>
            {mode === 'edit' && (
              <span class="wizard-preview-note">
                Itens já avaliados ou criados manualmente são sempre preservados.
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Modal de adição ou ajuste de veículo (usado dentro do app). */
export function VehicleWizardModal({
  open,
  mode,
  initialVehicle,
  onClose,
  onSaved,
  onDeleted,
}: VehicleWizardModalProps) {
  const w = useVehicleWizard({
    resetKey: open ? `open-${mode}-${initialVehicle?.id ?? 'new'}` : 'closed',
    mode,
    initialVehicle,
    onClose,
    onSaved,
    onDeleted,
  });

  const modalTitle =
    w.step === 'search'
      ? 'Adicionar carro à garagem'
      : mode === 'edit'
        ? 'Ajustar ficha e equipamentos'
        : 'Confirmar ficha e equipamentos';

  const modalSubtitle =
    w.step === 'search'
      ? 'Digite o modelo para buscar a ficha provável ou preencha manualmente.'
      : 'Confira o que o seu exemplar realmente tem. O checklist de inspeção se adapta automaticamente.';

  const vehicleTitle = initialVehicle ? formatVehicleTitle(initialVehicle) : 'este veículo';

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={modalTitle}
        subtitle={modalSubtitle}
        size={w.step === 'search' ? 'md' : 'lg'}
        footer={
          w.step === 'search' ? (
            <>
              <Button variant="secondary" onClick={onClose} disabled={w.searching}>
                Cancelar
              </Button>
              <Button variant="secondary" icon="edit" onClick={w.handleOpenManual} disabled={w.searching}>
                Preencher manualmente
              </Button>
              <Button
                variant="primary"
                icon="search"
                loading={w.searching}
                onClick={() => void w.handleSearchFromStep1()}
              >
                {w.searching ? 'Pesquisando ficha…' : 'Pesquisar ficha técnica'}
              </Button>
            </>
          ) : (
            <div class="wizard-footer-row">
              <div class="wizard-footer-left">
                {mode === 'create' ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="left"
                    onClick={() => {
                      w.setError(null);
                      w.setStep('search');
                    }}
                    disabled={w.saving || w.searching}
                  >
                    Voltar à busca
                  </Button>
                ) : (
                  initialVehicle && (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="trash"
                      class="btn-danger-ghost"
                      onClick={() => w.setDeleteOpen(true)}
                      disabled={w.saving || w.searching}
                    >
                      Excluir carro
                    </Button>
                  )
                )}
              </div>
              <div class="wizard-footer-right">
                <Button variant="secondary" onClick={onClose} disabled={w.saving || w.searching}>
                  Cancelar
                </Button>
                <Button
                  variant="primary"
                  icon="checkCircle"
                  loading={w.saving}
                  disabled={w.searching}
                  onClick={() => void w.handleConfirmSave()}
                >
                  {w.saving
                    ? 'Salvando…'
                    : mode === 'edit'
                      ? 'Salvar e atualizar checklist'
                      : 'Confirmar e abrir inspeção'}
                </Button>
              </div>
            </div>
          )
        }
      >
        <WizardStepBody w={w} mode={mode} />
      </Modal>

      <ConfirmDialog
        open={w.deleteOpen}
        title={`Excluir "${vehicleTitle}"?`}
        message={`Todo o histórico de inspeção, manutenções, projeto, despesas e mídias de "${vehicleTitle}" será apagado permanentemente deste dispositivo. Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir permanentemente"
        loading={w.deleting}
        onCancel={() => w.setDeleteOpen(false)}
        onConfirm={() => void w.handleConfirmDelete()}
      />
    </>
  );
}

/**
 * Tela de boas-vindas exibida no primeiro acesso (ou quando o último veículo é excluído),
 * reutilizando o fluxo de pesquisa automática + confirmação de equipamentos.
 */
export function FirstVehicleWelcome({
  onRestoreBackupClick,
}: {
  onRestoreBackupClick?: () => void;
}) {
  const w = useVehicleWizard({
    resetKey: 'onboarding',
    mode: 'create',
    isOnboarding: true,
  });

  return (
    <div class="welcome-shell">
      <div class="welcome-header">
        <div class="welcome-brand">
          <div class="brand-mark" aria-hidden="true">
            CG
          </div>
          <div>
            <h1 class="welcome-title">Bem-vindo ao Classic Garage</h1>
            <p class="welcome-sub">
              Sua garagem local para inspecionar, manter e acompanhar o seu carro — tudo salvo no dispositivo, sem conta obrigatória.
            </p>
          </div>
        </div>
        {onRestoreBackupClick && (
          <Button variant="ghost" size="sm" icon="archive" onClick={onRestoreBackupClick}>
            Restaurar backup
          </Button>
        )}
      </div>

      <Card
        class="welcome-card"
        title={w.step === 'search' ? 'Qual é o seu carro?' : 'Confirmar ficha e equipamentos'}
        subtitle={
          w.step === 'search'
            ? 'Comece pesquisando o modelo para sugerirmos a ficha técnica ou preencha manualmente.'
            : 'Ajuste os dados conforme o seu exemplar. O checklist de inspeção será montado sob medida para ele.'
        }
        icon="car"
      >
        <WizardStepBody w={w} mode="create" isOnboarding />
        <div class="welcome-card-foot">
          {w.step === 'search' ? (
            <div class="wizard-footer-row">
              <div class="wizard-footer-left" />
              <div class="wizard-footer-right">
                <Button variant="secondary" icon="edit" onClick={w.handleOpenManual} disabled={w.searching}>
                  Preencher manualmente
                </Button>
                <Button
                  variant="primary"
                  icon="search"
                  loading={w.searching}
                  onClick={() => void w.handleSearchFromStep1()}
                >
                  {w.searching ? 'Pesquisando ficha…' : 'Pesquisar ficha técnica'}
                </Button>
              </div>
            </div>
          ) : (
            <div class="wizard-footer-row">
              <div class="wizard-footer-left">
                <Button
                  variant="ghost"
                  size="sm"
                  icon="left"
                  onClick={() => {
                    w.setError(null);
                    w.setStep('search');
                  }}
                  disabled={w.saving || w.searching}
                >
                  Voltar à busca
                </Button>
              </div>
              <div class="wizard-footer-right">
                <Button
                  variant="primary"
                  icon="checkCircle"
                  loading={w.saving}
                  disabled={w.searching}
                  onClick={() => void w.handleConfirmSave()}
                >
                  {w.saving ? 'Criando garagem…' : 'Confirmar e abrir inspeção'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
