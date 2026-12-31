import { useEffect, useMemo, useState } from 'preact/hooks';
import { MAINTENANCE_TYPE, REMINDER_SOURCE, labelOf } from '../data/options';
import { getByVehicle } from '../db/idb';
import {
  activatePreventiveStarterPack,
  deleteMaintenance,
  deleteReminder,
  newExpense,
  newMaintenance,
  newMediaComparison,
  newReminder,
  saveExpense,
  saveMaintenance,
  saveMediaComparison,
  saveProjectItem,
  saveReminder,
} from '../db/repo';
import { findBeforeMediaForInspection } from '../lib/gallery';
import { addMediaFiles } from '../services/media';
import {
  buildPreventiveStarterPack,
  evaluateReminder,
  filterAndSortMaintenance,
  findDuplicateReminder,
  sortEvaluatedReminders,
  validateMaintenance,
  type MaintenanceValidationErrors,
  type PreventiveStarterDraft,
  type ReminderDueStatus,
} from '../lib/project-maintenance';
import { formatBRL, formatDate, formatKm, maintenanceTotalCents, todayISO } from '../lib/utils';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  Expense,
  FuelLog,
  InspectionItem,
  MaintenanceLogEntry,
  MaintenanceRecord,
  MaintenanceStatus,
  MaintenanceType,
  MediaRecord,
  ProjectItem,
  Reminder,
  ReminderSource,
  TireEventRecord,
  TireRecord,
} from '../types';
import { FuelSection } from '../components/FuelSection';
import { TiresSection } from '../components/TiresSection';
import { useSearchHighlight } from '../lib/scroll-highlight';
import { Icon } from '../components/Icon';
import { MediaAttachments } from '../components/MediaAttachments';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DateInput,
  EmptyState,
  Field,
  Modal,
  MoneyInput,
  NumberInput,
  PageHeader,
  SearchInput,
  Select,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';

function reminderTone(status: ReminderDueStatus): 'danger' | 'warning' | 'success' | 'muted' {
  if (status === 'atrasado') return 'danger';
  if (status === 'proximo') return 'warning';
  if (status === 'em-dia') return 'success';
  return 'muted';
}

function reminderLabel(status: ReminderDueStatus): string {
  if (status === 'atrasado') return 'Atrasado';
  if (status === 'proximo') return 'Próximo';
  if (status === 'em-dia') return 'Em dia';
  return 'Sem base';
}

export function MaintenancePage({ routeParts, query }: { routeParts: string[]; query: URLSearchParams }) {
  const sub = routeParts[1] || '';
  const { vehicle, settings } = useApp();

  const records = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const maintenanceLogs = useCollection<MaintenanceLogEntry>('maintenanceLogs', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);

  if (sub === 'novo') {
    const projectId = query.get('projectId') || '';
    const inspectionId = query.get('inspectionId') || '';
    const reminderId = query.get('reminderId') || '';
    const rem = reminderId ? reminders.find((r) => r.id === reminderId) : undefined;
    const insp = inspectionId ? inspectionItems.find((i) => i.id === inspectionId) : undefined;

    const initial = newMaintenance(vehicle.id, {
      type: rem?.type || 'revisao',
      component: rem?.component || insp?.name || '',
      description: rem?.title || (insp ? `Manutenção: ${insp.name}` : ''),
      mileage: vehicle.mileage,
      reminderId,
      inspectionItemId: inspectionId,
      projectItemId: projectId,
    });

    return (
      <MaintenanceEditor
        isNew
        initial={initial}
        reminders={reminders}
        inspectionItems={inspectionItems}
        projectItems={projectItems}
      />
    );
  }

  if (sub) {
    const rec = records.find((m) => m.id === sub);
    if (!rec) {
      return (
        <>
          <PageHeader title="Manutenção" back="#/manutencao" icon="wrench" />
          <EmptyState
            icon="search"
            title="Registro não encontrado"
            text="Esta manutenção pode ter sido removida."
            action={
              <a class="btn btn-primary btn-sm" href="#/manutencao">
                Voltar à Manutenção
              </a>
            }
          />
        </>
      );
    }
    return (
      <MaintenanceEditor
        isNew={false}
        initial={rec}
        reminders={reminders}
        inspectionItems={inspectionItems}
        projectItems={projectItems}
      />
    );
  }

  const initialTab: 'historico' | 'lembretes' | 'abastecimento' | 'pneus' =
    query.get('tab') === 'lembretes'
      ? 'lembretes'
      : query.get('tab') === 'abastecimento'
        ? 'abastecimento'
        : query.get('tab') === 'pneus'
          ? 'pneus'
          : 'historico';

  return (
    <MaintenanceOverview
      initialTab={initialTab}
      query={query}
      records={records}
      maintenanceLogs={maintenanceLogs}
      reminders={reminders}
      currentKm={vehicle.mileage}
      leadDays={settings.reminderLeadDays}
      leadKm={settings.reminderLeadKm}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Visão geral com abas: Histórico e planejadas | Lembretes            */
/* ------------------------------------------------------------------ */

function MaintenanceOverview({
  initialTab,
  query,
  records,
  maintenanceLogs,
  reminders,
  currentKm,
  leadDays,
  leadKm,
}: {
  initialTab: 'historico' | 'lembretes' | 'abastecimento' | 'pneus';
  query: URLSearchParams;
  records: MaintenanceRecord[];
  maintenanceLogs: MaintenanceLogEntry[];
  reminders: Reminder[];
  currentKm: number | null;
  leadDays: number;
  leadKm: number;
}) {
  const { vehicle } = useApp();
  const fuelLogs = useCollection<FuelLog>('fuelLogs', vehicle.id);
  const tires = useCollection<TireRecord>('tires', vehicle.id);
  const tireEvents = useCollection<TireEventRecord>('tireEvents', vehicle.id);
  const [tab, setTab] = useState<'historico' | 'lembretes' | 'abastecimento' | 'pneus'>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  useSearchHighlight(query);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<MaintenanceType | ''>('');
  const [statusFilter, setStatusFilter] = useState<MaintenanceStatus | ''>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Lembretes
  const [remModalOpen, setRemModalOpen] = useState(false);
  const [remDraft, setRemDraft] = useState<Reminder | null>(null);
  const [remError, setRemError] = useState<string | null>(null);
  const [dupRemConfirm, setDupRemConfirm] = useState<Reminder | null>(null);
  const [savingRem, setSavingRem] = useState(false);

  const [rescheduleTarget, setRescheduleTarget] = useState<Reminder | null>(null);
  const [reschDate, setReschDate] = useState('');
  const [reschKm, setReschKm] = useState<number | null>(null);

  const [completeTarget, setCompleteTarget] = useState<Reminder | null>(null);
  const [compDate, setCompDate] = useState(todayISO());
  const [compKm, setCompKm] = useState<number | null>(currentKm);

  const [deleteRemTarget, setDeleteRemTarget] = useState<Reminder | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'info' | 'warning' | 'danger'; text: string } | null>(null);

  const filteredRecords = useMemo(
    () => filterAndSortMaintenance(records, { query: search, type: typeFilter, status: statusFilter, fromDate, toDate }),
    [records, search, typeFilter, statusFilter, fromDate, toDate],
  );

  const evaluatedReminders = useMemo(
    () =>
      sortEvaluatedReminders(
        reminders.map((r) => evaluateReminder(r, currentKm, { reminderLeadDays: leadDays, reminderLeadKm: leadKm })),
      ),
    [reminders, currentKm, leadDays, leadKm],
  );

  const activeReminders = evaluatedReminders.filter((e) => e.reminder.active);
  const overdueCount = activeReminders.filter((e) => e.status === 'atrasado').length;
  const dueSoonCount = activeReminders.filter((e) => e.status === 'proximo').length;

  function openNewReminder() {
    setRemDraft(newReminder(vehicle.id));
    setRemError(null);
    setDupRemConfirm(null);
    setRemModalOpen(true);
  }

  function openEditReminder(r: Reminder) {
    setRemDraft({ ...r });
    setRemError(null);
    setDupRemConfirm(null);
    setRemModalOpen(true);
  }

  async function saveReminderConfirmed(allowDup = false) {
    if (!remDraft) return;
    if (!remDraft.title.trim()) {
      setRemError('Informe o título do lembrete.');
      return;
    }
    if (!allowDup) {
      const dup = findDuplicateReminder(reminders, remDraft);
      if (dup) {
        setDupRemConfirm(dup);
        return;
      }
    }
    setSavingRem(true);
    setRemError(null);
    try {
      await saveReminder({
        ...remDraft,
        title: remDraft.title.trim(),
        component: (remDraft.component || '').trim(),
      });
      setRemModalOpen(false);
      setRemDraft(null);
      setDupRemConfirm(null);
      setFeedback({ tone: 'success', text: 'Lembrete salvo localmente.' });
    } catch (err) {
      setRemError((err as Error).message || 'Falha ao salvar lembrete.');
    } finally {
      setSavingRem(false);
    }
  }

  async function handleConfirmReschedule() {
    if (!rescheduleTarget) return;
    await saveReminder({
      ...rescheduleTarget,
      nextDueDate: reschDate,
      nextDueKm: reschKm,
      active: true,
    });
    setRescheduleTarget(null);
    setFeedback({ tone: 'success', text: `Lembrete "${rescheduleTarget.title}" reagendado.` });
  }

  // Pacote inicial de manutenção preventiva (quando não há lembretes cadastrados)
  const [starterDrafts, setStarterDrafts] = useState<PreventiveStarterDraft[]>(() =>
    buildPreventiveStarterPack(vehicle),
  );
  const [starterExpanded, setStarterExpanded] = useState(false);
  const [activatingStarter, setActivatingStarter] = useState(false);

  useEffect(() => {
    setStarterDrafts(buildPreventiveStarterPack(vehicle));
  }, [vehicle.id, vehicle.timingSystem]);

  async function handleActivateStarterPack() {
    const selected = starterDrafts.filter((d) => d.included);
    if (selected.length === 0) return;
    setActivatingStarter(true);
    try {
      const created = await activatePreventiveStarterPack(vehicle.id, selected);
      setFeedback({
        tone: 'success',
        text: `Pacote preventivo ativado com ${created.length} lembrete(s). Itens com histórico desconhecido já ficam sinalizados até o 1º registro.`,
      });
      setTab('lembretes');
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível ativar o pacote preventivo.',
      });
    } finally {
      setActivatingStarter(false);
    }
  }

  function updateStarterDraft(key: string, patch: Partial<PreventiveStarterDraft>) {
    setStarterDrafts((prev) =>
      prev.map((d) => (d.key === key ? { ...d, ...patch } : d)),
    );
  }

  async function handleConfirmCompleteReminder() {
    if (!completeTarget) return;
    await saveReminder({
      ...completeTarget,
      lastDate: compDate || todayISO(),
      lastKm: compKm ?? completeTarget.lastKm,
      nextDueDate: '',
      nextDueKm: null,
      unknownHistory: false,
      completedAt: compDate || todayISO(),
    });
    const rid = completeTarget.id;
    setCompleteTarget(null);
    setFeedback({
      tone: 'success',
      text: `Lembrete concluído e atualizado. Se quiser registrar peças e oficina, use "#/manutencao/novo?reminderId=${rid}" no botão "+ Registrar manutenção".`,
    });
  }

  const starterSelectedCount = starterDrafts.filter((d) => d.included).length;
  const starterPackCard =
    reminders.length === 0 ? (
      <Card
        class="mb starter-pack-card"
        title="Pacote inicial de manutenção preventiva"
        subtitle={
          vehicle.timingSystem === 'chain'
            ? 'Adaptado para motor com corrente de comando. Ative os lembretes essenciais com um toque.'
            : 'Adaptado para motor com correia dentada. Ative os lembretes essenciais com um toque.'
        }
        icon="clock"
        actions={
          <Button
            variant="primary"
            size="sm"
            icon="checkCircle"
            loading={activatingStarter}
            disabled={starterSelectedCount === 0}
            onClick={() => void handleActivateStarterPack()}
          >
            Ativar pacote preventivo ({starterSelectedCount} itens)
          </Button>
        }
      >
        <div class="stack">
          <div class="row-wrap">
            {starterDrafts.map((d) => (
              <Badge key={d.key} tone={d.unknownHistory ? 'warning' : 'success'}>
                {d.title}
              </Badge>
            ))}
          </div>

          <p class="muted" style={{ margin: 0, fontSize: '12.5px' }}>
            {vehicle.mileage !== null
              ? `Quilometragem atual do veículo: ${formatKm(vehicle.mileage)}. `
              : ''}
            Itens marcados como <strong>"Desconheço o histórico"</strong> permanecem em alerta
            imediato até você registrar a primeira manutenção.
          </p>

          <div>
            <Button
              variant="secondary"
              size="sm"
              icon={starterExpanded ? 'chevronUp' : 'chevronDown'}
              onClick={() => setStarterExpanded((v) => !v)}
            >
              {starterExpanded
                ? 'Ocultar datas e quilometragem'
                : 'Personalizar datas e quilometragem'}
            </Button>
          </div>

          {starterExpanded && (
            <div class="starter-pack-list">
              {starterDrafts.map((d) => (
                <div class="starter-pack-item" key={d.key}>
                  <div class="starter-pack-item-head">
                    <div class="starter-pack-item-info">
                      <Checkbox
                        checked={d.included}
                        onChange={(v) => updateStarterDraft(d.key, { included: v })}
                        label={d.title}
                      />
                      <div class="starter-pack-item-meta">
                        Referência editável: a cada {d.intervalMonths} meses
                        {d.intervalKm ? ` ou ${formatKm(d.intervalKm)}` : ''}
                      </div>
                    </div>
                    <Toggle
                      checked={d.unknownHistory}
                      onChange={(v) =>
                        updateStarterDraft(d.key, {
                          unknownHistory: v,
                          ...(v ? { lastDate: '', lastKm: null } : {}),
                        })
                      }
                      label="Desconheço o histórico"
                    />
                  </div>
                  {!d.unknownHistory && d.included && (
                    <div class="starter-pack-fields">
                      <Field label="Data da última troca">
                        <DateInput
                          value={d.lastDate}
                          onChange={(v) =>
                            updateStarterDraft(d.key, { lastDate: v, unknownHistory: false })
                          }
                        />
                      </Field>
                      <Field label="Quilometragem na última troca">
                        <NumberInput
                          value={d.lastKm}
                          onChange={(v) =>
                            updateStarterDraft(d.key, { lastKm: v, unknownHistory: false })
                          }
                          min={0}
                          step={1}
                          suffix="km"
                        />
                      </Field>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    ) : null;

  const hasFilters = !!(search.trim() || typeFilter || statusFilter || fromDate || toDate);

  return (
    <>
      <PageHeader
        icon="wrench"
        title="Manutenção"
        subtitle="Histórico de serviços concluídos, manutenções planejadas e lembretes configurados por você."
        actions={
          <div class="row-wrap">
            <Button variant="secondary" size="sm" icon="clock" onClick={openNewReminder}>
              Novo lembrete
            </Button>
            <a class="btn btn-primary btn-sm" href="#/manutencao/novo">
              <Icon name="plus" size={16} />
              <span>Registrar manutenção</span>
            </a>
          </div>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        class="mb"
        tabs={[
          {
            value: 'historico',
            label: 'Histórico e planejadas',
            icon: 'history',
            count: records.length + maintenanceLogs.length,
          },
          { value: 'lembretes', label: 'Lembretes', icon: 'clock', count: activeReminders.length },
          { value: 'abastecimento', label: 'Abastecimento', icon: 'oil', count: fuelLogs.length },
          { value: 'pneus', label: 'Pneus e alinhamento', icon: 'tire', count: tires.length || tireEvents.length },
        ]}
      />

      {tab === 'pneus' ? (
        <TiresSection />
      ) : tab === 'abastecimento' ? (
        <FuelSection />
      ) : tab === 'historico' ? (
        <>
          {starterPackCard}
          {maintenanceLogs.length > 0 && (
            <Card
              class="mb"
              title={`Concluídos pelo Plano de Ação (${maintenanceLogs.length})`}
              subtitle="Registros imutáveis gerados automaticamente ao concluir tarefas do Plano de Ação."
              icon="checkCircle"
            >
              <div class="maint-log-list">
                {[...maintenanceLogs]
                  .sort((a, b) => (a.doneAt < b.doneAt ? 1 : -1))
                  .map((entry) => (
                    <div key={entry.id} class="maint-log-row">
                      <div class="maint-log-main">
                        <div class="row-wrap">
                          <strong>{entry.title}</strong>
                          <Badge tone="success">Concluído</Badge>
                          <Badge tone="muted">{entry.category}</Badge>
                        </div>
                        <div class="maint-log-meta">
                          <span>Data: {formatDate(entry.doneAt)}</span>
                          {entry.mileageKm !== null && <span>{formatKm(entry.mileageKm)}</span>}
                          {entry.workshopName && <span>Oficina: {entry.workshopName}</span>}
                        </div>
                        {entry.notes && (
                          <p class="muted" style={{ margin: '2px 0 0', fontSize: '12.5px' }}>
                            {entry.notes}
                          </p>
                        )}
                      </div>
                      <strong class="tabular">{formatBRL(entry.totalPaid)}</strong>
                    </div>
                  ))}
              </div>
            </Card>
          )}
          <div class="toolbar insp-toolbar">
            <SearchInput value={search} onInput={setSearch} placeholder="Buscar serviço, peça, oficina…" />
            <Select
              value={typeFilter}
              onChange={setTypeFilter}
              placeholder="Todas as categorias"
              options={MAINTENANCE_TYPE.map((o) => ({ value: o.value, label: o.label }))}
              aria-label="Filtrar por categoria"
            />
            <Select
              value={statusFilter}
              onChange={setStatusFilter}
              placeholder="Todos os tipos"
              options={[
                { value: 'concluida', label: 'Concluídas' },
                { value: 'planejada', label: 'Planejadas' },
              ]}
              aria-label="Filtrar por status"
            />
            <div class="date-range-inline" role="group" aria-label="Filtrar por período">
              <label class="date-range-field">
                <span class="date-range-label">De</span>
                <DateInput value={fromDate} onChange={setFromDate} aria-label="Data inicial" />
              </label>
              <label class="date-range-field">
                <span class="date-range-label">Até</span>
                <DateInput value={toDate} onChange={setToDate} aria-label="Data final" />
              </label>
            </div>
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                icon="x"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('');
                  setStatusFilter('');
                  setFromDate('');
                  setToDate('');
                }}
              >
                Limpar
              </Button>
            )}
          </div>

          <Card padded={false}>
            {filteredRecords.length === 0 ? (
              <EmptyState
                icon="wrench"
                title={records.length === 0 ? 'Nenhuma manutenção registrada' : 'Nenhum serviço encontrado'}
                text={
                  records.length === 0
                    ? 'Registre trocas de óleo, filtros, freios, pneus e revisões realizadas ou agendadas.'
                    : 'Ajuste os filtros de categoria, status ou período.'
                }
                action={
                  records.length === 0 ? (
                    <a class="btn btn-primary btn-sm" href="#/manutencao/novo">
                      Registrar primeira manutenção
                    </a>
                  ) : undefined
                }
              />
            ) : (
              <div class="insp-item-table">
                {filteredRecords.map((m) => {
                  const total = maintenanceTotalCents(m);
                  const isPlanned = m.status === 'planejada';
                  return (
                    <a class="insp-item-row item-row-link" href={`#/manutencao/${m.id}`} key={m.id}>
                      <div class="insp-item-main">
                        <div class="insp-item-title">
                          <span>{m.description || m.component || labelOf(MAINTENANCE_TYPE, m.type)}</span>
                          <Badge tone={isPlanned ? 'info' : 'success'}>
                            {isPlanned ? 'Planejada' : 'Concluída'}
                          </Badge>
                          <Badge tone="neutral">{labelOf(MAINTENANCE_TYPE, m.type)}</Badge>
                        </div>
                        <div class="insp-item-meta tabular">
                          <span>{formatDate(m.date)}</span>
                          {m.mileage !== null && <span>· {formatKm(m.mileage)}</span>}
                          {m.component && <span>· {m.component}</span>}
                          {m.provider && <span>· {m.provider}</span>}
                        </div>
                      </div>
                      <div class="item-row-end">
                        <strong class="money">{total !== null ? formatBRL(total) : '—'}</strong>
                        <Icon name="right" size={16} class="muted" />
                      </div>
                    </a>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      ) : (
        <div class="stack">
          {starterPackCard}
          <Alert tone="info" title="Intervalos sob seu controle">
            O Classic Garage <strong>não inventa intervalos oficiais do fabricante</strong>. Informe
            a periodicidade conforme o manual do proprietário, seu mecânico ou sua preferência.
          </Alert>

          <div class="row-wrap">
            <Badge tone="danger">{overdueCount} atrasado(s)</Badge>
            <Badge tone="warning">{dueSoonCount} próximo(s)</Badge>
            <Badge tone="neutral">{reminders.filter((r) => !r.active).length} pausado(s)</Badge>
          </div>

          <Card padded={false}>
            {evaluatedReminders.length === 0 ? (
              <EmptyState
                icon="clock"
                title="Nenhum lembrete configurado"
                text="Crie lembretes por data, quilometragem ou ambos para acompanhar revisões e trocas."
                action={
                  <Button variant="primary" size="sm" icon="plus" onClick={openNewReminder}>
                    Criar primeiro lembrete
                  </Button>
                }
              />
            ) : (
              <div class="insp-item-table">
                {evaluatedReminders.map(({ reminder, status, nextDate, daysLeft, nextKm, kmLeft }) => (
                  <div class="insp-item-row" key={reminder.id}>
                    <div class="insp-item-main">
                      <div class="insp-item-title">
                        <span>{reminder.title}</span>
                        {reminder.active ? (
                          <Badge tone={reminderTone(status)}>{reminderLabel(status)}</Badge>
                        ) : (
                          <Badge tone="muted">Pausado</Badge>
                        )}
                        <Badge tone="neutral">{labelOf(REMINDER_SOURCE, reminder.source)}</Badge>
                      </div>
                      <div class="insp-item-meta tabular">
                        <span>{labelOf(MAINTENANCE_TYPE, reminder.type)}</span>
                        {reminder.intervalMonths && <span>· a cada {reminder.intervalMonths} mês(es)</span>}
                        {reminder.intervalKm && <span>· a cada {formatKm(reminder.intervalKm)}</span>}
                        {nextDate && (
                          <span>
                            · próxima data: {formatDate(nextDate)} ({daysLeft !== null && daysLeft < 0 ? `${Math.abs(daysLeft)}d atraso` : `em ${daysLeft}d`})
                          </span>
                        )}
                        {nextKm !== null && (
                          <span>
                            · próxima km: {formatKm(nextKm)}
                            {kmLeft !== null ? (kmLeft < 0 ? ` (${formatKm(Math.abs(kmLeft))} acima)` : ` (faltam ${formatKm(kmLeft)})`) : ''}
                          </span>
                        )}
                        {!nextDate && nextKm === null && (
                          <span class={reminder.unknownHistory ? 'text-danger' : 'muted'}>
                            {reminder.unknownHistory
                              ? '· histórico desconhecido — alerta ativo até o 1º registro'
                              : '· falta informar última data/km ou intervalo'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div class="row-wrap">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="check"
                        onClick={() => {
                          setCompleteTarget(reminder);
                          setCompDate(todayISO());
                          setCompKm(currentKm);
                        }}
                      >
                        Concluir
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="calendar"
                        onClick={() => {
                          setRescheduleTarget(reminder);
                          setReschDate(reminder.nextDueDate || nextDate || '');
                          setReschKm(reminder.nextDueKm ?? nextKm ?? null);
                        }}
                      >
                        Reagendar
                      </Button>
                      <Button variant="ghost" size="sm" icon="edit" onClick={() => openEditReminder(reminder)}>
                        Editar
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="trash"
                        onClick={() => setDeleteRemTarget(reminder)}
                      >
                        Excluir
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Modal criar/editar lembrete */}
      <Modal
        open={remModalOpen && !!remDraft}
        size="md"
        title={remDraft && reminders.some((r) => r.id === remDraft.id) ? 'Editar lembrete' : 'Novo lembrete'}
        subtitle="Configure por data, quilometragem ou ambos."
        onClose={() => {
          setRemModalOpen(false);
          setDupRemConfirm(null);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemModalOpen(false)}>
              Cancelar
            </Button>
            {dupRemConfirm ? (
              <Button variant="primary" loading={savingRem} onClick={() => saveReminderConfirmed(true)}>
                Salvar mesmo assim
              </Button>
            ) : (
              <Button variant="primary" icon="save" loading={savingRem} onClick={() => saveReminderConfirmed(false)}>
                Salvar lembrete
              </Button>
            )}
          </>
        }
      >
        {remDraft && (
          <div class="stack">
            {remError && <Alert tone="danger">{remError}</Alert>}
            {dupRemConfirm && (
              <Alert tone="warning" title="Lembrete parecido já existe">
                Já existe um lembrete ativo para esta categoria: <strong>{dupRemConfirm.title}</strong>.
                Confirme apenas se realmente quiser manter dois lembretes.
              </Alert>
            )}
            <div class="form-grid">
              <Field label="Título" full>
                <TextInput
                  value={remDraft.title}
                  onInput={(v) => setRemDraft({ ...remDraft, title: v })}
                  placeholder="Ex.: Troca de óleo e filtro"
                  autoFocus
                />
              </Field>
              <Field label="Categoria">
                <Select
                  value={remDraft.type}
                  onChange={(v) => setRemDraft({ ...remDraft, type: v })}
                  options={MAINTENANCE_TYPE.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Componente (opcional)">
                <TextInput
                  value={remDraft.component || ''}
                  onInput={(v) => setRemDraft({ ...remDraft, component: v })}
                  placeholder="Ex.: Óleo 5W30"
                />
              </Field>
              <Field label="Intervalo em meses (opcional)">
                <NumberInput
                  value={remDraft.intervalMonths}
                  onChange={(v) => setRemDraft({ ...remDraft, intervalMonths: v })}
                  min={1}
                  step={1}
                  suffix="meses"
                />
              </Field>
              <Field label="Intervalo em km (opcional)">
                <NumberInput
                  value={remDraft.intervalKm}
                  onChange={(v) => setRemDraft({ ...remDraft, intervalKm: v })}
                  min={100}
                  step={500}
                  suffix="km"
                />
              </Field>
              <Field full>
                <Toggle
                  checked={Boolean(remDraft.unknownHistory)}
                  onChange={(v) =>
                    setRemDraft({
                      ...remDraft,
                      unknownHistory: v,
                      ...(v ? { lastDate: '', lastKm: null } : {}),
                    })
                  }
                  label="Desconheço o histórico"
                  hint="Mantém o alerta ativo imediatamente até você registrar a primeira manutenção deste item."
                />
              </Field>
              <Field label="Última realização (data)">
                <DateInput
                  value={remDraft.lastDate}
                  onChange={(v) =>
                    setRemDraft({ ...remDraft, lastDate: v, unknownHistory: v ? false : remDraft.unknownHistory })
                  }
                />
              </Field>
              <Field label="Última realização (km)">
                <NumberInput
                  value={remDraft.lastKm}
                  onChange={(v) =>
                    setRemDraft({
                      ...remDraft,
                      lastKm: v,
                      unknownHistory: v !== null ? false : remDraft.unknownHistory,
                    })
                  }
                  min={0}
                  step={1}
                  suffix="km"
                />
              </Field>
              <Field label="Origem do intervalo" full>
                <Select<ReminderSource>
                  value={remDraft.source}
                  onChange={(v) => setRemDraft({ ...remDraft, source: v })}
                  options={REMINDER_SOURCE.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Referência / fonte (opcional)" full>
                <TextInput
                  value={remDraft.sourceNote}
                  onInput={(v) => setRemDraft({ ...remDraft, sourceNote: v })}
                  placeholder="Ex.: Manual do proprietário pág. X ou oficina Y"
                />
              </Field>
              <Field full>
                <Toggle
                  checked={remDraft.active}
                  onChange={(v) => setRemDraft({ ...remDraft, active: v })}
                  label="Lembrete ativo"
                  hint="Lembretes pausados não entram nos alertas do Dashboard."
                />
              </Field>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal reagendar */}
      <Modal
        open={!!rescheduleTarget}
        size="sm"
        title="Reagendar lembrete"
        subtitle={rescheduleTarget?.title}
        onClose={() => setRescheduleTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRescheduleTarget(null)}>
              Cancelar
            </Button>
            <Button variant="primary" icon="calendar" onClick={handleConfirmReschedule}>
              Salvar nova previsão
            </Button>
          </>
        }
      >
        <div class="stack">
          <Field label="Próxima data prevista (opcional)">
            <DateInput value={reschDate} onChange={setReschDate} />
          </Field>
          <Field label="Próxima quilometragem prevista (opcional)">
            <NumberInput value={reschKm} onChange={setReschKm} min={0} step={1} suffix="km" />
          </Field>
        </div>
      </Modal>

      {/* Modal concluir lembrete */}
      <Modal
        open={!!completeTarget}
        size="sm"
        title="Concluir lembrete"
        subtitle={completeTarget?.title}
        onClose={() => setCompleteTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCompleteTarget(null)}>
              Cancelar
            </Button>
            <Button variant="primary" icon="check" onClick={handleConfirmCompleteReminder}>
              Marcar realizado
            </Button>
          </>
        }
      >
        <div class="stack">
          <p class="muted">
            Isso atualiza a última data e quilometragem do lembrete para o próximo ciclo.
            Nenhuma despesa será criada automaticamente.
          </p>
          <Field label="Data realizada">
            <DateInput value={compDate} onChange={setCompDate} />
          </Field>
          <Field label="Quilometragem no serviço">
            <NumberInput value={compKm} onChange={setCompKm} min={0} step={1} suffix="km" />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={!!deleteRemTarget}
        title={`Excluir lembrete "${deleteRemTarget?.title || ''}"?`}
        message="Os registros históricos de manutenção já realizados não serão excluídos."
        confirmLabel="Excluir lembrete"
        onCancel={() => setDeleteRemTarget(null)}
        onConfirm={async () => {
          if (!deleteRemTarget) return;
          await deleteReminder(deleteRemTarget.id);
          setDeleteRemTarget(null);
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Editor / detalhe de registro de manutenção                          */
/* ------------------------------------------------------------------ */

function MaintenanceEditor({
  isNew,
  initial,
  reminders,
  inspectionItems,
  projectItems,
}: {
  isNew: boolean;
  initial: MaintenanceRecord;
  reminders: Reminder[];
  inspectionItems: InspectionItem[];
  projectItems: ProjectItem[];
}) {
  const [draft, setDraft] = useState<MaintenanceRecord>(initial);
  const [errors, setErrors] = useState<MaintenanceValidationErrors>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [completeProjectAsk, setCompleteProjectAsk] = useState<ProjectItem | null>(null);
  const [alsoLogExpense, setAlsoLogExpense] = useState(false);
  const expenses = useCollection<Expense>('expenses', initial.vehicleId);
  const linkedExpense = useMemo(
    () => expenses.find((e) => e.maintenanceId === draft.id),
    [expenses, draft.id],
  );

  useEffect(() => {
    setDraft(initial);
    setErrors({});
  }, [initial.id, initial.updatedAt]);

  function patch<K extends keyof MaintenanceRecord>(key: K, val: MaintenanceRecord[K]) {
    setDraft((d) => ({ ...d, [key]: val }));
    setFeedback(null);
  }

  const computedTotal = maintenanceTotalCents({
    partsCost: draft.partsCost,
    laborCost: draft.laborCost,
    totalCost: draft.totalCost,
  });

  const hasBreakdown = draft.partsCost !== null || draft.laborCost !== null;

  async function handleSave(e: Event) {
    e.preventDefault();
    const errs = validateMaintenance(draft);
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      setFeedback({ tone: 'danger', text: 'Revise os campos destacados antes de salvar.' });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const saved = await saveMaintenance({
        ...draft,
        description: draft.description.trim(),
        component: (draft.component || '').trim(),
        parts: draft.parts.trim(),
        provider: draft.provider.trim(),
        responsible: (draft.responsible || '').trim(),
        warranty: (draft.warranty || '').trim(),
        notes: draft.notes.trim(),
      });

      if (saved.status === 'concluida' && saved.projectItemId) {
        const linked = projectItems.find((p) => p.id === saved.projectItemId);
        if (linked && linked.status !== 'concluido') {
          setCompleteProjectAsk(linked);
        }
      }

      let expenseCreated = false;
      const finalTotal = maintenanceTotalCents(saved);
      if (alsoLogExpense && !linkedExpense && finalTotal !== null && finalTotal > 0) {
        await saveExpense(
          newExpense(saved.vehicleId, {
            kind: 'expense',
            description: saved.description || saved.component || labelOf(MAINTENANCE_TYPE, saved.type),
            category: 'manutencao',
            date: saved.date || todayISO(),
            paidDate: saved.status === 'planejada' ? '' : (saved.date || todayISO()),
            paymentStatus: saved.status === 'planejada' ? 'pendente' : 'pago',
            amount: finalTotal,
            store: saved.provider,
            maintenanceId: saved.id,
            projectItemId: saved.projectItemId || '',
            inspectionItemId: saved.inspectionItemId || '',
            notes: saved.notes,
          }),
        );
        expenseCreated = true;
        setAlsoLogExpense(false);
      }

      if (isNew) {
        if (!saved.projectItemId || !projectItems.some((p) => p.id === saved.projectItemId && p.status !== 'concluido')) {
          navigate(`/manutencao/${saved.id}`, true);
          return;
        }
      }
      setDraft(saved);
      setFeedback({
        tone: 'success',
        text: expenseCreated
          ? 'Manutenção salva e despesa vinculada lançada no Financeiro.'
          : 'Manutenção salva com sucesso.',
      });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao salvar manutenção.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteMaintenance(draft.id);
      navigate('/manutencao');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader
        icon="wrench"
        title={isNew ? 'Registrar manutenção' : draft.description || draft.component || 'Registro de manutenção'}
        subtitle="Peças e mão de obra são somadas automaticamente no valor total."
        back="#/manutencao"
        actions={
          <Badge tone={draft.status === 'planejada' ? 'info' : 'success'}>
            {draft.status === 'planejada' ? 'Planejada' : 'Concluída'}
          </Badge>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <div class="insp-detail-grid">
        <form onSubmit={handleSave} class="stack">
          <Card title="Dados do serviço" icon="edit">
            <div class="form-grid">
              <Field label="Situação">
                <Select<MaintenanceStatus>
                  value={draft.status ?? 'concluida'}
                  onChange={(v) => patch('status', v)}
                  options={[
                    { value: 'concluida', label: 'Concluída (realizada)' },
                    { value: 'planejada', label: 'Planejada (agendada)' },
                  ]}
                />
              </Field>
              <Field label="Categoria">
                <Select
                  value={draft.type}
                  onChange={(v) => patch('type', v)}
                  options={MAINTENANCE_TYPE.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Componente / serviço (opcional)">
                <TextInput
                  value={draft.component || ''}
                  onInput={(v) => patch('component', v)}
                  placeholder="Ex.: Correia dentada, pastilhas dianteiras…"
                />
              </Field>
              <Field label="Descrição" error={errors.description}>
                <TextInput
                  value={draft.description}
                  onInput={(v) => patch('description', v)}
                  placeholder="Ex.: Troca preventiva de óleo 5W30"
                  autoFocus={isNew}
                />
              </Field>
              <Field label="Data" error={errors.date}>
                <DateInput value={draft.date} onChange={(v) => patch('date', v)} />
              </Field>
              <Field label="Quilometragem no serviço (opcional)" error={errors.mileage}>
                <NumberInput value={draft.mileage} onChange={(v) => patch('mileage', v)} min={0} step={1} suffix="km" />
              </Field>
              <Field label="Peças utilizadas (opcional)" full>
                <TextArea
                  value={draft.parts}
                  onInput={(v) => patch('parts', v)}
                  rows={2}
                  placeholder="Liste marcas/códigos se souber."
                />
              </Field>
              <Field label="Custo das peças (opcional)" error={errors.partsCost}>
                <MoneyInput value={draft.partsCost} onChange={(v) => patch('partsCost', v)} />
              </Field>
              <Field label="Custo da mão de obra (opcional)" error={errors.laborCost}>
                <MoneyInput value={draft.laborCost} onChange={(v) => patch('laborCost', v)} />
              </Field>
              <Field
                label="Custo total (R$)"
                error={errors.totalCost}
                hint={hasBreakdown ? 'Soma automática de peças + mão de obra.' : 'Informe um valor total caso não tenha o detalhamento.'}
                full
              >
                {hasBreakdown ? (
                  <div class="computed-total money">{formatBRL(computedTotal)}</div>
                ) : (
                  <MoneyInput value={draft.totalCost} onChange={(v) => patch('totalCost', v)} />
                )}
              </Field>
              <Field label="Oficina ou fornecedor (opcional)">
                <TextInput value={draft.provider} onInput={(v) => patch('provider', v)} placeholder="Nome da oficina" />
              </Field>
              <Field label="Responsável (opcional)">
                <TextInput value={draft.responsible || ''} onInput={(v) => patch('responsible', v)} placeholder="Mecânico ou próprio dono" />
              </Field>
              <Field label="Garantia (opcional)" full>
                <TextInput value={draft.warranty || ''} onInput={(v) => patch('warranty', v)} placeholder="Ex.: 90 dias ou 10.000 km na peça" />
              </Field>
              <Field label="Observações" full>
                <TextArea value={draft.notes} onInput={(v) => patch('notes', v)} rows={3} placeholder="Recomendações do mecânico, detalhes importantes…" />
              </Field>
            </div>

            <div class="form-actions mt">
              {!isNew && (
                <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteOpen(true)}>
                  Excluir registro
                </Button>
              )}
              <Button type="submit" variant="primary" icon="save" loading={saving}>
                {isNew ? 'Salvar manutenção' : 'Salvar alterações'}
              </Button>
            </div>
          </Card>

          {!isNew && (
            <Card
              title="Comprovantes, notas fiscais e fotos"
              subtitle="Armazenados localmente no dispositivo para consulta offline."
              icon="camera"
              actions={
                draft.inspectionItemId ? (
                  <label class="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                    <Icon name="camera" size={14} />
                    <span>Foto do Depois (Antes/Depois)</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      hidden
                      onChange={async (e) => {
                        const file = (e.currentTarget as HTMLInputElement).files?.[0];
                        if (!file) return;
                        const up = await addMediaFiles([file], {
                          vehicleId: draft.vehicleId,
                          refs: [`maintenance:${draft.id}`, `inspection:${draft.inspectionItemId}`],
                          phase: 'depois',
                          tags: ['peca-nova'],
                          description: `Reparo concluído — ${draft.description || draft.component || 'Serviço'}`,
                        });
                        const after = up.added[0];
                        if (after && draft.inspectionItemId) {
                          const allMedia = await getByVehicle<MediaRecord>('media', draft.vehicleId);
                          const before = findBeforeMediaForInspection(
                            allMedia.filter((m) => m.id !== after.id),
                            [draft.inspectionItemId],
                          );
                          if (before) {
                            await saveMediaComparison(
                              newMediaComparison(draft.vehicleId, {
                                title: draft.description || draft.component || 'Reparo concluído',
                                beforeMediaId: before.id,
                                afterMediaId: after.id,
                                inspectionItemId: draft.inspectionItemId,
                                maintenanceId: draft.id,
                              }),
                            );
                            setFeedback({
                              tone: 'success',
                              text: 'Foto salva e par Antes / Depois criado automaticamente na Galeria!',
                            });
                          } else {
                            setFeedback({
                              tone: 'success',
                              text: 'Foto do reparo concluído salva na Galeria.',
                            });
                          }
                        }
                        (e.currentTarget as HTMLInputElement).value = '';
                      }}
                    />
                  </label>
                ) : undefined
              }
            >
              <MediaAttachments vehicleId={draft.vehicleId} refKey={`maintenance:${draft.id}`} allowVideo />
            </Card>
          )}
        </form>

        <div class="stack">
          <Card title="Vínculos com outros módulos" icon="link">
            <div class="stack">
              <Field label="Lembrete relacionado (opcional)" hint="Se concluída, atualiza a última data/km deste lembrete.">
                <Select
                  value={draft.reminderId}
                  onChange={(v) => patch('reminderId', v)}
                  placeholder="Nenhum lembrete"
                  options={reminders.map((r) => ({ value: r.id, label: r.title }))}
                />
              </Field>
              <Field label="Item de inspeção relacionado (opcional)" hint="Não marca a inspeção como reparada automaticamente.">
                <Select
                  value={draft.inspectionItemId || ''}
                  onChange={(v) => patch('inspectionItemId', v)}
                  placeholder="Nenhum item"
                  options={inspectionItems.map((i) => ({ value: i.id, label: i.name }))}
                />
              </Field>
              <Field label="Tarefa do projeto relacionada (opcional)">
                <Select
                  value={draft.projectItemId || ''}
                  onChange={(v) => patch('projectItemId', v)}
                  placeholder="Nenhuma tarefa"
                  options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                />
              </Field>
            </div>
          </Card>

          <Card title="Integração financeira" icon="money">
            {linkedExpense ? (
              <div class="stack-sm">
                <Badge tone="success" icon="checkCircle">
                  Lançado no Financeiro: {formatBRL(linkedExpense.amount)}
                </Badge>
                <a class="btn btn-secondary btn-sm" href="#/financeiro">
                  Abrir Financeiro
                </a>
              </div>
            ) : (
              <Checkbox
                checked={alsoLogExpense}
                onChange={setAlsoLogExpense}
                label="Lançar também no Financeiro ao salvar"
                hint={
                  computedTotal !== null && computedTotal > 0
                    ? `Cria um gasto vinculado de ${formatBRL(computedTotal)} sem risco de duplicação.`
                    : 'Preencha o custo acima e marque esta opção se quiser registrar no Financeiro ao mesmo tempo.'
                }
              />
            )}
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={!!completeProjectAsk}
        title="Atualizar tarefa do projeto?"
        message={`Esta manutenção está vinculada à tarefa "${completeProjectAsk?.title || ''}". Deseja marcar essa tarefa como "Concluído" agora?`}
        confirmLabel="Sim, concluir tarefa"
        variant="primary"
        onCancel={() => {
          setCompleteProjectAsk(null);
          if (isNew) navigate(`/manutencao/${draft.id}`, true);
        }}
        onConfirm={async () => {
          if (completeProjectAsk) {
            await saveProjectItem({ ...completeProjectAsk, status: 'concluido', completedAt: draft.date || todayISO() });
          }
          setCompleteProjectAsk(null);
          if (isNew) navigate(`/manutencao/${draft.id}`, true);
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        title="Excluir registro de manutenção?"
        message="Os vínculos em despesas, tarefas do projeto e mídias serão limpos atomicamente."
        confirmLabel="Excluir registro"
        loading={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </>
  );
}
