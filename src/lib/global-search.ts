/**
 * Phase 4 — 100% Offline Global Search across all IndexedDB stores of the active vehicle.
 * Uses accent- and case-insensitive normalization (`normalize`).
 */
import { getByVehicle } from '../db/idb';
import { formatBRL, formatDate, formatKm, normalize } from './utils';
import type {
  ActionItem,
  ConfirmedPart,
  ElectricalFuseItem,
  ElectricalSchematicRecord,
  Expense,
  FuelLog,
  ID,
  InspectionItem,
  MaintenanceRecord,
  MediaRecord,
  ObdLog,
  TireEventRecord,
  TireRecord,
  VisualScanRecord,
} from '../types';

export type GlobalSearchGroupKey =
  | 'inspecoes'
  | 'pecas'
  | 'obd'
  | 'abastecimento'
  | 'manutencao'
  | 'plano'
  | 'financeiro'
  | 'galeria'
  | 'eletrica'
  | 'scanner';

export interface GlobalSearchResultItem {
  id: string;
  groupKey: GlobalSearchGroupKey;
  title: string;
  subtitle: string;
  badge: string;
  route: string;
  highlightId: string;
}

export interface GlobalSearchGroup {
  key: GlobalSearchGroupKey;
  label: string;
  icon: string;
  items: GlobalSearchResultItem[];
}

export interface GlobalSearchSnapshot {
  inspectionItems: InspectionItem[];
  confirmedParts: ConfirmedPart[];
  obdLogs: ObdLog[];
  fuelLogs: FuelLog[];
  maintenance: MaintenanceRecord[];
  tires: TireRecord[];
  tireEvents: TireEventRecord[];
  actionItems: ActionItem[];
  expenses: Expense[];
  media: MediaRecord[];
  electricalFuses: ElectricalFuseItem[];
  electricalSchematics: ElectricalSchematicRecord[];
  visualScans: VisualScanRecord[];
}

const MAX_PER_GROUP = 8;

export async function loadVehicleSearchSnapshot(vehicleId: ID): Promise<GlobalSearchSnapshot> {
  const [
    inspectionItems,
    confirmedParts,
    obdLogs,
    fuelLogs,
    maintenance,
    tires,
    tireEvents,
    actionItems,
    expenses,
    media,
    electricalFuses,
    electricalSchematics,
    visualScans,
  ] = await Promise.all([
    getByVehicle<InspectionItem>('inspectionItems', vehicleId),
    getByVehicle<ConfirmedPart>('confirmedParts', vehicleId),
    getByVehicle<ObdLog>('obdLogs', vehicleId),
    getByVehicle<FuelLog>('fuelLogs', vehicleId),
    getByVehicle<MaintenanceRecord>('maintenance', vehicleId),
    getByVehicle<TireRecord>('tires', vehicleId),
    getByVehicle<TireEventRecord>('tireEvents', vehicleId),
    getByVehicle<ActionItem>('actionItems', vehicleId),
    getByVehicle<Expense>('expenses', vehicleId),
    getByVehicle<MediaRecord>('media', vehicleId),
    getByVehicle<ElectricalFuseItem>('electricalFuses', vehicleId),
    getByVehicle<ElectricalSchematicRecord>('electricalSchematics', vehicleId),
    getByVehicle<VisualScanRecord>('visualScans', vehicleId),
  ]);

  return {
    inspectionItems,
    confirmedParts,
    obdLogs,
    fuelLogs,
    maintenance,
    tires,
    tireEvents,
    actionItems,
    expenses,
    media,
    electricalFuses,
    electricalSchematics,
    visualScans,
  };
}

function matches(queryNorm: string, ...parts: (string | number | null | undefined)[]): boolean {
  const haystack = normalize(parts.filter((p) => p !== null && p !== undefined).join(' '));
  return haystack.includes(queryNorm);
}

export function searchVehicleSnapshot(
  snapshot: GlobalSearchSnapshot,
  rawQuery: string,
): GlobalSearchGroup[] {
  const q = normalize(rawQuery);
  if (q.length < 2) return [];

  const groups: GlobalSearchGroup[] = [];

  const pushGroup = (
    key: GlobalSearchGroupKey,
    label: string,
    icon: string,
    items: GlobalSearchResultItem[],
  ) => {
    if (items.length > 0) groups.push({ key, label, icon, items: items.slice(0, MAX_PER_GROUP) });
  };

  pushGroup(
    'inspecoes',
    'Inspeções',
    'checkCircle',
    snapshot.inspectionItems
      .filter((it) =>
        matches(q, it.name, it.hint, it.notes, it.description, ...(it.diagnostics ?? [])),
      )
      .map((it) => ({
        id: it.id,
        groupKey: 'inspecoes',
        title: it.name,
        subtitle: it.notes || (it.diagnostics?.length ? it.diagnostics.join(', ') : it.hint),
        badge: it.status,
        route: `/inspecao?highlight=${encodeURIComponent(it.id)}`,
        highlightId: it.id,
      })),
  );

  pushGroup(
    'pecas',
    'Peças Confirmadas',
    'tag',
    snapshot.confirmedParts
      .filter((p) => matches(q, p.partName, p.system, p.oemCode, p.aftermarketCode, p.brand, p.notes))
      .map((p) => ({
        id: p.id,
        groupKey: 'pecas',
        title: p.partName,
        subtitle: [p.brand, p.oemCode, p.aftermarketCode].filter(Boolean).join(' · ') || p.system,
        badge: p.system || 'Peça',
        route: `/veiculo?highlight=${encodeURIComponent(p.id)}`,
        highlightId: p.id,
      })),
  );

  pushGroup(
    'obd',
    'OBD-II e Sintomas',
    'bolt',
    snapshot.obdLogs
      .filter((o) => matches(q, o.dtcCode, o.title, o.notes, o.condition, o.status))
      .map((o) => ({
        id: o.id,
        groupKey: 'obd',
        title: o.dtcCode ? `${o.dtcCode} — ${o.title}` : o.title,
        subtitle: o.notes || formatDate(o.date),
        badge: o.status === 'ativo' ? 'Ativo' : 'Resolvido',
        route: `/obd?highlight=${encodeURIComponent(o.id)}`,
        highlightId: o.id,
      })),
  );

  pushGroup(
    'abastecimento',
    'Abastecimentos',
    'oil',
    snapshot.fuelLogs
      .filter((f) => matches(q, f.fuelType, f.station, f.notes, f.date, f.mileageKm))
      .map((f) => ({
        id: f.id,
        groupKey: 'abastecimento',
        title: `${f.station || 'Abastecimento'} · ${formatDate(f.date)}`,
        subtitle: `${f.liters.toFixed(2).replace('.', ',')} L · ${formatKm(f.mileageKm)}`,
        badge: formatBRL(f.totalPaidCents),
        route: `/manutencao?tab=abastecimento&highlight=${encodeURIComponent(f.id)}`,
        highlightId: f.id,
      })),
  );

  const maintMatches: GlobalSearchResultItem[] = [
    ...snapshot.maintenance
      .filter((m) => matches(q, m.component, m.description, m.provider, m.notes, m.type))
      .map((m) => ({
        id: m.id,
        groupKey: 'manutencao' as const,
        title: m.description || m.component || 'Manutenção',
        subtitle: [m.provider, m.date ? formatDate(m.date) : ''].filter(Boolean).join(' · '),
        badge: 'Manutenção',
        route: `/manutencao?highlight=${encodeURIComponent(m.id)}`,
        highlightId: m.id,
      })),
    ...snapshot.tires
      .filter((t) => matches(q, t.position, t.brand, t.model, t.size, t.dotCode, t.notes))
      .map((t) => ({
        id: t.id,
        groupKey: 'manutencao' as const,
        title: `Pneu ${t.position} — ${[t.brand, t.model].filter(Boolean).join(' ') || t.size}`,
        subtitle: [t.size, t.dotCode ? `DOT ${t.dotCode}` : ''].filter(Boolean).join(' · '),
        badge: 'Pneu',
        route: `/manutencao?tab=pneus&highlight=${encodeURIComponent(t.id)}`,
        highlightId: t.id,
      })),
    ...snapshot.tireEvents
      .filter((ev) => matches(q, ev.kind, ev.summary, ev.workshop, ev.notes, ev.date))
      .map((ev) => ({
        id: ev.id,
        groupKey: 'manutencao' as const,
        title: ev.summary || ev.kind,
        subtitle: [formatDate(ev.date), ev.workshop].filter(Boolean).join(' · '),
        badge: 'Rodízio/Alinh.',
        route: `/manutencao?tab=pneus&highlight=${encodeURIComponent(ev.id)}`,
        highlightId: ev.id,
      })),
  ];
  pushGroup('manutencao', 'Manutenção e Pneus', 'wrench', maintMatches);

  pushGroup(
    'plano',
    'Plano de Ação',
    'roadmap',
    snapshot.actionItems
      .filter((a) => matches(q, a.title, a.category, a.partName, a.workshopName, a.notes))
      .map((a) => ({
        id: a.id,
        groupKey: 'plano',
        title: a.title,
        subtitle: [a.category, a.scheduledMonth || ''].filter(Boolean).join(' · '),
        badge: a.priority,
        route: `/plano-de-acao?highlight=${encodeURIComponent(a.id)}`,
        highlightId: a.id,
      })),
  );

  pushGroup(
    'financeiro',
    'Financeiro',
    'money',
    snapshot.expenses
      .filter((e) => matches(q, e.description, e.category, e.notes, e.date))
      .map((e) => ({
        id: e.id,
        groupKey: 'financeiro',
        title: e.description,
        subtitle: formatDate(e.date),
        badge: formatBRL(e.amount),
        route: `/financeiro?highlight=${encodeURIComponent(e.id)}`,
        highlightId: e.id,
      })),
  );

  pushGroup(
    'galeria',
    'Galeria',
    'image',
    snapshot.media
      .filter((m) => matches(q, m.name, m.description, ...(m.tags ?? [])))
      .map((m) => ({
        id: m.id,
        groupKey: 'galeria',
        title: m.description || m.name,
        subtitle: formatDate(m.takenAt),
        badge: m.kind === 'video' ? 'Vídeo' : m.kind === 'image' ? 'Foto' : 'Arquivo',
        route: `/galeria?highlight=${encodeURIComponent(m.id)}`,
        highlightId: m.id,
      })),
  );

  const electricalMatches: GlobalSearchResultItem[] = [
    ...snapshot.electricalFuses
      .filter((f) => matches(q, f.position, f.amperage, f.circuit, f.box, f.kind, f.notes))
      .map((f) => ({
        id: f.id,
        groupKey: 'eletrica' as const,
        title: `${f.position} (${f.amperage}) — ${f.circuit}`,
        subtitle: `${f.box === 'cofre' ? 'Cofre' : 'Cabine'} · ${f.kind === 'rele' ? 'Relé' : 'Fusível'}`,
        badge: f.status === 'confirmado' ? 'Confirmado' : 'Pendente',
        route: `/eletrica?highlight=${encodeURIComponent(f.id)}`,
        highlightId: f.id,
      })),
    ...snapshot.electricalSchematics
      .filter((s) => matches(q, s.title, s.circuitTag, s.fileName, s.notes))
      .map((s) => ({
        id: s.id,
        groupKey: 'eletrica' as const,
        title: s.title,
        subtitle: [s.circuitTag, s.fileName].filter(Boolean).join(' · '),
        badge: 'Esquema',
        route: `/eletrica?highlight=${encodeURIComponent(s.id)}`,
        highlightId: s.id,
      })),
  ];
  pushGroup('eletrica', 'Elétrica e Esquemas', 'plug', electricalMatches);

  pushGroup(
    'scanner',
    'Scanner Visual',
    'camera',
    snapshot.visualScans
      .filter((s) =>
        matches(
          q,
          s.identifiedComponent,
          s.userNote,
          s.visualObservations,
          s.relatedElectricalCircuit,
          ...s.probableCauses,
        ),
      )
      .map((s) => ({
        id: s.id,
        groupKey: 'scanner',
        title: s.identifiedComponent,
        subtitle: s.visualObservations,
        badge: s.urgency,
        route: `/scanner?highlight=${encodeURIComponent(s.id)}`,
        highlightId: s.id,
      })),
  );

  return groups;
}
