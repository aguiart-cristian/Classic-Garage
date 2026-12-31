/**
 * Centralized AI Assistant client service.
 *
 * All requests go exclusively through the protected Classic Garage backend proxy (`/api/ai-assistant`)
 * using the owner's single server-side `GEMINI_API_KEY`. No personal API key is ever requested,
 * sent from, or stored in the browser.
 */
import { postProtectedAiJson } from './apiClient';

export interface AIImageAttachment {
  id: string;
  label: string;
  mimeType: string;
  /** Pure base64 without data: prefix — kept in memory only for this request. */
  base64: string;
}

export interface AIAudioAttachment {
  id: string;
  label: string;
  mimeType: string;
  /** Pure base64 without data: prefix — kept in memory only for this request. */
  base64: string;
  durationSec?: number;
}

export interface AIChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type AssistantPromptMode = 'default' | 'diagnostics' | 'maintenance';

export interface AIProxyRequestPayload {
  contextText: string;
  history: AIChatTurn[];
  prompt: string;
  mode?: AssistantPromptMode;
  images?: AIImageAttachment[];
  audio?: AIAudioAttachment;
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface AIResponseResult {
  text: string;
  provider: 'server';
  model?: string;
}

/** Removes any accidental key-like patterns before displaying error text. */
export function redactApiKey(message: string, secret = ''): string {
  let clean = String(message ?? '');
  if (secret && secret.trim().length >= 4) {
    clean = clean.split(secret.trim()).join('[CHAVE OMITIDA]');
  }
  clean = clean.replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[CHAVE OMITIDA]');
  clean = clean.replace(/sk-[0-9A-Za-z\-_]{10,}/g, '[CHAVE OMITIDA]');
  return clean;
}

export class AIProviderError extends Error {
  constructor(
    public code:
      | 'offline'
      | 'auth-required'
      | 'rate-limit'
      | 'bad-request'
      | 'server-error'
      | 'timeout'
      | 'aborted',
    message: string,
  ) {
    super(message);
    this.name = 'AIProviderError';
  }
}

/**
 * Sends an AI Assistant message through the protected Classic Garage backend proxy (`/api/ai-assistant`).
 * Note: `systemPrompt` is intentionally NOT sent — the server enforces its own system instructions.
 */
export const AI_ASSISTANT_TIMEOUT_MS = 45_000;

export async function sendAIProxyRequest(
  payload: AIProxyRequestPayload,
  opts: { online?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<AIResponseResult> {
  const apiRes = await postProtectedAiJson<{
    ok?: boolean;
    text?: string;
    model?: string;
    reason?: string;
  }>(
    '/api/ai-assistant',
    {
      prompt: payload.prompt,
      contextText: payload.contextText,
      history: payload.history,
      mode: payload.mode ?? 'default',
      images: (payload.images ?? []).map((img) => ({
        mimeType: img.mimeType || 'image/jpeg',
        base64: img.base64,
      })),
      ...(payload.audio
        ? {
            audio: {
              mimeType: payload.audio.mimeType || 'audio/mp4',
              base64: payload.audio.base64,
            },
          }
        : {}),
      temperature: payload.temperature ?? 0.3,
    },
    {
      online: opts.online,
      fetchImpl: opts.fetchImpl,
      signal: payload.signal,
      timeoutMs: payload.timeoutMs ?? AI_ASSISTANT_TIMEOUT_MS,
    },
  );

  if (!apiRes.ok) {
    const code: AIProviderError['code'] = apiRes.offline
      ? 'offline'
      : apiRes.aborted
        ? 'aborted'
        : apiRes.status === 401
          ? 'auth-required'
          : apiRes.status === 429
            ? 'rate-limit'
            : apiRes.status >= 400 && apiRes.status < 500
              ? 'bad-request'
              : 'server-error';
    throw new AIProviderError(code, redactApiKey(apiRes.reason));
  }

  const data = apiRes.data;
  if (!data.ok || !data.text) {
    throw new AIProviderError(
      'server-error',
      redactApiKey(
        data.reason ||
          'Não foi possível obter uma resposta do assistente agora. Tente novamente em instantes.',
      ),
    );
  }

  return {
    text: data.text.trim(),
    provider: 'server',
    model: data.model,
  };
}
