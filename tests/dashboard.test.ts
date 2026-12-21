import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, newCategory, newExpense, newInspectionItem, newProjectItem, newReminder, newVehicle } from '../src/db/repo';
import { computeDashboardMetrics } from '../src/lib/dashboard';

describe('computeDashboardMetrics', () => {
  it('lida corretamente com um banco recém-criado (sem dados fictícios)', () => {
    const v = newVehicle();
    const cat = newCategory(v.id, { group: 'mecanica', name: 'Motor' });
    const items = [
      newInspectionItem(v.id, cat.id, { name: 'Óleo', status: 'nao-avaliado' }),
      newInspectionItem(v.id, cat.id, { name: 'ABS', status: 'nao-aplicavel' }),
    ];

    const m = computeDashboardMetrics({
      vehicle: v,
      categories: [cat],
      items,
      projectItems: [],
      expenses: [],
      reminders: [],
      activities: [],
      settings: { ...DEFAULT_SETTINGS },
      today: '2026-12-20',
    });

    expect(m.isFreshStart).toBe(true);
    expect(m.inspection.applicable).toBe(1);
    expect(m.inspection.evaluated).toBe(0);
    expect(m.inspection.completionPct).toBe(0);
    expect(m.project.total).toBe(0);
    expect(m.finance.paidCents).toBe(0);
    expect(m.maintenance.activeCount).toBe(0);
    expect(m.vehicle.filled).toBe(0);
    expect(m.vehicle.total).toBe(6);
  });

  it('calcula inspeção por grupo, separa reparos de upgrades e soma centavos exatos', () => {
    const v = newVehicle({ version: 'LS', engine: '1.0', mileage: 100000 });
    const cMec = newCategory(v.id, { group: 'mecanica', name: 'Motor' });
    const cExt = newCategory(v.id, { group: 'exterior', name: 'Pintura' });

    const items = [
      newInspectionItem(v.id, cMec.id, { name: 'Óleo', status: 'bom' }),
      newInspectionItem(v.id, cMec.id, { name: 'Correia', status: 'substituir', priority: 'critica' }),
      newInspectionItem(v.id, cExt.id, { name: 'Polimento', status: 'personalizar', priority: 'baixa' }),
      newInspectionItem(v.id, cExt.id, { name: 'Teto', status: 'nao-avaliado' }),
    ];

    const projectItems = [
      newProjectItem(v.id, { title: 'Trocar correia', type: 'manutencao', priority: 'critica', status: 'em-andamento', estimatedCost: 45000 }),
      newProjectItem(v.id, { title: 'Instalar multimídia', type: 'tecnologia', priority: 'media', status: 'quero-fazer', estimatedCost: 85000 }),
      newProjectItem(v.id, { title: 'Limpeza feita', type: 'reparo', priority: 'baixa', status: 'concluido', estimatedCost: 10000 }),
      newProjectItem(v.id, { title: 'Ideia descartada', type: 'personalizacao', priority: 'futura', status: 'desisti', estimatedCost: 99999 }),
    ];

    const expenses = [
      newExpense(v.id, { description: 'Óleo', category: 'manutencao', date: '2026-12-10', amount: 18050, paymentStatus: 'pago' }),
      newExpense(v.id, { description: 'Pastilhas', category: 'pecas', date: '2026-11-20', amount: 12000, paymentStatus: 'pendente' }),
      newExpense(v.id, { description: 'Orçamento pintura', category: 'personalizacao', date: '2026-12-01', amount: 250000, paymentStatus: 'orcamento' }),
    ];

    const reminders = [
      newReminder(v.id, { title: 'Troca de óleo', intervalMonths: 6, lastDate: '2026-06-01', intervalKm: 10000, lastKm: 88000, active: true }),
      newReminder(v.id, { title: 'Fluido de freio', intervalMonths: 24, lastDate: '2025-01-10', active: true }),
      newReminder(v.id, { title: 'Revisão sem base', intervalMonths: 12, lastDate: '', active: true }),
    ];

    const activities = [
      { id: '1', vehicleId: v.id, at: '2026-12-19T10:00:00.000Z', icon: 'check', text: 'Antiga', link: '' },
      { id: '2', vehicleId: v.id, at: '2026-12-20T10:00:00.000Z', icon: 'money', text: 'Recente', link: '' },
    ];

    const m = computeDashboardMetrics({
      vehicle: v,
      categories: [cMec, cExt],
      items,
      projectItems,
      expenses,
      reminders,
      activities,
      settings: { ...DEFAULT_SETTINGS, budgetTotal: 100000, budgetMonthly: 50000 },
      today: '2026-12-20',
    });

    expect(m.isFreshStart).toBe(false);
    expect(m.vehicle.filled).toBe(3);

    expect(m.inspection.evaluated).toBe(3);
    expect(m.inspection.issues).toBe(1);
    expect(m.inspection.wishes).toBe(1);
    expect(m.inspection.highPriorityIssues).toBe(1);
    expect(m.inspection.pendingItems[0].name).toBe('Correia');

    expect(m.project.active).toBe(3);
    expect(m.project.abandoned).toBe(1);
    expect(m.project.completed).toBe(1);
    expect(m.project.pendingRestoration).toBe(1);
    expect(m.project.plannedUpgrades).toBe(1);
    expect(m.project.estimatedActiveCents).toBe(130000);
    expect(m.project.topPending[0].title).toBe('Trocar correia');

    expect(m.finance.paidCents).toBe(18050);
    expect(m.finance.pendingCents).toBe(12000);
    expect(m.finance.quotedCents).toBe(250000);
    expect(m.finance.committedCents).toBe(30050);
    expect(m.finance.budgetTotalPct).toBe(30);
    expect(m.finance.monthPaidCents).toBe(18050);
    expect(m.finance.budgetMonthlyPct).toBe(36);

    expect(m.maintenance.overdueCount).toBe(1);
    expect(m.maintenance.dueSoonCount).toBe(1);
    expect(m.maintenance.unconfiguredCount).toBe(1);
    expect(m.maintenance.items[0].reminder.title).toBe('Troca de óleo');

    expect(m.recentActivity[0].text).toBe('Recente');
  });
});
