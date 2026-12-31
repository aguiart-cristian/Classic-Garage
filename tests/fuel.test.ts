import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, closeDB, getByVehicle, getOne } from '../src/db/idb';
import {
  createVehicle,
  deleteExpense,
  deleteFuelLogAtomic,
  newFuelLog,
  saveFuelLogAtomic,
} from '../src/db/repo';
import {
  calculateEthanolVsGasoline,
  computeFuelConsumption,
  computeFuelStats,
  detectConsumptionAnomaly,
} from '../src/lib/fuel';
import type { Expense, FuelLog, Vehicle } from '../src/types';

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

describe('Fuel tracking, real consumption & atomic sync', () => {
  it('computes real km/L across full tanks while accumulating intermediate partial fill-ups', () => {
    const logs: FuelLog[] = [
      newFuelLog('v1', { id: 'f1', date: '2026-11-01', mileageKm: 100000, liters: 40, totalPaidCents: 24000, fuelType: 'gasolina-comum', fullTank: true }),
      // Partial fill-up (10L) must accumulate into next full tank
      newFuelLog('v1', { id: 'f2', date: '2026-11-10', mileageKm: 100150, liters: 10, totalPaidCents: 6000, fuelType: 'gasolina-comum', fullTank: false }),
      // Next full tank (+30L => 40L total for 500 km = 12.5 km/L)
      newFuelLog('v1', { id: 'f3', date: '2026-11-20', mileageKm: 100500, liters: 30, totalPaidCents: 18000, fuelType: 'gasolina-comum', fullTank: true }),
    ];

    const computed = computeFuelConsumption(logs);
    const f3 = computed.find((e) => e.log.id === 'f3')!;
    const f2 = computed.find((e) => e.log.id === 'f2')!;
    const f1 = computed.find((e) => e.log.id === 'f1')!;

    expect(f1.kmPerLiter).toBeNull();
    expect(f2.kmPerLiter).toBeNull();
    expect(f3.distanceKm).toBe(500);
    expect(f3.accumulatedLiters).toBe(40);
    expect(f3.kmPerLiter).toBe(12.5);

    const stats = computeFuelStats(computed);
    expect(stats.avgByGroup.gasolina).toBe(12.5);
    expect(stats.totalSpentCents).toBe(48000);
  });

  it('uses real ethanol/gasoline ratio when available and falls back to 70% estimate otherwise', () => {
    const fallback = calculateEthanolVsGasoline({
      ethanolAvgKmL: null,
      gasolineAvgKmL: 12.5,
      ethanolPriceCents: 400,
      gasolinePriceCents: 600,
    });
    expect(fallback.usedRealRatio).toBe(false);
    expect(fallback.ratio).toBe(0.7);
    expect(fallback.winner).toBe('etanol');
    expect(fallback.explanation).toMatch(/70%/);

    // Real vehicle ratio: 9.0 / 12.0 = 0.75 (75%)
    const real = calculateEthanolVsGasoline({
      ethanolAvgKmL: 9,
      gasolineAvgKmL: 12,
      ethanolPriceCents: 432, // 72% -> ethanol wins with real ratio even though > 70%
      gasolinePriceCents: 600,
    });
    expect(real.usedRealRatio).toBe(true);
    expect(real.ratio).toBe(0.75);
    expect(real.winner).toBe('etanol');
  });

  it('triggers anomaly alert when consumption drops >= 15% below baseline', () => {
    // Baseline ~12.0 km/L, recent 2 tanks ~9.6 km/L (20% drop)
    const logs: FuelLog[] = [
      newFuelLog('v1', { id: 'a1', date: '2026-10-01', mileageKm: 100000, liters: 40, totalPaidCents: 24000, fuelType: 'gasolina-comum', fullTank: true }),
      newFuelLog('v1', { id: 'a2', date: '2026-10-10', mileageKm: 100480, liters: 40, totalPaidCents: 24000, fuelType: 'gasolina-comum', fullTank: true }), // 12.0
      newFuelLog('v1', { id: 'a3', date: '2026-10-20', mileageKm: 100960, liters: 40, totalPaidCents: 24000, fuelType: 'gasolina-comum', fullTank: true }), // 12.0
      newFuelLog('v1', { id: 'a4', date: '2026-11-01', mileageKm: 101344, liters: 40, totalPaidCents: 24000, fuelType: 'gasolina-comum', fullTank: true }), // 9.6
      newFuelLog('v1', { id: 'a5', date: '2026-11-10', mileageKm: 101728, liters: 40, totalPaidCents: 24000, fuelType: 'gasolina-comum', fullTank: true }), // 9.6
    ];

    const computed = computeFuelConsumption(logs);
    const anomaly = detectConsumptionAnomaly(computed, 0.15);
    expect(anomaly).not.toBeNull();
    expect(anomaly?.dropPct).toBe(20);
    expect(anomaly?.message).toMatch(/velas, bicos, sonda lambda ou calibragem dos pneus/i);
  });

  it('syncs Financeiro expense and vehicle odometer atomically on save and cleans up on delete', async () => {
    const v = await createVehicle({ mileage: 100000 });
    const saved = await saveFuelLogAtomic(
      newFuelLog(v.id, {
        date: '2026-12-28',
        mileageKm: 100520,
        liters: 40,
        totalPaidCents: 24000,
        fuelType: 'gasolina-comum',
        fullTank: true,
        station: 'Posto Central',
      }),
    );

    expect(saved.fuelLog.pricePerLiterCents).toBe(600);
    expect(saved.vehicleMileageUpdated).toBe(true);
    expect((await getOne<Vehicle>('vehicles', v.id))?.mileage).toBe(100520);
    expect(saved.expense.category).toBe('combustivel');
    expect(saved.expense.fuelLogId).toBe(saved.fuelLog.id);

    // Deleting the fuel log removes the linked Financeiro expense atomically
    await deleteFuelLogAtomic(saved.fuelLog.id);
    expect(await getByVehicle<FuelLog>('fuelLogs', v.id)).toHaveLength(0);
    expect(await getByVehicle<Expense>('expenses', v.id)).toHaveLength(0);

    // Deleting an expense clears `fuelLog.expenseId` without deleting the fuel history
    const saved2 = await saveFuelLogAtomic(
      newFuelLog(v.id, {
        date: '2026-12-29',
        mileageKm: 100900,
        liters: 35,
        totalPaidCents: 21000,
        fuelType: 'gasolina-aditivada',
        fullTank: true,
      }),
    );
    await deleteExpense(saved2.expense.id);
    const remainingLog = await getOne<FuelLog>('fuelLogs', saved2.fuelLog.id);
    expect(remainingLog).toBeTruthy();
    expect(remainingLog?.expenseId).toBe('');
  });
});
