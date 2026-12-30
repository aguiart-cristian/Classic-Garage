/**
 * Camada modular e extensível de provedores de IA (100% browser-compatible, sem backend).
 *
 * Regras de segurança:
 * - A chave de API nunca é colocada em URLs, logs, mensagens de erro ou armazenamento persistente.
 * - Gemini usa o cabeçalho oficial `x-goog-api-key`.
 * - OpenAI usa `Authorization: Bearer <chave>`.
 * - Suporta cancelamento via AbortSignal e timeout automático.
 * - Nenhuma requisição é disparada automaticamente; sempre por ação explícita do usuário.
 */
import type { AIProviderId } from '../types';

export interface AIImageAttachment {
  id: string;
  label: string;
  mimeType: string;
  /** Base64 puro (sem prefixo data:) — mantido apenas em memória para a requisição. */
  base64: string;
}

export interface AIChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AIProviderCapabilities {
  text: boolean;
  images: boolean;
  video: boolean;
  listModels: boolean;
}

export interface AIProviderInfo {
  id: Exclude<AIProviderId, 'nenhum'>;
  name: string;
  defaultModel: string;
  capabilities: AIProviderCapabilities;
  browserNote: string;
  privacyNote: string;
  keyPlaceholder: string;
}

export interface AIRequestPayload {
  apiKey: string;
  model: string;
  systemPrompt: string;
  contextText: string;
  history: AIChatTurn[];
  prompt: string;
  images?: AIImageAttachment[];
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface AIResponseResult {
  text: string;
  provider: Exclude<AIProviderId, 'nenhum'>;
  model: string;
}

export interface AIProviderAdapter {
  info: AIProviderInfo;
  generate(req: AIRequestPayload, fetchImpl?: typeof fetch): Promise<AIResponseResult>;
  listModels?(apiKey: string, signal?: AbortSignal, fetchImpl?: typeof fetch): Promise<string[]>;
}

/** Remove qualquer ocorrência da chave de API de mensagens antes de exibir ao usuário. */
export function redactApiKey(message: string, apiKey: string): string {
  let clean = String(message ?? '');
  if (apiKey && apiKey.trim().length >= 4) {
    clean = clean.split(apiKey.trim()).join('[CHAVE OMITIDA]');
  }
  // Também mascara padrões comuns de chave caso o provedor devolva algo parecido
  clean = clean.replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[CHAVE OMITIDA]');
  clean = clean.replace(/sk-[0-9A-Za-z\-_]{10,}/g, '[CHAVE OMITIDA]');
  return clean;
}

export class AIProviderError extends Error {
  constructor(
    public code:
      | 'missing-key'
      | 'offline'
      | 'invalid-key'
      | 'rate-limit'
      | 'bad-request'
      | 'server-error'
      | 'timeout'
      | 'aborted'
      | 'network-or-cors'
      | 'empty-response'
      | 'unsupported-provider',
    message: string,
  ) {
    super(message);
    this.name = 'AIProviderError';
  }
}

function mapHttpError(status: number, providerName: string, apiKey: string, detail?: string): AIProviderError {
  const safeDetail = detail ? ` ${redactApiKey(detail, apiKey).slice(0, 180)}` : '';
  if (status === 401 || status === 403) {
    return new AIProviderError(
      'invalid-key',
      `Chave de API inválida ou sem permissão no ${providerName}. Confira a chave informada (ela fica apenas na memória da sessão).`,
    );
  }
  if (status === 429) {
    return new AIProviderError(
      'rate-limit',
      `Limite de requisições ou cota atingido no ${providerName}. Aguarde alguns instantes e tente novamente.`,
    );
  }
  if (status >= 400 && status < 500) {
    return new AIProviderError(
      'bad-request',
      `O ${providerName} recusou a requisição (HTTP ${status}). Verifique o nome do modelo e os anexos.${safeDetail}`,
    );
  }
  return new AIProviderError(
    'server-error',
    `Erro interno do ${providerName} (HTTP ${status}). Tente novamente mais tarde.`,
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new AIProviderError('aborted', 'Requisição cancelada.');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new AIProviderError('timeout', 'Tempo esgotado ao aguardar resposta do provedor de IA.');
    }
    if ((err as DOMException)?.name === 'AbortError' || externalSignal?.aborted) {
      throw new AIProviderError('aborted', 'Requisição cancelada.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/* ------------------------------------------------------------------ */
/* Adapter: Google Gemini API                                          */
/* ------------------------------------------------------------------ */

const geminiAdapter: AIProviderAdapter = {
  info: {
    id: 'gemini',
    name: 'Google Gemini API',
    defaultModel: 'gemini-2.5-flash',
    capabilities: {
      text: true,
      images: true,
      video: false, // Vídeo usa extração local de quadros com confirmação do usuário
      listModels: true,
    },
    browserNote:
      'Usa o endpoint oficial generateContent com a chave enviada no cabeçalho x-goog-api-key (nunca na URL). Alguns navegadores/origens podem bloquear chamadas diretas por política CORS.',
    privacyNote:
      'As mensagens e imagens selecionadas são enviadas diretamente ao Google Gemini. Aplicam-se os termos e políticas de privacidade do Google.',
    keyPlaceholder: 'Cole sua chave Gemini (apenas nesta sessão)',
  },

  async generate(req, fetchImpl = fetch) {
    const model = req.model.trim() || this.info.defaultModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = [];
    for (const h of req.history.slice(-8)) {
      contents.push({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      });
    }

    const userParts: Record<string, unknown>[] = [];
    if (req.contextText.trim()) {
      userParts.push({ text: `[CONTEXTO LOCAL DO VEÍCULO]\n${req.contextText}` });
    }
    userParts.push({ text: req.prompt });
    for (const img of req.images ?? []) {
      userParts.push({
        inlineData: {
          mimeType: img.mimeType || 'image/jpeg',
          data: img.base64,
        },
      });
    }
    contents.push({ role: 'user', parts: userParts });

    const body = {
      systemInstruction: { parts: [{ text: req.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: req.temperature ?? 0.3,
      },
    };

    const doFetch = fetchImpl === fetch
      ? (u: string, init: RequestInit) => fetchWithTimeout(u, init, req.timeoutMs ?? 60000, req.signal)
      : fetchImpl;

    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': req.apiKey,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      throw new AIProviderError(
        'network-or-cors',
        'Falha de rede ou bloqueio de segurança do navegador (CORS) ao conectar ao Google Gemini. Verifique sua conexão.',
      );
    }

    if (!res.ok) {
      let detail = '';
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        detail = errJson?.error?.message ?? '';
      } catch {
        /* ignora corpo não-JSON */
      }
      throw mapHttpError(res.status, this.info.name, req.apiKey, detail);
    }

    const data = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim();

    if (!text) {
      throw new AIProviderError('empty-response', 'O Google Gemini retornou uma resposta vazia.');
    }
    return { text, provider: 'gemini', model };
  },

  async listModels(apiKey, signal, fetchImpl = fetch) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models';
    const doFetch = fetchImpl === fetch
      ? (u: string, init: RequestInit) => fetchWithTimeout(u, init, 20000, signal)
      : fetchImpl;

    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
      });
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      throw new AIProviderError('network-or-cors', 'Não foi possível listar os modelos do Google Gemini (rede ou CORS).');
    }
    if (!res.ok) throw mapHttpError(res.status, this.info.name, apiKey);
    const data = (await res.json()) as {
      models?: { name?: string; supportedGenerationMethods?: string[] }[];
    };
    return (data.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => (m.name ?? '').replace(/^models\//, ''))
      .filter(Boolean);
  },
};

/* ------------------------------------------------------------------ */
/* Adapter: OpenAI API                                                 */
/* ------------------------------------------------------------------ */

const openaiAdapter: AIProviderAdapter = {
  info: {
    id: 'openai',
    name: 'OpenAI API',
    defaultModel: 'gpt-6.2-sol',
    capabilities: {
      text: true,
      images: true,
      video: false, // Vídeo usa extração local de quadros com confirmação do usuário
      listModels: false,
    },
    browserNote:
      'Aviso importante: a API oficial da OpenAI pode bloquear chamadas diretas do navegador via CORS (sem backend). Se ocorrer bloqueio de CORS, use um provedor compatível ou execute apenas os recursos locais.',
    privacyNote:
      'As mensagens e imagens selecionadas são enviadas diretamente à OpenAI. Aplicam-se os termos e políticas de privacidade da OpenAI.',
    keyPlaceholder: 'Cole sua chave OpenAI sk-... (apenas nesta sessão)',
  },

  async generate(req, fetchImpl = fetch) {
    const model = req.model.trim() || this.info.defaultModel;
    const url = 'https://api.openai.com/v1/chat/completions';

    const messages: { role: 'system' | 'user' | 'assistant'; content: unknown }[] = [
      { role: 'system', content: req.systemPrompt },
    ];
    for (const h of req.history.slice(-8)) {
      messages.push({ role: h.role, content: h.content });
    }

    const userContent: Record<string, unknown>[] = [];
    if (req.contextText.trim()) {
      userContent.push({ type: 'text', text: `[CONTEXTO LOCAL DO VEÍCULO]\n${req.contextText}` });
    }
    userContent.push({ type: 'text', text: req.prompt });
    for (const img of req.images ?? []) {
      userContent.push({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}`,
          detail: 'auto',
        },
      });
    }
    messages.push({ role: 'user', content: userContent });

    const doFetch = fetchImpl === fetch
      ? (u: string, init: RequestInit) => fetchWithTimeout(u, init, req.timeoutMs ?? 60000, req.signal)
      : fetchImpl;

    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${req.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: req.temperature ?? 0.3,
        }),
      });
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      throw new AIProviderError(
        'network-or-cors',
        'Falha de rede ou bloqueio de CORS ao conectar à OpenAI. Chamadas diretas do navegador podem ser bloqueadas pela política da OpenAI.',
      );
    }

    if (!res.ok) {
      let detail = '';
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        detail = errJson?.error?.message ?? '';
      } catch {
        /* ignora corpo não-JSON */
      }
      throw mapHttpError(res.status, this.info.name, req.apiKey, detail);
    }

    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = (data.choices?.[0]?.message?.content ?? '').trim();
    if (!text) {
      throw new AIProviderError('empty-response', 'A OpenAI retornou uma resposta vazia.');
    }
    return { text, provider: 'openai', model };
  },
};

/* ------------------------------------------------------------------ */
/* Registro extensível de provedores                                   */
/* ------------------------------------------------------------------ */

const adapterRegistry = new Map<string, AIProviderAdapter>([
  [geminiAdapter.info.id, geminiAdapter],
  [openaiAdapter.info.id, openaiAdapter],
]);

export function registerAIProvider(adapter: AIProviderAdapter) {
  adapterRegistry.set(adapter.info.id, adapter);
}

export function listAIProviders(): AIProviderInfo[] {
  return [...adapterRegistry.values()].map((a) => a.info);
}

export function getAIProvider(id: AIProviderId): AIProviderAdapter | null {
  if (id === 'nenhum') return null;
  return adapterRegistry.get(id) ?? null;
}

/**
 * Executa uma requisição centralizada validando conexão, provedor e chave em memória.
 */
export async function sendAIRequest(
  providerId: AIProviderId,
  payload: AIRequestPayload,
  opts: { online?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<AIResponseResult> {
  const isOnline = opts.online ?? (typeof navigator === 'undefined' ? true : navigator.onLine);
  if (!isOnline) {
    throw new AIProviderError(
      'offline',
      'Sem conexão com a internet. Os demais módulos do Classic Garage continuam funcionando normalmente offline.',
    );
  }
  const adapter = getAIProvider(providerId);
  if (!adapter) {
    throw new AIProviderError(
      'unsupported-provider',
      'Selecione um provedor de IA suportado (Google Gemini ou OpenAI) antes de enviar uma mensagem.',
    );
  }
  if (!payload.apiKey.trim()) {
    throw new AIProviderError(
      'missing-key',
      'Informe sua chave de API para usar o assistente. Ela permanece apenas na memória desta sessão.',
    );
  }

  try {
    return await adapter.generate({ ...payload, apiKey: payload.apiKey.trim() }, opts.fetchImpl);
  } catch (err) {
    if (err instanceof AIProviderError) {
      throw new AIProviderError(err.code, redactApiKey(err.message, payload.apiKey));
    }
    throw new AIProviderError(
      'network-or-cors',
      redactApiKey((err as Error)?.message || 'Erro inesperado ao consultar o provedor de IA.', payload.apiKey),
    );
  }
}
