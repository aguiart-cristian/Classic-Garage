/**
 * Client service for automated vehicle analysis through the centralized protected backend.
 * Falls back cleanly with friendly pt-BR messages without ever blocking Manual Mode.
 */
import { parseAndValidateAnalysisJson } from '../lib/workflow';
import type { AnalysisRecommendation, ID } from '../types';
import { postProtectedAiJson } from './apiClient';

export type DirectAnalysisResponse =
  | {
      ok: true;
      summary: string;
      recommendations: AnalysisRecommendation[];
      warnings: string[];
    }
  | {
      ok: false;
      reason: string;
      httpStatus?: number;
    };

export const VEHICLE_ANALYSIS_TIMEOUT_MS = 32_000;

export async function runDirectVehicleAnalysis(
  prompt: string,
  validInspectionItemIds?: Set<ID>,
  opts: { fetchImpl?: typeof fetch; online?: boolean } = {},
): Promise<DirectAnalysisResponse> {
  const res = await postProtectedAiJson<{
    ok?: boolean;
    reason?: string;
    httpStatus?: number;
    data?: unknown;
  }>(
    '/api/analyze-vehicle',
    { prompt },
    { timeoutMs: VEHICLE_ANALYSIS_TIMEOUT_MS, fetchImpl: opts.fetchImpl, online: opts.online },
  );

  if (!res.ok) {
    return {
      ok: false,
      httpStatus: res.status || undefined,
      reason: res.reason,
    };
  }

  const body = res.data;
  if (!body.ok || !body.data) {
    return {
      ok: false,
      httpStatus: body.httpStatus,
      reason:
        body.reason ||
        'Não foi possível concluir a análise automática agora. Use o Modo Manual sem perder sua configuração.',
    };
  }

  const validated = parseAndValidateAnalysisJson(JSON.stringify(body.data), validInspectionItemIds);
  if (!validated.ok) {
    return {
      ok: false,
      reason: `A resposta recebida estava incompleta: ${validated.errors[0]}`,
    };
  }

  return {
    ok: true,
    summary: validated.summary,
    recommendations: validated.recommendations,
    warnings: validated.warnings,
  };
}
