/**
 * Phase 3 — Tire Tracking, Rotation & Alignment/Balancing Section (inside MaintenancePage).
 */
import { useMemo, useState } from 'preact/hooks';
import { Icon } from './Icon';
import { useToast } from './ToastProvider';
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
  Select,
  TextArea,
  TextInput,
} from './ui';
import {
  deleteTireEvent,
  newTireRecord,
  saveSettings,
  saveTire,
  saveTireEvent,
  saveTiresBatch,
} from '../db/repo';
import {
  TIRE_EVENT_KIND_LABEL,
  TIRE_POSITIONS,
  TREAD_CONDITION_OPTIONS,
  applyTireRotation,
  computeTireKmRun,
  evaluateAlignmentStatus,
  parseDotCode,
} from '../lib/tires';
import { formatDate, formatKm, todayISO } from '../lib/utils';
import { useApp, useCollection } from '../state/hooks';
import type {
  TireEventKind,
  TireEventRecord,
  TirePosition,
  TireRecord,
  TireRotationPattern,
  TireTreadCondition,
} from '../types';

export function TiresSection() {
  const { vehicle, settings } = useApp();
  const { showToast } = useToast();

  const tires = useCollection<TireRecord>('tires', vehicle.id);
  const events = useCollection<TireEventRecord>('tireEvents', vehicle.id);

  const tireByPos = useMemo(() => {
    const map = new Map<TirePosition, TireRecord>();
    for (const t of tires) map.set(t.position, t);
    return map;
  }, [tires]);

  const alignmentInterval = settings.tireAlignmentIntervalKm === 5000 ? 5000 : 10000;
  const alignmentStatus = useMemo(
    () => evaluateAlignmentStatus(events, vehicle.mileage, alignmentInterval),
    [events, vehicle.mileage, alignmentInterval],
  );

  const sortedEvents = useMemo(
    () => [...events].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt < a.createdAt ? 1 : -1)),
    [events],
  );

  const dotWarnings = useMemo(() => {
    const out: { pos: TirePosition; label: string; level: 'atencao' | 'critico' }[] = [];
    for (const p of TIRE_POSITIONS) {
      const t = tireByPos.get(p.key);
      if (!t?.dotCode) continue;
      const dot = parseDotCode(t.dotCode);
      if (dot.valid && (dot.alertLevel === 'atencao' || dot.alertLevel === 'critico')) {
        out.push({ pos: p.key, label: dot.label, level: dot.alertLevel });
      }
    }
    return out;
  }, [tireByPos]);

  // Edit / Register Tire Modal
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [draftTire, setDraftTire] = useState<TireRecord>(() => newTireRecord(vehicle.id, 'DE'));
  const [savingTire, setSavingTire] = useState(false);

  // Rotation Modal
  const [rotModalOpen, setRotModalOpen] = useState(false);
  const [rotPattern, setRotPattern] = useState<TireRotationPattern>('frente_tras');
  const [rotDate, setRotDate] = useState(todayISO());
  const [rotKm, setRotKm] = useState<number | null>(vehicle.mileage);
  const [rotNotes, setRotNotes] = useState('');
  const [customMap, setCustomMap] = useState<Record<TirePosition, TirePosition>>({
    DE: 'TE',
    DD: 'TD',
    TE: 'DE',
    TD: 'DD',
    ESTEPE: 'ESTEPE',
  });
  const [savingRot, setSavingRot] = useState(false);

  // Alignment / Balancing Modal
  const [alignModalOpen, setAlignModalOpen] = useState(false);
  const [alignKind, setAlignKind] = useState<TireEventKind>('alinhamento_balanceamento');
  const [alignDate, setAlignDate] = useState(todayISO());
  const [alignKm, setAlignKm] = useState<number | null>(vehicle.mileage);
  const [alignWorkshop, setAlignWorkshop] = useState('');
  const [alignNotes, setAlignNotes] = useState('');
  const [savingAlign, setSavingAlign] = useState(false);

  const [deleteEventTarget, setDeleteEventTarget] = useState<TireEventRecord | null>(null);

  function openTireEditor(pos: TirePosition) {
    const existing = tireByPos.get(pos);
    setDraftTire(
      existing
        ? { ...existing }
        : newTireRecord(vehicle.id, pos, {
            installedKm: vehicle.mileage,
            installedAt: todayISO(),
          }),
    );
    setEditModalOpen(true);
  }

  async function handleSaveTire(e: Event) {
    e.preventDefault();
    setSavingTire(true);
    try {
      await saveTire(draftTire);
      setEditModalOpen(false);
      showToast(`Pneu ${draftTire.position} salvo.`, 'success');
    } finally {
      setSavingTire(false);
    }
  }

  async function handleApplyRotation(e: Event) {
    e.preventDefault();
    if (tires.length === 0) {
      showToast('Cadastre ao menos um pneu antes de registrar o rodízio.', 'error');
      return;
    }
    setSavingRot(true);
    try {
      const { updatedTires, summary } = applyTireRotation(
        tires,
        rotPattern,
        rotKm,
        rotDate,
        rotPattern === 'manual' ? customMap : undefined,
      );
      await saveTiresBatch(updatedTires, {
        vehicleId: vehicle.id,
        kind: 'rodizio',
        date: rotDate,
        mileageKm: rotKm,
        pattern: rotPattern,
        summary,
        workshop: '',
        notes: rotNotes.trim(),
      });
      setRotModalOpen(false);
      setRotNotes('');
      showToast('Rodízio registrado e posições atualizadas.', 'success');
    } finally {
      setSavingRot(false);
    }
  }

  async function handleSaveAlignment(e: Event) {
    e.preventDefault();
    setSavingAlign(true);
    try {
      await saveTireEvent({
        vehicleId: vehicle.id,
        kind: alignKind,
        date: alignDate,
        mileageKm: alignKm,
        summary: TIRE_EVENT_KIND_LABEL[alignKind],
        workshop: alignWorkshop.trim(),
        notes: alignNotes.trim(),
      });
      setAlignModalOpen(false);
      setAlignWorkshop('');
      setAlignNotes('');
      showToast('Serviço de alinhamento/balanceamento registrado.', 'success');
    } finally {
      setSavingAlign(false);
    }
  }

  function renderWheelCard(posDef: (typeof TIRE_POSITIONS)[number]) {
    const t = tireByPos.get(posDef.key);
    const dot = t?.dotCode ? parseDotCode(t.dotCode) : null;
    const kmRun = t ? computeTireKmRun(t, vehicle.mileage) : 0;
    const treadOpt = t
      ? TREAD_CONDITION_OPTIONS.find((o) => o.value === t.treadCondition)
      : undefined;

    return (
      <button
        key={posDef.key}
        type="button"
        data-search-id={t?.id || `tire-slot-${posDef.key}`}
        class={`tire-wheel-card ${posDef.isSpare ? 'spare' : ''} ${
          dot?.alertLevel === 'critico' ? 'alert-critical' : dot?.alertLevel === 'atencao' ? 'alert-warning' : ''
        }`}
        onClick={() => openTireEditor(posDef.key)}
      >
        <div class="tire-wheel-head">
          <Badge tone={posDef.isSpare ? 'muted' : 'accent'}>{posDef.shortLabel}</Badge>
          {t && treadOpt && <Badge tone={treadOpt.tone}>{treadOpt.label}</Badge>}
        </div>
        <strong class="tire-wheel-pos">{posDef.label}</strong>
        {t ? (
          <div class="tire-wheel-body">
            <span>
              {[t.brand, t.model].filter(Boolean).join(' ') || 'Sem marca/modelo'}
            </span>
            <small class="muted">
              {t.size || 'Medida não informada'} · {formatKm(kmRun)} rodados
            </small>
            {dot?.valid ? (
              <Badge tone={dot.alertLevel === 'critico' ? 'danger' : dot.alertLevel === 'atencao' ? 'warning' : 'success'}>
                DOT {t.dotCode}: {dot.ageYears?.toFixed(1).replace('.', ',')} anos
              </Badge>
            ) : (
              <small class="muted">Toque para informar DOT</small>
            )}
          </div>
        ) : (
          <small class="muted">Toque para cadastrar este pneu</small>
        )}
      </button>
    );
  }

  return (
    <div class="stack">
      {dotWarnings.some((w) => w.level === 'critico') && (
        <Alert tone="danger" title="Alerta forte de idade pelo DOT (> 8 anos)">
          {dotWarnings
            .filter((w) => w.level === 'critico')
            .map((w) => `${w.pos} (${w.label})`)
            .join(' · ')}
          . Pneus acima de 8 anos perdem aderência mesmo com sulco aparente — avalie substituição.
        </Alert>
      )}
      {dotWarnings.some((w) => w.level === 'atencao') && (
        <Alert tone="warning" title="Atenção à idade pelo DOT (> 5 anos)">
          {dotWarnings
            .filter((w) => w.level === 'atencao')
            .map((w) => `${w.pos} (${w.label})`)
            .join(' · ')}
          . Inspecione rachaduras laterais e ressecamento com frequência.
        </Alert>
      )}

      {alignmentStatus.status === 'atrasado' && (
        <Alert tone="danger" title="Alinhamento e balanceamento vencido">
          {alignmentStatus.message}
        </Alert>
      )}
      {alignmentStatus.status === 'proximo' && (
        <Alert tone="warning" title="Alinhamento e balanceamento próximo">
          {alignmentStatus.message}
        </Alert>
      )}

      {/* Esquema superior das 4 rodas + estepe */}
      <Card
        title="Mapa de Pneus (4 rodas + Estepe)"
        subtitle={`Hodômetro atual: ${vehicle.mileage !== null ? formatKm(vehicle.mileage) : 'não informado'}. Toque em qualquer posição para editar.`}
        icon="tire"
        actions={
          <div class="row-wrap">
            <Button
              size="sm"
              variant="primary"
              icon="swap"
              disabled={tires.length === 0}
              onClick={() => {
                setRotDate(todayISO());
                setRotKm(vehicle.mileage);
                setRotModalOpen(true);
              }}
            >
              Registrar Rodízio
            </Button>
          </div>
        }
      >
        <div class="tire-schematic-wrap">
          <div class="tire-axle-label">FRENTE DO VEÍCULO</div>
          <div class="tire-chassis-grid">
            {renderWheelCard(TIRE_POSITIONS[0])}
            <div class="tire-chassis-body" aria-hidden="true">
              <div class="tire-chassis-outline">
                <Icon name="car" size={34} />
                <span>Vista superior</span>
              </div>
            </div>
            {renderWheelCard(TIRE_POSITIONS[1])}
            {renderWheelCard(TIRE_POSITIONS[2])}
            {renderWheelCard(TIRE_POSITIONS[3])}
          </div>
          <div class="tire-spare-row">
            {renderWheelCard(TIRE_POSITIONS[4])}
          </div>
        </div>
      </Card>

      {/* Alinhamento e balanceamento */}
      <Card
        title="Alinhamento e Balanceamento"
        subtitle={alignmentStatus.message}
        icon="target"
        actions={
          <div class="row-wrap">
            <Select<string>
              value={String(alignmentInterval)}
              onChange={(val) =>
                void saveSettings({ tireAlignmentIntervalKm: val === '5000' ? 5000 : 10000 })
              }
              options={[
                { value: '5000', label: 'Alerta a cada 5.000 km' },
                { value: '10000', label: 'Alerta a cada 10.000 km' },
              ]}
            />
            <Button
              size="sm"
              variant="primary"
              icon="plus"
              onClick={() => {
                setAlignDate(todayISO());
                setAlignKm(vehicle.mileage);
                setAlignModalOpen(true);
              }}
            >
              Registrar serviço
            </Button>
          </div>
        }
      >
        {sortedEvents.length === 0 ? (
          <EmptyState
            icon="swap"
            title="Nenhum rodízio ou alinhamento registrado"
            text="Acompanhe aqui o histórico de rodízios, alinhamentos e balanceamentos do veículo."
          />
        ) : (
          <div class="stack-sm">
            {sortedEvents.map((ev) => (
              <article key={ev.id} data-search-id={ev.id} class="electrical-row">
                <div class="electrical-row-main">
                  <div class="row-wrap">
                    <strong>{TIRE_EVENT_KIND_LABEL[ev.kind]}</strong>
                    <Badge tone={ev.kind === 'rodizio' ? 'info' : 'accent'}>
                      {formatDate(ev.date)}
                    </Badge>
                    {ev.mileageKm !== null && <Badge tone="muted">{formatKm(ev.mileageKm)}</Badge>}
                  </div>
                  <small class="muted">
                    {[ev.summary, ev.workshop, ev.notes].filter(Boolean).join(' · ')}
                  </small>
                </div>
                <Button size="sm" variant="ghost" icon="trash" onClick={() => setDeleteEventTarget(ev)}>
                  Excluir
                </Button>
              </article>
            ))}
          </div>
        )}
      </Card>

      {/* Modal cadastrar/editar pneu */}
      <Modal
        open={editModalOpen}
        size="md"
        title={`Pneu — ${TIRE_POSITIONS.find((p) => p.key === draftTire.position)?.label}`}
        onClose={() => setEditModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="tire-edit-form" variant="primary" loading={savingTire}>
              Salvar pneu
            </Button>
          </>
        }
      >
        <form id="tire-edit-form" class="form-grid" onSubmit={handleSaveTire}>
          <Field label="Marca">
            <TextInput
              value={draftTire.brand}
              onInput={(brand) => setDraftTire((d) => ({ ...d, brand }))}
              placeholder="Ex.: Pirelli, Goodyear, Michelin"
            />
          </Field>
          <Field label="Modelo">
            <TextInput
              value={draftTire.model}
              onInput={(model) => setDraftTire((d) => ({ ...d, model }))}
              placeholder="Ex.: Cinturato P1"
            />
          </Field>
          <Field label="Medida">
            <TextInput
              value={draftTire.size}
              onInput={(size) => setDraftTire((d) => ({ ...d, size }))}
              placeholder="Ex.: 165/70 R13"
            />
          </Field>
          <Field
            label="Código DOT (4 dígitos SSAA)"
            hint={draftTire.dotCode ? parseDotCode(draftTire.dotCode).label : 'Ex.: 2423 = semana 24 de 2023'}
          >
            <TextInput
              value={draftTire.dotCode}
              maxLength={4}
              inputMode="numeric"
              onInput={(v) => setDraftTire((d) => ({ ...d, dotCode: v.replace(/\D/g, '').slice(0, 4) }))}
              placeholder="Ex.: 2423"
            />
          </Field>
          <Field label="Data de instalação">
            <DateInput
              value={draftTire.installedAt}
              onChange={(installedAt) => setDraftTire((d) => ({ ...d, installedAt }))}
            />
          </Field>
          <Field label="Km na instalação">
            <NumberInput
              value={draftTire.installedKm}
              min={0}
              suffix="km"
              onChange={(installedKm) => setDraftTire((d) => ({ ...d, installedKm }))}
            />
          </Field>
          <Field label="Condição da banda">
            <Select<TireTreadCondition>
              value={draftTire.treadCondition}
              onChange={(treadCondition) => setDraftTire((d) => ({ ...d, treadCondition }))}
              options={TREAD_CONDITION_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </Field>
          <Field label="Profundidade aprox. (mm)">
            <NumberInput
              value={draftTire.treadDepthMm}
              min={0}
              max={15}
              step={0.5}
              suffix="mm"
              onChange={(treadDepthMm) => setDraftTire((d) => ({ ...d, treadDepthMm }))}
            />
          </Field>
          <Field label="Observações" full>
            <TextArea
              rows={2}
              value={draftTire.notes}
              onInput={(notes) => setDraftTire((d) => ({ ...d, notes }))}
              placeholder="Ex.: reparo com macarrão, calibragem habitual…"
            />
          </Field>
        </form>
      </Modal>

      {/* Modal Registrar Rodízio */}
      <Modal
        open={rotModalOpen}
        size="md"
        title="Registrar Rodízio"
        subtitle="A km rodada de cada pneu será preservada ao trocar as posições."
        onClose={() => setRotModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRotModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="tire-rotation-form" variant="primary" loading={savingRot}>
              Aplicar rodízio
            </Button>
          </>
        }
      >
        <form id="tire-rotation-form" class="stack" onSubmit={handleApplyRotation}>
          <div class="row-wrap">
            <Button
              size="sm"
              variant={rotPattern === 'frente_tras' ? 'primary' : 'secondary'}
              onClick={() => setRotPattern('frente_tras')}
            >
              Frente ↔ Trás
            </Button>
            <Button
              size="sm"
              variant={rotPattern === 'cruzado_x' ? 'primary' : 'secondary'}
              onClick={() => setRotPattern('cruzado_x')}
            >
              Cruzado em X
            </Button>
            <Button
              size="sm"
              variant={rotPattern === 'manual' ? 'primary' : 'secondary'}
              onClick={() => setRotPattern('manual')}
            >
              Troca manual livre
            </Button>
          </div>

          {rotPattern === 'manual' && (
            <div class="form-grid">
              {TIRE_POSITIONS.map((dest) => (
                <Field key={dest.key} label={`Vai para ${dest.shortLabel}`}>
                  <Select<TirePosition>
                    value={customMap[dest.key]}
                    onChange={(src) => setCustomMap((m) => ({ ...m, [dest.key]: src }))}
                    options={TIRE_POSITIONS.map((p) => ({ value: p.key, label: `De ${p.label}` }))}
                  />
                </Field>
              ))}
            </div>
          )}

          <div class="form-grid">
            <Field label="Data do rodízio">
              <DateInput value={rotDate} onChange={setRotDate} />
            </Field>
            <Field label="Km no momento">
              <NumberInput value={rotKm} min={0} suffix="km" onChange={setRotKm} />
            </Field>
            <Field label="Observações" full>
              <TextArea rows={2} value={rotNotes} onInput={setRotNotes} />
            </Field>
          </div>
        </form>
      </Modal>

      {/* Modal Alinhamento e Balanceamento */}
      <Modal
        open={alignModalOpen}
        size="sm"
        title="Registrar Alinhamento / Balanceamento"
        onClose={() => setAlignModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAlignModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="tire-align-form" variant="primary" loading={savingAlign}>
              Salvar registro
            </Button>
          </>
        }
      >
        <form id="tire-align-form" class="stack" onSubmit={handleSaveAlignment}>
          <Field label="Serviço">
            <Select<TireEventKind>
              value={alignKind}
              onChange={setAlignKind}
              options={[
                { value: 'alinhamento_balanceamento', label: 'Alinhamento e balanceamento' },
                { value: 'alinhamento', label: 'Apenas alinhamento' },
                { value: 'balanceamento', label: 'Apenas balanceamento' },
              ]}
            />
          </Field>
          <Field label="Data">
            <DateInput value={alignDate} onChange={setAlignDate} />
          </Field>
          <Field label="Km no serviço">
            <NumberInput value={alignKm} min={0} suffix="km" onChange={setAlignKm} />
          </Field>
          <Field label="Oficina (opcional)">
            <TextInput value={alignWorkshop} onInput={setAlignWorkshop} placeholder="Ex.: Auto Center" />
          </Field>
          <Field label="Observações (opcional)">
            <TextArea rows={2} value={alignNotes} onInput={setAlignNotes} />
          </Field>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteEventTarget)}
        title="Excluir registro de pneus"
        message={`Deseja remover "${deleteEventTarget?.summary}" do histórico?`}
        confirmLabel="Excluir"
        onConfirm={async () => {
          if (deleteEventTarget) await deleteTireEvent(deleteEventTarget.id);
          setDeleteEventTarget(null);
        }}
        onCancel={() => setDeleteEventTarget(null)}
      />
    </div>
  );
}
