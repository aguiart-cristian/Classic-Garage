import { useMemo, useState } from 'preact/hooks';
import {
  CONDITION,
  EXPENSE_CATEGORY,
  PRIORITY,
  PROJECT_PHASE,
  PROJECT_STATUS,
  labelOf,
} from '../data/options';
import { createActionFromReportItem } from '../db/repo';
import { computeDashboardMetrics, type ReminderDueStatus } from '../lib/dashboard';
import { formatBRL, formatDate, formatKm, relativeTime } from '../lib/utils';
import { findActiveActionForInspectionItem, type TriageItemView } from '../lib/workflow';
import { useApp, useCollection } from '../state/hooks';
import type {
  ActionItem,
  Activity,
  Expense,
  InspectionCategory,
  InspectionItem,
  ProjectItem,
  Reminder,
} from '../types';
import { Icon } from '../components/Icon';
import { useToast } from '../components/ToastProvider';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  OptionBadge,
  ProgressBar,
  Stat,
} from '../components/ui';
import { Suspense, lazy } from 'preact/compat';
const VehicleBlueprint = lazy(() =>
  import('../components/VehicleBlueprint').then((m) => ({ default: m.VehicleBlueprint })),
);
import { VehiclePhoto } from '../components/VehiclePhoto';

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

export function DashboardPage() {
  const { vehicle, settings } = useApp();
  const { showToast } = useToast();

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const items = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const activities = useCollection<Activity>('activity', vehicle.id);
  const actionItems = useCollection<ActionItem>('actionItems', vehicle.id);

  const [promotingId, setPromotingId] = useState<string | null>(null);

  async function handleAddToPlan(entry: TriageItemView) {
    setPromotingId(entry.item.id);
    try {
      const res = await createActionFromReportItem(vehicle.id, entry);
      if (res.alreadyExisted) {
        showToast('Este item já está no Plano de Ação.', 'info');
      } else {
        showToast('Item enviado para o Plano de Ação.', 'success');
      }
    } catch {
      showToast('Não foi possível enviar o item para o Plano de Ação.', 'error');
    } finally {
      setPromotingId(null);
    }
  }

  const metrics = useMemo(
    () =>
      computeDashboardMetrics({
        vehicle,
        categories,
        items,
        projectItems,
        expenses,
        reminders,
        activities,
        settings,
      }),
    [vehicle, categories, items, projectItems, expenses, reminders, activities, settings],
  );

  const vehicleName = `${vehicle.make} ${vehicle.model}`.trim() || 'Veículo sem nome';
  const vehicleYear = vehicle.year ? (vehicle.modelYear && vehicle.modelYear !== vehicle.year ? `${vehicle.year}/${vehicle.modelYear}` : String(vehicle.year)) : 'Ano não informado';

  return (
    <>
      {/* Resumo do veículo */}
      <section class="hero-vehicle" aria-label="Resumo do veículo">
        <div class="hero-photo">
          <VehiclePhoto
            mediaId={vehicle.mainPhotoId}
            alt={vehicleName}
            variant="full"
            placeholderLabel="Sem foto principal"
          />
        </div>

        <div class="hero-info">
          <div class="hero-kicker">Veículo em gestão</div>
          <h1 class="hero-title">
            {vehicleName} <span class="muted">· {vehicleYear}</span>
          </h1>
          <div class="hero-specs">
            <span class="hero-spec">
              <Icon name="tag" size={14} class="muted" />
              {vehicle.version || 'Versão não confirmada'}
            </span>
            <span class="hero-spec">
              <Icon name="engine" size={14} class="muted" />
              {vehicle.engine || 'Motor não informado'}
            </span>
            <span class="hero-spec tabular">
              <Icon name="dashboard" size={14} class="muted" />
              {vehicle.mileage !== null ? formatKm(vehicle.mileage) : 'Km não informada'}
            </span>
            {vehicle.color && (
              <span class="hero-spec">
                <Icon name="brush" size={14} class="muted" />
                {vehicle.color}
              </span>
            )}
          </div>
          <div class="hero-badges">
            <OptionBadge options={PROJECT_PHASE} value={vehicle.projectPhase} icon="flag" />
            <OptionBadge options={CONDITION} value={vehicle.condition} />
            {metrics.vehicle.missingLabels.length > 0 && (
              <Badge tone="warning" icon="info" title={`Campos pendentes: ${metrics.vehicle.missingLabels.join(', ')}`}>
                Perfil {metrics.vehicle.filled}/{metrics.vehicle.total} preenchido
              </Badge>
            )}
          </div>
        </div>

        <div class="hero-cta">
          <a class="btn btn-primary btn-sm" href="#/inspecao">
            <Icon name="checkCircle" size={16} />
            <span>Ir para Inspeções</span>
          </a>
          <a class="btn btn-secondary btn-sm" href="#/scanner">
            <Icon name="camera" size={16} />
            <span>Scanner Visual</span>
          </a>
          <a class="btn btn-secondary btn-sm" href="#/veiculo">
            <Icon name="car" size={16} />
            <span>Dados do veículo</span>
          </a>
        </div>
      </section>

      {metrics.isFreshStart && (
        <Alert
          tone="accent"
          icon="info"
          title="Bem-vindo ao Classic Garage"
          class="mb"
          action={
            <a class="btn btn-subtle btn-sm" href="#/veiculo">
              Confirmar dados
            </a>
          }
        >
          Sua oficina local está pronta com <strong>{categories.length} categorias</strong> e{' '}
          <strong>{items.length} itens de inspeção</strong> para o {vehicleName}. Comece
          confirmando versão, motor e quilometragem e avaliando os componentes em <strong>Inspeções</strong>.
        </Alert>
      )}

      {/* Indicadores principais */}
      <div class="kpi-grid" aria-label="Indicadores principais">
        <Stat
          icon="checkCircle"
          tone="accent"
          label="Progresso da inspeção"
          value={`${metrics.inspection.completionPct}%`}
          hint={`${metrics.inspection.evaluated} de ${metrics.inspection.applicable} itens avaliados`}
          href="#/inspecao"
        />
        <Stat
          icon="roadmap"
          tone="info"
          label="Progresso do projeto"
          value={metrics.project.active > 0 ? `${metrics.project.completionPct}%` : '—'}
          hint={
            metrics.project.active > 0
              ? `${metrics.project.completed} concluída(s) · ${metrics.project.inProgress} em andamento`
              : 'Nenhuma tarefa cadastrada'
          }
          href="#/projeto"
        />
        <Stat
          icon="wrench"
          tone={metrics.maintenance.overdueCount > 0 ? 'danger' : metrics.maintenance.dueSoonCount > 0 ? 'warning' : 'success'}
          label="Lembretes de manutenção"
          value={metrics.maintenance.activeCount > 0 ? `${metrics.maintenance.overdueCount + metrics.maintenance.dueSoonCount}` : '0'}
          hint={
            metrics.maintenance.activeCount > 0
              ? `${metrics.maintenance.overdueCount} atrasado(s) · ${metrics.maintenance.dueSoonCount} próximo(s)`
              : 'Nenhum lembrete ativo'
          }
          href="#/manutencao"
        />
        <Stat
          icon="money"
          tone="neutral"
          label="Total pago registrado"
          value={metrics.finance.count > 0 ? formatBRL(metrics.finance.paidCents) : 'R$ 0,00'}
          hint={
            metrics.finance.pendingCents + metrics.finance.installmentCents > 0
              ? `${formatBRL(metrics.finance.pendingCents + metrics.finance.installmentCents)} pendente/parcelado`
              : metrics.finance.count > 0
                ? `${metrics.finance.count} lançamento(s)`
                : 'Nenhum gasto registrado'
          }
          href="#/financeiro"
        />
      </div>

      {/* Inspeção por área (Blueprint interativo) + itens pendentes */}
      <div class="dash-grid">
        <Card
          title="Mapa de inspeção por área"
          subtitle="Clique em uma zona do diagrama ou na barra correspondente para filtrar as inspeções."
          icon="checkCircle"
          actions={
            <a class="btn btn-ghost btn-sm" href="#/inspecao">
              Ver todas <Icon name="right" size={14} />
            </a>
          }
        >
          {metrics.inspection.byGroup.length === 0 ? (
            <EmptyState
              icon="checkCircle"
              title="Nenhuma categoria cadastrada"
              text="As categorias e itens de inspeção aparecerão aqui assim que estiverem disponíveis."
            />
          ) : (
            <Suspense fallback={<div class="photo-skeleton" style={{ height: '240px', borderRadius: '10px' }} />}>
              <VehicleBlueprint vehicleName={vehicleName} groups={metrics.inspection.byGroup} />
            </Suspense>
          )}
        </Card>

        <Card
          title="Itens pendentes de inspeção"
          subtitle="Itens marcados para limpeza, verificação, manutenção, reparo, troca ou ausentes."
          icon="alert"
          actions={
            metrics.inspection.highPriorityIssues > 0 ? (
              <Badge tone="danger">{metrics.inspection.highPriorityIssues} prioridade alta/crítica</Badge>
            ) : undefined
          }
        >
          {metrics.inspection.pendingItems.length === 0 ? (
            <EmptyState
              icon="check"
              title={metrics.inspection.evaluated === 0 ? 'Nenhum item avaliado ainda' : 'Nenhuma pendência registrada'}
              text={
                metrics.inspection.evaluated === 0
                  ? 'Avalie os componentes do veículo na seção Inspeções para acompanhar reparos e prioridades.'
                  : 'Até o momento, nenhum item avaliado foi marcado com necessidade de reparo ou atenção.'
              }
              action={
                <a class="btn btn-secondary btn-sm" href="#/inspecao">
                  Ir para Inspeções
                </a>
              }
            />
          ) : (
            <div class="item-list">
              {metrics.inspection.pendingTriage.map((entry) => {
                const alreadyInPlan = Boolean(
                  findActiveActionForInspectionItem(actionItems, entry.item.id),
                );
                return (
                  <div class="item-row dash-pending-row" key={entry.item.id}>
                    <a
                      class="dash-pending-link"
                      href={`#/inspecao/item/${entry.item.id}`}
                    >
                      <div class="item-row-main">
                        <div class="item-row-title">{entry.item.name}</div>
                        <div class="item-row-sub">{entry.diagnosisSummary}</div>
                      </div>
                    </a>
                    <div class="item-row-end dash-pending-actions">
                      <Badge tone={entry.severity === 'critical' ? 'danger' : 'warning'}>
                        {entry.severity === 'critical' ? 'Crítico' : 'Atenção'}
                      </Badge>
                      {alreadyInPlan ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="check"
                          disabled
                          class="dash-plan-btn is-done"
                          title="Já adicionado ao Plano de Ação"
                        >
                          No Plano
                        </Button>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={promotingId === entry.item.id}
                          class="dash-plan-btn"
                          onClick={() => void handleAddToPlan(entry)}
                        >
                          + Ao Plano
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* Projeto e melhorias + Manutenção */}
      <div class="dash-grid-equal">
        <Card
          title="Melhorias planejadas e tarefas"
          subtitle="Separação entre reparos/manutenções necessários e upgrades opcionais."
          icon="roadmap"
          actions={
            <a class="btn btn-ghost btn-sm" href="#/projeto">
              Ver projeto <Icon name="right" size={14} />
            </a>
          }
        >
          {metrics.project.active === 0 ? (
            <EmptyState
              icon="roadmap"
              title="Nenhuma tarefa no projeto ainda"
              text="Adicione reparos, personalizações, dependências e prioridades no módulo Meu projeto para acompanhar o andamento por aqui."
              action={
                <a class="btn btn-secondary btn-sm" href="#/projeto">
                  Abrir Meu projeto
                </a>
              }
            />
          ) : (
            <>
              <div class="row-wrap mb-sm">
                <Badge tone="warning">{metrics.project.pendingRestoration} reparo(s)/manutenção</Badge>
                <Badge tone="purple">{metrics.project.plannedUpgrades} melhoria(s) planejada(s)</Badge>
                {metrics.project.estimatedActiveCents > 0 && (
                  <Badge tone="neutral">Estimativa aberta: {formatBRL(metrics.project.estimatedActiveCents)}</Badge>
                )}
              </div>
              <div class="item-list">
                {metrics.project.topPending.map((task) => (
                  <a class="item-row item-row-link" href={`#/projeto/${task.id}`} key={task.id}>
                    <div class="item-row-main">
                      <div class="item-row-title">{task.title}</div>
                      <div class="item-row-sub">
                        {labelOf(PROJECT_STATUS, task.status)}
                        {task.plannedDate ? ` · Previsto para ${formatDate(task.plannedDate)}` : ''}
                      </div>
                    </div>
                    <div class="item-row-end">
                      <OptionBadge options={PRIORITY} value={task.priority} />
                      <Icon name="right" size={15} class="muted" />
                    </div>
                  </a>
                ))}
              </div>
            </>
          )}
        </Card>

        <Card
          title="Lembretes de manutenção"
          subtitle="Baseado exclusivamente nos intervalos configurados por você ou informados do manual."
          icon="wrench"
          actions={
            <a class="btn btn-ghost btn-sm" href="#/manutencao">
              Ver histórico <Icon name="right" size={14} />
            </a>
          }
        >
          {metrics.maintenance.items.length === 0 ? (
            <EmptyState
              icon="clock"
              title="Nenhum lembrete de manutenção ativo"
              text="Configure lembretes por data ou quilometragem na aba Manutenção para acompanhar trocas e revisões."
              action={
                <a class="btn btn-secondary btn-sm" href="#/manutencao?tab=lembretes">
                  Configurar lembretes
                </a>
              }
            />
          ) : (
            <div class="item-list">
              {metrics.maintenance.items.map(({ reminder, status, nextDate, daysLeft, nextKm, kmLeft }) => (
                <a class="item-row item-row-link" href="#/manutencao?tab=lembretes" key={reminder.id}>
                  <div class="item-row-main">
                    <div class="item-row-title">{reminder.title}</div>
                    <div class="item-row-sub tabular">
                      {nextDate ? `Próxima data: ${formatDate(nextDate)} (${daysLeft !== null && daysLeft < 0 ? `${Math.abs(daysLeft)}d atrasado` : `em ${daysLeft}d`})` : ''}
                      {nextDate && nextKm !== null ? ' · ' : ''}
                      {nextKm !== null ? `Próxima km: ${formatKm(nextKm)} (${kmLeft !== null && kmLeft < 0 ? `${formatKm(Math.abs(kmLeft))} acima` : `faltam ${formatKm(kmLeft)}`})` : ''}
                      {!nextDate && nextKm === null ? 'Falta informar última data/km ou intervalo' : ''}
                    </div>
                  </div>
                  <div class="item-row-end">
                    <Badge tone={reminderTone(status)}>{reminderLabel(status)}</Badge>
                  </div>
                </a>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Financeiro + Atividade recente */}
      <div class="dash-grid-equal">
        <Card
          title="Resumo financeiro"
          subtitle="Resumo consolidado dos gastos registrados para este veículo."
          icon="money"
          actions={
            <a class="btn btn-ghost btn-sm" href="#/financeiro">
              Detalhes <Icon name="right" size={14} />
            </a>
          }
        >
          <div class="finance-strip">
            <div class="finance-box">
              <span class="finance-box-label">Pago</span>
              <span class="finance-box-val">{formatBRL(metrics.finance.paidCents)}</span>
            </div>
            <div class="finance-box">
              <span class="finance-box-label">Pendente / parcelado</span>
              <span class="finance-box-val">
                {formatBRL(metrics.finance.pendingCents + metrics.finance.installmentCents)}
              </span>
            </div>
            <div class="finance-box">
              <span class="finance-box-label">Orçamentos</span>
              <span class="finance-box-val">{formatBRL(metrics.finance.quotedCents)}</span>
            </div>
          </div>

          {metrics.finance.byCategory.length === 0 ? (
            <p class="muted">
              Nenhum gasto lançado até o momento. Os gastos por categoria aparecerão aqui conforme forem registrados.
            </p>
          ) : (
            <div class="cat-spend-list">
              {metrics.finance.byCategory.map((c) => (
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

        <Card
          title="Atividade recente"
          subtitle="Histórico automático agrupado por dia."
          icon="history"
        >
          {metrics.groupedActivity.length === 0 ? (
            <EmptyState
              icon="history"
              title="Sem atividades recentes"
              text="Alterações no veículo, inspeções, manutenções, gastos e projetos aparecerão aqui em ordem cronológica."
            />
          ) : (
            <div class="activity-list">
              {metrics.groupedActivity.map((group) => (
                <div class="activity-row" key={group.id}>
                  <div class="activity-icon" aria-hidden="true">
                    <Icon name={group.icon} size={14} />
                  </div>
                  <div class="activity-body">
                    <div class="activity-title-row">
                      <span class="activity-text">{group.title}</span>
                      {group.count > 1 && (
                        <Badge tone="neutral">{group.count} registros</Badge>
                      )}
                    </div>
                    {group.subtitle && <div class="activity-sub muted">{group.subtitle}</div>}
                    <div class="activity-time">{relativeTime(group.latestAt)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
