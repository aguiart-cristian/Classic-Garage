/**
 * Client service for automated vehicle analysis through the Classic Garage backend service.
 * Falls back cleanly with friendly pt-BR messages without ever blocking Manual Mode.
 */
import { parseAndValidateAnalysisJson } from '../lib/workflow';
import type { AnalysisRecommendation, ID } from '../types';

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

export async function runDirectVehicleAnalysis(
  prompt: string,
  validInspectionItemIds?: Set<ID>,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<DirectAnalysisResponse> {
  const doFetch = opts.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    return {
      ok: false,
      reason: 'A conexão com o serviço de análise não está disponível agora. Use o Modo Manual logo abaixo.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  try {
    const res = await doFetch('/api/analyze-vehicle', {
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
          'A análise automática está indisponível neste momento. Utilize o Modo Manual logo abaixo para continuar.',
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
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      ok: false,
      reason: isOffline
        ? 'Você está sem conexão com a internet. O Modo Manual continua funcionando normalmente.'
        : isAbort
          ? 'A análise automática demorou mais que o esperado. Tente novamente ou utilize o Modo Manual.'
          : 'Não foi possível concluir a análise automática agora. Continue usando o Modo Manual abaixo.',
    };
  } finally {
    clearTimeout(timer);
  }
}
