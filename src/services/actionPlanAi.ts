/**
 * Client service for automated Action Plan generation through the centralized protected backend.
 * Returns friendly pt-BR messages without ever blocking Manual Mode.
 */
import { parseAndValidateAnalysisJson } from '../lib/workflow';
import type { AnalysisRecommendation, ID } from '../types';
import { postProtectedAiJson } from './apiClient';

export type ActionPlanAiResponse =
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

export const ACTION_PLAN_TIMEOUT_MS = 32_000;

export async function generateActionPlanViaApi(
  prompt: string,
  validInspectionItemIds?: Set<ID>,
  opts: { fetchImpl?: typeof fetch; online?: boolean } = {},
): Promise<ActionPlanAiResponse> {
  const res = await postProtectedAiJson<{
    ok?: boolean;
    reason?: string;
    httpStatus?: number;
    data?: unknown;
  }>(
    '/api/generate-action-plan',
    { prompt },
    { timeoutMs: ACTION_PLAN_TIMEOUT_MS, fetchImpl: opts.fetchImpl, online: opts.online },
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
        'Não foi possível gerar o cronograma automaticamente agora. Use o Modo Manual logo abaixo.',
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
