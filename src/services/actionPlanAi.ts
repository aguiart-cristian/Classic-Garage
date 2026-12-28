/**
 * Client service for AI Autopilot Action Plan generation via Vercel (/api/generate-action-plan).
 * Returns clear pt-BR fallback reasons without ever blocking Manual Prompt/JSON import.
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
      reason: 'Requisições de rede indisponíveis neste ambiente. Use o Modo Manual (copiar prompt e colar JSON).',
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
          res.status === 404
            ? 'A rota /api/generate-action-plan retornou HTTP 404 (ativa no deploy da Vercel ou com "vercel dev"). Use o Modo Manual (copiar prompt e colar JSON) logo abaixo.'
            : `A rota /api/generate-action-plan respondeu HTTP ${res.status} fora do formato JSON. Use o Modo Manual logo abaixo.`,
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
          `Não foi possível gerar o plano via API (HTTP ${res.status}). Use o Modo Manual logo abaixo.`,
      };
    }

    const validated = parseAndValidateAnalysisJson(JSON.stringify(body.data), validInspectionItemIds);
    if (!validated.ok) {
      return {
        ok: false,
        reason: `A resposta da API não passou na validação: ${validated.errors[0]}`,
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
        ? 'Sem conexão com a internet. O Modo Manual (prompt/JSON) continua funcionando normalmente.'
        : isAbort
          ? 'A geração do plano excedeu o tempo limite (30s). Use o Modo Manual ou tente novamente.'
          : 'Não foi possível conectar à rota /api/generate-action-plan. Use o Modo Manual logo abaixo.',
    };
  } finally {
    clearTimeout(timer);
  }
}
