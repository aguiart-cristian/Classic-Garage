/**
 * Gerenciador de PWA (registro do Service Worker, detecção de instalação e atualização segura).
 *
 * Garantias:
 * - Nunca quebra em navegadores sem suporte a Service Worker ou beforeinstallprompt.
 * - Nunca recarrega a página automaticamente enquanto o usuário edita registros.
 * - Nunca limpa o IndexedDB durante atualizações.
 */
import {
  detectPlatform,
  isRunningStandalone,
  type PWAState,
} from '../lib/pwa';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const listeners = new Set<(state: PWAState) => void>();
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let currentRegistration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let initialized = false;
let reloadingForUpdate = false;

function initialState(): PWAState {
  const hasWindow = typeof window !== 'undefined';
  const hasNav = typeof navigator !== 'undefined';
  const swSupported = hasNav && 'serviceWorker' in navigator;
  const displayModeStandalone = hasWindow && typeof window.matchMedia === 'function'
    ? window.matchMedia('(display-mode: standalone)').matches
    : false;
  const navigatorStandalone = hasNav
    ? Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
    : false;

  return {
    swSupported,
    swStatus: swSupported ? 'idle' : 'unsupported',
    swError: null,
    updateReady: false,
    updateDismissed: false,
    installed: isRunningStandalone({ displayModeStandalone, navigatorStandalone }),
    canPromptInstall: false,
    installOutcome: null,
    platform: hasNav
      ? detectPlatform(navigator.userAgent, {
          platform: navigator.platform,
          maxTouchPoints: navigator.maxTouchPoints,
        })
      : 'other',
    checkingUpdate: false,
    offlineReady: false,
  };
}

let state: PWAState = initialState();

function updateState(patch: Partial<PWAState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
}

export function getPWAState(): PWAState {
  return state;
}

export function subscribePWAState(listener: (s: PWAState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

function trackInstallingWorker(worker: ServiceWorker | null) {
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed') {
      if (navigator.serviceWorker.controller) {
        // Já havia uma versão ativa: aguarda confirmação explícita do usuário
        waitingWorker = worker;
        updateState({ swStatus: 'update-ready', updateReady: true, updateDismissed: false });
      } else {
        // Primeira instalação: pronto para uso offline
        updateState({ swStatus: 'active', offlineReady: true });
      }
    } else if (worker.state === 'redundant' && !currentRegistration?.active) {
      updateState({ swStatus: 'error', swError: 'Falha ao instalar o Service Worker.' });
    }
  });
}

export function initPWAListeners(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // Detecta mudança para modo standalone
  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(display-mode: standalone)');
    const onChange = () => updateState({ installed: isRunningStandalone({ displayModeStandalone: mq.matches }) });
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
  }

  // Captura o prompt de instalação sem incomodar automaticamente
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    if (state.installed) return;
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    updateState({ canPromptInstall: true, installOutcome: null });
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateState({ installed: true, canPromptInstall: false, installOutcome: 'accepted' });
  });
}

export async function registerServiceWorker(opts: { enabled?: boolean; swUrl?: string } = {}): Promise<ServiceWorkerRegistration | null> {
  initPWAListeners();
  const enabled = opts.enabled ?? true;
  if (!enabled) return null;

  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    updateState({ swSupported: false, swStatus: 'unsupported' });
    return null;
  }

  updateState({ swSupported: true, swStatus: 'registering', swError: null });

  try {
    const reg = await navigator.serviceWorker.register(opts.swUrl ?? './sw.js', { scope: './' });
    currentRegistration = reg;

    if (reg.waiting && navigator.serviceWorker.controller) {
      waitingWorker = reg.waiting;
      updateState({ swStatus: 'update-ready', updateReady: true, updateDismissed: false, offlineReady: true });
    } else if (reg.active) {
      updateState({ swStatus: 'active', offlineReady: true });
    }

    if (reg.installing) trackInstallingWorker(reg.installing);

    reg.addEventListener('updatefound', () => {
      trackInstallingWorker(reg.installing);
    });

    // Quando o novo worker assumir após SKIP_WAITING explícito, recarrega uma única vez
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadingForUpdate) {
        reloadingForUpdate = false;
        window.location.reload();
      }
    });

    return reg;
  } catch (err) {
    updateState({
      swStatus: 'error',
      swError: (err as Error)?.message || 'Não foi possível registrar o Service Worker.',
    });
    return null;
  }
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) return 'unavailable';
  try {
    await deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    updateState({
      canPromptInstall: false,
      installed: choice.outcome === 'accepted' ? true : state.installed,
      installOutcome: choice.outcome,
    });
    return choice.outcome;
  } catch {
    return 'unavailable';
  }
}

export async function checkForUpdates(): Promise<'up-to-date' | 'update-found' | 'unsupported' | 'error'> {
  if (!state.swSupported || !currentRegistration) return 'unsupported';
  updateState({ checkingUpdate: true, swError: null });
  try {
    await currentRegistration.update();
    if (currentRegistration.waiting && navigator.serviceWorker.controller) {
      waitingWorker = currentRegistration.waiting;
      updateState({
        checkingUpdate: false,
        swStatus: 'update-ready',
        updateReady: true,
        updateDismissed: false,
      });
      return 'update-found';
    }
    updateState({ checkingUpdate: false });
    return 'up-to-date';
  } catch (err) {
    updateState({
      checkingUpdate: false,
      swError: (err as Error)?.message || 'Falha ao verificar atualizações.',
    });
    return 'error';
  }
}

/** Aplica atualização SOMENTE após ação explícita do usuário. */
export function applyUpdate(): boolean {
  const target = waitingWorker || currentRegistration?.waiting || null;
  if (!target) return false;
  reloadingForUpdate = true;
  target.postMessage({ type: 'SKIP_WAITING' });
  return true;
}

export function dismissUpdateBanner(): void {
  updateState({ updateDismissed: true });
}

/** Auxiliar para testes automatizados resetarem o estado em memória. */
export function __resetPWAStateForTests(): void {
  deferredInstallPrompt = null;
  currentRegistration = null;
  waitingWorker = null;
  initialized = false;
  reloadingForUpdate = false;
  state = initialState();
}
