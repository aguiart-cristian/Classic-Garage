/**
 * Aba Financeiro simplificada — registro pessoal de gastos do veículo.
 *
 * - Total gasto efetivamente pago em destaque no topo (por veículo ativo).
 * - Gastos pendentes/parciais/parcelados marcados na lista com valor separado do total pago
 *   e ação "Marcar como pago" (com confirmação).
 * - Formulário simples com 3 campos: Data (hoje), Descrição e Valor em reais (centavos inteiros).
 * - Preserva 100% dos campos existentes ao editar e limpa vínculos atomicamente ao excluir.
 */
import { useMemo, useRef, useState } from 'preact/hooks';
import { EXPENSE_CATEGORY, labelOf } from '../data/options';
import { deleteExpense, newExpense, saveExpense } from '../db/repo';
import {
  computeSimpleExpensesSummary,
  listSimpleExpenses,
  remainingAmountOfOp,
  settledAmountOfOp,
} from '../lib/finance';
import { VirtualList } from '../components/VirtualList';
import { useSearchHighlight } from '../lib/scroll-highlight';
import { formatBRL, formatDate, sumCents, todayISO } from '../lib/utils';
import { extractDocumentFromImage } from '../services/documentExtract';
import { addMediaFiles } from '../services/media';
import { useApp, useCollection } from '../state/hooks';
import type {
  Expense,
  ExpenseCategory,
  InspectionItem,
  MaintenanceRecord,
  ProjectItem,
  Purchase,
} from '../types';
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
  PageHeader,
  Select,
  TextInput,
} from '../components/ui';

interface ExpenseFormState {
  date: string;
  description: string;
  category: ExpenseCategory;
  amount: number | null;
}

export function FinancePage(props: { query?: URLSearchParams }) {
  const { vehicle } = useApp();
  const ops = useCollection<Expense>('expenses', vehicle.id);
  const products = useCollection<Purchase>('purchases', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const inspectionItems = useCollection<InspectionItem>('inspectionItems', vehicle.id);

  const expenses = useMemo(() => listSimpleExpenses(ops), [ops]);
  const summary = useMemo(() => computeSimpleExpensesSummary(ops), [ops]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products]);
  const maintMap = useMemo(() => new Map(maintenance.map((m) => [m.id, m.description || m.component || 'Manutenção'])), [maintenance]);
  const projectMap = useMemo(() => new Map(projectItems.map((p) => [p.id, p.title])), [projectItems]);
  const inspMap = useMemo(() => new Map(inspectionItems.map((i) => [i.id, i.name])), [inspectionItems]);

  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<ExpenseCategory | ''>('');
  const filteredExpenses = useMemo(
    () =>
      categoryFilter
        ? expenses.filter((item) => (item.category || 'outros') === categoryFilter)
        : expenses,
    [expenses, categoryFilter],
  );
  useSearchHighlight(props.query, () => setCategoryFilter(''), { ready: filteredExpenses.length > 0 });
  const filteredPaidTotal = useMemo(
    () => sumCents(filteredExpenses.map((op) => settledAmountOfOp(op))),
    [filteredExpenses],
  );

  // Modal Adicionar / Editar gasto
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState<ExpenseFormState>({
    date: todayISO(),
    description: '',
    category: 'manutencao',
    amount: null,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [scanningImage, setScanningImage] = useState(false);
  const [scanNotice, setScanNotice] = useState<{ tone: 'info' | 'warning'; text: string } | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);
  const receiptGalleryRef = useRef<HTMLInputElement>(null);

  // Confirmação de "Marcar como pago"
  const [markPaidTarget, setMarkPaidTarget] = useState<Expense | null>(null);
  const [markingPaid, setMarkingPaid] = useState(false);

  // Confirmação de exclusão
  const [deleteTarget, setDeleteTarget] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openNew() {
    setEditing(null);
    setForm({ date: todayISO(), description: '', category: 'manutencao', amount: null });
    setFormError(null);
    setScanNotice(null);
    setReceiptFile(null);
    setModalOpen(true);
  }

  function openEdit(item: Expense) {
    setEditing(item);
    setForm({
      date: item.date || todayISO(),
      description: item.description,
      category: item.category || 'outros',
      amount: item.amount,
    });
    setFormError(null);
    setScanNotice(null);
    setReceiptFile(null);
    setModalOpen(true);
  }

  async function handleScanReceipt(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setScanningImage(true);
    setScanNotice(null);
    setFormError(null);
    try {
      const res = await extractDocumentFromImage(file, 'receipt');
      if (!res.ok) {
        setScanNotice({ tone: 'warning', text: res.reason });
        return;
      }
      const d = res.data;
      setReceiptFile(file);
      const combinedDesc =
        d.name && d.store && !d.name.toLowerCase().includes(d.store.toLowerCase())
          ? `${d.name} — ${d.store}`
          : d.name || d.store;
      setForm((prev) => ({
        date: d.date || prev.date || todayISO(),
        description: combinedDesc || prev.description,
        category: d.expenseCategory || prev.category,
        amount: d.amountCents !== null ? d.amountCents : prev.amount,
      }));
      setScanNotice({
        tone: 'info',
        text: 'Dados preenchidos pela imagem — revise todos os campos antes de salvar.',
      });
    } finally {
      setScanningImage(false);
      if (scanInputRef.current) scanInputRef.current.value = '';
    }
  }

  async function handleSave(e: Event) {
    e.preventDefault();
    const desc = form.description.trim();
    const date = form.date || todayISO();

    if (!date) {
      setFormError('Informe a data do gasto.');
      return;
    }
    if (!desc) {
      setFormError('Informe a descrição do gasto.');
      return;
    }
    if (form.amount === null || form.amount <= 0) {
      setFormError('Informe um valor válido maior que zero (ex.: 1.250,50).');
      return;
    }
    if (editing && editing.paymentStatus === 'parcial' && editing.paidAmount !== null && editing.paidAmount !== undefined && form.amount < editing.paidAmount) {
      setFormError(
        `O valor total não pode ser menor que o valor já pago (${formatBRL(editing.paidAmount)}).`,
      );
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      let savedId = '';
      if (editing) {
        // Preserva todos os campos existentes (vínculos, notas, parcelamento, etc.)
        const updated: Expense = {
          ...editing,
          date,
          description: desc,
          category: form.category,
          amount: form.amount,
          paidDate: editing.paymentStatus === 'pago' ? date : editing.paidDate,
        };
        await saveExpense(updated);
        savedId = updated.id;
        setFeedback({ tone: 'success', text: 'Gasto atualizado.' });
      } else {
        const created = newExpense(vehicle.id, {
          kind: 'expense',
          paymentStatus: 'pago',
          date,
          paidDate: date,
          description: desc,
          category: form.category,
          amount: form.amount,
        });
        await saveExpense(created);
        savedId = created.id;
        setFeedback({ tone: 'success', text: 'Gasto adicionado.' });
      }
      if (receiptFile && savedId) {
        await addMediaFiles([receiptFile], {
          vehicleId: vehicle.id,
          refs: [`expense:${savedId}`],
          tags: ['nota-fiscal'],
          description: `Comprovante — ${desc}`,
          takenAt: date,
        });
      }
      setReceiptFile(null);
      setModalOpen(false);
      setEditing(null);
    } catch (err) {
      setFormError((err as Error).message || 'Não foi possível salvar o gasto.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmMarkPaid() {
    if (!markPaidTarget) return;
    setMarkingPaid(true);
    try {
      await saveExpense({
        ...markPaidTarget,
        paymentStatus: 'pago',
        paidAmount: null,
        paidDate: todayISO(),
      });
      setFeedback({
        tone: 'success',
        text: `"${markPaidTarget.description}" marcado como pago.`,
      });
      setMarkPaidTarget(null);
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível atualizar o status do gasto.',
      });
      setMarkPaidTarget(null);
    } finally {
      setMarkingPaid(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteExpense(deleteTarget.id);
      setFeedback({ tone: 'info', text: `Gasto "${deleteTarget.description}" excluído.` });
      setDeleteTarget(null);
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: (err as Error).message || 'Não foi possível excluir o gasto.',
      });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  function buildLinkWarnings(item: Expense): string[] {
    const warnings: string[] = [];
    if (item.purchaseId) {
      const name = productMap.get(item.purchaseId);
      warnings.push(
        name
          ? `• Vinculado ao produto "${name}" (o vínculo no produto será limpo, mas o produto não será apagado).`
          : '• Vinculado a um produto (o vínculo será limpo sem apagar o produto).',
      );
    }
    if (item.maintenanceId) {
      const name = maintMap.get(item.maintenanceId);
      warnings.push(
        name
          ? `• Vinculado à manutenção "${name}" (o registro de manutenção será mantido).`
          : '• Vinculado a um registro de manutenção (o registro de manutenção será mantido).',
      );
    }
    if (item.projectItemId) {
      const name = projectMap.get(item.projectItemId);
      warnings.push(
        name
          ? `• Vinculado à tarefa de projeto "${name}" (a tarefa será mantida).`
          : '• Vinculado a uma tarefa de projeto (a tarefa será mantida).',
      );
    }
    if (item.inspectionItemId) {
      const name = inspMap.get(item.inspectionItemId);
      warnings.push(
        name
          ? `• Vinculado ao item de inspeção "${name}" (a inspeção será mantida).`
          : '• Vinculado a um item de inspeção (a inspeção será mantida).',
      );
    }
    if (item.installmentGroupId) {
      const info =
        item.installmentNumber && item.installments
          ? `parcela ${item.installmentNumber}/${item.installments}`
          : 'compra parcelada';
      warnings.push(`• Faz parte de um parcelamento (${info}). Apenas esta parcela será excluída.`);
    }
    return warnings;
  }

  function deleteMessage(item: Expense): string {
    const base = `Excluir o gasto "${item.description}" de ${formatBRL(item.amount)} (${formatDate(item.date)})?`;
    const warnings = buildLinkWarnings(item);
    if (!warnings.length) return base;
    return `${base}\n\nAtenção aos vínculos:\n${warnings.join('\n')}`;
  }

  function markPaidMessage(item: Expense): string {
    const remaining = remainingAmountOfOp(item);
    if (item.paymentStatus === 'parcial') {
      return `Marcar "${item.description}" como pago?\n\nValor restante de ${formatBRL(remaining)} será somado ao Total gasto (total do item: ${formatBRL(item.amount)}).`;
    }
    return `Marcar "${item.description}" (${formatBRL(item.amount)}) como pago?\n\nEste valor sairá de Pendente e passará a compor o Total gasto.`;
  }

  const vehicleLabel = `${vehicle.make} ${vehicle.model}${vehicle.year ? ` ${vehicle.year}` : ''}`.trim();

  return (
    <div class="stack">
      <PageHeader
        icon="money"
        title="Financeiro"
        subtitle={`Gastos registrados para ${vehicleLabel}`}
        actions={
          <div class="row-wrap">
            <a class="btn btn-secondary btn-sm" href="#/manutencao?tab=abastecimento">
              Abastecimento
            </a>
            <Button variant="primary" icon="plus" onClick={openNew}>
              Adicionar gasto
            </Button>
          </div>
        }
      />

      {feedback && (
        <Alert tone={feedback.tone}>{feedback.text}</Alert>
      )}

      {/* Total gasto em destaque no topo */}
      <Card class="simple-fin-hero">
        <div class="simple-fin-hero-main">
          <span class="simple-fin-label">Total gasto</span>
          <strong class="simple-fin-total tabular">{formatBRL(summary.paidCents)}</strong>
          <span class="simple-fin-meta">
            {summary.count === 0
              ? 'Nenhum gasto registrado neste veículo'
              : summary.count === 1
                ? '1 gasto registrado'
                : `${summary.count} gastos registrados`}
          </span>
        </div>

        {summary.pendingCents > 0 && (
          <div class="simple-fin-pending" role="status">
            <Badge tone="warning">Pendente</Badge>
            <strong class="tabular">{formatBRL(summary.pendingCents)}</strong>
            <span class="muted">
              ({summary.pendingCount} {summary.pendingCount === 1 ? 'item em aberto' : 'itens em aberto'}, fora do total pago)
            </span>
          </div>
        )}
      </Card>

      {/* Lista de gastos */}
      <Card
        title="Gastos"
        subtitle={
          categoryFilter
            ? `${labelOf(EXPENSE_CATEGORY, categoryFilter)} · pago: ${formatBRL(filteredPaidTotal)}`
            : 'Ordenados do mais recente ao mais antigo'
        }
        padded={filteredExpenses.length === 0}
        actions={
          expenses.length > 0 ? (
            <div class="row-wrap">
              <Select<ExpenseCategory | ''>
                value={categoryFilter}
                onChange={setCategoryFilter}
                placeholder="Todas as categorias"
                options={EXPENSE_CATEGORY.map((c) => ({ value: c.value, label: c.label }))}
                aria-label="Filtrar gastos por categoria"
              />
              {categoryFilter && (
                <Button variant="ghost" size="sm" icon="x" onClick={() => setCategoryFilter('')}>
                  Limpar
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {expenses.length === 0 ? (
          <EmptyState
            icon="money"
            title="Nenhum gasto registrado"
            text={`Adicione os gastos de manutenção, peças ou personalização do ${vehicleLabel}.`}
            action={
              <Button variant="primary" icon="plus" onClick={openNew}>
                Adicionar gasto
              </Button>
            }
          />
        ) : filteredExpenses.length === 0 ? (
          <EmptyState
            icon="search"
            title="Nenhum gasto nesta categoria"
            text="Selecione outra categoria ou limpe o filtro para ver todos os gastos."
            action={
              <Button variant="secondary" size="sm" onClick={() => setCategoryFilter('')}>
                Mostrar todas as categorias
              </Button>
            }
          />
        ) : (
          <VirtualList
            items={filteredExpenses}
            getItemKey={(item) => item.id}
            class="simple-exp-list"
            ariaLabel="Lista de gastos"
            estimateSize={78}
            scrollToId={props.query?.get('highlight') || null}
            renderItem={(item) => {
              const isOpen =
                item.paymentStatus === 'pendente' ||
                item.paymentStatus === 'parcial' ||
                item.paymentStatus === 'parcelado';
              const settled = settledAmountOfOp(item);
              const remaining = remainingAmountOfOp(item);

              return (
                <div data-search-id={item.id} class="simple-exp-row">
                  <div class="simple-exp-main">
                    <div class="simple-exp-head">
                      <strong class="simple-exp-desc">{item.description}</strong>
                      <span class="simple-exp-amount tabular">{formatBRL(item.amount)}</span>
                    </div>
                    <div class="simple-exp-sub">
                      <span class="tabular">{formatDate(item.date)}</span>
                      <Badge tone="muted">{labelOf(EXPENSE_CATEGORY, item.category || 'outros')}</Badge>
                      {item.paymentStatus === 'pendente' && <Badge tone="warning">Pendente</Badge>}
                      {item.paymentStatus === 'parcelado' && <Badge tone="info">Parcelado</Badge>}
                      {item.paymentStatus === 'parcial' && (
                        <>
                          <Badge tone="info">Parcial</Badge>
                          <span class="tabular">
                            Pago {formatBRL(settled)} · Resta {formatBRL(remaining)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div class="simple-exp-actions">
                    {isOpen && (
                      <Button
                        variant="secondary"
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
                      onClick={() => openEdit(item)}
                    >
                      Editar
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="trash"
                      onClick={() => setDeleteTarget(item)}
                    >
                      Excluir
                    </Button>
                  </div>
                </div>
              );
            }}
          />
        )}
      </Card>

      {/* Modal Adicionar / Editar gasto */}
      <Modal
        open={modalOpen}
        size="sm"
        title={editing ? 'Editar gasto' : 'Adicionar gasto'}
        onClose={() => !saving && setModalOpen(false)}
        dismissable={!saving}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              Cancelar
            </Button>
            <Button variant="primary" type="submit" form="simple-expense-form" loading={saving}>
              {editing ? 'Salvar alterações' : 'Salvar gasto'}
            </Button>
          </>
        }
      >
        <form id="simple-expense-form" class="stack" onSubmit={handleSave}>
          <div class="ai-scan-bar">
            <div class="ai-scan-bar-copy">
              <strong>Preencher por comprovante ou print</strong>
              <span>Tire foto da nota ou envie um print para sugerir os campos.</span>
            </div>
            <input
              ref={scanInputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => void handleScanReceipt((e.currentTarget as HTMLInputElement).files)}
            />
            <Button
              variant="secondary"
              size="sm"
              icon="camera"
              loading={scanningImage}
              disabled={saving}
              onClick={() => scanInputRef.current?.click()}
            >
              {scanningImage ? 'Lendo imagem com IA...' : 'Ler foto ou print com IA'}
            </Button>
          </div>

          {scanNotice && <Alert tone={scanNotice.tone}>{scanNotice.text}</Alert>}
          {formError && <Alert tone="danger">{formError}</Alert>}

          {editing && buildLinkWarnings(editing).length > 0 && (
            <Alert tone="info">
              Este gasto possui vínculo com outro registro do app. A edição altera apenas a data, descrição e valor deste gasto, preservando o vínculo.
            </Alert>
          )}

          <Field label="Data" htmlFor="exp-date">
            <DateInput
              id="exp-date"
              value={form.date}
              onChange={(date) => setForm((f) => ({ ...f, date }))}
              required
            />
          </Field>

          <Field label="Descrição" htmlFor="exp-desc">
            <TextInput
              id="exp-desc"
              value={form.description}
              onInput={(description) => setForm((f) => ({ ...f, description }))}
              placeholder="Ex.: Troca de óleo e filtro"
              required
              autoFocus
            />
          </Field>

          <Field label="Categoria" htmlFor="exp-category">
            <Select<ExpenseCategory>
              id="exp-category"
              value={form.category}
              onChange={(category) => setForm((f) => ({ ...f, category: category || 'outros' }))}
              options={EXPENSE_CATEGORY.map((c) => ({ value: c.value, label: c.label }))}
            />
          </Field>

          <Field label="Valor (R$)" htmlFor="exp-amount" hint="Aceita formato brasileiro, ex.: 1.250,50">
            <MoneyInput
              id="exp-amount"
              value={form.amount}
              onChange={(amount) => setForm((f) => ({ ...f, amount }))}
              placeholder="0,00"
            />
          </Field>

          <Field
            label="Foto do comprovante na Galeria (opcional)"
            hint={receiptFile ? `Selecionado: ${receiptFile.name} (salvo em Galeria → Financeiro)` : 'Salva localmente na Galeria com etiqueta Nota fiscal.'}
          >
            <input
              ref={receiptGalleryRef}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(e) => {
                const f = (e.currentTarget as HTMLInputElement).files?.[0] ?? null;
                setReceiptFile(f);
              }}
            />
            <div class="row-wrap">
              <Button
                variant="secondary"
                size="sm"
                icon="camera"
                onClick={() => receiptGalleryRef.current?.click()}
              >
                {receiptFile ? 'Trocar foto do comprovante' : 'Anexar comprovante'}
              </Button>
              {receiptFile && (
                <Button variant="ghost" size="sm" icon="x" onClick={() => setReceiptFile(null)}>
                  Remover
                </Button>
              )}
            </div>
          </Field>
        </form>
      </Modal>

      {/* Confirmação: Marcar como pago */}
      <ConfirmDialog
        open={Boolean(markPaidTarget)}
        variant="primary"
        title="Confirmar pagamento"
        message={markPaidTarget ? markPaidMessage(markPaidTarget) : ''}
        confirmLabel="Marcar como pago"
        loading={markingPaid}
        onCancel={() => setMarkPaidTarget(null)}
        onConfirm={handleConfirmMarkPaid}
      />

      {/* Confirmação: Excluir gasto */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        variant="danger"
        title="Excluir gasto?"
        message={deleteTarget ? deleteMessage(deleteTarget) : ''}
        confirmLabel="Excluir gasto"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
