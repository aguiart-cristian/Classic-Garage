import { describe, expect, it } from 'vitest';
import {
  applyTireRotation,
  computeTireKmRun,
  evaluateAlignmentStatus,
  parseDotCode,
} from '../src/lib/tires';
import type { TireEventRecord, TireRecord } from '../src/types';

function makeTire(pos: TireRecord['position'], brand: string, installedKm: number, kmAcc = 0): TireRecord {
  return {
    id: `v1:tire:${pos}`,
    vehicleId: 'v1',
    position: pos,
    brand,
    model: 'P1',
    size: '165/70 R13',
    dotCode: '1024',
    installedAt: '2026-01-01',
    installedKm,
    kmAccumulated: kmAcc,
    treadCondition: 'bom',
    treadDepthMm: 6,
    notes: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('Phase 3 — Tires, DOT age, rotation & alignment alerts', () => {
  it('calculates DOT age in America/Sao_Paulo with >5y warning and >8y critical alerts', () => {
    const now = new Date('2026-12-30T15:00:00Z');
    const fresh = parseDotCode('2024', now);
    expect(fresh.valid).toBe(true);
    expect(fresh.alertLevel).toBe('ok');

    const warn = parseDotCode('0121', now);
    expect(warn.valid).toBe(true);
    expect(warn.ageYears).toBeGreaterThan(5);
    expect(warn.alertLevel).toBe('atencao');

    const crit = parseDotCode('0118', now);
    expect(crit.valid).toBe(true);
    expect(crit.ageYears).toBeGreaterThan(8);
    expect(crit.alertLevel).toBe('critico');

    expect(parseDotCode('9924', now).valid).toBe(false);
  });

  it('computes per-tire km and rotates positions while rolling kmAccumulated forward', () => {
    const tires = [
      makeTire('DE', 'Pirelli', 100000),
      makeTire('DD', 'Goodyear', 100000),
      makeTire('TE', 'Michelin', 100000),
      makeTire('TD', 'Bridgestone', 100000),
      makeTire('ESTEPE', 'Continental', 100000),
    ];

    expect(computeTireKmRun(tires[0], 108500)).toBe(8500);
    expect(computeTireKmRun(tires[4], 108500)).toBe(0); // Estepe doesn't roll

    const frontRear = applyTireRotation(tires, 'frente_tras', 110000, '2026-12-30');
    const newDE = frontRear.updatedTires.find((t) => t.position === 'DE')!;
    expect(newDE.brand).toBe('Michelin'); // TE moved to DE
    expect(newDE.kmAccumulated).toBe(10000);
    expect(newDE.installedKm).toBe(110000);

    const cross = applyTireRotation(frontRear.updatedTires, 'cruzado_x', 115000, '2026-12-31');
    const crossDE = cross.updatedTires.find((t) => t.position === 'DE')!;
    expect(crossDE.brand).toBe('Goodyear'); // TD (was DD) moved to DE
    expect(crossDE.kmAccumulated).toBe(15000);
  });

  it('evaluates alignment alert status for 5.000 km and 10.000 km intervals', () => {
    const ev: TireEventRecord = {
      id: 'ev1',
      vehicleId: 'v1',
      kind: 'alinhamento_balanceamento',
      date: '2026-06-01',
      mileageKm: 100000,
      summary: 'Alinhamento e balanceamento',
      workshop: 'Oficina',
      notes: '',
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    };

    expect(evaluateAlignmentStatus([ev], 103000, 10000).status).toBe('em-dia');
    expect(evaluateAlignmentStatus([ev], 104500, 5000).status).toBe('proximo');
    expect(evaluateAlignmentStatus([ev], 105200, 5000).status).toBe('atrasado');
    expect(evaluateAlignmentStatus([ev], 110500, 10000).status).toBe('atrasado');
  });
});
