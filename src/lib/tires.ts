/**
 * Pure domain logic for Phase 3 — Tire Tracking, Rotation & Alignment/Balancing.
 * All date/age calculations use `America/Sao_Paulo` via `toLocalISODate`.
 */
import { toLocalISODate } from './utils';
import type {
  TireEventKind,
  TireEventRecord,
  TirePosition,
  TireRecord,
  TireRotationPattern,
  TireTreadCondition,
} from '../types';

export const TIRE_POSITIONS: {
  key: TirePosition;
  label: string;
  shortLabel: string;
  isSpare?: boolean;
}[] = [
  { key: 'DE', label: 'Dianteiro Esquerdo', shortLabel: 'DE' },
  { key: 'DD', label: 'Dianteiro Direito', shortLabel: 'DD' },
  { key: 'TE', label: 'Traseiro Esquerdo', shortLabel: 'TE' },
  { key: 'TD', label: 'Traseiro Direito', shortLabel: 'TD' },
  { key: 'ESTEPE', label: 'Estepe', shortLabel: 'Estepe', isSpare: true },
];

export const TREAD_CONDITION_OPTIONS: {
  value: TireTreadCondition;
  label: string;
  tone: 'success' | 'info' | 'warning' | 'danger';
}[] = [
  { value: 'novo', label: 'Novo', tone: 'success' },
  { value: 'bom', label: 'Bom', tone: 'info' },
  { value: 'meia-vida', label: 'Meia-vida', tone: 'warning' },
  { value: 'trocar', label: 'Trocar / próximo do TWI', tone: 'danger' },
];

export const TIRE_EVENT_KIND_LABEL: Record<TireEventKind, string> = {
  rodizio: 'Rodízio de pneus',
  alinhamento: 'Alinhamento',
  balanceamento: 'Balanceamento',
  alinhamento_balanceamento: 'Alinhamento e balanceamento',
};

export interface DotInfo {
  valid: boolean;
  week: number | null;
  year: number | null;
  ageYears: number | null;
  alertLevel: 'ok' | 'atencao' | 'critico';
  label: string;
}

/**
 * Parses a 4-digit tire DOT manufacturing code (`SSAA`, week + 2-digit year)
 * and calculates approximate tire age in years in `America/Sao_Paulo`.
 * - > 5 years: `atencao`
 * - > 8 years: `critico`
 */
export function parseDotCode(dot: string, now: Date = new Date()): DotInfo {
  const digits = String(dot || '').replace(/\D/g, '');
  if (digits.length !== 4) {
    return { valid: false, week: null, year: null, ageYears: null, alertLevel: 'ok', label: 'DOT não informado' };
  }
  const week = Number.parseInt(digits.slice(0, 2), 10);
  const yy = Number.parseInt(digits.slice(2, 4), 10);
  if (!Number.isInteger(week) || week < 1 || week > 53) {
    return { valid: false, week: null, year: null, ageYears: null, alertLevel: 'ok', label: 'Semana DOT inválida (01–53)' };
  }

  const todayBr = toLocalISODate(now);
  const [nowYStr, nowMStr, nowDStr] = todayBr.split('-');
  const nowYear = Number.parseInt(nowYStr, 10);
  const nowMonth = Number.parseInt(nowMStr, 10);
  const nowDay = Number.parseInt(nowDStr, 10);
  const fullYear = yy <= (nowYear % 100) + 1 ? 2000 + yy : 1900 + yy;

  const startOfNowYear = Date.UTC(nowYear, 0, 1);
  const nowUtc = Date.UTC(nowYear, nowMonth - 1, nowDay);
  const nowWeek = Math.max(1, Math.min(53, Math.ceil(((nowUtc - startOfNowYear) / 86_400_000 + 1) / 7)));

  const ageYears = Math.max(0, Number(((nowYear - fullYear) + (nowWeek - week) / 52.1775).toFixed(1)));
  const alertLevel: DotInfo['alertLevel'] =
    ageYears > 8 ? 'critico' : ageYears > 5 ? 'atencao' : 'ok';

  return {
    valid: true,
    week,
    year: fullYear,
    ageYears,
    alertLevel,
    label: `Sem. ${String(week).padStart(2, '0')}/${fullYear} · ${ageYears.toFixed(1).replace('.', ',')} ano(s)`,
  };
}

/**
 * Computes total km run by a tire (accumulated from previous rotations + current stint).
 */
export function computeTireKmRun(tire: TireRecord, currentVehicleKm: number | null): number {
  const base = Math.max(0, Math.round(tire.kmAccumulated || 0));
  if (tire.position === 'ESTEPE') return base;
  if (
    currentVehicleKm === null ||
    tire.installedKm === null ||
    !Number.isFinite(currentVehicleKm) ||
    !Number.isFinite(tire.installedKm)
  ) {
    return base;
  }
  const delta = Math.max(0, Math.round(currentVehicleKm - tire.installedKm));
  return base + delta;
}

/** Standard rotation mapping: `nextPosition -> sourcePosition`. */
export function buildRotationMapping(
  pattern: TireRotationPattern,
  custom?: Partial<Record<TirePosition, TirePosition>>,
): Record<TirePosition, TirePosition> {
  if (pattern === 'frente_tras') {
    return { DE: 'TE', DD: 'TD', TE: 'DE', TD: 'DD', ESTEPE: 'ESTEPE' };
  }
  if (pattern === 'cruzado_x') {
    return { DE: 'TD', DD: 'TE', TE: 'DD', TD: 'DE', ESTEPE: 'ESTEPE' };
  }
  return {
    DE: custom?.DE ?? 'DE',
    DD: custom?.DD ?? 'DD',
    TE: custom?.TE ?? 'TE',
    TD: custom?.TD ?? 'TD',
    ESTEPE: custom?.ESTEPE ?? 'ESTEPE',
  };
}

/**
 * Rotates the 5 tire positions preserving each tire's physical data (brand, model, size, DOT, tread)
 * and rolling `kmAccumulated` forward accurately based on the odometer at rotation time.
 */
export function applyTireRotation(
  tires: TireRecord[],
  pattern: TireRotationPattern,
  rotationKm: number | null,
  rotationDate: string,
  customMapping?: Partial<Record<TirePosition, TirePosition>>,
): { updatedTires: TireRecord[]; summary: string } {
  const byPos = new Map<TirePosition, TireRecord>();
  for (const t of tires) byPos.set(t.position, t);

  const mapping = buildRotationMapping(pattern, customMapping);
  const updatedTires: TireRecord[] = [];
  const moves: string[] = [];

  for (const posDef of TIRE_POSITIONS) {
    const destPos = posDef.key;
    const srcPos = mapping[destPos];
    const srcTire = byPos.get(srcPos);
    if (!srcTire) continue;

    const totalRunAtRotation = computeTireKmRun(srcTire, rotationKm);
    const vehicleId = srcTire.vehicleId;
    updatedTires.push({
      ...srcTire,
      id: `${vehicleId}:tire:${destPos}`,
      position: destPos,
      kmAccumulated: totalRunAtRotation,
      installedKm: rotationKm ?? srcTire.installedKm,
      installedAt: rotationDate || srcTire.installedAt,
    });
    if (srcPos !== destPos) moves.push(`${srcPos}→${destPos}`);
  }

  const patternLabel =
    pattern === 'frente_tras'
      ? 'Frente ↔ Trás'
      : pattern === 'cruzado_x'
        ? 'Cruzado em X'
        : 'Troca manual';

  return {
    updatedTires,
    summary: moves.length > 0 ? `${patternLabel}: ${moves.join(', ')}` : patternLabel,
  };
}

export interface AlignmentAlertStatus {
  status: 'sem-registro' | 'em-dia' | 'proximo' | 'atrasado';
  lastEvent: TireEventRecord | null;
  intervalKm: number;
  nextDueKm: number | null;
  remainingKm: number | null;
  message: string;
}

export function evaluateAlignmentStatus(
  events: TireEventRecord[],
  currentVehicleKm: number | null,
  intervalKm = 10000,
): AlignmentAlertStatus {
  const safeInterval = intervalKm === 5000 ? 5000 : 10000;
  const relevant = events
    .filter((e) => e.kind === 'alinhamento' || e.kind === 'balanceamento' || e.kind === 'alinhamento_balanceamento')
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.mileageKm ?? 0) - (a.mileageKm ?? 0);
    });

  const lastEvent = relevant[0] ?? null;
  if (!lastEvent || lastEvent.mileageKm === null) {
    return {
      status: 'sem-registro',
      lastEvent,
      intervalKm: safeInterval,
      nextDueKm: null,
      remainingKm: null,
      message: `Nenhum alinhamento com km registrado ainda (intervalo configurado: ${safeInterval.toLocaleString('pt-BR')} km).`,
    };
  }

  const nextDueKm = lastEvent.mileageKm + safeInterval;
  if (currentVehicleKm === null) {
    return {
      status: 'em-dia',
      lastEvent,
      intervalKm: safeInterval,
      nextDueKm,
      remainingKm: null,
      message: `Próximo previsto em ${nextDueKm.toLocaleString('pt-BR')} km (informe a km atual do veículo para acompanhar).`,
    };
  }

  const remainingKm = nextDueKm - currentVehicleKm;
  if (remainingKm <= 0) {
    return {
      status: 'atrasado',
      lastEvent,
      intervalKm: safeInterval,
      nextDueKm,
      remainingKm,
      message: `Alinhamento vencido há ${Math.abs(remainingKm).toLocaleString('pt-BR')} km (previsto para ${nextDueKm.toLocaleString('pt-BR')} km).`,
    };
  }
  if (remainingKm <= 1000) {
    return {
      status: 'proximo',
      lastEvent,
      intervalKm: safeInterval,
      nextDueKm,
      remainingKm,
      message: `Faltam ${remainingKm.toLocaleString('pt-BR')} km para o próximo alinhamento (${nextDueKm.toLocaleString('pt-BR')} km).`,
    };
  }
  return {
    status: 'em-dia',
    lastEvent,
    intervalKm: safeInterval,
    nextDueKm,
    remainingKm,
    message: `Em dia — próximo em ${nextDueKm.toLocaleString('pt-BR')} km (faltam ${remainingKm.toLocaleString('pt-BR')} km).`,
  };
}
