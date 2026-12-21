import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  ACCOUNT_TYPES,
  EXPENSE_CATEGORY,
  OPERATION_KINDS,
  PAYMENT_STATUS,
  labelOf,
} from '../data/options';
import {
  deleteCardPurchaseGroup,
  deleteCreditCard,
  deleteExpense,
  deleteFinanceAccount,
  deleteFinanceCategory,
  deleteRecurringOperation,
  generateFromRecurring,
  newCreditCard,
  newExpense,
  newFinanceAccount,
  newFinanceCategory,
  newRecurringOperation,
  payCardInvoice,
  saveCardPurchase,
  saveCreditCard,
  saveExpense,
  saveFinanceAccount,
  saveFinanceCategory,
  saveRecurringOperation,
  saveSettings,
  saveTransfer,
  seedDefaultFinanceCategories,
} from '../db/repo';
import {
  addCycleMonth,
  computeAccountBalance,
  computeBudgetStatus,
  computeCardCycleMonth,
  computeCardLimitUsage,
  computeConsolidatedBalance,
  computeFinancialSummary,
  computeInvoiceSummary,
  computeMonthlyCategorySpend,
  filterOperations,
  kindOfOp,
  remainingAmountOfOp,
  splitCents,
} from '../lib/finance';
import { formatBRL, formatDate, todayISO } from '../lib/utils';
import { useApp, useCollection } from '../state/hooks';
import type {
  Cents,
  CreditCard,
  Expense,
  ExpenseCategory,
  FinanceAccount,
  FinanceCategory,
  InspectionItem,
  MaintenanceRecord,
  OperationKind,
  PaymentStatus,
  ProjectItem,
  RecurringFrequency,
  RecurringOperation,
} from '../types';
import { Icon } from '../components/Icon';
import { MediaAttachments } from '../components/MediaAttachments';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DateInput,
  EmptyState,
  Field,
  IconButton,
  Modal,
  MoneyInput,
  NumberInput,
  OptionBadge,
  PageHeader,
  ProgressBar,
  SearchInput,
  Select,
  Stat,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
} from '../components/ui';

type FinTab = 'lancamentos' | 'contas' | 'cartoes' | 'categorias' | 'orcamentos';

export function FinancePage({ query }: { query: URLSearchParams }) {
  const { vehicle, settings } = useApp();

  const ops = useCollection<Expense>('expenses', vehicle.id);
  const accounts = useCollection<FinanceAccount>('financeAccounts', vehicle.id);
  const categories = useCollection<FinanceCategory>('financeCategories', vehicle.id);
  const cards = useCollection<CreditCard>('creditCards', vehicle.id);
  const recurring = useCollection<RecurringOperation>('financeRecurring', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);

  const [tab, setTab] = useState<FinTab>((query.get('tab') as FinTab) || 'lancamentos');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning' | 'danger' | 'info'; text: string } | null>(null);

  // Filtros de lançamentos
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<OperationKind | ''>('');
  const [statusFilter, setStatusFilter] = useState<PaymentStatus | ''>('');
  const [accountFilter, setAccountFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Modal de lançamento
  const [opModalOpen, setOpModalOpen] = useState(false);
  const [opDraft, setOpDraft] = useState<Expense | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [savingOp, setSavingOp] = useState(false);
  const [deleteOpTarget, setDeleteOpTarget] = useState<Expense | null>(null);

  // Modal de transferência
  const [transferOpen, setTransferOpen] = useState(false);
  const [trFrom, setTrFrom] = useState('');
  const [trTo, setTrTo] = useState('');
  const [trAmount, setTrAmount] = useState<number | null>(null);
  const [trDate, setTrDate] = useState(todayISO());
  const [trDesc, setTrDesc] = useState('');
  const [trNotes, setTrNotes] = useState('');
  const [trError, setTrError] = useState<string | null>(null);

  // Modal de conta
  const [acctModalOpen, setAcctModalOpen] = useState(false);
  const [acctDraft, setAcctDraft] = useState<FinanceAccount | null>(null);
  const [acctError, setAcctError] = useState<string | null>(null);

  // Modal de ajuste de saldo
  const [adjTarget, setAdjTarget] = useState<FinanceAccount | null>(null);
  const [adjAmount, setAdjAmount] = useState<number | null>(null);
  const [adjDirection, setAdjDirection] = useState<'credito' | 'debito'>('credito');
  const [adjDesc, setAdjDesc] = useState('');

  // Modal de cartão
  const [cardModalOpen, setCardModalOpen] = useState(false);
  const [cardDraft, setCardDraft] = useState<CreditCard | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);

  // Compra no cartão
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  const [cpCardId, setCpCardId] = useState('');
  const [cpDesc, setCpDesc] = useState('');
  const [cpCat, setCpCat] = useState<ExpenseCategory>('pecas');
  const [cpCatId, setCpCatId] = useState('');
  const [cpDate, setCpDate] = useState(todayISO());
  const [cpTotal, setCpTotal] = useState<number | null>(null);
  const [cpInstallments, setCpInstallments] = useState<number | null>(1);
  const [cpStore, setCpStore] = useState('');
  const [cpProjectId, setCpProjectId] = useState('');
  const [cpMaintId, setCpMaintId] = useState('');
  const [cpNotes, setCpNotes] = useState('');
  const [cpError, setCpError] = useState<string | null>(null);

  // Faturas e pagamento
  const [invoiceMonth, setInvoiceMonth] = useState(todayISO().slice(0, 7));
  const [payModal, setPayModal] = useState<{ card: CreditCard; month: string; remaining: Cents } | null>(null);
  const [payAccountId, setPayAccountId] = useState('');
  const [payAmount, setPayAmount] = useState<number | null>(null);
  const [payDate, setPayDate] = useState(todayISO());
  const [payError, setPayError] = useState<string | null>(null);

  // Categorias e recorrentes
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catDraft, setCatDraft] = useState<FinanceCategory | null>(null);
  const [catError, setCatError] = useState<string | null>(null);

  const [recModalOpen, setRecModalOpen] = useState(false);
  const [recDraft, setRecDraft] = useState<RecurringOperation | null>(null);
  const [recError, setRecError] = useState<string | null>(null);

  // Orçamentos
  const [budgetTotalDraft, setBudgetTotalDraft] = useState<number | null>(settings.budgetTotal);
  const [budgetMonthlyDraft, setBudgetMonthlyDraft] = useState<number | null>(settings.budgetMonthly);
  const [catBudgetsDraft, setCatBudgetsDraft] = useState<Partial<Record<ExpenseCategory, number>>>(
    settings.categoryBudgets || {},
  );

  useEffect(() => {
    setBudgetTotalDraft(settings.budgetTotal);
    setBudgetMonthlyDraft(settings.budgetMonthly);
    setCatBudgetsDraft(settings.categoryBudgets || {});
  }, [settings.budgetTotal, settings.budgetMonthly, settings.categoryBudgets]);

  const summary = useMemo(() => computeFinancialSummary(ops, settings), [ops, settings]);
  const monthlySpend = useMemo(() => computeMonthlyCategorySpend(ops), [ops]);
  const consolidatedBalance = useMemo(() => computeConsolidatedBalance(accounts, ops), [accounts, ops]);
  const filteredOps = useMemo(
    () => filterOperations(ops, { query: search, kind: kindFilter, status: statusFilter, accountId: accountFilter, fromDate, toDate }),
    [ops, search, kindFilter, statusFilter, accountFilter, fromDate, toDate],
  );

  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const activeCards = useMemo(() => cards.filter((c) => !c.archived), [cards]);
  const acctMap = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  function openNewOp(kind: 'expense' | 'income') {
    setOpDraft(
      newExpense(vehicle.id, {
        kind,
        category: kind === 'income' ? 'outros' : 'pecas',
        accountId: activeAccounts[0]?.id || '',
        projectItemId: query.get('projectId') || '',
        maintenanceId: query.get('maintenanceId') || '',
        paymentStatus: 'pago',
      }),
    );
    setOpError(null);
    setOpModalOpen(true);
  }

  async function handleSaveOp() {
    if (!opDraft) return;
    if (!opDraft.description.trim()) {
      setOpError('Informe a descrição do lançamento.');
      return;
    }
    if (!opDraft.amount || opDraft.amount <= 0) {
      if (opDraft.kind !== 'adjustment') {
        setOpError('Informe um valor maior que zero.');
        return;
      }
    }
    setSavingOp(true);
    setOpError(null);
    try {
      await saveExpense({ ...opDraft, description: opDraft.description.trim() });
      setOpModalOpen(false);
      setOpDraft(null);
      setFeedback({ tone: 'success', text: 'Lançamento salvo localmente.' });
    } catch (err) {
      setOpError((err as Error).message || 'Falha ao salvar lançamento.');
    } finally {
      setSavingOp(false);
    }
  }

  async function handleSaveTransfer() {
    setTrError(null);
    try {
      await saveTransfer({
        vehicleId: vehicle.id,
        fromAccountId: trFrom,
        toAccountId: trTo,
        amount: trAmount ?? 0,
        date: trDate,
        description: trDesc,
        notes: trNotes,
      });
      setTransferOpen(false);
      setTrAmount(null);
      setTrDesc('');
      setTrNotes('');
      setFeedback({ tone: 'success', text: 'Transferência registrada (não contabilizada como receita nem despesa).' });
    } catch (err) {
      setTrError((err as Error).message || 'Erro ao registrar transferência.');
    }
  }

  async function handleSaveAccount() {
    if (!acctDraft) return;
    setAcctError(null);
    try {
      await saveFinanceAccount(acctDraft);
      setAcctModalOpen(false);
      setAcctDraft(null);
      setFeedback({ tone: 'success', text: 'Conta salva localmente.' });
    } catch (err) {
      setAcctError((err as Error).message || 'Falha ao salvar conta.');
    }
  }

  async function handleSaveAdjustment() {
    if (!adjTarget || !adjAmount || adjAmount <= 0) return;
    const signed = adjDirection === 'debito' ? -adjAmount : adjAmount;
    await saveExpense(
      newExpense(vehicle.id, {
        kind: 'adjustment',
        accountId: adjTarget.id,
        amount: signed,
        date: todayISO(),
        paidDate: todayISO(),
        paymentStatus: 'pago',
        description: adjDesc.trim() || `Ajuste de saldo (${adjDirection === 'credito' ? '+' : '-'})`,
        category: 'outros',
      }),
    );
    setAdjTarget(null);
    setAdjAmount(null);
    setAdjDesc('');
    setFeedback({ tone: 'info', text: 'Ajuste explícito de saldo registrado no histórico.' });
  }

  async function handleSaveCard() {
    if (!cardDraft) return;
    setCardError(null);
    try {
      await saveCreditCard(cardDraft);
      setCardModalOpen(false);
      setCardDraft(null);
      setFeedback({ tone: 'success', text: 'Cartão salvo localmente (somente últimos 4 dígitos).' });
    } catch (err) {
      setCardError((err as Error).message || 'Falha ao salvar cartão.');
    }
  }

  async function handleSaveCardPurchase() {
    setCpError(null);
    try {
      const n = Math.max(1, Math.min(60, Math.floor(cpInstallments || 1)));
      await saveCardPurchase({
        vehicleId: vehicle.id,
        cardId: cpCardId,
        description: cpDesc,
        category: cpCat,
        categoryId: cpCatId,
        purchaseDate: cpDate,
        totalAmount: cpTotal ?? 0,
        installments: n,
        store: cpStore,
        notes: cpNotes,
        projectItemId: cpProjectId,
        maintenanceId: cpMaintId,
      });
      setPurchaseOpen(false);
      setCpDesc('');
      setCpTotal(null);
      setCpInstallments(1);
      setCpStore('');
      setCpNotes('');
      setFeedback({
        tone: 'success',
        text: 'Compra registrada como despesa na data da compra. O pagamento da fatura não duplicará este gasto.',
      });
    } catch (err) {
      setCpError((err as Error).message || 'Erro ao registrar compra.');
    }
  }

  async function handlePayInvoice() {
    if (!payModal) return;
    setPayError(null);
    try {
      await payCardInvoice({
        vehicleId: vehicle.id,
        cardId: payModal.card.id,
        invoiceMonth: payModal.month,
        accountId: payAccountId,
        amount: payAmount ?? 0,
        date: payDate,
      });
      setPayModal(null);
      setFeedback({ tone: 'success', text: 'Pagamento de fatura registrado (debitado da conta sem duplicar a despesa).' });
    } catch (err) {
      setPayError((err as Error).message || 'Erro ao pagar fatura.');
    }
  }

  async function handleSaveCategory() {
    if (!catDraft) return;
    setCatError(null);
    try {
      await saveFinanceCategory(catDraft);
      setCatModalOpen(false);
      setCatDraft(null);
      setFeedback({ tone: 'success', text: 'Categoria salva localmente.' });
    } catch (err) {
      setCatError((err as Error).message || 'Erro ao salvar categoria.');
    }
  }

  async function handleSaveRecurring() {
    if (!recDraft) return;
    setRecError(null);
    try {
      await saveRecurringOperation(recDraft);
      setRecModalOpen(false);
      setRecDraft(null);
      setFeedback({ tone: 'success', text: 'Regra recorrente salva. Os lançamentos só são gerados quando você confirmar.' });
    } catch (err) {
      setRecError((err as Error).message || 'Erro ao salvar recorrência.');
    }
  }

  async function handleSaveBudgets() {
    const cleanedCats: Partial<Record<ExpenseCategory, number>> = {};
    for (const [k, v] of Object.entries(catBudgetsDraft)) {
      if (v !== null && v !== undefined && v > 0) {
        cleanedCats[k as ExpenseCategory] = v;
      }
    }
    await saveSettings({
      budgetTotal: budgetTotalDraft,
      budgetMonthly: budgetMonthlyDraft,
      categoryBudgets: cleanedCats,
    });
    setFeedback({ tone: 'success', text: 'Orçamentos salvos localmente em centavos inteiros.' });
  }

  const previewSplit = useMemo(() => {
    const n = Math.max(1, Math.min(60, Math.floor(cpInstallments || 1)));
    if (!cpTotal || cpTotal <= 0) return null;
    try {
      return splitCents(cpTotal, n);
    } catch {
      return null;
    }
  }, [cpTotal, cpInstallments]);

  return (
    <>
      <PageHeader
        icon="money"
        title="Despesas e financeiro"
        subtitle="Contas, lançamentos canônicos, cartões, faturas, categorias e orçamentos em centavos inteiros (R$)."
        actions={
          <div class="row-wrap">
            <Button variant="secondary" size="sm" icon="swap" onClick={() => {
              setTrFrom(activeAccounts[0]?.id || '');
              setTrTo(activeAccounts[1]?.id || '');
              setTrError(null);
              setTransferOpen(true);
            }}>
              Transferir
            </Button>
            <Button variant="secondary" size="sm" icon="plus" onClick={() => openNewOp('income')}>
              Receita
            </Button>
            <Button variant="primary" size="sm" icon="plus" onClick={() => openNewOp('expense')}>
              Nova despesa
            </Button>
          </div>
        }
      />

      <div class="kpi-grid">
        <Stat
          icon="money"
          tone="accent"
          label="Saldo consolidado"
          value={formatBRL(consolidatedBalance)}
          hint={`${activeAccounts.length} conta(s) ativa(s)`}
          onClick={() => setTab('contas')}
        />
        <Stat
          icon="arrowUp"
          tone="success"
          label="Receitas recebidas"
          value={formatBRL(summary.incomePaidCents)}
          hint={summary.incomePendingCents > 0 ? `${formatBRL(summary.incomePendingCents)} pendente` : 'Sem receitas pendentes'}
        />
        <Stat
          icon="arrowDown"
          tone="danger"
          label="Despesas pagas"
          value={formatBRL(summary.paidCents)}
          hint={summary.cardPurchasesCents > 0 ? `Compras no cartão: ${formatBRL(summary.cardPurchasesCents)}` : 'Centavos inteiros'}
        />
        <Stat
          icon="clock"
          tone="warning"
          label="Pendente / parcelado"
          value={formatBRL(summary.pendingCents + summary.installmentCents)}
          hint={`Orçamentos: ${formatBRL(summary.quotedCents)}`}
        />
      </div>

      {feedback && (
        <Alert tone={feedback.tone} class="mb">
          {feedback.text}
        </Alert>
      )}

      <Tabs<FinTab>
        value={tab}
        onChange={setTab}
        class="mb"
        tabs={[
          { value: 'lancamentos', label: 'Lançamentos', icon: 'list', count: ops.length },
          { value: 'contas', label: 'Contas', icon: 'money', count: accounts.length },
          { value: 'cartoes', label: 'Cartões e faturas', icon: 'receipt', count: cards.length },
          { value: 'categorias', label: 'Categorias e recorrentes', icon: 'tag', count: categories.length },
          { value: 'orcamentos', label: 'Orçamentos e resumo', icon: 'chart' },
        ]}
      />

      {/* -------------------- ABA: LANÇAMENTOS -------------------- */}
      {tab === 'lancamentos' && (
        <>
          <div class="toolbar insp-toolbar">
            <SearchInput value={search} onInput={setSearch} placeholder="Buscar descrição, loja ou nota…" />
            <Select
              value={kindFilter}
              onChange={setKindFilter}
              placeholder="Todos os tipos"
              options={OPERATION_KINDS.map((o) => ({ value: o.value, label: o.label }))}
              aria-label="Filtrar por tipo"
            />
            <Select
              value={statusFilter}
              onChange={setStatusFilter}
              placeholder="Todos os status"
              options={PAYMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
              aria-label="Filtrar por status"
            />
            <Select
              value={accountFilter}
              onChange={setAccountFilter}
              placeholder="Todas as contas"
              options={accounts.map((a) => ({ value: a.id, label: a.name + (a.archived ? ' (arquivada)' : '') }))}
              aria-label="Filtrar por conta"
            />
            <DateInput value={fromDate} onChange={setFromDate} aria-label="Data inicial" />
            <DateInput value={toDate} onChange={setToDate} aria-label="Data final" />
          </div>

          <Card padded={false}>
            {filteredOps.length === 0 ? (
              <EmptyState
                icon="money"
                title={ops.length === 0 ? 'Nenhum lançamento registrado' : 'Nenhum lançamento encontrado'}
                text="Registre despesas, receitas, transferências ou compras no cartão. Nenhuma operação pendente é marcada como paga automaticamente."
              />
            ) : (
              <div class="insp-item-table">
                {filteredOps.map((op) => {
                  const kind = kindOfOp(op);
                  const rem = remainingAmountOfOp(op);
                  const catName = op.categoryId ? catMap.get(op.categoryId) : labelOf(EXPENSE_CATEGORY, op.category);
                  return (
                    <div class="insp-item-row" key={op.id}>
                      <button
                        type="button"
                        class="insp-item-main op-row-btn"
                        onClick={() => {
                          setOpDraft({ ...op });
                          setOpError(null);
                          setOpModalOpen(true);
                        }}
                      >
                        <div class="insp-item-title">
                          <span>{op.description}</span>
                          <OptionBadge options={OPERATION_KINDS} value={kind} />
                          <OptionBadge options={PAYMENT_STATUS} value={op.paymentStatus} />
                          {op.isCardPurchase && <Badge tone="purple">Cartão · {op.invoiceMonth}</Badge>}
                        </div>
                        <div class="insp-item-meta tabular">
                          <span>{formatDate(op.date)}</span>
                          {op.dueDate && op.paymentStatus !== 'pago' && <span>· Venc.: {formatDate(op.dueDate)}</span>}
                          {catName && kind !== 'transfer' && kind !== 'card-payment' && <span>· {catName}</span>}
                          {op.accountId && <span>· {acctMap.get(op.accountId) || 'Conta'}</span>}
                          {kind === 'transfer' && op.toAccountId && (
                            <span>→ {acctMap.get(op.toAccountId) || 'Destino'}</span>
                          )}
                          {op.paymentStatus === 'parcial' && (
                            <span>· Restam {formatBRL(rem)}</span>
                          )}
                        </div>
                      </button>
                      <div class="row-wrap">
                        <strong class={`money ${kind === 'income' ? 'text-success' : kind === 'expense' ? 'text-danger' : ''}`}>
                          {kind === 'income' ? '+' : kind === 'expense' ? '-' : ''}
                          {formatBRL(op.amount)}
                        </strong>
                        <IconButton
                          icon="trash"
                          size="sm"
                          variant="danger"
                          label={`Excluir ${op.description}`}
                          onClick={() => setDeleteOpTarget(op)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}

      {/* -------------------- ABA: CONTAS -------------------- */}
      {tab === 'contas' && (
        <div class="stack">
          <div class="row-wrap">
            <Button
              variant="primary"
              size="sm"
              icon="plus"
              onClick={() => {
                setAcctDraft(newFinanceAccount(vehicle.id));
                setAcctError(null);
                setAcctModalOpen(true);
              }}
            >
              Nova conta
            </Button>
          </div>

          {accounts.length === 0 ? (
            <Card>
              <EmptyState
                icon="money"
                title="Nenhuma conta cadastrada"
                text="Cadastre conta corrente, carteira em dinheiro, poupança/reserva ou conta de investimentos."
              />
            </Card>
          ) : (
            <div class="category-grid">
              {accounts.map((a) => {
                const bal = computeAccountBalance(a, ops);
                const txCount = ops.filter((o) => o.accountId === a.id || o.toAccountId === a.id).length;
                return (
                  <Card key={a.id} class="stack-sm">
                    <div class="row-wrap" style={{ justifyContent: 'space-between' }}>
                      <div class="row-wrap">
                        <span class="color-dot" style={{ background: a.color }} aria-hidden="true" />
                        <strong>{a.name}</strong>
                      </div>
                      {a.archived ? <Badge tone="muted">Arquivada</Badge> : <Badge tone="success">Ativa</Badge>}
                    </div>
                    <p class="field-hint">
                      {labelOf(ACCOUNT_TYPES, a.type)}
                      {a.institution ? ` · ${a.institution}` : ''}
                    </p>
                    <div class="acct-balance money">{formatBRL(bal)}</div>
                    <p class="field-hint tabular">
                      Saldo inicial: {formatBRL(a.openingBalance)} · {txCount} operação(ões)
                    </p>
                    <div class="row-wrap mt-sm">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setAccountFilter(a.id);
                          setTab('lancamentos');
                        }}
                      >
                        Extrato
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setAdjTarget(a);
                          setAdjAmount(null);
                          setAdjDesc('');
                        }}
                      >
                        Ajustar
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setAcctDraft({ ...a });
                          setAcctError(null);
                          setAcctModalOpen(true);
                        }}
                      >
                        Editar
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          await saveFinanceAccount({ ...a, archived: !a.archived });
                        }}
                      >
                        {a.archived ? 'Reativar' : 'Arquivar'}
                      </Button>
                      <IconButton
                        icon="trash"
                        size="sm"
                        variant="danger"
                        label={`Excluir conta ${a.name}`}
                        onClick={async () => {
                          try {
                            await deleteFinanceAccount(a.id);
                            setFeedback({ tone: 'success', text: `Conta "${a.name}" excluída.` });
                          } catch (err) {
                            setFeedback({ tone: 'warning', text: (err as Error).message });
                          }
                        }}
                      />
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* -------------------- ABA: CARTÕES E FATURAS -------------------- */}
      {tab === 'cartoes' && (
        <div class="stack">
          <Alert tone="info" title="Regra contábil e segurança">
            Nunca informe número completo do cartão, CVV ou senhas (use apenas os 4 últimos dígitos).
            Cada compra entra como <strong>despesa na data da compra</strong>; pagar a fatura apenas
            debita a conta bancária e <strong>não duplica o gasto</strong>.
          </Alert>

          <div class="row-wrap" style={{ justifyContent: 'space-between' }}>
            <div class="row-wrap">
              <Button
                variant="primary"
                size="sm"
                icon="plus"
                onClick={() => {
                  setCardDraft(newCreditCard(vehicle.id, { accountId: activeAccounts[0]?.id || '' }));
                  setCardError(null);
                  setCardModalOpen(true);
                }}
              >
                Novo cartão
              </Button>
              {activeCards.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon="cart"
                  onClick={() => {
                    setCpCardId(activeCards[0].id);
                    setCpError(null);
                    setPurchaseOpen(true);
                  }}
                >
                  Nova compra no cartão
                </Button>
              )}
            </div>

            <div class="row-wrap">
              <IconButton icon="left" size="sm" label="Mês anterior" onClick={() => setInvoiceMonth(addCycleMonth(invoiceMonth, -1))} />
              <strong class="tabular">Fatura {invoiceMonth}</strong>
              <IconButton icon="right" size="sm" label="Próximo mês" onClick={() => setInvoiceMonth(addCycleMonth(invoiceMonth, 1))} />
            </div>
          </div>

          {cards.length === 0 ? (
            <Card>
              <EmptyState
                icon="receipt"
                title="Nenhum cartão cadastrado"
                text="Cadastre cartões para acompanhar compras à vista, parceladas, limite utilizado e faturas mensais."
              />
            </Card>
          ) : (
            <div class="stack">
              {cards.map((card) => {
                const limit = computeCardLimitUsage(card, ops);
                const inv = computeInvoiceSummary(card, invoiceMonth, ops);
                return (
                  <Card
                    key={card.id}
                    title={
                      <span class="row-wrap">
                        <span class="color-dot" style={{ background: card.color }} aria-hidden="true" />
                        {card.name}
                        {card.lastFour && <span class="muted">•••• {card.lastFour}</span>}
                        {card.archived && <Badge tone="muted">Arquivado</Badge>}
                      </span>
                    }
                    subtitle={`${card.issuer || 'Emissor não informado'} · Fecha dia ${card.closingDay} · Vence dia ${card.dueDay}`}
                    actions={
                      <div class="row-wrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setCardDraft({ ...card });
                            setCardError(null);
                            setCardModalOpen(true);
                          }}
                        >
                          Editar
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            await saveCreditCard({ ...card, archived: !card.archived });
                          }}
                        >
                          {card.archived ? 'Reativar' : 'Arquivar'}
                        </Button>
                        <IconButton
                          icon="trash"
                          size="sm"
                          variant="danger"
                          label={`Excluir cartão ${card.name}`}
                          onClick={async () => {
                            try {
                              await deleteCreditCard(card.id);
                              setFeedback({ tone: 'success', text: `Cartão "${card.name}" excluído.` });
                            } catch (err) {
                              setFeedback({ tone: 'warning', text: (err as Error).message });
                            }
                          }}
                        />
                      </div>
                    }
                  >
                    <ProgressBar
                      value={limit.usagePct}
                      tone={limit.usagePct >= 90 ? 'danger' : limit.usagePct >= 70 ? 'warning' : 'purple'}
                      label={`Limite usado: ${formatBRL(limit.usedCents)} de ${formatBRL(card.creditLimit)} (disponível ${formatBRL(limit.availableCents)})`}
                      showValue
                    />

                    <div class="finance-strip mt">
                      <div class="finance-box">
                        <span class="finance-box-label">Fatura {invoiceMonth}</span>
                        <span class="finance-box-val">{formatBRL(inv.totalCents)}</span>
                      </div>
                      <div class="finance-box">
                        <span class="finance-box-label">Pago / Restante</span>
                        <span class="finance-box-val">
                          {formatBRL(inv.paidCents)} / {formatBRL(inv.remainingCents)}
                        </span>
                      </div>
                      <div class="finance-box">
                        <span class="finance-box-label">Status ({formatDate(inv.dueDate)})</span>
                        <span class="finance-box-val">
                          <Badge tone={inv.status === 'paga' ? 'success' : inv.status === 'parcial' ? 'info' : inv.status === 'fechada' ? 'warning' : 'neutral'}>
                            {inv.status}
                          </Badge>
                        </span>
                      </div>
                    </div>

                    {inv.remainingCents > 0 && (
                      <div class="row-wrap mb-sm">
                        <Button
                          variant="primary"
                          size="sm"
                          icon="check"
                          onClick={() => {
                            setPayModal({ card, month: invoiceMonth, remaining: inv.remainingCents });
                            setPayAccountId(card.accountId || activeAccounts[0]?.id || '');
                            setPayAmount(inv.remainingCents);
                            setPayDate(todayISO());
                            setPayError(null);
                          }}
                        >
                          Pagar fatura ({formatBRL(inv.remainingCents)})
                        </Button>
                      </div>
                    )}

                    {inv.items.length > 0 && (
                      <div class="item-list">
                        {inv.items.map((item) => (
                          <div class="item-row" key={item.id}>
                            <div class="item-row-main">
                              <div class="item-row-title">{item.description}</div>
                              <div class="item-row-sub tabular">Compra em {formatDate(item.date)}</div>
                            </div>
                            <div class="row-wrap">
                              <strong class="money">{formatBRL(item.amount)}</strong>
                              {item.installmentGroupId && (
                                <IconButton
                                  icon="trash"
                                  size="sm"
                                  variant="danger"
                                  label="Excluir compra e todas as parcelas"
                                  onClick={async () => {
                                    await deleteCardPurchaseGroup(item.installmentGroupId!);
                                    setFeedback({ tone: 'info', text: 'Compra e parcelas removidas.' });
                                  }}
                                />
                              )}
                            </div>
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

      {/* -------------------- ABA: CATEGORIAS E RECORRENTES -------------------- */}
      {tab === 'categorias' && (
        <div class="dash-grid-equal">
          <Card
            title="Categorias personalizadas"
            subtitle="Sem categoria genérica automática. Arquive em vez de excluir quando houver uso."
            icon="tag"
            actions={
              <div class="row-wrap">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    const added = await seedDefaultFinanceCategories(vehicle.id);
                    setFeedback({ tone: 'success', text: added > 0 ? `${added} categoria(s) automotiva(s) adicionada(s).` : 'Categorias sugeridas já existem.' });
                  }}
                >
                  Sugerir iniciais
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon="plus"
                  onClick={() => {
                    setCatDraft(newFinanceCategory(vehicle.id));
                    setCatError(null);
                    setCatModalOpen(true);
                  }}
                >
                  Nova
                </Button>
              </div>
            }
          >
            {categories.length === 0 ? (
              <EmptyState
                icon="tag"
                title="Nenhuma categoria personalizada"
                text="Crie suas categorias ou carregue sugestões voltadas para posse automotiva (combustível, manutenção, peças, seguro…)."
              />
            ) : (
              <div class="item-list">
                {categories.map((c) => (
                  <div class="item-row" key={c.id}>
                    <div class="item-row-main">
                      <div class="item-row-title row-wrap">
                        <span class="color-dot" style={{ background: c.color }} aria-hidden="true" />
                        <span>{c.name}</span>
                        <Badge tone={c.kind === 'receita' ? 'success' : 'neutral'}>{c.kind}</Badge>
                        {c.archived && <Badge tone="muted">Arquivada</Badge>}
                      </div>
                    </div>
                    <div class="row-wrap">
                      <IconButton
                        icon="edit"
                        size="sm"
                        label="Editar categoria"
                        onClick={() => {
                          setCatDraft({ ...c });
                          setCatError(null);
                          setCatModalOpen(true);
                        }}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => saveFinanceCategory({ ...c, archived: !c.archived })}
                      >
                        {c.archived ? 'Ativar' : 'Arquivar'}
                      </Button>
                      <IconButton
                        icon="trash"
                        size="sm"
                        variant="danger"
                        label="Excluir categoria"
                        onClick={async () => {
                          try {
                            await deleteFinanceCategory(c.id);
                          } catch (err) {
                            setFeedback({ tone: 'warning', text: (err as Error).message });
                          }
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="Operações recorrentes"
            subtitle="Geração explícita: nada é criado silenciosamente sem sua confirmação."
            icon="refresh"
            actions={
              <Button
                variant="primary"
                size="sm"
                icon="plus"
                onClick={() => {
                  setRecDraft(newRecurringOperation(vehicle.id, { accountId: activeAccounts[0]?.id || '' }));
                  setRecError(null);
                  setRecModalOpen(true);
                }}
              >
                Nova regra
              </Button>
            }
          >
            {recurring.length === 0 ? (
              <EmptyState
                icon="refresh"
                title="Nenhuma recorrência cadastrada"
                text="Cadastre gastos ou aportes frequentes (seguro, estacionamento, reserva mensal)."
              />
            ) : (
              <div class="item-list">
                {recurring.map((r) => (
                  <div class="item-row" key={r.id}>
                    <div class="item-row-main">
                      <div class="item-row-title">{r.description}</div>
                      <div class="item-row-sub tabular">
                        {formatBRL(r.amount)} · {r.frequency} · Próxima: {formatDate(r.nextDate)}
                      </div>
                    </div>
                    <div class="row-wrap">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={async () => {
                          await generateFromRecurring(r.id);
                          setFeedback({ tone: 'success', text: `Lançamento pendente gerado para "${r.description}".` });
                        }}
                      >
                        Gerar
                      </Button>
                      <IconButton
                        icon="trash"
                        size="sm"
                        variant="danger"
                        label="Excluir recorrência"
                        onClick={() => deleteRecurringOperation(r.id)}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* -------------------- ABA: ORÇAMENTOS E RESUMO -------------------- */}
      {tab === 'orcamentos' && (() => {
        const totalStatus = summary.budgetTotalCents !== null && summary.budgetTotalCents > 0
          ? computeBudgetStatus(summary.budgetTotalCents, summary.committedCents)
          : null;
        const monthlyStatus = summary.budgetMonthlyCents !== null && summary.budgetMonthlyCents > 0
          ? computeBudgetStatus(summary.budgetMonthlyCents, summary.monthPaidCents)
          : null;
        const customWithBudget = categories.filter(
          (c) => !c.archived && c.kind === 'despesa' && c.budgetMonthly !== null && c.budgetMonthly > 0,
        );
        return (
          <div class="stack">
            <div class="dash-grid-equal">
              <Card title="Definir orçamentos" subtitle="Valores salvos em centavos inteiros no dispositivo (incluídos no backup)." icon="target">
                <div class="stack">
                  <Field label="Orçamento total do projeto (opcional)">
                    <MoneyInput value={budgetTotalDraft} onChange={setBudgetTotalDraft} />
                  </Field>
                  <Field label="Orçamento mensal (opcional)">
                    <MoneyInput value={budgetMonthlyDraft} onChange={setBudgetMonthlyDraft} />
                  </Field>
                  <div class="form-actions">
                    <Button variant="primary" icon="save" onClick={handleSaveBudgets}>
                      Salvar orçamentos
                    </Button>
                  </div>
                  {totalStatus && (
                    <div class="stack-sm">
                      <ProgressBar
                        value={totalStatus.usagePct}
                        tone={totalStatus.isExceeded ? 'danger' : totalStatus.usagePct >= 80 ? 'warning' : 'accent'}
                        label={`Total comprometido: ${formatBRL(totalStatus.spentCents)} de ${formatBRL(totalStatus.limitCents)}`}
                        showValue
                      />
                      <span class={`field-hint tabular ${totalStatus.isExceeded ? 'text-danger' : 'text-success'}`}>
                        {totalStatus.isExceeded
                          ? `Excedido em ${formatBRL(totalStatus.exceededCents)}`
                          : `Restam ${formatBRL(totalStatus.remainingCents)}`}
                      </span>
                    </div>
                  )}
                  {monthlyStatus && (
                    <div class="stack-sm">
                      <ProgressBar
                        value={monthlyStatus.usagePct}
                        tone={monthlyStatus.isExceeded ? 'danger' : monthlyStatus.usagePct >= 80 ? 'warning' : 'info'}
                        label={`Gasto do mês atual: ${formatBRL(monthlyStatus.spentCents)} de ${formatBRL(monthlyStatus.limitCents)}`}
                        showValue
                      />
                      <span class={`field-hint tabular ${monthlyStatus.isExceeded ? 'text-danger' : 'text-success'}`}>
                        {monthlyStatus.isExceeded
                          ? `Excedido em ${formatBRL(monthlyStatus.exceededCents)}`
                          : `Restam ${formatBRL(monthlyStatus.remainingCents)}`}
                      </span>
                    </div>
                  )}
                </div>
              </Card>

              <Card title="Distribuição por categoria" subtitle="Exclui transferências, ajustes e pagamentos de fatura." icon="chart">
                <div class="finance-strip">
                  <div class="finance-box">
                    <span class="finance-box-label">Transferências (neutro)</span>
                    <span class="finance-box-val">{formatBRL(summary.transfersCents)}</span>
                  </div>
                  <div class="finance-box">
                    <span class="finance-box-label">Ajustes de saldo</span>
                    <span class="finance-box-val">{formatBRL(summary.adjustmentsCents)}</span>
                  </div>
                  <div class="finance-box">
                    <span class="finance-box-label">Compras no cartão</span>
                    <span class="finance-box-val">{formatBRL(summary.cardPurchasesCents)}</span>
                  </div>
                </div>
                {summary.byCategory.length === 0 ? (
                  <p class="muted">Nenhuma despesa registrada ainda.</p>
                ) : (
                  <div class="cat-spend-list">
                    {summary.byCategory.map((c) => (
                      <ProgressBar
                        key={c.category}
                        value={c.sharePct}
                        tone="info"
                        label={`${labelOf(EXPENSE_CATEGORY, c.category)} · ${formatBRL(c.totalCents)}`}
                        showValue
                      />
                    ))}
                  </div>
                )}
              </Card>
            </div>

            <Card
              title="Orçamento mensal por categoria"
              subtitle="Defina limites mensais específicos por categoria. Compras no cartão contam uma única vez na data da compra."
              icon="tag"
              actions={
                <Button variant="primary" size="sm" icon="save" onClick={handleSaveBudgets}>
                  Salvar limites
                </Button>
              }
            >
              <div class="form-grid">
                {EXPENSE_CATEGORY.map((cat) => {
                  const limit = settings.categoryBudgets?.[cat.value] ?? null;
                  const spent = monthlySpend.byStandard[cat.value] ?? 0;
                  const st = limit && limit > 0 ? computeBudgetStatus(limit, spent) : null;
                  return (
                    <div class="finance-box stack-sm" key={cat.value}>
                      <Field label={cat.label}>
                        <MoneyInput
                          value={catBudgetsDraft[cat.value] ?? null}
                          placeholder="Sem limite"
                          onChange={(v) =>
                            setCatBudgetsDraft((prev) => ({
                              ...prev,
                              [cat.value]: v === null ? undefined : v,
                            }))
                          }
                        />
                      </Field>
                      {st ? (
                        <>
                          <ProgressBar
                            value={st.usagePct}
                            tone={st.isExceeded ? 'danger' : st.usagePct >= 80 ? 'warning' : 'success'}
                            label={`Gasto no mês: ${formatBRL(st.spentCents)}`}
                            showValue
                          />
                          <span class={`field-hint tabular ${st.isExceeded ? 'text-danger' : 'text-success'}`}>
                            {st.isExceeded
                              ? `Excedido em ${formatBRL(st.exceededCents)}`
                              : `Restam ${formatBRL(st.remainingCents)}`}
                          </span>
                        </>
                      ) : (
                        <span class="field-hint tabular">Gasto no mês: {formatBRL(spent)}</span>
                      )}
                    </div>
                  );
                })}
              </div>

              {customWithBudget.length > 0 && (
                <div class="mt">
                  <h4 class="section-title mb-sm">Categorias personalizadas com limite mensal</h4>
                  <div class="form-grid">
                    {customWithBudget.map((c) => {
                      const spent = monthlySpend.byCustom[c.id] ?? 0;
                      const st = computeBudgetStatus(c.budgetMonthly!, spent);
                      return (
                        <div class="finance-box stack-sm" key={c.id}>
                          <div class="row-wrap" style={{ justifyContent: 'space-between' }}>
                            <strong>{c.name}</strong>
                            <Badge tone={st.isExceeded ? 'danger' : 'success'}>
                              {st.isExceeded
                                ? `Excedido em ${formatBRL(st.exceededCents)}`
                                : `Restam ${formatBRL(st.remainingCents)}`}
                            </Badge>
                          </div>
                          <ProgressBar
                            value={st.usagePct}
                            tone={st.isExceeded ? 'danger' : st.usagePct >= 80 ? 'warning' : 'info'}
                            label={`${formatBRL(st.spentCents)} de ${formatBRL(st.limitCents)}`}
                            showValue
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </Card>
          </div>
        );
      })()}

      {/* ==================== MODAIS ==================== */}
      <Modal
        open={opModalOpen && !!opDraft}
        size="lg"
        title={opDraft && ops.some((o) => o.id === opDraft.id) ? 'Editar lançamento' : 'Novo lançamento'}
        onClose={() => setOpModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpModalOpen(false)}>Cancelar</Button>
            <Button variant="primary" icon="save" loading={savingOp} onClick={handleSaveOp}>
              Salvar lançamento
            </Button>
          </>
        }
      >
        {opDraft && (
          <div class="stack">
            {opError && <Alert tone="danger">{opError}</Alert>}
            <div class="form-grid">
              <Field label="Tipo de operação">
                <Select
                  value={kindOfOp(opDraft)}
                  onChange={(kind) => setOpDraft({ ...opDraft, kind })}
                  options={[
                    { value: 'expense', label: 'Despesa' },
                    { value: 'income', label: 'Receita' },
                    { value: 'adjustment', label: 'Ajuste de saldo' },
                  ]}
                />
              </Field>
              <Field label="Status de pagamento">
                <Select
                  value={opDraft.paymentStatus}
                  onChange={(paymentStatus) => setOpDraft({ ...opDraft, paymentStatus })}
                  options={PAYMENT_STATUS.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              <Field label="Descrição" full>
                <TextInput
                  value={opDraft.description}
                  onInput={(description) => setOpDraft({ ...opDraft, description })}
                  placeholder="Ex.: Troca de óleo, abastecimento, aporte…"
                />
              </Field>
              <Field label="Valor total (centavos inteiros)">
                <MoneyInput
                  value={opDraft.amount}
                  onChange={(v) => setOpDraft({ ...opDraft, amount: v ?? 0 })}
                />
              </Field>
              {opDraft.paymentStatus === 'parcial' && (
                <Field label="Valor já pago" hint={`Restam ${formatBRL(remainingAmountOfOp(opDraft))}`}>
                  <MoneyInput
                    value={opDraft.paidAmount ?? null}
                    onChange={(v) => setOpDraft({ ...opDraft, paidAmount: v })}
                  />
                </Field>
              )}
              <Field label="Conta">
                <Select
                  value={opDraft.accountId || ''}
                  onChange={(accountId) => setOpDraft({ ...opDraft, accountId })}
                  placeholder="Sem conta vinculada"
                  options={accounts.map((a) => ({ value: a.id, label: a.name }))}
                />
              </Field>
              <Field label="Categoria padrão">
                <Select
                  value={opDraft.category}
                  onChange={(category) => setOpDraft({ ...opDraft, category })}
                  options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))}
                />
              </Field>
              {categories.length > 0 && (
                <Field label="Categoria personalizada">
                  <Select
                    value={opDraft.categoryId || ''}
                    onChange={(categoryId) => setOpDraft({ ...opDraft, categoryId })}
                    placeholder="Nenhuma"
                    options={categories.filter((c) => !c.archived).map((c) => ({ value: c.id, label: c.name }))}
                  />
                </Field>
              )}
              <Field label="Data da operação">
                <DateInput value={opDraft.date} onChange={(date) => setOpDraft({ ...opDraft, date })} />
              </Field>
              <Field label="Data de vencimento (opcional)">
                <DateInput value={opDraft.dueDate || ''} onChange={(dueDate) => setOpDraft({ ...opDraft, dueDate })} />
              </Field>
              <Field label="Data de pagamento (opcional)">
                <DateInput value={opDraft.paidDate || ''} onChange={(paidDate) => setOpDraft({ ...opDraft, paidDate })} />
              </Field>
              <Field label="Fornecedor / recebedor">
                <TextInput value={opDraft.store} onInput={(store) => setOpDraft({ ...opDraft, store })} />
              </Field>
              <Field label="Tarefa do projeto (opcional)">
                <Select
                  value={opDraft.projectItemId}
                  onChange={(projectItemId) => setOpDraft({ ...opDraft, projectItemId })}
                  placeholder="Nenhuma"
                  options={projectItems.map((p) => ({ value: p.id, label: p.title }))}
                />
              </Field>
              <Field label="Manutenção (opcional)">
                <Select
                  value={opDraft.maintenanceId}
                  onChange={(maintenanceId) => setOpDraft({ ...opDraft, maintenanceId })}
                  placeholder="Nenhuma"
                  options={maintenance.map((m) => ({ value: m.id, label: m.description || m.component || 'Serviço' }))}
                />
              </Field>
              <Field label="Item de inspeção (opcional)">
                <Select
                  value={opDraft.inspectionItemId || ''}
                  onChange={(inspectionItemId) => setOpDraft({ ...opDraft, inspectionItemId })}
                  placeholder="Nenhum"
                  options={inspectionItems.map((i) => ({ value: i.id, label: i.name }))}
                />
              </Field>
              <Field label="Observações" full>
                <TextArea value={opDraft.notes} onInput={(notes) => setOpDraft({ ...opDraft, notes })} rows={2} />
              </Field>
            </div>
            {ops.some((o) => o.id === opDraft.id) && (
              <Card title="Comprovantes e anexos" icon="camera">
                <MediaAttachments vehicleId={vehicle.id} refKey={`expense:${opDraft.id}`} allowVideo />
              </Card>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={transferOpen}
        size="sm"
        title="Nova transferência entre contas"
        subtitle="Debita a origem e credita o destino. Nunca conta como receita ou despesa."
        onClose={() => setTransferOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTransferOpen(false)}>Cancelar</Button>
            <Button variant="primary" icon="swap" onClick={handleSaveTransfer}>Confirmar transferência</Button>
          </>
        }
      >
        <div class="stack">
          {trError && <Alert tone="danger">{trError}</Alert>}
          <Field label="Conta de origem">
            <Select value={trFrom} onChange={setTrFrom} placeholder="Selecione…" options={activeAccounts.map((a) => ({ value: a.id, label: a.name }))} />
          </Field>
          <Field label="Conta de destino">
            <Select value={trTo} onChange={setTrTo} placeholder="Selecione…" options={activeAccounts.map((a) => ({ value: a.id, label: a.name }))} />
          </Field>
          <Field label="Valor">
            <MoneyInput value={trAmount} onChange={setTrAmount} />
          </Field>
          <Field label="Data">
            <DateInput value={trDate} onChange={setTrDate} />
          </Field>
          <Field label="Descrição">
            <TextInput value={trDesc} onInput={setTrDesc} placeholder="Ex.: Reserva para revisão" />
          </Field>
          <Field label="Observações (opcional)">
            <TextArea value={trNotes} onInput={setTrNotes} rows={2} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={acctModalOpen && !!acctDraft}
        size="sm"
        title={acctDraft && accounts.some((a) => a.id === acctDraft.id) ? 'Editar conta' : 'Nova conta'}
        onClose={() => setAcctModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAcctModalOpen(false)}>Cancelar</Button>
            <Button variant="primary" icon="save" onClick={handleSaveAccount}>Salvar conta</Button>
          </>
        }
      >
        {acctDraft && (
          <div class="stack">
            {acctError && <Alert tone="danger">{acctError}</Alert>}
            <Field label="Nome da conta">
              <TextInput value={acctDraft.name} onInput={(name) => setAcctDraft({ ...acctDraft, name })} placeholder="Ex.: Conta Principal, Carteira" />
            </Field>
            <Field label="Tipo">
              <Select value={acctDraft.type} onChange={(type) => setAcctDraft({ ...acctDraft, type })} options={ACCOUNT_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
            </Field>
            <Field label="Instituição (opcional)">
              <TextInput value={acctDraft.institution} onInput={(institution) => setAcctDraft({ ...acctDraft, institution })} />
            </Field>
            <Field label="Saldo inicial">
              <MoneyInput value={acctDraft.openingBalance} onChange={(v) => setAcctDraft({ ...acctDraft, openingBalance: v ?? 0 })} />
            </Field>
            <Field label="Cor identificadora">
              <input type="color" class="color-input" value={acctDraft.color} onInput={(e) => setAcctDraft({ ...acctDraft, color: (e.target as HTMLInputElement).value })} />
            </Field>
            <Field label="Descrição (opcional)">
              <TextArea value={acctDraft.description} onInput={(description) => setAcctDraft({ ...acctDraft, description })} rows={2} />
            </Field>
          </div>
        )}
      </Modal>

      <Modal
        open={!!adjTarget}
        size="sm"
        title={`Ajustar saldo — ${adjTarget?.name || ''}`}
        subtitle="Cria um registro explícito de ajuste no histórico sem alterar o saldo inicial."
        onClose={() => setAdjTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAdjTarget(null)}>Cancelar</Button>
            <Button variant="primary" onClick={handleSaveAdjustment}>Registrar ajuste</Button>
          </>
        }
      >
        <div class="stack">
          <Field label="Tipo de ajuste">
            <Select<'credito' | 'debito'>
              value={adjDirection}
              onChange={setAdjDirection}
              options={[
                { value: 'credito', label: 'Aumentar saldo (+)' },
                { value: 'debito', label: 'Reduzir saldo (-)' },
              ]}
            />
          </Field>
          <Field label="Valor do ajuste">
            <MoneyInput value={adjAmount} onChange={setAdjAmount} />
          </Field>
          <Field label="Motivo">
            <TextInput value={adjDesc} onInput={setAdjDesc} placeholder="Ex.: Conferência de extrato" />
          </Field>
        </div>
      </Modal>

      <Modal
        open={cardModalOpen && !!cardDraft}
        size="sm"
        title={cardDraft && cards.some((c) => c.id === cardDraft.id) ? 'Editar cartão' : 'Novo cartão'}
        subtitle="Informe apenas dados básicos. Nunca armazene número completo ou CVV."
        onClose={() => setCardModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCardModalOpen(false)}>Cancelar</Button>
            <Button variant="primary" icon="save" onClick={handleSaveCard}>Salvar cartão</Button>
          </>
        }
      >
        {cardDraft && (
          <div class="stack">
            {cardError && <Alert tone="danger">{cardError}</Alert>}
            <Field label="Nome do cartão">
              <TextInput value={cardDraft.name} onInput={(name) => setCardDraft({ ...cardDraft, name })} placeholder="Ex.: Cartão Principal" />
            </Field>
            <Field label="Instituição / emissor">
              <TextInput value={cardDraft.issuer} onInput={(issuer) => setCardDraft({ ...cardDraft, issuer })} />
            </Field>
            <Field label="4 últimos dígitos (opcional)">
              <TextInput value={cardDraft.lastFour} maxLength={4} onInput={(lastFour) => setCardDraft({ ...cardDraft, lastFour })} placeholder="1234" />
            </Field>
            <Field label="Limite de crédito">
              <MoneyInput value={cardDraft.creditLimit} onChange={(v) => setCardDraft({ ...cardDraft, creditLimit: v ?? 0 })} />
            </Field>
            <div class="form-grid">
              <Field label="Dia de fechamento">
                <NumberInput value={cardDraft.closingDay} onChange={(v) => setCardDraft({ ...cardDraft, closingDay: v ?? 10 })} min={1} max={28} />
              </Field>
              <Field label="Dia de vencimento">
                <NumberInput value={cardDraft.dueDay} onChange={(v) => setCardDraft({ ...cardDraft, dueDay: v ?? 20 })} min={1} max={28} />
              </Field>
            </div>
            <Field label="Conta padrão para pagar fatura">
              <Select value={cardDraft.accountId} onChange={(accountId) => setCardDraft({ ...cardDraft, accountId })} placeholder="Nenhuma" options={activeAccounts.map((a) => ({ value: a.id, label: a.name }))} />
            </Field>
          </div>
        )}
      </Modal>

      <Modal
        open={purchaseOpen}
        size="md"
        title="Nova compra no cartão"
        subtitle="Contabilizada como despesa na data da compra (parcelas exatas em centavos)."
        onClose={() => setPurchaseOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPurchaseOpen(false)}>Cancelar</Button>
            <Button variant="primary" icon="cart" onClick={handleSaveCardPurchase}>Registrar compra</Button>
          </>
        }
      >
        <div class="stack">
          {cpError && <Alert tone="danger">{cpError}</Alert>}
          <div class="form-grid">
            <Field label="Cartão">
              <Select value={cpCardId} onChange={setCpCardId} options={activeCards.map((c) => ({ value: c.id, label: c.name }))} />
            </Field>
            <Field label="Data da compra">
              <DateInput value={cpDate} onChange={setCpDate} />
            </Field>
            <Field label="Descrição" full>
              <TextInput value={cpDesc} onInput={setCpDesc} placeholder="Ex.: Jogo de pneus" />
            </Field>
            <Field label="Valor total">
              <MoneyInput value={cpTotal} onChange={setCpTotal} />
            </Field>
            <Field label="Parcelas">
              <NumberInput value={cpInstallments} onChange={setCpInstallments} min={1} max={60} step={1} />
            </Field>
            <Field label="Categoria">
              <Select value={cpCat} onChange={setCpCat} options={EXPENSE_CATEGORY.map((o) => ({ value: o.value, label: o.label }))} />
            </Field>
            <Field label="Loja">
              <TextInput value={cpStore} onInput={setCpStore} />
            </Field>
            <Field label="Tarefa do projeto (opcional)">
              <Select value={cpProjectId} onChange={setCpProjectId} placeholder="Nenhuma" options={projectItems.map((p) => ({ value: p.id, label: p.title }))} />
            </Field>
            <Field label="Manutenção (opcional)">
              <Select value={cpMaintId} onChange={setCpMaintId} placeholder="Nenhuma" options={maintenance.map((m) => ({ value: m.id, label: m.description || m.component || 'Serviço' }))} />
            </Field>
            <Field label="Observações" full>
              <TextArea value={cpNotes} onInput={setCpNotes} rows={2} />
            </Field>
          </div>
          {previewSplit && cpCardId && (
            <Alert tone="info" title="Prévia do parcelamento">
              1ª fatura: <strong>{computeCardCycleMonth(cpDate, cards.find((c) => c.id === cpCardId)?.closingDay ?? 10)}</strong> ·{' '}
              {previewSplit.length > 1
                ? `${previewSplit.length}x (1ª parcela ${formatBRL(previewSplit[0])}, demais ${formatBRL(previewSplit[1])})`
                : `À vista: ${formatBRL(previewSplit[0])}`}
            </Alert>
          )}
        </div>
      </Modal>

      <Modal
        open={!!payModal}
        size="sm"
        title={`Pagar fatura ${payModal?.month || ''}`}
        subtitle={payModal?.card.name}
        onClose={() => setPayModal(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPayModal(null)}>Cancelar</Button>
            <Button variant="primary" icon="check" onClick={handlePayInvoice}>Confirmar pagamento</Button>
          </>
        }
      >
        <div class="stack">
          {payError && <Alert tone="danger">{payError}</Alert>}
          <p class="muted">Este pagamento debita a conta escolhida e liquida a fatura sem duplicar as despesas.</p>
          <Field label="Conta para débito">
            <Select value={payAccountId} onChange={setPayAccountId} placeholder="Selecione…" options={activeAccounts.map((a) => ({ value: a.id, label: a.name }))} />
          </Field>
          <Field label="Valor do pagamento">
            <MoneyInput value={payAmount} onChange={setPayAmount} />
          </Field>
          <Field label="Data do pagamento">
            <DateInput value={payDate} onChange={setPayDate} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={catModalOpen && !!catDraft}
        size="sm"
        title={catDraft && categories.some((c) => c.id === catDraft.id) ? 'Editar categoria' : 'Nova categoria'}
        onClose={() => setCatModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCatModalOpen(false)}>Cancelar</Button>
            <Button variant="primary" onClick={handleSaveCategory}>Salvar</Button>
          </>
        }
      >
        {catDraft && (
          <div class="stack">
            {catError && <Alert tone="danger">{catError}</Alert>}
            <Field label="Nome">
              <TextInput value={catDraft.name} onInput={(name) => setCatDraft({ ...catDraft, name })} />
            </Field>
            <Field label="Tipo">
              <Select<'despesa' | 'receita'>
                value={catDraft.kind}
                onChange={(kind) => setCatDraft({ ...catDraft, kind })}
                options={[
                  { value: 'despesa', label: 'Despesa' },
                  { value: 'receita', label: 'Receita' },
                ]}
              />
            </Field>
            <Field label="Cor">
              <input type="color" class="color-input" value={catDraft.color} onInput={(e) => setCatDraft({ ...catDraft, color: (e.target as HTMLInputElement).value })} />
            </Field>
            {catDraft.kind === 'despesa' && (
              <Field label="Orçamento mensal (opcional)" hint="Acompanhe na aba Orçamentos e resumo.">
                <MoneyInput
                  value={catDraft.budgetMonthly}
                  onChange={(budgetMonthly) => setCatDraft({ ...catDraft, budgetMonthly })}
                />
              </Field>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={recModalOpen && !!recDraft}
        size="sm"
        title="Regra recorrente"
        subtitle="Gera lançamentos pendentes apenas quando você clicar em Gerar."
        onClose={() => setRecModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRecModalOpen(false)}>Cancelar</Button>
            <Button variant="primary" onClick={handleSaveRecurring}>Salvar regra</Button>
          </>
        }
      >
        {recDraft && (
          <div class="stack">
            {recError && <Alert tone="danger">{recError}</Alert>}
            <Field label="Descrição">
              <TextInput value={recDraft.description} onInput={(description) => setRecDraft({ ...recDraft, description })} />
            </Field>
            <Field label="Tipo">
              <Select<'expense' | 'income'>
                value={recDraft.kind}
                onChange={(kind) => setRecDraft({ ...recDraft, kind })}
                options={[
                  { value: 'expense', label: 'Despesa' },
                  { value: 'income', label: 'Receita' },
                ]}
              />
            </Field>
            <Field label="Valor">
              <MoneyInput value={recDraft.amount} onChange={(v) => setRecDraft({ ...recDraft, amount: v ?? 0 })} />
            </Field>
            <Field label="Frequência">
              <Select<RecurringFrequency>
                value={recDraft.frequency}
                onChange={(frequency) => setRecDraft({ ...recDraft, frequency })}
                options={[
                  { value: 'mensal', label: 'Mensal' },
                  { value: 'semanal', label: 'Semanal' },
                  { value: 'anual', label: 'Anual' },
                ]}
              />
            </Field>
            <Field label="Próxima data">
              <DateInput value={recDraft.nextDate} onChange={(nextDate) => setRecDraft({ ...recDraft, nextDate })} />
            </Field>
            <Field label="Conta padrão">
              <Select value={recDraft.accountId} onChange={(accountId) => setRecDraft({ ...recDraft, accountId })} placeholder="Nenhuma" options={activeAccounts.map((a) => ({ value: a.id, label: a.name }))} />
            </Field>
            <Toggle checked={recDraft.active} onChange={(active) => setRecDraft({ ...recDraft, active })} label="Regra ativa" />
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={!!deleteOpTarget}
        title={`Excluir "${deleteOpTarget?.description || ''}"?`}
        message="Os vínculos de mídia deste lançamento serão limpos atomicamente."
        confirmLabel="Excluir lançamento"
        onCancel={() => setDeleteOpTarget(null)}
        onConfirm={async () => {
          if (!deleteOpTarget) return;
          await deleteExpense(deleteOpTarget.id);
          setDeleteOpTarget(null);
        }}
      />
    </>
  );
}
