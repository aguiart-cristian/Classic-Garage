/**
 * Pure domain logic for Fuel Tracking, Real Consumption (`km/L`),
 * Ethanol vs. Gasoline real break-even calculator, and Consumption Drop Anomaly Alerts.
 *
 * All monetary amounts are strictly integer BRL cents.
 */
import type { Cents, FuelLog, FuelType } from '../types';

export const FUEL_TYPE_OPTIONS: { value: FuelType; label: string }[] = [
  { value: 'gasolina-comum', label: 'Gasolina comum' },
  { value: 'gasolina-aditivada', label: 'Gasolina aditivada' },
  { value: 'etanol', label: 'Etanol' },
  { value: 'diesel', label: 'Diesel' },
  { value: 'gnv', label: 'GNV' },
];

export type FuelGroup = 'gasolina' | 'etanol' | 'diesel' | 'gnv';

export function fuelGroupOf(fuelType: FuelType): FuelGroup {
  if (fuelType === 'gasolina-comum' || fuelType === 'gasolina-aditivada') return 'gasolina';
  if (fuelType === 'etanol') return 'etanol';
  if (fuelType === 'diesel') return 'diesel';
  return 'gnv';
}

export function getFuelTypeLabel(fuelType: FuelType): string {
  return FUEL_TYPE_OPTIONS.find((o) => o.value === fuelType)?.label ?? 'Gasolina comum';
}

export function computePricePerLiterCents(totalPaidCents: Cents, liters: number): Cents {
  if (!Number.isFinite(liters) || liters <= 0 || !Number.isFinite(totalPaidCents) || totalPaidCents < 0) {
    return 0;
  }
  return Math.round(totalPaidCents / liters);
}

export interface ComputedFuelEntry {
  log: FuelLog;
  group: FuelGroup;
  /** Real consumption in km/L when this fill-up closes a valid full-tank interval. */
  kmPerLiter: number | null;
  distanceKm: number | null;
  accumulatedLiters: number | null;
}

/**
 * Computes real `km/L` across full-tank intervals, accumulating any intermediate partial fill-ups.
 * Returns entries ordered newest-first for UI display.
 */
export function computeFuelConsumption(logs: FuelLog[]): ComputedFuelEntry[] {
  const chronological = [...logs].sort((a, b) => {
    if (a.mileageKm !== b.mileageKm) return a.mileageKm - b.mileageKm;
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
  });

  let lastFullTank: FuelLog | null = null;
  let pendingLiters = 0;

  const computedChronological: ComputedFuelEntry[] = chronological.map((log) => {
    const group = fuelGroupOf(log.fuelType);
    if (!log.fullTank) {
      if (lastFullTank) {
        pendingLiters += log.liters;
      }
      return {
        log,
        group,
        kmPerLiter: null,
        distanceKm: null,
        accumulatedLiters: null,
      };
    }

    if (!lastFullTank) {
      lastFullTank = log;
      pendingLiters = 0;
      return {
        log,
        group,
        kmPerLiter: null,
        distanceKm: null,
        accumulatedLiters: null,
      };
    }

    const distanceKm = log.mileageKm - lastFullTank.mileageKm;
    const totalLiters = log.liters + pendingLiters;
    const kmPerLiter =
      distanceKm > 0 && totalLiters > 0
        ? Math.round((distanceKm / totalLiters) * 100) / 100
        : null;

    lastFullTank = log;
    pendingLiters = 0;

    return {
      log,
      group,
      kmPerLiter,
      distanceKm: distanceKm > 0 ? distanceKm : null,
      accumulatedLiters: totalLiters > 0 ? Math.round(totalLiters * 100) / 100 : null,
    };
  });

  return computedChronological.reverse();
}

export interface FuelStats {
  totalSpentCents: Cents;
  totalLiters: number;
  latestKmL: number | null;
  avgByGroup: Record<FuelGroup, number | null>;
  countByGroup: Record<FuelGroup, number>;
}

function avg(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((acc, v) => acc + v, 0) / values.length) * 100) / 100;
}

export function computeFuelStats(entries: ComputedFuelEntry[]): FuelStats {
  let totalSpentCents = 0;
  let totalLiters = 0;
  let latestKmL: number | null = null;

  const grouped: Record<FuelGroup, number[]> = {
    gasolina: [],
    etanol: [],
    diesel: [],
    gnv: [],
  };

  for (const e of entries) {
    totalSpentCents += e.log.totalPaidCents;
    totalLiters += e.log.liters;
    if (e.kmPerLiter !== null) {
      if (latestKmL === null) latestKmL = e.kmPerLiter;
      grouped[e.group].push(e.kmPerLiter);
    }
  }

  return {
    totalSpentCents,
    totalLiters: Math.round(totalLiters * 100) / 100,
    latestKmL,
    avgByGroup: {
      gasolina: avg(grouped.gasolina),
      etanol: avg(grouped.etanol),
      diesel: avg(grouped.diesel),
      gnv: avg(grouped.gnv),
    },
    countByGroup: {
      gasolina: grouped.gasolina.length,
      etanol: grouped.etanol.length,
      diesel: grouped.diesel.length,
      gnv: grouped.gnv.length,
    },
  };
}

export interface EthanolVsGasolineResult {
  ratio: number;
  usedRealRatio: boolean;
  priceRatio: number | null;
  winner: 'etanol' | 'gasolina' | 'empate' | 'sem-precos';
  explanation: string;
}

export function calculateEthanolVsGasoline(input: {
  ethanolAvgKmL: number | null;
  gasolineAvgKmL: number | null;
  ethanolPriceCents: Cents | null;
  gasolinePriceCents: Cents | null;
}): EthanolVsGasolineResult {
  const hasReal =
    input.ethanolAvgKmL !== null &&
    input.ethanolAvgKmL > 0 &&
    input.gasolineAvgKmL !== null &&
    input.gasolineAvgKmL > 0;

  const ratio = hasReal
    ? Math.round((input.ethanolAvgKmL! / input.gasolineAvgKmL!) * 1000) / 1000
    : 0.7;

  const ratioPct = (ratio * 100).toFixed(1).replace('.', ',');

  if (
    input.ethanolPriceCents === null ||
    input.ethanolPriceCents <= 0 ||
    input.gasolinePriceCents === null ||
    input.gasolinePriceCents <= 0
  ) {
    return {
      ratio,
      usedRealRatio: hasReal,
      priceRatio: null,
      winner: 'sem-precos',
      explanation: hasReal
        ? `Com as médias reais do seu carro, o etanol compensa quando custar até ${ratioPct}% da gasolina.`
        : 'Estimativa inicial de 70% (adicione médias reais de etanol e gasolina para calcular a proporção do seu carro).',
    };
  }

  const priceRatio = Math.round((input.ethanolPriceCents / input.gasolinePriceCents) * 1000) / 1000;
  const pricePct = (priceRatio * 100).toFixed(1).replace('.', ',');
  const diff = priceRatio - ratio;

  let winner: 'etanol' | 'gasolina' | 'empate' = 'empate';
  let verdict = `Os dois combustíveis estão praticamente empatados (${pricePct}% vs. limite de ${ratioPct}%).`;
  if (diff < -0.005) {
    winner = 'etanol';
    verdict = `Etanol compensa mais (${pricePct}% do preço da gasolina, abaixo do limite de ${ratioPct}%).`;
  } else if (diff > 0.005) {
    winner = 'gasolina';
    verdict = `Gasolina compensa mais (etanol está em ${pricePct}%, acima do limite de ${ratioPct}%).`;
  }

  return {
    ratio,
    usedRealRatio: hasReal,
    priceRatio,
    winner,
    explanation: hasReal
      ? `${verdict} Cálculo baseado nas médias reais registradas no seu veículo.`
      : `${verdict} Estimativa inicial pela regra de 70% — registre abastecimentos completos de etanol e gasolina para personalizar.`,
  };
}

export interface ConsumptionAnomaly {
  group: FuelGroup;
  label: string;
  baselineKmL: number;
  recentKmL: number;
  dropPct: number;
  message: string;
}

const GROUP_LABEL: Record<FuelGroup, string> = {
  gasolina: 'Gasolina',
  etanol: 'Etanol',
  diesel: 'Diesel',
  gnv: 'GNV',
};

/**
 * Flags sharp efficiency drops (>= 15% by default) comparing the 2 most recent full-tank
 * readings against the baseline average of earlier tanks of the same fuel group.
 */
export function detectConsumptionAnomaly(
  entries: ComputedFuelEntry[],
  thresholdDrop = 0.15,
): ConsumptionAnomaly | null {
  const byGroup: Record<FuelGroup, number[]> = {
    gasolina: [],
    etanol: [],
    diesel: [],
    gnv: [],
  };

  // entries are newest-first
  for (const e of entries) {
    if (e.kmPerLiter !== null) {
      byGroup[e.group].push(e.kmPerLiter);
    }
  }

  for (const group of ['gasolina', 'etanol', 'diesel', 'gnv'] as FuelGroup[]) {
    const vals = byGroup[group];
    if (vals.length < 3) continue;
    const recentSlice = vals.slice(0, 2);
    const baselineSlice = vals.slice(2);
    const recentKmL = avg(recentSlice);
    const baselineKmL = avg(baselineSlice);
    if (!recentKmL || !baselineKmL || baselineKmL <= 0) continue;

    const drop = (baselineKmL - recentKmL) / baselineKmL;
    if (drop >= thresholdDrop) {
      const dropPct = Math.round(drop * 100);
      return {
        group,
        label: GROUP_LABEL[group],
        baselineKmL,
        recentKmL,
        dropPct,
        message: `Queda de ${dropPct}% no consumo de ${GROUP_LABEL[group]} (média recente ${recentKmL.toFixed(1).replace('.', ',')} km/L vs. base ${baselineKmL.toFixed(1).replace('.', ',')} km/L). Vale inspecionar velas, bicos, sonda lambda ou calibragem dos pneus.`,
      };
    }
  }

  return null;
}
