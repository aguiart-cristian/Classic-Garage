import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getAll, getOne } from '../src/db/idb';
import {
  activatePreventiveStarterPack,
  createVehicle,
  deleteInspectionItem,
  deleteMaintenance,
  deleteProjectItem,
  newCategory,
  newInspectionItem,
  newMaintenance,
  newProjectItem,
  newReminder,
  saveCategory,
  saveInspectionItem,
  saveMaintenance,
  saveProjectItem,
  saveReminder,
} from '../src/db/repo';
import {
  buildPreventiveStarterPack,
  evaluateReminder,
  filterAndSortProjects,
  findDuplicateInspectionProject,
  findDuplicateReminder,
  getIncompleteDependencies,
  validateMaintenance,
  validateProjectItem,
  wouldCreateCycle,
} from '../src/lib/project-maintenance';
import type { Expense, InspectionItem, MaintenanceRecord, ProjectItem, Reminder, Vehicle } from '../src/types';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await closeDB();
  await deleteDatabase();
});

describe('Meu Projeto — CRUD, dependências e conversão de inspeção', () => {
  it('bloqueia dependências circulares diretas e indiretas (A -> B -> C -> A)', async () => {
    const v = await createVehicle();
    const a = await saveProjectItem(newProjectItem(v.id, { title: 'A' }));
    const b = await saveProjectItem(newProjectItem(v.id, { title: 'B', dependsOn: [a.id] }));
    const c = await saveProjectItem(newProjectItem(v.id, { title: 'C', dependsOn: [b.id] }));

    expect(wouldCreateCycle([a, b, c], a.id, a.id)).toBe(true);
    expect(wouldCreateCycle([a, b, c], a.id, c.id)).toBe(true);
    expect(wouldCreateCycle([a, b, c], b.id, c.id)).toBe(true);
    expect(wouldCreateCycle([a, b, c], c.id, a.id)).toBe(false);

    await expect(saveProjectItem({ ...a, dependsOn: [c.id] })).rejects.toThrow(/ciclo/i);

    const blockers = getIncompleteDependencies([a, b, c], b);
    expect(blockers.map((x) => x.id)).toEqual([a.id]);
  });

  it('valida campos, centavos inteiros e evita conversão duplicada da mesma inspeção', async () => {
    const v = await createVehicle();
    const cat = await saveCategory(newCategory(v.id, { name: 'Motor' }));
    const insp = await saveInspectionItem(newInspectionItem(v.id, cat.id, { name: 'Correia dentada', status: 'reparo' }));

    expect(validateProjectItem({ title: '' }).title).toBeTruthy();
    expect(validateProjectItem({ title: 'OK', estimatedCost: 10.5 }).estimatedCost).toBeTruthy();

    const p1 = await saveProjectItem(
      newProjectItem(v.id, {
        title: 'Trocar correia dentada',
        type: 'manutencao',
        priority: 'critica',
        estimatedCost: 45000,
        inspectionItemIds: [insp.id],
      }),
    );

    const dup = findDuplicateInspectionProject([p1], insp.id);
    expect(dup?.id).toBe(p1.id);

    // Concluir tarefa NÃO altera automaticamente o item de inspeção nem cria despesa
    await saveProjectItem({ ...p1, status: 'concluido' });
    expect((await getOne<InspectionItem>('inspectionItems', insp.id))?.status).toBe('reparo');
    expect((await getAll<Expense>('expenses')).length).toBe(0);

    // Filtro separa reparos de melhorias opcionais
    const upg = await saveProjectItem(newProjectItem(v.id, { title: 'Multimídia', type: 'tecnologia', status: 'quero-fazer' }));
    expect(filterAndSortProjects([p1, upg], { tab: 'melhorias' }).map((i) => i.id)).toEqual([upg.id]);
  });
});

describe('Manutenção, lembretes e vínculos entre módulos', () => {
  it('calcula total em centavos e diferencia manutenção planejada de concluída', async () => {
    const v = await createVehicle({ mileage: 100000 });
    const rem = await saveReminder(newReminder(v.id, { title: 'Troca de óleo', lastDate: '2026-01-01', lastKm: 95000 }));

    expect(validateMaintenance({ description: '', date: '2026-12-20' }).description).toBeTruthy();
    expect(validateMaintenance({ description: 'Óleo', date: '2026-12-20', partsCost: 10.2 }).partsCost).toBeTruthy();

    // Planejada NÃO atualiza km do veículo nem lembrete
    await saveMaintenance(
      newMaintenance(v.id, {
        description: 'Revisão futura',
        status: 'planejada',
        date: '2027-01-10',
        mileage: 110000,
        partsCost: 20000,
        laborCost: 10050,
        reminderId: rem.id,
      }),
    );
    expect((await getOne<Vehicle>('vehicles', v.id))?.mileage).toBe(100000);
    expect((await getOne<Reminder>('reminders', rem.id))?.lastDate).toBe('2026-01-01');

    // Concluída atualiza km, lembrete e calcula total sem duplicar
    const done = await saveMaintenance(
      newMaintenance(v.id, {
        description: 'Troca de óleo',
        status: 'concluida',
        date: '2026-12-20',
        mileage: 105000,
        partsCost: 18050,
        laborCost: 7025,
        totalCost: 999999, // deve prevalecer peças + mão de obra
        reminderId: rem.id,
      }),
    );
    expect(done.totalCost).toBe(25075);
    expect((await getOne<Vehicle>('vehicles', v.id))?.mileage).toBe(105000);
    expect((await getOne<Reminder>('reminders', rem.id))?.lastKm).toBe(105000);
    expect((await getAll<Expense>('expenses')).length).toBe(0);
  });

  it('avalia lembretes por data, km, reagendamento e evita duplicatas', () => {
    const rDate = newReminder('v1', {
      title: 'Fluido de freio',
      type: 'freios',
      intervalMonths: 12,
      lastDate: '2025-12-01',
    });
    expect(evaluateReminder(rDate, 100000, { reminderLeadDays: 30, reminderLeadKm: 1000 }, '2026-12-20').status).toBe('atrasado');

    const rRescheduled = { ...rDate, nextDueDate: '2027-06-01' };
    expect(evaluateReminder(rRescheduled, 100000, { reminderLeadDays: 30, reminderLeadKm: 1000 }, '2026-12-20').status).toBe('em-dia');

    const rKmSoon = newReminder('v1', {
      title: 'Troca de óleo',
      type: 'troca-oleo',
      intervalKm: 10000,
      lastKm: 90500,
    });
    expect(evaluateReminder(rKmSoon, 100000, { reminderLeadDays: 30, reminderLeadKm: 1000 }, '2026-12-20').status).toBe('proximo');

    const rEmpty = newReminder('v1', { title: 'Geral' });
    expect(evaluateReminder(rEmpty, null, { reminderLeadDays: 30, reminderLeadKm: 1000 }, '2026-12-20').status).toBe('sem-base');

    const dup = findDuplicateReminder([rKmSoon], { id: 'other', type: 'troca-oleo', title: 'troca de oleo', component: '' });
    expect(dup?.id).toBe(rKmSoon.id);
  });

  it('mantém e limpa vínculos cruzados entre inspeção, projeto e manutenção', async () => {
    const v = await createVehicle();
    const cat = await saveCategory(newCategory(v.id, { name: 'Freios' }));
    const insp = await saveInspectionItem(newInspectionItem(v.id, cat.id, { name: 'Pastilhas' }));
    const parent = await saveProjectItem(newProjectItem(v.id, { title: 'Revisão freios' }));
    const child = await saveProjectItem(newProjectItem(v.id, { title: 'Trocar pastilhas', parentId: parent.id, inspectionItemIds: [insp.id] }));
    const maint = await saveMaintenance(
      newMaintenance(v.id, {
        description: 'Troca pastilhas dianteiras',
        inspectionItemId: insp.id,
        projectItemId: child.id,
      }),
    );

    expect((await getOne<ProjectItem>('projectItems', child.id))?.maintenanceIds).toContain(maint.id);

    await deleteInspectionItem(insp.id);
    expect((await getOne<MaintenanceRecord>('maintenance', maint.id))?.inspectionItemId).toBe('');

    await deleteMaintenance(maint.id);
    expect((await getOne<ProjectItem>('projectItems', child.id))?.maintenanceIds).toEqual([]);

    await deleteProjectItem(parent.id);
    expect((await getOne<ProjectItem>('projectItems', child.id))?.parentId).toBe('');
  });

  it('gera pacote preventivo inicial adaptado para correia ou corrente e mantém histórico desconhecido em alerta', async () => {
    const beltCar = await createVehicle({ make: 'Chevrolet', model: 'Classic', timingSystem: 'belt' });
    const beltPack = buildPreventiveStarterPack(beltCar);
    expect(beltPack.length).toBe(6);
    expect(beltPack.some((i) => i.title.includes('Correia dentada'))).toBe(true);
    expect(beltPack.some((i) => i.title.includes('Corrente de comando'))).toBe(false);

    const chainCar = await createVehicle({ make: 'Toyota', model: 'Corolla', timingSystem: 'chain' });
    const chainPack = buildPreventiveStarterPack(chainCar);
    expect(chainPack.length).toBe(6);
    expect(chainPack.some((i) => i.title.includes('Corrente de comando'))).toBe(true);
    expect(chainPack.some((i) => i.title.includes('Correia dentada'))).toBe(false);

    // Ativar pacote com histórico desconhecido -> alerta imediato ('atrasado')
    const created = await activatePreventiveStarterPack(beltCar.id, beltPack);
    expect(created.length).toBe(6);
    // Sem duplicar ao ativar novamente
    const dupRun = await activatePreventiveStarterPack(beltCar.id, beltPack);
    expect(dupRun.length).toBe(0);

    const first = created[0];
    expect(first.unknownHistory).toBe(true);
    expect(
      evaluateReminder(first, 120000, { reminderLeadDays: 30, reminderLeadKm: 1000 }, '2026-12-20').status,
    ).toBe('atrasado');

    // Registrar primeira manutenção limpa unknownHistory automaticamente
    const updated = await saveReminder({ ...first, lastDate: '2026-12-20', lastKm: 120000 });
    expect(updated.unknownHistory).toBe(false);
    expect(
      evaluateReminder(updated, 120000, { reminderLeadDays: 30, reminderLeadKm: 1000 }, '2026-12-20').status,
    ).toBe('em-dia');
  });
});
