import type { ComponentChildren } from 'preact';
import { useMemo } from 'preact/hooks';
import { formatVehicleTitle } from '../lib/catalog-filter';
import { buildTriageSummary } from '../lib/workflow';
import { formatKm } from '../lib/utils';
import { useApp, useCollection } from '../state/hooks';
import type { ActionItem, AnalysisSession, InspectionCategory, InspectionItem, ObdLog } from '../types';
import { Icon } from './Icon';

export type WorkflowStepKey = 'report' | 'analysis' | 'action' | 'obd';

export interface WorkflowHeaderProps {
  activeStep: WorkflowStepKey;
  actions?: ComponentChildren;
}

/**
 * Shared sticky workflow header across Relatório, Central de Análise, Plano de Ação, and OBD-II.
 * Shows active vehicle, current mileage (km), and step tabs with live pending counters.
 */
export function WorkflowHeader({ activeStep, actions }: WorkflowHeaderProps) {
  const { vehicle } = useApp();
  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const items = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const sessions = useCollection<AnalysisSession>('analysisSessions', vehicle.id);
  const actionItems = useCollection<ActionItem>('actionItems', vehicle.id);
  const obdLogs = useCollection<ObdLog>('obdLogs', vehicle.id);

  const reportPendingCount = useMemo(() => {
    const triage = buildTriageSummary(categories, items);
    return triage.critical.length + triage.attention.length;
  }, [categories, items]);

  const analysisPendingCount = useMemo(() => {
    if (sessions.length === 0) return 0;
    const latest = [...sessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
    return latest.recommendations.filter((r) => !r.promotedToActionId).length;
  }, [sessions]);

  const actionPendingCount = useMemo(
    () => actionItems.filter((a) => a.status !== 'done').length,
    [actionItems],
  );

  const obdActiveCount = useMemo(
    () => obdLogs.filter((l) => l.status === 'ativo').length,
    [obdLogs],
  );

  const vehicleTitle = formatVehicleTitle(vehicle);
  const mileageLabel =
    vehicle.mileage !== null ? formatKm(vehicle.mileage) : 'Quilometragem não informada';

  const tabs: {
    key: WorkflowStepKey;
    label: string;
    href: string;
    icon: string;
    count: number;
    countTitle: string;
  }[] = [
    {
      key: 'report',
      label: 'Relatório',
      href: '#/relatorios',
      icon: 'doc',
      count: reportPendingCount,
      countTitle: `${reportPendingCount} item(ns) crítico(s) ou em atenção`,
    },
    {
      key: 'analysis',
      label: 'Central de Análise',
      href: '#/analises',
      icon: 'sparkle',
      count: analysisPendingCount,
      countTitle: `${analysisPendingCount} recomendação(ões) pendente(s) de envio ao plano`,
    },
    {
      key: 'action',
      label: 'Plano de Ação',
      href: '#/plano-de-acao',
      icon: 'roadmap',
      count: actionPendingCount,
      countTitle: `${actionPendingCount} tarefa(s) em aberto`,
    },
    {
      key: 'obd',
      label: 'OBD-II e Sintomas',
      href: '#/obd',
      icon: 'bolt',
      count: obdActiveCount,
      countTitle: `${obdActiveCount} código(s) ou sintoma(s) ativo(s)`,
    },
  ];

  return (
    <section class="workflow-sticky" aria-label="Etapas do fluxo de diagnóstico e manutenção">
      <div class="workflow-sticky-top">
        <div class="workflow-vehicle-meta">
          <span class="workflow-vehicle-badge">
            <Icon name="car" size={14} />
            <strong>{vehicleTitle}</strong>
          </span>
          <span class="workflow-vehicle-km tabular">
            <Icon name="dashboard" size={13} />
            <span>{mileageLabel}</span>
          </span>
        </div>
        {actions && <div class="workflow-sticky-actions">{actions}</div>}
      </div>

      <nav class="workflow-tabs" aria-label="Navegação do fluxo">
        {tabs.map((tab) => {
          const active = tab.key === activeStep;
          return (
            <a
              key={tab.key}
              href={tab.href}
              class={`workflow-tab ${active ? 'is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              <Icon name={tab.icon} size={15} />
              <span>{tab.label}</span>
              <span
                class={`workflow-tab-count ${tab.count > 0 ? 'has-pending' : ''}`}
                title={tab.countTitle}
              >
                {tab.count}
              </span>
            </a>
          );
        })}
      </nav>
    </section>
  );
}
