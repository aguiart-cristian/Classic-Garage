/**
 * Pure utilities & safe browser feature detection for OBD-II & Symptom Journal
 * (DTC formatting, context export, MediaRecorder MIME negotiation, Web Bluetooth ELM327 scaffold).
 */
import { formatDate, formatKm } from './utils';
import type { ObdCondition, ObdLog, ObdLogStatus } from '../types';

export const OBD_CONDITION_OPTIONS: { value: ObdCondition; label: string }[] = [
  { value: 'partida-fria', label: 'Partida fria' },
  { value: 'marcha-lenta-quente', label: 'Marcha lenta quente' },
  { value: 'aceleracao', label: 'Aceleração' },
  { value: 'velocidade-constante', label: 'Velocidade constante' },
  { value: 'ao-frear', label: 'Ao frear' },
  { value: 'intermitente', label: 'Intermitente' },
];

export const OBD_STATUS_OPTIONS: { value: ObdLogStatus; label: string; tone: 'danger' | 'success' }[] = [
  { value: 'ativo', label: 'Ativo', tone: 'danger' },
  { value: 'resolvido', label: 'Resolvido', tone: 'success' },
];

export const MAX_AUDIO_RECORD_SECONDS = 18;
export const MAX_AUDIO_BASE64_LENGTH = 1_200_000;

export function getObdConditionLabel(cond: ObdCondition): string {
  return OBD_CONDITION_OPTIONS.find((o) => o.value === cond)?.label ?? 'Intermitente';
}

export function normalizeDtcCode(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Formats stored OBD-II & symptom logs in natural pt-BR for Central de Análise and Assistente IA.
 */
export function formatObdLogsForContext(logs: ObdLog[], maxEntries = 15): string {
  if (logs.length === 0) return '';
  const sorted = [...logs].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'ativo' ? -1 : 1;
    return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
  });
  return sorted
    .slice(0, maxEntries)
    .map((log) => {
      const codePart = log.dtcCode ? `${log.dtcCode} — ` : '';
      const statusPart = log.status === 'ativo' ? 'ATIVO' : 'Resolvido';
      const kmPart = log.mileageKm !== null ? `, ${formatKm(log.mileageKm)}` : '';
      const condPart = getObdConditionLabel(log.condition);
      const notesPart = log.notes ? ` (${log.notes.slice(0, 140)})` : '';
      return `- [${statusPart}] ${codePart}${log.title || 'Sintoma'} (${formatDate(log.date)}${kmPart}, ${condPart})${notesPart}`;
    })
    .join('\n');
}

/**
 * Negotiates a short-audio MIME type supported by the current browser
 * (preferring `audio/mp4` for Safari/iPadOS and `audio/webm` for Chromium).
 */
export function pickSupportedAudioMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  if (typeof MediaRecorder.isTypeSupported !== 'function') return 'audio/mp4';

  const candidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      /* continue probing */
    }
  }
  return null;
}

export function isWebBluetoothSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean((navigator as Navigator & { bluetooth?: { requestDevice?: unknown } }).bluetooth?.requestDevice)
  );
}

/**
 * ELM327 Web Bluetooth connection scaffold with strict browser feature detection.
 * Returns a clean pt-BR notice on unsupported browsers (e.g., Safari on iPhone/iPad).
 */
export async function connectAndReadElm327(): Promise<
  { ok: true; codes: string[]; message: string } | { ok: false; reason: string }
> {
  if (!isWebBluetoothSupported()) {
    return {
      ok: false,
      reason:
        'Este navegador não oferece suporte à conexão Bluetooth direta com leitores ELM327 (comum no Safari do iPhone/iPad). Use um navegador compatível no computador/Android ou registre os códigos manualmente.',
    };
  }

  try {
    const bt = (
      navigator as Navigator & {
        bluetooth: {
          requestDevice: (opts: {
            acceptAllDevices?: boolean;
            optionalServices?: string[];
          }) => Promise<{ name?: string; gatt?: { connect: () => Promise<{ disconnect?: () => void }> } }>;
        };
      }
    ).bluetooth;

    const device = await bt.requestDevice({
      acceptAllDevices: true,
      optionalServices: ['0000ffe0-0000-1000-8000-00805f9b34fb', '00001101-0000-1000-8000-00805f9b34fb'],
    });

    if (!device?.gatt) {
      return {
        ok: false,
        reason: 'Adaptador selecionado não disponibilizou canal de leitura compatível. Registre os códigos manualmente.',
      };
    }

    const server = await device.gatt.connect();
    server.disconnect?.();
    return {
      ok: true,
      codes: [],
      message: `Adaptador "${device.name || 'ELM327'}" reconhecido. A leitura automática completa depende do protocolo específico do adaptador — você pode confirmar e registrar os códigos manualmente logo abaixo.`,
    };
  } catch (err) {
    const msg = (err as Error)?.name === 'NotFoundError'
      ? 'Nenhum adaptador Bluetooth foi selecionado.'
      : 'Não foi possível conectar ao adaptador Bluetooth agora. Verifique se ele está ligado e tente novamente.';
    return { ok: false, reason: msg };
  }
}

/* ------------------------------------------------------------------ */
/* In-memory handoff for short audio clips to Assistente IA            */
/* (never persisted to IndexedDB, localStorage, or backups)            */
/* ------------------------------------------------------------------ */

export interface PendingAssistantAudio {
  id: string;
  label: string;
  mimeType: string;
  base64: string;
  durationSec: number;
  suggestedPrompt: string;
}

let pendingAudioHandoff: PendingAssistantAudio | null = null;

export function setPendingAssistantAudio(clip: PendingAssistantAudio | null): void {
  pendingAudioHandoff = clip;
}

export function consumePendingAssistantAudio(): PendingAssistantAudio | null {
  const clip = pendingAudioHandoff;
  pendingAudioHandoff = null;
  return clip;
}
