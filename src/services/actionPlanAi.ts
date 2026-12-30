/**
 * Client service for automated Action Plan generation through the Classic Garage backend service.
 * Returns friendly pt-BR messages without ever blocking Manual Mode.
 */
import { parseAndValidateAnalysisJson } from '../lib/workflow';
import type { AnalysisRecommendation, ID } from '../types';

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

export async function generateActionPlanViaApi(
  prompt: string,
  validInspectionItemIds?: Set<ID>,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<ActionPlanAiResponse> {
  const doFetch = opts.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return {
      ok: false,
      reason: 'A geração automática não está disponível agora. Use o Modo Manual logo abaixo.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  try {
    const res = await doFetch('/api/generate-action-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
      signal: controller.signal,
    });

    const contentType = res.headers?.get?.('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        httpStatus: res.status,
        reason:
          'A geração automática está indisponível neste momento. Use o Modo Manual logo abaixo para continuar.',
      };
    }

    const body = (await res.json()) as {
      ok?: boolean;
      reason?: string;
      httpStatus?: number;
      data?: unknown;
    };

    if (!res.ok || !body.ok || !body.data) {
      return {
        ok: false,
        httpStatus: body.httpStatus ?? (!res.ok ? res.status : undefined),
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
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      ok: false,
      reason: isOffline
        ? 'Você está sem conexão com a internet. O Modo Manual continua funcionando normalmente.'
        : isAbort
          ? 'A geração do cronograma demorou mais que o esperado. Use o Modo Manual ou tente novamente.'
          : 'Não foi possível concluir a geração automática agora. Use o Modo Manual logo abaixo.',
    };
  } finally {
    clearTimeout(timer);
  }
}
