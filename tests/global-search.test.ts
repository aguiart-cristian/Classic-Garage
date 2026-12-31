import { describe, expect, it } from 'vitest';
import {
  searchVehicleSnapshot,
  type GlobalSearchSnapshot,
} from '../src/lib/global-search';

describe('Phase 4 — Offline Global Search (accent & case insensitive)', () => {
  it('matches items across all 10 modules regardless of accents or capitalization', () => {
    const snapshot: GlobalSearchSnapshot = {
      inspectionItems: [
        {
          id: 'insp-1',
          vehicleId: 'v1',
          categoryId: 'c1',
          name: 'Injeção eletrônica',
          hint: 'Falhas',
          conditional: false,
          status: 'inspecionar',
          priority: 'alta',
          description: '',
          notes: 'Bico 2',
          inspectedAt: '2026-12-01',
          estimatedCost: null,
          actualCost: null,
          order: 1,
          custom: false,
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        },
      ],
      confirmedParts: [],
      obdLogs: [
        {
          id: 'obd-1',
          vehicleId: 'v1',
          dtcCode: 'P0300',
          title: 'Falha de ignição aleatória',
          date: '2026-12-10',
          mileageKm: 110000,
          condition: 'partida-fria',
          status: 'ativo',
          notes: 'Relacionado a injeção',
          source: 'manual',
          createdAt: '2026-12-10T00:00:00Z',
          updatedAt: '2026-12-10T00:00:00Z',
        },
      ],
      fuelLogs: [],
      maintenance: [],
      tires: [],
      tireEvents: [],
      actionItems: [],
      expenses: [],
      media: [],
      electricalFuses: [
        {
          id: 'fuse-1',
          vehicleId: 'v1',
          box: 'cofre',
          position: 'F7',
          amperage: '15A',
          circuit: 'Injeção e bomba',
          kind: 'fusivel',
          status: 'pendente_conferencia',
          source: 'ia',
          notes: '',
          createdAt: '2026-12-10T00:00:00Z',
          updatedAt: '2026-12-10T00:00:00Z',
        },
      ],
      electricalSchematics: [
        {
          id: 'sch-1',
          vehicleId: 'v1',
          title: 'Esquema da injeção',
          circuitTag: 'Injeção',
          mediaId: 'm1',
          mimeType: 'application/pdf',
          fileName: 'injecao.pdf',
          size: 2048,
          notes: '',
          createdAt: '2026-12-10T00:00:00Z',
          updatedAt: '2026-12-10T00:00:00Z',
        },
      ],
      visualScans: [
        {
          id: 'scan-1',
          vehicleId: 'v1',
          mediaId: 'm2',
          userNote: 'conector injeção',
          identifiedComponent: 'Conector do bico injetor',
          confidence: 'alta',
          visualObservations: 'Oxidação leve',
          probableCauses: ['Umidade'],
          urgency: 'atenção',
          safetyAlert: '',
          relatedElectricalCircuit: 'Injeção',
          recommendedAction: 'Limpar',
          createdAt: '2026-12-10T00:00:00Z',
          updatedAt: '2026-12-10T00:00:00Z',
        },
      ],
    };

    const groups = searchVehicleSnapshot(snapshot, 'INJECAO');
    const keys = groups.map((g) => g.key);
    expect(keys).toContain('inspecoes');
    expect(keys).toContain('obd');
    expect(keys).toContain('eletrica');
    expect(keys).toContain('scanner');
    expect(groups.find((g) => g.key === 'eletrica')?.items.length).toBe(2);
    expect(groups.find((g) => g.key === 'inspecoes')?.items[0].route).toBe(
      '/inspecao?highlight=insp-1',
    );
  });
});
