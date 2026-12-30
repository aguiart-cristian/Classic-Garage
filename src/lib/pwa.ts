/**
 * Lógica pura de regras PWA, cache versioning e detecção de plataforma/instalação.
 * 100% testável sem depender de ServiceWorker real.
 */

export const CACHE_PREFIX = 'classic-garage-cache-';

export function makeCacheName(version: string): string {
  const clean = String(version || 'dev').trim() || 'dev';
  return `${CACHE_PREFIX}${clean}`;
}

export function getObsoleteCaches(existingKeys: string[], currentVersion: string): string[] {
  const current = makeCacheName(currentVersion);
  return existingKeys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== current);
}

export interface RequestCheckInput {
  url: string;
  method: string;
  scopeOrigin: string;
  headers?: Record<string, string | undefined>;
}

/** Replica a política de segurança do Service Worker para testes e auditoria. */
export function shouldCacheRequest(input: RequestCheckInput): boolean {
  if ((input.method || '').toUpperCase() !== 'GET') return false;
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.origin !== input.scopeOrigin) return false;
  if (parsed.pathname.endsWith('/sw.js') || parsed.pathname === '/sw.js') return false;

  const headers = input.headers ?? {};
  for (const [key, value] of Object.entries(headers)) {
    if (!value) continue;
    const lk = key.toLowerCase();
    if (lk === 'authorization' || lk === 'x-goog-api-key' || lk === 'x-api-key') {
      return false;
    }
  }
  return true;
}

export type PlatformKind = 'android' | 'ios' | 'desktop' | 'other';

export interface PlatformEnv {
  platform?: string;
  maxTouchPoints?: number;
}

export function detectPlatform(userAgent: string, env?: PlatformEnv): PlatformKind {
  const ua = (userAgent || '').toLowerCase();
  if (/android/.test(ua)) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  const maxTouch = env?.maxTouchPoints ?? 0;
  const plat = (env?.platform || '').toLowerCase();
  // iPadOS Safari reports desktop Macintosh / MacIntel with touch points > 1
  if (maxTouch > 1 && (plat === 'macintel' || /macintosh/.test(ua))) {
    return 'ios';
  }
  if (/windows|macintosh|linux|cros/.test(ua)) return 'desktop';
  return 'other';
}

export function isRunningStandalone(opts: {
  displayModeStandalone?: boolean;
  navigatorStandalone?: boolean;
}): boolean {
  return Boolean(opts.displayModeStandalone || opts.navigatorStandalone);
}

export interface InstallInstructions {
  title: string;
  steps: string[];
  note: string;
}

export function getInstallInstructions(platform: PlatformKind): InstallInstructions {
  if (platform === 'android') {
    return {
      title: 'Instalar no Android (Chrome ou navegador compatível)',
      steps: [
        'Abra o menu do navegador (três pontos no canto superior direito).',
        'Toque em "Instalar aplicativo" ou "Adicionar à tela inicial".',
        'Confirme para criar o ícone do Classic Garage na tela inicial.',
      ],
      note: 'O nome e a disponibilidade da opção variam conforme o navegador instalado.',
    };
  }
  if (platform === 'ios') {
    return {
      title: 'Instalar no iPhone ou iPad (Safari)',
      steps: [
        'Abra o Classic Garage no Safari.',
        'Toque no botão Compartilhar (ícone de quadrado com seta para cima) na barra do Safari.',
        'Role as opções e toque em "Adicionar à Tela de Início".',
        'Confirme tocando em "Adicionar" no canto superior direito.',
      ],
      note: 'No iPhone e iPad, o Safari não exibe aviso automático de instalação; a inclusão é sempre feita pelo botão Compartilhar.',
    };
  }
  return {
    title: 'Instalar no computador (Chrome, Edge ou compatível)',
    steps: [
      'Procure o ícone de instalação na barra de endereços ou abra o menu do navegador.',
      'Clique em "Instalar Classic Garage" ou "Aplicativos → Instalar este site".',
      'Confirme para abrir o Classic Garage em janela dedicada.',
    ],
    note: 'Nem todos os navegadores de desktop oferecem instalação como aplicativo (ex.: Firefox usa uso normal pela aba).',
  };
}

export type SWStatus = 'unsupported' | 'idle' | 'registering' | 'active' | 'update-ready' | 'error';

export interface PWAState {
  swSupported: boolean;
  swStatus: SWStatus;
  swError: string | null;
  updateReady: boolean;
  updateDismissed: boolean;
  installed: boolean;
  canPromptInstall: boolean;
  installOutcome: 'accepted' | 'dismissed' | null;
  platform: PlatformKind;
  checkingUpdate: boolean;
  offlineReady: boolean;
}
