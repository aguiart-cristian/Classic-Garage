/**
 * Client service for direct AI vehicle analysis via Vercel Serverless Function (/api/analyze-vehicle).
 * Falls back cleanly with pt-BR diagnostics without ever blocking Manual Mode.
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
      reason: 'Requisições de rede não estão disponíveis neste ambiente. Utilize o Modo Manual abaixo.',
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
          res.status === 404
            ? 'A rota /api/analyze-vehicle retornou HTTP 404 (ativa apenas no deploy da Vercel ou com "vercel dev"). Use o Modo Manual logo abaixo.'
            : `A rota /api/analyze-vehicle respondeu HTTP ${res.status} fora do formato JSON. Use o Modo Manual logo abaixo.`,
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
          `Não foi possível concluir a análise direta (HTTP ${res.status}). Use o Modo Manual sem perder sua configuração.`,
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
        ? 'Você está sem conexão com a internet. O Modo Manual continua funcionando para copiar o prompt ou importar JSON.'
        : isAbort
          ? 'A análise direta excedeu o tempo limite (30s). Tente novamente ou utilize o Modo Manual.'
          : 'Não foi possível conectar à rota /api/analyze-vehicle. Continue usando o Modo Manual abaixo.',
    };
  } finally {
    clearTimeout(timer);
  }
}
