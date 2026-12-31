/**
 * Client service for Phase 2 Visual Scanner (`/api/visual-scan`).
 */
import type { Vehicle, VisualScanConfidence, VisualScanUrgency } from '../types';
import { postProtectedAiJson } from './apiClient';

export interface VisualScanAnalysis {
  identifiedComponent: string;
  confidence: VisualScanConfidence;
  visualObservations: string;
  probableCauses: string[];
  urgency: VisualScanUrgency;
  safetyAlert: string;
  relatedElectricalCircuit: string;
  recommendedAction: string;
}

export type VisualScanApiResult =
  | { ok: true; data: VisualScanAnalysis }
  | { ok: false; reason: string; authCanceled?: boolean };

export async function runVisualScan(
  params: {
    image: { mimeType: string; base64: string };
    userNote: string;
    vehicle: Vehicle;
  },
  opts: { online?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<VisualScanApiResult> {
  const res = await postProtectedAiJson<{
    ok?: boolean;
    reason?: string;
    data?: Partial<VisualScanAnalysis>;
  }>(
    '/api/visual-scan',
    {
      image: params.image,
      userNote: params.userNote.trim(),
      vehicle: {
        make: params.vehicle.make,
        model: params.vehicle.model,
        year: params.vehicle.year,
        engine: params.vehicle.engine,
        fuel: params.vehicle.fuel,
        mileage: params.vehicle.mileage,
        equipment: params.vehicle.equipment,
      },
    },
    { online: opts.online, fetchImpl: opts.fetchImpl, timeoutMs: 35_000 },
  );

  if (!res.ok) {
    return { ok: false, reason: res.reason, authCanceled: res.authCanceled };
  }

  const d = res.data?.data;
  if (!res.data?.ok || !d?.identifiedComponent) {
    return {
      ok: false,
      reason: res.data?.reason || 'Não foi possível analisar esta foto agora. Tente novamente.',
    };
  }

  return {
    ok: true,
    data: {
      identifiedComponent: d.identifiedComponent,
      confidence: d.confidence === 'alta' || d.confidence === 'baixa' ? d.confidence : 'media',
      visualObservations: d.visualObservations || '',
      probableCauses: Array.isArray(d.probableCauses) ? d.probableCauses : [],
      urgency: d.urgency === 'crítico' || d.urgency === 'atenção' ? d.urgency : 'baixo',
      safetyAlert: d.safetyAlert || '',
      relatedElectricalCircuit: d.relatedElectricalCircuit || '',
      recommendedAction: d.recommendedAction || '',
    },
  };
}
