/**
 * Fuel Tracking, Real Consumption (`km/L`), Ethanol vs. Gasoline Calculator
 * and Consumption Anomaly Alert section (rendered inside Manutenção).
 */
import { useMemo, useState } from 'preact/hooks';
import { deleteFuelLogAtomic, newFuelLog, saveFuelLogAtomic } from '../db/repo';
import {
  FUEL_TYPE_OPTIONS,
  calculateEthanolVsGasoline,
  computeFuelConsumption,
  computeFuelStats,
  computePricePerLiterCents,
  detectConsumptionAnomaly,
  getFuelTypeLabel,
} from '../lib/fuel';
import { formatBRL, formatDate, formatKm, todayISO } from '../lib/utils';
import { useApp, useCollection } from '../state/hooks';
import type { Cents, FuelLog, FuelType } from '../types';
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
  MoneyInput,
  NumberInput,
  TextArea,
  TextInput,
  Toggle,
  Select,
} from './ui';

export function FuelSection() {
  const { vehicle } = useApp();
  const { showToast } = useToast();

  const fuelLogs = useCollection<FuelLog>('fuelLogs', vehicle.id);

  const computed = useMemo(() => computeFuelConsumption(fuelLogs), [fuelLogs]);
  const stats = useMemo(() => computeFuelStats(computed), [computed]);
  const anomaly = useMemo(() => detectConsumptionAnomaly(computed, 0.15), [computed]);

  // Ethanol vs. Gasoline calculator pump prices
  const [ethanolPumpPrice, setEthanolPumpPrice] = useState<Cents | null>(null);
  const [gasolinePumpPrice, setGasolinePumpPrice] = useState<Cents | null>(null);

  const comparison = useMemo(
    () =>
      calculateEthanolVsGasoline({
        ethanolAvgKmL: stats.avgByGroup.etanol,
        gasolineAvgKmL: stats.avgByGroup.gasolina,
        ethanolPriceCents: ethanolPumpPrice,
        gasolinePriceCents: gasolinePumpPrice,
      }),
    [stats.avgByGroup.etanol, stats.avgByGroup.gasolina, ethanolPumpPrice, gasolinePumpPrice],
  );

  // Fill-up modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<FuelLog | null>(null);
  const [draft, setDraft] = useState<FuelLog>(() => newFuelLog(vehicle.id));
  const [litersText, setLitersText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FuelLog | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openNew() {
    setEditing(null);
    setDraft(
      newFuelLog(vehicle.id, {
        date: todayISO(),
        mileageKm: vehicle.mileage ?? 0,
        fuelType: 'gasolina-comum',
        fullTank: true,
      }),
    );
    setLitersText('');
    setFormError(null);
    setModalOpen(true);
  }

  function openEdit(log: FuelLog) {
    setEditing(log);
    setDraft({ ...log });
    setLitersText(log.liters ? String(log.liters).replace('.', ',') : '');
    setFormError(null);
    setModalOpen(true);
  }

  const parsedLiters = useMemo(() => {
    const clean = litersText.trim().replace(',', '.');
    const n = Number(clean);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
  }, [litersText]);

  const previewPricePerLiter = useMemo(
    () => computePricePerLiterCents(draft.totalPaidCents, parsedLiters),
    [draft.totalPaidCents, parsedLiters],
  );

  async function handleSave(e: Event) {
    e.preventDefault();
    if (parsedLiters <= 0) {
      setFormError('Informe a quantidade de litros abastecida (ex.: 42,5).');
      return;
    }
    if (!Number.isInteger(draft.mileageKm) || draft.mileageKm < 0) {
      setFormError('Informe a quilometragem atual do painel.');
      return;
    }
    if (draft.totalPaidCents <= 0) {
      setFormError('Informe o valor total pago no abastecimento.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const res = await saveFuelLogAtomic({
        ...draft,
        liters: parsedLiters,
        date: draft.date || todayISO(),
      });
      setModalOpen(false);
      showToast(
        res.vehicleMileageUpdated
          ? 'Abastecimento salvo, despesa lançada e quilometragem atualizada!'
          : 'Abastecimento salvo e sincronizado com o Financeiro!',
        'success',
      );
    } catch (err) {
      setFormError((err as Error).message || 'Não foi possível salvar o abastecimento.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteFuelLogAtomic(deleteTarget.id);
      setDeleteTarget(null);
      showToast('Abastecimento e despesa vinculada removidos.', 'info');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div class="stack">
      <div class="row-wrap" style={{ justifyContent: 'space-between' }}>
        <p class="muted" style={{ margin: 0 }}>
          Cada abastecimento lança automaticamente o gasto em <strong>Financeiro → Combustível</strong> e mantém a quilometragem atualizada.
        </p>
        <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
          Registrar abastecimento
        </Button>
      </div>

      {anomaly && (
        <Alert tone="danger" title="Alerta de queda de consumo">
          {anomaly.message}
        </Alert>
      )}

      {/* Resumo de consumo */}
      <div class="fuel-kpi-grid">
        <div class="action-fin-card tone-accent">
          <span class="action-fin-label">Último consumo real</span>
          <strong class="action-fin-value tabular">
            {stats.latestKmL !== null ? `${stats.latestKmL.toFixed(2).replace('.', ',')} km/L` : '—'}
          </strong>
          <span class="action-fin-hint">Tanque cheio para tanque cheio</span>
        </div>
        <div class="action-fin-card tone-info">
          <span class="action-fin-label">Média Gasolina</span>
          <strong class="action-fin-value tabular">
            {stats.avgByGroup.gasolina !== null
              ? `${stats.avgByGroup.gasolina.toFixed(2).replace('.', ',')} km/L`
              : '—'}
          </strong>
          <span class="action-fin-hint">{stats.countByGroup.gasolina} medição(ões)</span>
        </div>
        <div class="action-fin-card tone-success">
          <span class="action-fin-label">Média Etanol</span>
          <strong class="action-fin-value tabular">
            {stats.avgByGroup.etanol !== null
              ? `${stats.avgByGroup.etanol.toFixed(2).replace('.', ',')} km/L`
              : '—'}
          </strong>
          <span class="action-fin-hint">{stats.countByGroup.etanol} medição(ões)</span>
        </div>
        <div class="action-fin-card tone-warning">
          <span class="action-fin-label">Total em combustível</span>
          <strong class="action-fin-value tabular">{formatBRL(stats.totalSpentCents)}</strong>
          <span class="action-fin-hint">{stats.totalLiters.toFixed(1).replace('.', ',')} L acumulados</span>
        </div>
      </div>

      {/* Calculadora real Etanol x Gasolina */}
      <Card
        title="Calculadora Etanol x Gasolina"
        subtitle={
          comparison.usedRealRatio
            ? 'Usa a proporção real medida nos abastecimentos do seu carro.'
            : 'Estimativa inicial de 70% até haver médias reais dos dois combustíveis.'
        }
        icon="chart"
        actions={
          <Badge tone={comparison.usedRealRatio ? 'success' : 'warning'}>
            {comparison.usedRealRatio
              ? `Proporção real: ${(comparison.ratio * 100).toFixed(1).replace('.', ',')}%`
              : 'Estimativa inicial: 70%'}
          </Badge>
        }
      >
        <div class="stack">
          <div class="form-grid">
            <Field label="Preço do Etanol na bomba (R$/L)">
              <MoneyInput
                value={ethanolPumpPrice}
                onChange={setEthanolPumpPrice}
                placeholder="Ex.: 3,99"
              />
            </Field>
            <Field label="Preço da Gasolina na bomba (R$/L)">
              <MoneyInput
                value={gasolinePumpPrice}
                onChange={setGasolinePumpPrice}
                placeholder="Ex.: 5,89"
              />
            </Field>
          </div>
          <Alert
            tone={
              comparison.winner === 'etanol'
                ? 'success'
                : comparison.winner === 'gasolina'
                  ? 'info'
                  : 'warning'
            }
          >
            {comparison.explanation}
          </Alert>
        </div>
      </Card>

      {/* Histórico de abastecimentos */}
      <Card title={`Abastecimentos registrados (${computed.length})`} icon="oil">
        {computed.length === 0 ? (
          <EmptyState
            icon="oil"
            title="Nenhum abastecimento registrado"
            text="Registre dois tanques cheios seguidos para ver o consumo real em km/L e calibrar a calculadora Etanol x Gasolina."
            action={
              <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
                Registrar primeiro abastecimento
              </Button>
            }
          />
        ) : (
          <div class="item-list">
            {computed.map(({ log, kmPerLiter, distanceKm }) => (
              <div class="item-row" key={log.id}>
                <div class="item-row-main">
                  <div class="item-row-title">
                    <span>{getFuelTypeLabel(log.fuelType)}</span>
                    {kmPerLiter !== null ? (
                      <Badge tone="success">{kmPerLiter.toFixed(2).replace('.', ',')} km/L</Badge>
                    ) : log.fullTank ? (
                      <Badge tone="neutral">Base tanque cheio</Badge>
                    ) : (
                      <Badge tone="warning">Tanque parcial</Badge>
                    )}
                  </div>
                  <div class="item-row-sub tabular">
                    {formatDate(log.date)} · {formatKm(log.mileageKm)} · {log.liters.toFixed(2).replace('.', ',')} L ·{' '}
                    {formatBRL(log.pricePerLiterCents)}/L
                    {distanceKm !== null ? ` · ${distanceKm} km rodados` : ''}
                    {log.station ? ` · ${log.station}` : ''}
                  </div>
                </div>
                <div class="row-wrap">
                  <strong class="money tabular">{formatBRL(log.totalPaidCents)}</strong>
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

      {/* Modal Adicionar / Editar Abastecimento */}
      <Modal
        open={modalOpen}
        size="md"
        title={editing ? 'Editar abastecimento' : 'Registrar abastecimento'}
        subtitle="Sincronizado automaticamente com Financeiro e quilometragem do veículo."
        onClose={() => !saving && setModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" form="fuel-log-form" icon="save" loading={saving}>
              Salvar abastecimento
            </Button>
          </>
        }
      >
        <form id="fuel-log-form" class="stack" onSubmit={handleSave}>
          {formError && <Alert tone="danger">{formError}</Alert>}
          <div class="form-grid">
            <Field label="Data">
              <DateInput value={draft.date} onChange={(date) => setDraft((d) => ({ ...d, date }))} />
            </Field>
            <Field label="Quilometragem no painel">
              <NumberInput
                value={draft.mileageKm}
                onChange={(v) => setDraft((d) => ({ ...d, mileageKm: v ?? 0 }))}
                min={0}
                step={1}
                suffix="km"
              />
            </Field>
            <Field label="Combustível">
              <Select<FuelType>
                value={draft.fuelType}
                onChange={(v) => setDraft((d) => ({ ...d, fuelType: v || 'gasolina-comum' }))}
                options={FUEL_TYPE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>
            <Field label="Litros abastecidos">
              <TextInput
                value={litersText}
                onInput={setLitersText}
                placeholder="Ex.: 42,50"
                inputMode="decimal"
              />
            </Field>
            <Field label="Valor total pago (R$)">
              <MoneyInput
                value={draft.totalPaidCents || null}
                onChange={(v) => setDraft((d) => ({ ...d, totalPaidCents: v ?? 0 }))}
                placeholder="Ex.: 249,90"
              />
            </Field>
            <Field label="Preço por litro (calculado)">
              <div class="computed-total money tabular">
                {previewPricePerLiter > 0 ? `${formatBRL(previewPricePerLiter)}/L` : '—'}
              </div>
            </Field>
            <Field label="Posto (opcional)" full>
              <TextInput
                value={draft.station}
                onInput={(station) => setDraft((d) => ({ ...d, station }))}
                placeholder="Ex.: Posto Ipiranga Av. Brasil"
              />
            </Field>
            <Field full>
              <Toggle
                checked={draft.fullTank}
                onChange={(fullTank) => setDraft((d) => ({ ...d, fullTank }))}
                label="Tanque cheio"
                hint="Necessário para calcular o consumo real (km/L). Abastecimentos parciais são somados até o próximo tanque cheio."
              />
            </Field>
            <Field label="Observações (opcional)" full>
              <TextArea
                rows={2}
                value={draft.notes}
                onInput={(notes) => setDraft((d) => ({ ...d, notes }))}
                placeholder="Trajeto urbano/estrada, ar-condicionado ligado, etc."
              />
            </Field>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Excluir abastecimento?"
        message="A despesa vinculada em Financeiro também será removida automaticamente."
        confirmLabel="Excluir"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
