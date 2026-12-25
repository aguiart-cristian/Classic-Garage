import { useEffect, useMemo, useState } from 'preact/hooks';
import { INSPECTION_CATALOG, TOTAL_CATALOG_ITEMS } from '../data/inspectionCatalog';
import { createVehicleFromProfile, updateVehicleProfile } from '../db/repo';
import {
  DEFAULT_MANUAL_EQUIPMENT,
  VEHICLE_EQUIPMENT_OPTIONS,
  countCatalogItems,
  filterCatalogForVehicle,
  vehicleToProfile,
} from '../lib/catalog-filter';
import { lookupCarSpec } from '../services/carLookup';
import { navigate } from '../state/hooks';
import type {
  TimingSystemType,
  Vehicle,
  VehicleEquipmentFlags,
  VehicleProfile,
  VehicleTransmissionType,
} from '../types';
import { Icon } from './Icon';
import { Alert, Badge, Button, Field, Modal, Select, TextInput } from './ui';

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

function draftFromVehicle(vehicle: Vehicle): DraftProfileState {
  const p = vehicleToProfile(vehicle);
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

  // Ano (4 dígitos entre 1950 e 2035)
  const yearMatch = remaining.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
  if (yearMatch) {
    base.year = yearMatch[1];
    remaining = remaining.replace(yearMatch[0], ' ');
  }

  // Câmbio automático mencionado explicitamente
  if (/\b(autom[aá]tic[oa]|cvt|tiptronic|dsg|at\d?)\b/i.test(remaining)) {
    base.transmission = 'automatic';
    remaining = remaining.replace(/\b(autom[aá]tic[oa]|cvt|tiptronic|dsg|at\d?)\b/gi, ' ');
  }

  // Motor (ex.: 1.0, 1.6 8V, 2.0 Turbo)
  const engineMatch = remaining.match(/\b([1-6]\.\d(?:\s*(?:8v|16v|turbo|tsi|tfsi|flex|vhc-?e|mpfi|vvt-?i))?)\b/i);
  if (engineMatch) {
    base.engine = engineMatch[1].trim();
    remaining = remaining.replace(engineMatch[0], ' ');
  }

  // Marca explícita ou inferida pelo nome do modelo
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

export function VehicleWizardModal({
  open,
  mode,
  initialVehicle,
  onClose,
  onSaved,
}: VehicleWizardModalProps) {
  const [step, setStep] = useState<'search' | 'confirm'>(mode === 'edit' ? 'confirm' : 'search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [lookupSource, setLookupSource] = useState<'manual' | 'api' | 'local-cache' | 'server-cache'>('manual');
  const [lookupNotice, setLookupNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftProfileState>(() =>
    mode === 'edit' && initialVehicle ? draftFromVehicle(initialVehicle) : emptyDraft(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reinicia o estado sempre que o modal abre
  useEffect(() => {
    if (!open) return;
    setError(null);
    setLookupNotice(null);
    setSearching(false);
    setSaving(false);
    if (mode === 'edit' && initialVehicle) {
      setStep('confirm');
      setLookupSource('manual');
      setDraft(draftFromVehicle(initialVehicle));
    } else {
      setStep('search');
      setSearchQuery('');
      setLookupSource('manual');
      setDraft(emptyDraft());
    }
  }, [open, mode, initialVehicle]);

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

  async function handleSearch(overrideQuery?: string) {
    const q = (overrideQuery ?? searchQuery).trim();
    if (q.length < 2) {
      setError('Digite pelo menos o modelo e o ano (ex.: Classic LS 2013 ou Gol G5 1.6 2011).');
      return;
    }
    setError(null);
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
        setLookupNotice(
          result.reason || 'Não foi possível consultar a ficha automaticamente. Preencha e confirme os dados manualmente.',
        );
        setStep('confirm');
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
        onClose();
      } else {
        const created = await createVehicleFromProfile(payload);
        onSaved?.({
          vehicle: created,
          mode: 'create',
          itemCount: previewItemCount,
        });
        onClose();
        navigate('/inspecao');
      }
    } catch (err) {
      setError((err as Error).message || 'Não foi possível salvar a ficha do veículo.');
    } finally {
      setSaving(false);
    }
  }

  const modalTitle =
    step === 'search'
      ? 'Adicionar carro à garagem'
      : mode === 'edit'
        ? 'Ajustar ficha e equipamentos'
        : 'Confirmar ficha e equipamentos';

  const modalSubtitle =
    step === 'search'
      ? 'Digite o modelo para buscar a ficha provável ou preencha manualmente.'
      : 'Confira o que o seu exemplar realmente tem. O checklist de inspeção se adapta automaticamente.';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={modalTitle}
      subtitle={modalSubtitle}
      size={step === 'search' ? 'md' : 'lg'}
      footer={
        step === 'search' ? (
          <>
            <Button variant="secondary" onClick={onClose} disabled={searching}>
              Cancelar
            </Button>
            <Button variant="secondary" icon="edit" onClick={handleOpenManual} disabled={searching}>
              Preencher manualmente
            </Button>
            <Button
              variant="primary"
              icon="search"
              onClick={() => handleSearch()}
              disabled={searching}
            >
              {searching ? 'Pesquisando ficha…' : 'Pesquisar ficha técnica'}
            </Button>
          </>
        ) : (
          <div class="wizard-footer-row">
            <div class="wizard-footer-left">
              {mode === 'create' && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon="left"
                  onClick={() => {
                    setError(null);
                    setStep('search');
                  }}
                  disabled={saving}
                >
                  Voltar à busca
                </Button>
              )}
            </div>
            <div class="wizard-footer-right">
              <Button variant="secondary" onClick={onClose} disabled={saving}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                icon="checkCircle"
                onClick={handleConfirmSave}
                disabled={saving}
              >
                {saving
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
      {error && (
        <div class="mb">
          <Alert tone="danger" title="Verifique os dados">
            {error}
          </Alert>
        </div>
      )}

      {step === 'search' ? (
        <form
          class="wizard-search-step"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSearch();
          }}
        >
          <Field
            label="Qual carro você quer adicionar?"
            htmlFor="car-lookup-query"
            hint="Digite marca, modelo, versão e ano em texto livre. Não usamos Tabela FIPE."
          >
            <TextInput
              id="car-lookup-query"
              value={searchQuery}
              onInput={setSearchQuery}
              placeholder="Ex.: Gol G5 1.6 Power 2011, Corolla XEi 2015, Classic LS 2013…"
              disabled={searching}
            />
          </Field>

          <div class="wizard-examples">
            <span class="wizard-examples-label">Exemplos rápidos:</span>
            <div class="chips">
              {EXAMPLE_QUERIES.map((example) => (
                <button
                  key={example}
                  type="button"
                  class="chip"
                  disabled={searching}
                  onClick={() => {
                    setSearchQuery(example);
                    setError(null);
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>

          <Alert tone="info" title="Como funciona">
            A pesquisa sugere os dados técnicos e equipamentos prováveis da versão consultada e salva em cache local
            para evitar novas chamadas. Na próxima etapa você confirma ou ajusta cada item antes de gerar a inspeção.
          </Alert>
        </form>
      ) : (
        <div class="wizard-confirm-step">
          {lookupNotice && (
            <div class="mb">
              <Alert tone="warning" title="Preenchimento manual ativado">
                {lookupNotice}
              </Alert>
            </div>
          )}

          {draft.summary && lookupSource !== 'manual' && (
            <div class="mb">
              <Alert
                tone="info"
                title={
                  lookupSource === 'local-cache'
                    ? 'Ficha recuperada do cache local'
                    : lookupSource === 'server-cache'
                      ? 'Ficha encontrada no cache da pesquisa'
                      : 'Ficha sugerida pela pesquisa automática'
                }
              >
                {draft.summary}
              </Alert>
            </div>
          )}

          <div class="wizard-section-head">
            <h3 class="wizard-section-title">Dados técnicos do veículo</h3>
            <Badge tone="muted">
              {draft.transmission === 'automatic' ? 'Automático' : 'Manual'} ·{' '}
              {draft.timingSystem === 'chain' ? 'Corrente' : 'Correia dentada'}
            </Badge>
          </div>

          <div class="form-grid mb">
            <Field label="Marca *" htmlFor="wiz-brand">
              <TextInput
                id="wiz-brand"
                required
                value={draft.brand}
                onInput={(v) => setDraft((p) => ({ ...p, brand: v }))}
                placeholder="Ex.: Chevrolet, Volkswagen, Toyota"
              />
            </Field>
            <Field label="Modelo *" htmlFor="wiz-model">
              <TextInput
                id="wiz-model"
                required
                value={draft.model}
                onInput={(v) => setDraft((p) => ({ ...p, model: v }))}
                placeholder="Ex.: Classic, Gol, Corolla"
              />
            </Field>
            <Field label="Versão" htmlFor="wiz-version">
              <TextInput
                id="wiz-version"
                value={draft.version}
                onInput={(v) => setDraft((p) => ({ ...p, version: v }))}
                placeholder="Ex.: LS, G5 Power, XEi"
              />
            </Field>
            <Field label="Ano" htmlFor="wiz-year">
              <TextInput
                id="wiz-year"
                inputMode="numeric"
                value={draft.year}
                onInput={(v) => setDraft((p) => ({ ...p, year: v.replace(/[^\d]/g, '').slice(0, 4) }))}
                placeholder="Ex.: 2013"
              />
            </Field>
            <Field label="Motor" htmlFor="wiz-engine">
              <TextInput
                id="wiz-engine"
                value={draft.engine}
                onInput={(v) => setDraft((p) => ({ ...p, engine: v }))}
                placeholder="Ex.: 1.0 VHC-E, 1.6 8V, 2.0 16V"
              />
            </Field>
            <Field label="Combustível" htmlFor="wiz-fuel">
              <TextInput
                id="wiz-fuel"
                value={draft.fuel}
                onInput={(v) => setDraft((p) => ({ ...p, fuel: v }))}
                placeholder="Ex.: Flex, Gasolina, Diesel"
              />
            </Field>
            <Field label="Câmbio" htmlFor="wiz-transmission">
              <Select<VehicleTransmissionType>
                id="wiz-transmission"
                value={draft.transmission}
                onChange={(v) => setDraft((p) => ({ ...p, transmission: v || 'manual' }))}
                options={[
                  { value: 'manual', label: 'Manual (com pedal de embreagem)' },
                  { value: 'automatic', label: 'Automático / CVT (oculta embreagem)' },
                ]}
              />
            </Field>
            <Field label="Sincronismo do motor" htmlFor="wiz-timing">
              <Select<TimingSystemType>
                id="wiz-timing"
                value={draft.timingSystem}
                onChange={(v) => setDraft((p) => ({ ...p, timingSystem: v || 'belt' }))}
                options={[
                  { value: 'belt', label: 'Correia dentada' },
                  { value: 'chain', label: 'Corrente de comando' },
                ]}
              />
            </Field>
            <Field label="Apelido na garagem (opcional)" htmlFor="wiz-nickname" class="span-2">
              <TextInput
                id="wiz-nickname"
                value={draft.nickname}
                onInput={(v) => setDraft((p) => ({ ...p, nickname: v }))}
                placeholder="Ex.: Classic do dia a dia, Carro da viagem"
              />
            </Field>
          </div>

          <div class="wizard-section-head">
            <div>
              <h3 class="wizard-section-title">Equipamentos deste exemplar</h3>
              <p class="wizard-section-hint">{describeWindowSetup(draft.equipment)}</p>
            </div>
            <Badge tone="accent">
              {selectedEquipmentCount} de {VEHICLE_EQUIPMENT_OPTIONS.length} ativos
            </Badge>
          </div>

          <div class="equip-toggle-grid mb" role="group" aria-label="Equipamentos do veículo">
            {VEHICLE_EQUIPMENT_OPTIONS.map((opt) => {
              const checked = draft.equipment[opt.key];
              return (
                <label
                  key={opt.key}
                  class={`equip-toggle-card ${checked ? 'is-checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    class="equip-toggle-input"
                    checked={checked}
                    onChange={() => toggleEquipment(opt.key)}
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
                <strong>{previewItemCount} itens</strong> serão exibidos no checklist de inspeção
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
    </Modal>
  );
}
