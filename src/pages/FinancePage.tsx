/**
 * Área Financeiro — controle de gastos, compras parceladas e relatórios do veículo.
 * 100% local-first (IndexedDB) e com todos os cálculos em centavos inteiros BRL.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  EXPENSE_CATEGORY,
  INSTALLMENT_INTERVAL,
  INSTALLMENT_STATUS,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  labelOf,
} from '../data/options';
import {
  advanceInstallmentPayment,
  deleteExpense,
  deleteInstallmentPurchase,
  newExpense,
  newInstallmentPurchase,
  saveExpense,
  saveInstallmentPurchase,
} from '../db/repo';
import {
  computeInstallmentSchedule,
  computeVehicleFinanceSummary,
  filterExpenses,
  filterInstallments,
  findLinkedFinancialRecords,
  splitCents,
} from '../lib/finance';
import {
  formatBRL,
  formatDate,
  formatMonth,
  maintenanceTotalCents,
  todayISO,
} from '../lib/utils';
import { navigate, useApp, useCollection } from '../state/hooks';
import type {
  Cents,
  Expense,
  ExpenseCategory,
  ID,
  InspectionItem,
  InstallmentInterval,
  InstallmentPurchase,
  InstallmentStatus,
  MaintenanceRecord,
  PaymentMethod,
  PaymentStatus,
  ProjectItem,
  Purchase,
} from '../types';
import { Icon } from '../components/Icon';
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
  ProgressBar,
  Select,
  Stat,
  TextArea,
  TextInput,
} from '../components/ui';

type FinanceTab = 'despesas' | 'parcelamentos' | 'relatorios';

function parseTab(raw: string | null): FinanceTab {
  if (raw === 'parcelamentos' || raw === 'relatorios' || raw === 'despesas') return raw;
  return 'despesas';
}

function parcelStateLabel(state: 'paga' | 'pendente' | 'atrasada' | 'cancelada'): string {
  if (state === 'paga') return 'Paga';
  if (state === 'atrasada') return 'Atrasada';
  if (state === 'cancelada') return 'Cancelada';
  return 'Pendente';
}

function parcelStateTone(state: 'paga' | 'pendente' | 'atrasada' | 'cancelada'): 'success' | 'warning' | 'danger' | 'muted' {
  if (state === 'paga') return 'success';
  if (state === 'atrasada') return 'danger';
  if (state === 'cancelada') return 'muted';
  return 'warning';
}

export function FinancePage({ query }: { query?: URLSearchParams }) {
  const { vehicle } = useApp();
  const todayStr = todayISO();
  const currentMonth = todayStr.slice(0, 7);

  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const installments = useCollection<InstallmentPurchase>('installmentPurchases', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const products = useCollection<Purchase>('purchases', vehicle.id);

  const [tab, setTab] = useState<FinanceTab>(() => parseTab(query?.get('tab') ?? null));
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);

  // Filtros — Despesas
  const [expSearch, setExpSearch] = useState('');
  const [expCatFilter, setExpCatFilter] = useState<ExpenseCategory | ''>('');
  const [expStatusFilter, setExpStatusFilter] = useState<PaymentStatus | ''>('');

  // Filtros — Compras parceladas
  const [instSearch, setInstSearch] = useState('');
  const [instStatusFilter, setInstStatusFilter] = useState<InstallmentStatus | ''>('');
  const [expandedSchedules, setExpandedSchedules] = useState<Record<ID, boolean>>({});

  // Modal de despesa
  const [expModalOpen, setExpModalOpen] = useState(false);
  const [expDraft, setExpDraft] = useState<Expense | null>(null);
  const [expAmount, setExpAmount] = useState<Cents | null>(null);
  const [expError, setExpError] = useState<string | null>(null);
  const [expSaving, setExpSaving] = useState(false);

  // Modal de compra parcelada
  const [instModalOpen, setInstModalOpen] = useState(false);
  const [instDraft, setInstDraft] = useState<InstallmentPurchase | null>(null);
  const [instTotal, setInstTotal] = useState<Cents | null>(null);
  const [instParcelVal, setInstParcelVal] = useState<Cents | null>(null);
  const [instCount, setInstCount] = useState<number | null>(6);
  const [instPaidCount, setInstPaidCount] = useState<number | null>(0);
  const [instError, setInstError] = useState<string | null>(null);
  const [instSaving, setInstSaving] = useState(false);

  // Confirmações
  const [markPaidTarget, setMarkPaidTarget] = useState<Expense | null>(null);
  const [markPaidBusy, setMarkPaidBusy] = useState(false);
  const [deleteExpTarget, setDeleteExpTarget] = useState<Expense | null>(null);
  const [deleteExpBusy, setDeleteExpBusy] = useState(false);
  const [advanceInstTarget, setAdvanceInstTarget] = useState<InstallmentPurchase | null>(null);
  const [advanceInstBusy, setAdvanceInstBusy] = useState(false);
  const [deleteInstTarget, setDeleteInstTarget] = useState<InstallmentPurchase | null>(null);
  const [deleteInstBusy, setDeleteInstBusy] = useState(false);

  // Mapas de nomes para badges de vínculo
  const projectMap = useMemo(() => new Map(projectItems.map((p) => [p.id, p])), [projectItems]);
  const maintenanceMap = useMemo(() => new Map(maintenance.map((m) => [m.id, m])), [maintenance]);
  const inspectionMap = useMemo(() => new Map(inspectionItems.map((i) => [i.id, i])), [inspectionItems]);
  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // Resumo canônico unificado (sem duplicação entre despesas e parcelamentos)
  const summary = useMemo(
    () => computeVehicleFinanceSummary(expenses, installments, projectItems, todayStr),
    [expenses, installments, projectItems, todayStr],
  );

  const visibleExpenses = useMemo(
    () =>
      filterExpenses(expenses, {
        query: expSearch,
        category: expCatFilter,
        paymentStatus: expStatusFilter,
      }),
    [expenses, expSearch, expCatFilter, expStatusFilter],
  );

  const visibleInstallments = useMemo(
    () => filterInstallments(installments, { query: instSearch, status: instStatusFilter }),
    [installments, instSearch, instStatusFilter],
  );

  // Sincroniza aba via query string
  useEffect(() => {
    const t = query?.get('tab');
    if (t) setTab(parseTab(t));
  }, [query?.get('tab')]);

  // Pré-preenchimento a partir de Manutenção ou Meu projeto
  const fromMaintenanceId = query?.get('fromMaintenance') || '';
  const fromProjectId = query?.get('fromProject') || '';
  useEffect(() => {
    if (fromMaintenanceId) {
      const m = maintenanceMap.get(fromMaintenanceId);
      if (!m) return;
      const linked = findLinkedFinancialRecords({ maintenanceId: m.id }, expenses, installments);
      if (linked.expenses.length > 0 || linked.installments.length > 0) {
        setFeedback({
          tone: 'info',
          text: `Já existe lançamento financeiro vinculado à manutenção "${m.description || m.component || 'Serviço'}". Confira a lista antes de criar outro.`,
        });
      }
      const total = maintenanceTotalCents(m);
      setExpDraft(
        newExpense(vehicle.id, {
          description: m.description || m.component || 'Serviço de manutenção',
          date: m.date || todayStr,
          category: 'manutencao-mecanica',
          paymentMethod: 'pix',
          paymentStatus: m.status === 'planejada' ? 'pendente' : 'pago',
          maintenanceId: m.id,
          projectItemId: m.projectItemId || '',
          inspectionItemId: m.inspectionItemId || '',
        }),
      );
      setExpAmount(total && total > 0 ? total : null);
      setExpError(null);
      setTab('despesas');
      setExpModalOpen(true);
      navigate('/financeiro', true);
    } else if (fromProjectId) {
      const p = projectMap.get(fromProjectId);
      if (!p) return;
      const linked = findLinkedFinancialRecords({ projectItemId: p.id }, expenses, installments);
      if (linked.expenses.length > 0 || linked.installments.length > 0) {
        setFeedback({
          tone: 'info',
          text: `Já existe lançamento financeiro vinculado à etapa "${p.title}". Confira a lista antes de criar outro.`,
        });
      }
      const suggestedCat: ExpenseCategory =
        p.type === 'manutencao'
          ? 'manutencao-mecanica'
          : p.type === 'interior'
            ? 'interior-acabamento'
            : p.type === 'exterior'
              ? 'funilaria-pintura'
              : 'acessorios-personalizacao';
      const cost = p.actualCost ?? p.estimatedCost;
      setExpDraft(
        newExpense(vehicle.id, {
          description: p.title,
          date: todayStr,
          category: suggestedCat,
          paymentMethod: 'pix',
          paymentStatus: p.status === 'concluido' ? 'pago' : 'pendente',
          projectItemId: p.id,
        }),
      );
      setExpAmount(cost && cost > 0 ? cost : null);
      setExpError(null);
      setTab('despesas');
      setExpModalOpen(true);
      navigate('/financeiro', true);
    }
  }, [fromMaintenanceId, fromProjectId, maintenanceMap.size, projectMap.size]);

  /* ---------------- Ações: Despesas ---------------- */

  function openNewExpense() {
    setExpDraft(newExpense(vehicle.id, { date: todayStr, paymentStatus: 'pago', paymentMethod: 'pix' }));
    setExpAmount(null);
    setExpError(null);
    setExpModalOpen(true);
  }

  function openEditExpense(item: Expense) {
    setExpDraft({ ...item });
    setExpAmount(item.amount);
    setExpError(null);
    setExpModalOpen(true);
  }

  async function handleSaveExpense(e: Event) {
    e.preventDefault();
    if (!expDraft) return;
    if (!expDraft.description.trim()) {
      setExpError('Informe a descrição da despesa.');
      return;
    }
    if (expAmount === null || expAmount <= 0) {
      setExpError('Informe um valor válido maior que zero.');
      return;
    }
    setExpSaving(true);
    setExpError(null);
    try {
      const isEdit = expenses.some((x) => x.id === expDraft.id);
      await saveExpense({
        ...expDraft,
        amount: expAmount,
        paidDate: expDraft.paymentStatus === 'pago' ? (expDraft.paidDate || expDraft.date || todayStr) : '',
      });
      setExpModalOpen(false);
      setExpDraft(null);
      setFeedback({ tone: 'success', text: isEdit ? 'Despesa atualizada com sucesso.' : 'Despesa registrada com sucesso.' });
    } catch (err) {
      setExpError((err as Error).message || 'Não foi possível salvar a despesa.');
    } finally {
      setExpSaving(false);
    }
  }

  async function handleConfirmMarkPaid() {
    if (!markPaidTarget) return;
    setMarkPaidBusy(true);
    try {
      await saveExpense({
        ...markPaidTarget,
        paymentStatus: 'pago',
        paidDate: todayStr,
      });
      setMarkPaidTarget(null);
      setFeedback({ tone: 'success', text: 'Despesa marcada como paga.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao atualizar pagamento.' });
    } finally {
      setMarkPaidBusy(false);
    }
  }

  async function handleConfirmDeleteExpense() {
    if (!deleteExpTarget) return;
    setDeleteExpBusy(true);
    try {
      await deleteExpense(deleteExpTarget.id);
      setDeleteExpTarget(null);
      setFeedback({ tone: 'success', text: 'Despesa excluída.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao excluir despesa.' });
    } finally {
      setDeleteExpBusy(false);
    }
  }

  /* ---------------- Ações: Compras Parceladas ---------------- */

  function openNewInstallment() {
    setInstDraft(
      newInstallmentPurchase(vehicle.id, {
        firstDueDate: todayStr,
        interval: 'mensal',
        status: 'em-andamento',
        paymentMethod: 'credito',
        category: 'acessorios-personalizacao',
      }),
    );
    setInstTotal(null);
    setInstParcelVal(null);
    setInstCount(6);
    setInstPaidCount(0);
    setInstError(null);
    setInstModalOpen(true);
  }

  function openEditInstallment(ip: InstallmentPurchase) {
    setInstDraft({ ...ip });
    setInstTotal(ip.totalAmount);
    setInstParcelVal(ip.installmentAmount);
    setInstCount(ip.installmentCount);
    setInstPaidCount(ip.paidInstallments);
    setInstError(null);
    setInstModalOpen(true);
  }

  function handleChangeInstTotal(nextTotal: Cents | null) {
    setInstTotal(nextTotal);
    const n = instCount && instCount >= 1 ? Math.floor(instCount) : 1;
    if (nextTotal !== null && nextTotal > 0) {
      setInstParcelVal(Math.floor(nextTotal / n));
    } else {
      setInstParcelVal(null);
    }
  }

  function handleChangeInstCount(nextCount: number | null) {
    setInstCount(nextCount);
    const n = nextCount && nextCount >= 1 ? Math.floor(nextCount) : 0;
    if (n > 0) {
      if (instTotal !== null && instTotal > 0) {
        setInstParcelVal(Math.floor(instTotal / n));
      } else if (instParcelVal !== null && instParcelVal > 0) {
        setInstTotal(instParcelVal * n);
      }
      if (instPaidCount !== null && instPaidCount > n) setInstPaidCount(n);
    }
  }

  function handleChangeInstParcelVal(nextParcel: Cents | null) {
    setInstParcelVal(nextParcel);
    const n = instCount && instCount >= 1 ? Math.floor(instCount) : 1;
    if (nextParcel !== null && nextParcel > 0) {
      setInstTotal(nextParcel * n);
    }
  }

  async function handleSaveInstallment(e: Event) {
    e.preventDefault();
    if (!instDraft) return;
    if (!instDraft.description.trim()) {
      setInstError('Informe a descrição da compra parcelada.');
      return;
    }
    const n = instCount ? Math.floor(instCount) : 0;
    if (!n || n < 1 || n > 120) {
      setInstError('Informe uma quantidade válida de parcelas (entre 1 e 120).');
      return;
    }
    if (instTotal === null || instTotal <= 0) {
      setInstError('Informe o valor total da compra (maior que zero).');
      return;
    }
    const paid = Math.max(0, Math.min(n, Math.floor(instPaidCount ?? 0)));
    setInstSaving(true);
    setInstError(null);
    try {
      const isEdit = installments.some((x) => x.id === instDraft.id);
      await saveInstallmentPurchase({
        ...instDraft,
        totalAmount: instTotal,
        installmentCount: n,
        installmentAmount: Math.floor(instTotal / n),
        paidInstallments: paid,
      });
      setInstModalOpen(false);
      setInstDraft(null);
      setFeedback({
        tone: 'success',
        text: isEdit ? 'Compra parcelada atualizada.' : 'Compra parcelada registrada com sucesso.',
      });
    } catch (err) {
      setInstError((err as Error).message || 'Não foi possível salvar a compra parcelada.');
    } finally {
      setInstSaving(false);
    }
  }

  async function handleConfirmAdvanceInstallment() {
    if (!advanceInstTarget) return;
    setAdvanceInstBusy(true);
    try {
      const next = Math.min(advanceInstTarget.installmentCount, advanceInstTarget.paidInstallments + 1);
      const saved = await advanceInstallmentPayment(advanceInstTarget.id, next);
      setAdvanceInstTarget(null);
      setFeedback({
        tone: 'success',
        text:
          saved.status === 'quitada'
            ? `Compra "${saved.description}" quitada!`
            : `Parcela ${saved.paidInstallments}/${saved.installmentCount} registrada como paga.`,
      });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao atualizar parcela.' });
    } finally {
      setAdvanceInstBusy(false);
    }
  }

  async function handleConfirmDeleteInstallment() {
    if (!deleteInstTarget) return;
    setDeleteInstBusy(true);
    try {
      await deleteInstallmentPurchase(deleteInstTarget.id);
      setDeleteInstTarget(null);
      setFeedback({ tone: 'success', text: 'Compra parcelada excluída.' });
    } catch (err) {
      setFeedback({ tone: 'danger', text: (err as Error).message || 'Falha ao excluir compra parcelada.' });
    } finally {
      setDeleteInstBusy(false);
    }
  }

  /* ---------------- Helpers visuais ---------------- */

  function renderLinks(record: Pick<Expense, 'projectItemId' | 'maintenanceId' | 'inspectionItemId' | 'purchaseId'>) {
    const chips = [];
    if (record.projectItemId) {
      const p = projectMap.get(record.projectItemId);
      chips.push(
        <a key="proj" class="badge tone-info fin-link-badge" href={`#/projeto/${record.projectItemId}`}>
          <Icon name="roadmap" size={12} /> {p ? p.title : 'Etapa do projeto'}
        </a>,
      );
    }
    if (record.maintenanceId) {
      const m = maintenanceMap.get(record.maintenanceId);
      chips.push(
        <a key="maint" class="badge tone-accent fin-link-badge" href={`#/manutencao/${record.maintenanceId}`}>
          <Icon name="wrench" size={12} /> {m ? (m.description || m.component || 'Manutenção') : 'Manutenção'}
        </a>,
      );
    }
    if (record.inspectionItemId) {
      const i = inspectionMap.get(record.inspectionItemId);
      chips.push(
        <a key="insp" class="badge tone-neutral fin-link-badge" href={`#/inspecao/item/${record.inspectionItemId}`}>
          <Icon name="checkCircle" size={12} /> {i ? i.name : 'Inspeção'}
        </a>,
      );
    }
    if (record.purchaseId) {
      const pu = productMap.get(record.purchaseId);
      chips.push(
        <a key="prod" class="badge tone-purple fin-link-badge" href={`#/comparar/${record.purchaseId}`}>
          <Icon name="cart" size={12} /> {pu ? pu.name : 'Produto'}
        </a>,
      );
    }
    return chips;
  }

  function linkedWarningMessage(target: Pick<Expense, 'projectItemId' | 'maintenanceId' | 'inspectionItemId' | 'purchaseId'>): string {
    const names: string[] = [];
    if (target.projectItemId) names.push('etapa do projeto');
    if (target.maintenanceId) names.push('manutenção');
    if (target.inspectionItemId) names.push('item de inspeção');
    if (target.purchaseId) names.push('produto');
    if (names.length === 0) return 'Esta ação não pode ser desfeita.';
    return `Este lançamento está vinculado a: ${names.join(', ')}. Os registros vinculados serão preservados, mas o vínculo financeiro será removido.`;
  }

  // Aviso de duplicidade ao escolher vínculo no modal de despesa
  const expDuplicateWarning = useMemo(() => {
    if (!expDraft) return '';
    const linked = findLinkedFinancialRecords(
      {
        maintenanceId: expDraft.maintenanceId || undefined,
        projectItemId: expDraft.projectItemId || undefined,
        purchaseId: expDraft.purchaseId || undefined,
      },
      expenses.filter((x) => x.id !== expDraft.id),
      installments,
    );
    const total = linked.expenses.length + linked.installments.length;
    if (total === 0) return '';
    return `Atenção: já existe(m) ${total} lançamento(s) financeiro(s) vinculado(s) a esse registro. Confirme para não duplicar o valor.`;
  }, [expDraft?.maintenanceId, expDraft?.projectItemId, expDraft?.purchaseId, expDraft?.id, expenses, installments]);

  // Prévia ao vivo no modal de compra parcelada
  const instPreview = useMemo(() => {
    if (!instDraft || !instTotal || instTotal <= 0 || !instCount || instCount < 1) return null;
    const n = Math.floor(instCount);
    const temp: InstallmentPurchase = {
      ...instDraft,
      totalAmount: instTotal,
      installmentCount: n,
      installmentAmount: Math.floor(instTotal / n),
      paidInstallments: Math.max(0, Math.min(n, Math.floor(instPaidCount ?? 0))),
    };
    const parts = splitCents(instTotal, n);
    const hasRemainder = parts.length > 1 && parts[0] !== parts[1];
    return { sched: computeInstallmentSchedule(temp, todayStr), parts, hasRemainder };
  }, [instDraft, instTotal, instCount, instPaidCount, todayStr]);

  const maxMonthTotal = useMemo(
    () => Math.max(1, ...summary.byMonth.map((m) => m.totalCents)),
    [summary.byMonth],
  );

  const openPendingSummaryText =
    summary.pendingExpenseCount > 0 || summary.activeInstallmentCount > 0
      ? [
          summary.pendingExpenseCount > 0 ? `${summary.pendingExpenseCount} despesa(s)` : '',
          summary.activeInstallmentCount > 0 ? `${summary.activeInstallmentCount} parcelamento(s)` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Tudo quitado';

  return (
    <>
      <PageHeader
        icon="money"
        title="Financeiro"
        subtitle={`Controle de gastos, compras parceladas e investimentos do ${vehicle.make} ${vehicle.model}.`}
        actions={
          <div class="row-wrap">
            <Button variant="secondary" icon="calendar" onClick={openNewInstallment}>
              Compra parcelada
            </Button>
            <Button variant="primary" icon="plus" onClick={openNewExpense}>
              Nova despesa
            </Button>
          </div>
        }
      />

      {feedback && (
        <Alert
          tone={feedback.tone}
          class="mb"
          action={
            <Button variant="ghost" size="sm" icon="x" aria-label="Fechar aviso" onClick={() => setFeedback(null)} />
          }
        >
          {feedback.text}
        </Alert>
      )}

      {/* A. Visão geral — 4 indicadores reais */}
      <div class="kpi-grid mb" aria-label="Visão geral financeira do veículo">
        <Stat
          icon="money"
          tone="accent"
          label="Total gasto no veículo"
          value={formatBRL(summary.totalSpentCents)}
          hint={
            summary.recordCount > 0
              ? `${formatBRL(summary.paidTotalCents)} pago(s)`
              : 'Nenhum gasto registrado'
          }
        />
        <Stat
          icon="calendar"
          tone="info"
          label="Gastos no mês atual"
          value={formatBRL(summary.currentMonthCents)}
          hint={formatMonth(currentMonth)}
        />
        <Stat
          icon="roadmap"
          tone="neutral"
          label="Total investido no projeto"
          value={formatBRL(summary.projectInvestedCents)}
          hint="Restauração, personalização e projeto"
        />
        <Stat
          icon="clock"
          tone={summary.pendingTotalCents > 0 ? 'warning' : 'success'}
          label="Despesas pendentes"
          value={formatBRL(summary.pendingTotalCents)}
          hint={openPendingSummaryText}
        />
      </div>

      {/* Navegação entre Histórico de despesas, Compras parceladas e Relatórios */}
      <div class="tabs mb" role="tablist" aria-label="Seções do financeiro">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'despesas'}
          class={`tab ${tab === 'despesas' ? 'active' : ''}`}
          onClick={() => setTab('despesas')}
        >
          <Icon name="list" size={16} />
          <span>Despesas</span>
          <span class="tab-count">{expenses.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'parcelamentos'}
          class={`tab ${tab === 'parcelamentos' ? 'active' : ''}`}
          onClick={() => setTab('parcelamentos')}
        >
          <Icon name="calendar" size={16} />
          <span>Compras parceladas</span>
          <span class="tab-count">{installments.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'relatorios'}
          class={`tab ${tab === 'relatorios' ? 'active' : ''}`}
          onClick={() => setTab('relatorios')}
        >
          <Icon name="chart" size={16} />
          <span>Relatórios</span>
        </button>
      </div>

      {/* B. Histórico de despesas */}
      {tab === 'despesas' && (
        <div class="stack">
          <div class="filter-bar fin-filter-bar">
            <TextInput
              value={expSearch}
              onInput={setExpSearch}
              placeholder="Buscar por descrição ou observação…"
              aria-label="Buscar despesas"
              class="fin-search"
            />
            <Select<ExpenseCategory | ''>
              value={expCatFilter}
              onChange={setExpCatFilter}
              placeholder="Todas as categorias"
              aria-label="Filtrar por categoria"
              options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))}
            />
            <Select<PaymentStatus | ''>
              value={expStatusFilter}
              onChange={setExpStatusFilter}
              placeholder="Todas as situações"
              aria-label="Filtrar por situação"
              options={PAYMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </div>

          <Card padded={false}>
            {visibleExpenses.length === 0 ? (
              <div style={{ padding: '16px' }}>
                <EmptyState
                  icon="money"
                  title={expenses.length === 0 ? 'Nenhuma despesa registrada ainda' : 'Nenhuma despesa encontrada'}
                  text={
                    expenses.length === 0
                      ? 'Registre abastecimentos, revisões, peças, estética e demais gastos do veículo.'
                      : 'Ajuste os filtros ou limpe a busca para visualizar outros lançamentos.'
                  }
                  action={
                    expenses.length === 0 ? (
                      <Button variant="primary" size="sm" icon="plus" onClick={openNewExpense}>
                        Registrar primeira despesa
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setExpSearch('');
                          setExpCatFilter('');
                          setExpStatusFilter('');
                        }}
                      >
                        Limpar filtros
                      </Button>
                    )
                  }
                />
              </div>
            ) : (
              <ul class="fin-exp-list" aria-label="Histórico de despesas do veículo">
                {visibleExpenses.map((item) => {
                  const links = renderLinks(item);
                  const isPending = item.paymentStatus === 'pendente';
                  return (
                    <li
                      key={item.id}
                      class={`fin-exp-row ${isPending ? 'is-pending' : ''}`}
                    >
                      <div class="fin-exp-main">
                        <div class="fin-exp-head">
                          <strong class="fin-exp-desc">{item.description}</strong>
                          <span class="fin-exp-amount tabular">{formatBRL(item.amount)}</span>
                        </div>
                        <div class="fin-exp-meta">
                          <span class="tabular">{formatDate(item.date)}</span>
                          <OptionBadge options={EXPENSE_CATEGORY} value={item.category} />
                          <Badge tone="muted">{labelOf(PAYMENT_METHOD, item.paymentMethod)}</Badge>
                          <OptionBadge options={PAYMENT_STATUS} value={item.paymentStatus} />
                        </div>
                        {links.length > 0 && <div class="fin-exp-links">{links}</div>}
                        {item.notes && <p class="fin-exp-notes">{item.notes}</p>}
                      </div>
                      <div class="fin-exp-actions">
                        {isPending && (
                          <Button
                            variant="subtle"
                            size="sm"
                            icon="check"
                            onClick={() => setMarkPaidTarget(item)}
                          >
                            Marcar como pago
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="edit"
                          aria-label={`Editar ${item.description}`}
                          onClick={() => openEditExpense(item)}
                        >
                          Editar
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="trash"
                          aria-label={`Excluir ${item.description}`}
                          onClick={() => setDeleteExpTarget(item)}
                        >
                          Excluir
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}

      {/* C. Compras parceladas simplificadas */}
      {tab === 'parcelamentos' && (
        <div class="stack">
          <div class="filter-bar fin-filter-bar">
            <TextInput
              value={instSearch}
              onInput={setInstSearch}
              placeholder="Buscar compra parcelada…"
              aria-label="Buscar compras parceladas"
              class="fin-search"
            />
            <Select<InstallmentStatus | ''>
              value={instStatusFilter}
              onChange={setInstStatusFilter}
              placeholder="Todas as situações"
              aria-label="Filtrar compras parceladas por situação"
              options={INSTALLMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </div>

          {visibleInstallments.length === 0 ? (
            <Card>
              <EmptyState
                icon="calendar"
                title={installments.length === 0 ? 'Nenhuma compra parcelada cadastrada' : 'Nenhum parcelamento encontrado'}
                text={
                  installments.length === 0
                    ? 'Acompanhe compras divididas em parcelas (ex.: alto-falantes em 6x de R$ 100), vendo o total, quanto já foi pago e os próximos vencimentos.'
                    : 'Ajuste os filtros para ver outras compras parceladas.'
                }
                action={
                  installments.length === 0 ? (
                    <Button variant="primary" size="sm" icon="plus" onClick={openNewInstallment}>
                      Registrar compra parcelada
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setInstSearch('');
                        setInstStatusFilter('');
                      }}
                    >
                      Limpar filtros
                    </Button>
                  )
                }
              />
            </Card>
          ) : (
            <div class="stack">
              {visibleInstallments.map((ip) => {
                const sched = computeInstallmentSchedule(ip, todayStr);
                const links = renderLinks(ip);
                const isExpanded = Boolean(expandedSchedules[ip.id]);
                const canAdvance = ip.status === 'em-andamento' && sched.paidCount < ip.installmentCount;
                return (
                  <Card key={ip.id} class={`fin-inst-card ${ip.status === 'cancelada' ? 'is-cancelled' : ''}`}>
                    <div class="fin-inst-top">
                      <div class="fin-inst-title-wrap">
                        <div class="row-wrap">
                          <h3 class="fin-inst-title">{ip.description}</h3>
                          <OptionBadge options={INSTALLMENT_STATUS} value={ip.status} />
                        </div>
                        <div class="fin-exp-meta">
                          <OptionBadge options={EXPENSE_CATEGORY} value={ip.category} />
                          <Badge tone="muted">{labelOf(PAYMENT_METHOD, ip.paymentMethod)}</Badge>
                          <Badge tone="neutral">{labelOf(INSTALLMENT_INTERVAL, ip.interval)}</Badge>
                          <span class="muted tabular">1ª parcela: {formatDate(ip.firstDueDate)}</span>
                        </div>
                        {links.length > 0 && <div class="fin-exp-links">{links}</div>}
                        {ip.notes && <p class="fin-exp-notes">{ip.notes}</p>}
                      </div>

                      <div class="fin-exp-actions">
                        {canAdvance && (
                          <Button
                            variant="subtle"
                            size="sm"
                            icon="check"
                            onClick={() => setAdvanceInstTarget(ip)}
                          >
                            Pagar parcela {sched.paidCount + 1}/{ip.installmentCount}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="edit"
                          aria-label={`Editar ${ip.description}`}
                          onClick={() => openEditInstallment(ip)}
                        >
                          Editar
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="trash"
                          aria-label={`Excluir ${ip.description}`}
                          onClick={() => setDeleteInstTarget(ip)}
                        >
                          Excluir
                        </Button>
                      </div>
                    </div>

                    <div class="fin-inst-numbers">
                      <div class="fin-inst-num">
                        <span class="fin-inst-num-label">Valor total</span>
                        <strong class="fin-inst-num-val tabular">{formatBRL(ip.totalAmount)}</strong>
                        <span class="fin-inst-num-hint tabular">
                          {ip.installmentCount}x de {formatBRL(ip.installmentAmount)}
                        </span>
                      </div>
                      <div class="fin-inst-num">
                        <span class="fin-inst-num-label">Já pago</span>
                        <strong class="fin-inst-num-val text-success tabular">
                          {formatBRL(sched.paidAmountCents)}
                        </strong>
                        <span class="fin-inst-num-hint tabular">
                          {sched.paidCount} de {ip.installmentCount} parcela(s)
                        </span>
                      </div>
                      <div class="fin-inst-num">
                        <span class="fin-inst-num-label">Falta pagar</span>
                        <strong class="fin-inst-num-val tabular">
                          {formatBRL(sched.remainingAmountCents)}
                        </strong>
                        <span class="fin-inst-num-hint tabular">
                          {ip.status === 'cancelada'
                            ? 'Compra cancelada'
                            : sched.nextDueParcel
                              ? `Próximo venc.: ${formatDate(sched.nextDueParcel.dueDate)}`
                              : 'Quitada'}
                        </span>
                      </div>
                    </div>

                    <ProgressBar
                      value={sched.completionPct}
                      tone={ip.status === 'quitada' ? 'success' : ip.status === 'cancelada' ? 'neutral' : 'accent'}
                      label={`${sched.paidCount} de ${ip.installmentCount} parcela(s) paga(s)`}
                      showValue
                    />

                    <div class="fin-inst-toggle">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={isExpanded ? 'up' : 'down'}
                        onClick={() =>
                          setExpandedSchedules((prev) => ({ ...prev, [ip.id]: !prev[ip.id] }))
                        }
                      >
                        {isExpanded ? 'Ocultar parcelas' : `Ver cronograma (${ip.installmentCount} parcelas)`}
                      </Button>
                    </div>

                    {isExpanded && (
                      <div class="fin-parcel-grid" role="list" aria-label="Parcelas e vencimentos">
                        {sched.parcels.map((parcel) => (
                          <div key={parcel.number} class={`fin-parcel-item state-${parcel.state}`} role="listitem">
                            <span class="fin-parcel-num tabular">
                              {parcel.number}/{parcel.totalCount}
                            </span>
                            <span class="fin-parcel-date tabular">{formatDate(parcel.dueDate)}</span>
                            <strong class="fin-parcel-amount tabular">{formatBRL(parcel.amountCents)}</strong>
                            <Badge tone={parcelStateTone(parcel.state)}>{parcelStateLabel(parcel.state)}</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* D. Relatórios financeiros do veículo */}
      {tab === 'relatorios' && (
        <div class="stack">
          {summary.recordCount === 0 ? (
            <Card>
              <EmptyState
                icon="chart"
                title="Sem dados financeiros para gerar relatórios"
                text="Cadastre despesas ou compras parceladas para acompanhar gastos por mês, categoria, manutenção e restauração."
                action={
                  <Button variant="primary" size="sm" icon="plus" onClick={openNewExpense}>
                    Registrar primeira despesa
                  </Button>
                }
              />
            </Card>
          ) : (
            <>
              {/* Indicadores consolidados + Pago vs Pendente + Áreas */}
              <div class="dash-grid-equal">
                <Card
                  title="Total pago e pendente"
                  subtitle="Compras parceladas entram pelas parcelas válidas (sem duplicar o valor total)."
                  icon="money"
                >
                  <div class="finance-strip mb-sm">
                    <div class="finance-box">
                      <span class="finance-box-label">Total no veículo</span>
                      <span class="finance-box-val tabular">{formatBRL(summary.totalSpentCents)}</span>
                    </div>
                    <div class="finance-box">
                      <span class="finance-box-label">Total pago</span>
                      <span class="finance-box-val text-success tabular">{formatBRL(summary.paidTotalCents)}</span>
                    </div>
                    <div class="finance-box">
                      <span class="finance-box-label">Total pendente</span>
                      <span class="finance-box-val tabular">{formatBRL(summary.pendingTotalCents)}</span>
                    </div>
                  </div>
                  <ProgressBar
                    value={
                      summary.totalSpentCents > 0
                        ? Math.round((summary.paidTotalCents / summary.totalSpentCents) * 100)
                        : 0
                    }
                    tone="success"
                    label="Proporção paga do total"
                    showValue
                  />
                </Card>

                <Card
                  title="Manutenção vs. restauração e personalização"
                  subtitle="Classificação baseada nas categorias e nos vínculos registrados."
                  icon="wrench"
                >
                  <div class="finance-strip">
                    <div class="finance-box">
                      <span class="finance-box-label">Manutenção</span>
                      <span class="finance-box-val tabular">{formatBRL(summary.maintenanceSpentCents)}</span>
                    </div>
                    <div class="finance-box">
                      <span class="finance-box-label">Restauração e personalização</span>
                      <span class="finance-box-val tabular">{formatBRL(summary.restorationSpentCents)}</span>
                    </div>
                  </div>
                  <p class="field-hint mt-sm">
                    Inclui despesas avulsas e parcelas ativas ou quitadas. Compras canceladas desconsideram parcelas não pagas.
                  </p>
                </Card>
              </div>

              {/* Gastos por categoria */}
              <Card
                title="Gastos por categoria"
                subtitle="Soma exata de despesas avulsas e compras parceladas (sem duplicação)."
                icon="pie"
              >
                <div class="cat-spend-list">
                  {summary.byCategory.map((c) => (
                    <div key={c.category} class="fin-cat-row">
                      <ProgressBar
                        value={c.sharePct}
                        tone="info"
                        label={`${labelOf(EXPENSE_CATEGORY, c.category)} (${c.count}) · ${formatBRL(c.totalCents)}`}
                        showValue
                      />
                      {c.pendingCents > 0 && (
                        <span class="fin-cat-sub muted tabular">
                          {formatBRL(c.paidCents)} pago(s) · {formatBRL(c.pendingCents)} pendente(s)
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </Card>

              {/* Gastos por mês e evolução acumulada */}
              <Card
                title="Gastos por mês e evolução ao longo do tempo"
                subtitle="Parcelas são distribuídas nos meses dos respectivos vencimentos."
                icon="chart"
              >
                <div class="fin-month-chart" role="img" aria-label="Gráfico de gastos por mês">
                  {summary.byMonth.map((m) => {
                    const paidPct = Math.round((m.paidCents / maxMonthTotal) * 100);
                    const pendingPct = Math.round((m.pendingCents / maxMonthTotal) * 100);
                    return (
                      <div class="fin-month-col" key={m.month}>
                        <div class="fin-month-val tabular">{formatBRL(m.totalCents, true)}</div>
                        <div class="fin-month-bar-wrap" title={`${formatMonth(m.month)}: ${formatBRL(m.totalCents)}`}>
                          {m.pendingCents > 0 && (
                            <div
                              class="fin-month-bar-pending"
                              style={{ height: `${Math.max(4, pendingPct)}%` }}
                            />
                          )}
                          {m.paidCents > 0 && (
                            <div
                              class="fin-month-bar-paid"
                              style={{ height: `${Math.max(4, paidPct)}%` }}
                            />
                          )}
                        </div>
                        <div class="fin-month-label">{formatMonth(m.month)}</div>
                      </div>
                    );
                  })}
                </div>

                <div class="fin-chart-legend mt-sm">
                  <span class="fin-legend-item">
                    <span class="fin-legend-swatch is-paid" /> Pago
                  </span>
                  <span class="fin-legend-item">
                    <span class="fin-legend-swatch is-pending" /> Pendente / a vencer
                  </span>
                </div>

                <div class="fin-month-table-wrap mt">
                  <table class="fin-month-table">
                    <thead>
                      <tr>
                        <th>Mês</th>
                        <th class="num">Pago</th>
                        <th class="num">Pendente</th>
                        <th class="num">Total do mês</th>
                        <th class="num">Acumulado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.byMonth.map((m) => (
                        <tr key={m.month}>
                          <td>{formatMonth(m.month)}</td>
                          <td class="num tabular">{formatBRL(m.paidCents)}</td>
                          <td class="num tabular">{formatBRL(m.pendingCents)}</td>
                          <td class="num tabular">
                            <strong>{formatBRL(m.totalCents)}</strong>
                          </td>
                          <td class="num tabular muted">{formatBRL(m.cumulativeCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </div>
      )}

      {/* Modal: Nova / Editar despesa */}
      <Modal
        open={expModalOpen}
        size="md"
        title={expDraft && expenses.some((x) => x.id === expDraft.id) ? 'Editar despesa' : 'Nova despesa'}
        subtitle="Informe o valor em reais (ex.: 1.250,50). Armazenado em centavos inteiros."
        onClose={() => setExpModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setExpModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="fin-expense-form" variant="primary" icon="save" loading={expSaving}>
              Salvar despesa
            </Button>
          </>
        }
      >
        {expDraft && (
          <form id="fin-expense-form" class="stack" onSubmit={handleSaveExpense}>
            {expError && <Alert tone="danger">{expError}</Alert>}
            {expDuplicateWarning && <Alert tone="warning">{expDuplicateWarning}</Alert>}

            <Field label="Descrição">
              <TextInput
                value={expDraft.description}
                onInput={(v) => setExpDraft({ ...expDraft, description: v })}
                placeholder="Ex.: Troca de óleo e filtro"
                autoFocus
              />
            </Field>

            <div class="form-grid">
              <Field label="Valor total (R$)">
                <MoneyInput value={expAmount} onChange={setExpAmount} />
              </Field>
              <Field label="Data da despesa">
                <DateInput value={expDraft.date} onChange={(v) => setExpDraft({ ...expDraft, date: v })} />
              </Field>
            </div>

            <div class="form-grid">
              <Field label="Categoria">
                <Select<ExpenseCategory>
                  value={expDraft.category}
                  onChange={(v) => setExpDraft({ ...expDraft, category: v })}
                  options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Forma de pagamento">
                <Select<PaymentMethod>
                  value={expDraft.paymentMethod}
                  onChange={(v) => setExpDraft({ ...expDraft, paymentMethod: v })}
                  options={PAYMENT_METHOD.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
            </div>

            <Field label="Situação do pagamento">
              <Select<PaymentStatus>
                value={expDraft.paymentStatus}
                onChange={(v) => setExpDraft({ ...expDraft, paymentStatus: v })}
                options={PAYMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Field>

            <div class="form-grid">
              <Field label="Vincular a projeto (opcional)">
                <Select
                  value={expDraft.projectItemId}
                  onChange={(v) => setExpDraft({ ...expDraft, projectItemId: v })}
                  placeholder="Nenhum"
                  options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                />
              </Field>
              <Field label="Vincular a manutenção (opcional)">
                <Select
                  value={expDraft.maintenanceId}
                  onChange={(v) => setExpDraft({ ...expDraft, maintenanceId: v })}
                  placeholder="Nenhuma"
                  options={maintenance.map((m) => ({
                    value: m.id,
                    label: `${m.description || m.component || 'Serviço'} (${formatDate(m.date)})`,
                  }))}
                />
              </Field>
              <Field label="Vincular a item de inspeção (opcional)">
                <Select
                  value={expDraft.inspectionItemId}
                  onChange={(v) => setExpDraft({ ...expDraft, inspectionItemId: v })}
                  placeholder="Nenhum"
                  options={inspectionItems.map((i) => ({ value: i.id, label: i.name }))}
                />
              </Field>
              <Field label="Vincular a produto (opcional)">
                <Select
                  value={expDraft.purchaseId}
                  onChange={(v) => setExpDraft({ ...expDraft, purchaseId: v })}
                  placeholder="Nenhum"
                  options={products.map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
            </div>

            <Field label="Observações (opcional)">
              <TextArea
                value={expDraft.notes}
                onInput={(v) => setExpDraft({ ...expDraft, notes: v })}
                rows={2}
                placeholder="Oficina, loja, garantia ou detalhes adicionais…"
              />
            </Field>
          </form>
        )}
      </Modal>

      {/* Modal: Nova / Editar compra parcelada */}
      <Modal
        open={instModalOpen}
        size="md"
        title={
          instDraft && installments.some((x) => x.id === instDraft.id)
            ? 'Editar compra parcelada'
            : 'Nova compra parcelada'
        }
        subtitle="Acompanhamento simples de parcelas e vencimentos — sem cartões, limites ou faturas."
        onClose={() => setInstModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setInstModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" form="fin-inst-form" variant="primary" icon="save" loading={instSaving}>
              Salvar compra parcelada
            </Button>
          </>
        }
      >
        {instDraft && (
          <form id="fin-inst-form" class="stack" onSubmit={handleSaveInstallment}>
            {instError && <Alert tone="danger">{instError}</Alert>}

            <Field label="Descrição da compra">
              <TextInput
                value={instDraft.description}
                onInput={(v) => setInstDraft({ ...instDraft, description: v })}
                placeholder="Ex.: Conjunto de alto-falantes"
                autoFocus
              />
            </Field>

            <div class="form-grid">
              <Field label="Valor total (R$)">
                <MoneyInput value={instTotal} onChange={handleChangeInstTotal} />
              </Field>
              <Field label="Quantidade de parcelas">
                <NumberInput value={instCount} onChange={handleChangeInstCount} min={1} max={120} />
              </Field>
              <Field label="Valor de cada parcela (R$)">
                <MoneyInput value={instParcelVal} onChange={handleChangeInstParcelVal} />
              </Field>
              <Field label="Parcelas já pagas">
                <NumberInput
                  value={instPaidCount}
                  onChange={setInstPaidCount}
                  min={0}
                  max={Math.max(1, instCount ?? 1)}
                />
              </Field>
            </div>

            {instPreview?.hasRemainder && (
              <p class="field-hint">
                Divisão exata em centavos: 1ª parcela de{' '}
                <strong>{formatBRL(instPreview.parts[0])}</strong> e demais de{' '}
                <strong>{formatBRL(instPreview.parts[1])}</strong> (total exato{' '}
                <strong>{formatBRL(instTotal)}</strong>).
              </p>
            )}

            <div class="form-grid">
              <Field label="Data da primeira parcela">
                <DateInput
                  value={instDraft.firstDueDate}
                  onChange={(v) => setInstDraft({ ...instDraft, firstDueDate: v })}
                />
              </Field>
              <Field label="Intervalo entre parcelas">
                <Select<InstallmentInterval>
                  value={instDraft.interval}
                  onChange={(v) => setInstDraft({ ...instDraft, interval: v })}
                  options={INSTALLMENT_INTERVAL.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
            </div>

            <div class="form-grid">
              <Field label="Categoria">
                <Select<ExpenseCategory>
                  value={instDraft.category}
                  onChange={(v) => setInstDraft({ ...instDraft, category: v })}
                  options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Forma de pagamento">
                <Select<PaymentMethod>
                  value={instDraft.paymentMethod}
                  onChange={(v) => setInstDraft({ ...instDraft, paymentMethod: v })}
                  options={PAYMENT_METHOD.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Situação">
                <Select<InstallmentStatus>
                  value={instDraft.status}
                  onChange={(v) => setInstDraft({ ...instDraft, status: v })}
                  options={INSTALLMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
            </div>

            <div class="form-grid">
              <Field label="Vincular a projeto (opcional)">
                <Select
                  value={instDraft.projectItemId}
                  onChange={(v) => setInstDraft({ ...instDraft, projectItemId: v })}
                  placeholder="Nenhum"
                  options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                />
              </Field>
              <Field label="Vincular a manutenção (opcional)">
                <Select
                  value={instDraft.maintenanceId}
                  onChange={(v) => setInstDraft({ ...instDraft, maintenanceId: v })}
                  placeholder="Nenhuma"
                  options={maintenance.map((m) => ({
                    value: m.id,
                    label: `${m.description || m.component || 'Serviço'} (${formatDate(m.date)})`,
                  }))}
                />
              </Field>
            </div>

            <Field label="Observações (opcional)">
              <TextArea
                value={instDraft.notes}
                onInput={(v) => setInstDraft({ ...instDraft, notes: v })}
                rows={2}
                placeholder="Loja, número do pedido ou observações…"
              />
            </Field>

            {instPreview && (
              <div class="fin-inst-preview">
                <span>
                  Total: <strong class="tabular">{formatBRL(instPreview.sched.totalAmountCents)}</strong>
                </span>
                <span>
                  Pago:{' '}
                  <strong class="text-success tabular">
                    {formatBRL(instPreview.sched.paidAmountCents)}
                  </strong>
                </span>
                <span>
                  Falta pagar:{' '}
                  <strong class="tabular">{formatBRL(instPreview.sched.remainingAmountCents)}</strong>
                </span>
                {instPreview.sched.nextDueParcel && (
                  <span>
                    Próx. venc.:{' '}
                    <strong class="tabular">
                      {formatDate(instPreview.sched.nextDueParcel.dueDate)}
                    </strong>
                  </span>
                )}
              </div>
            )}
          </form>
        )}
      </Modal>

      {/* Confirmações */}
      <ConfirmDialog
        open={Boolean(markPaidTarget)}
        title="Marcar despesa como paga?"
        message={`Confirmar pagamento de "${markPaidTarget?.description || ''}" no valor de ${formatBRL(markPaidTarget?.amount)}?`}
        confirmLabel="Confirmar pagamento"
        variant="primary"
        loading={markPaidBusy}
        onCancel={() => setMarkPaidTarget(null)}
        onConfirm={handleConfirmMarkPaid}
      />

      <ConfirmDialog
        open={Boolean(deleteExpTarget)}
        title="Excluir despesa?"
        message={
          deleteExpTarget
            ? `Excluir "${deleteExpTarget.description}" (${formatBRL(deleteExpTarget.amount)})?\n\n${linkedWarningMessage(deleteExpTarget)}`
            : ''
        }
        confirmLabel="Excluir despesa"
        loading={deleteExpBusy}
        onCancel={() => setDeleteExpTarget(null)}
        onConfirm={handleConfirmDeleteExpense}
      />

      <ConfirmDialog
        open={Boolean(advanceInstTarget)}
        title="Registrar próxima parcela paga?"
        message={
          advanceInstTarget
            ? `Marcar a parcela ${Math.min(advanceInstTarget.installmentCount, advanceInstTarget.paidInstallments + 1)}/${advanceInstTarget.installmentCount} de "${advanceInstTarget.description}" como paga?`
            : ''
        }
        confirmLabel="Registrar pagamento"
        variant="primary"
        loading={advanceInstBusy}
        onCancel={() => setAdvanceInstTarget(null)}
        onConfirm={handleConfirmAdvanceInstallment}
      />

      <ConfirmDialog
        open={Boolean(deleteInstTarget)}
        title="Excluir compra parcelada?"
        message={
          deleteInstTarget
            ? `Excluir "${deleteInstTarget.description}" (${formatBRL(deleteInstTarget.totalAmount)} em ${deleteInstTarget.installmentCount}x)?\n\n${linkedWarningMessage(deleteInstTarget)}`
            : ''
        }
        confirmLabel="Excluir compra"
        loading={deleteInstBusy}
        onCancel={() => setDeleteInstTarget(null)}
        onConfirm={handleConfirmDeleteInstallment}
      />
    </>
  );
}
