/** Utilitários gerais: ids, formatação brasileira (R$, datas, km). */

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export const nowISO = () => new Date().toISOString();

/** Default application timezone locked to Brasília time (BRT). */
export const APP_TIMEZONE = 'America/Sao_Paulo';

/**
 * Converts a Date, timestamp, or ISO string to a calendar date ('AAAA-MM-DD')
 * explicitly locked to the target timezone (default: America/Sao_Paulo / BRT).
 * Date-only strings ('AAAA-MM-DD') are returned unchanged to avoid shifting.
 */
export function toLocalISODate(
  input: Date | string | number | null | undefined = new Date(),
  timeZone = APP_TIMEZONE,
): string {
  if (input === null || input === undefined || input === '') return '';
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';

  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (y && m && day) return `${y}-${m}-${day}`;
  } catch {
    /* Fallback to device local fields if timeZone is unsupported */
  }

  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Today's date in 'AAAA-MM-DD' locked to America/Sao_Paulo (BRT). */
export function todayISO(d = new Date(), timeZone = APP_TIMEZONE): string {
  return toLocalISODate(d, timeZone);
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brlShort = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('pt-BR');

/**
 * Formata um valor em CENTAVOS inteiros (ex.: 123456 -> "R$ 1.234,56").
 */
export function formatBRL(cents: number | null | undefined, short = false): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—';
  return (short ? brlShort : brl).format(cents / 100);
}

/** Converte reais (number) para centavos inteiros seguros. */
export function reaisToCents(reais: number | null | undefined): number | null {
  if (reais === null || reais === undefined) return null;
  if (typeof reais !== 'number' || !Number.isFinite(reais)) {
    throw new RangeError('Valor monetário inválido.');
  }
  const scaled = (reais + Math.sign(reais) * Number.EPSILON) * 100;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded)) {
    throw new RangeError('Valor monetário fora do limite suportado.');
  }
  return rounded === 0 ? 0 : rounded;
}

/** Converte centavos inteiros para reais (apenas para exibição/edição). */
export function centsToReais(cents: number | null | undefined): number | null {
  if (cents === null || cents === undefined) return null;
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return null;
  return cents / 100;
}

/** Valida que um valor monetário está em centavos inteiros seguros. */
export function assertCents(
  value: number | null | undefined,
  label = 'Valor',
  opts: { allowNegative?: boolean; required?: boolean } = {},
): number | null {
  if (value === null || value === undefined) {
    if (opts.required) throw new Error(`${label}: informe um valor válido.`);
    return null;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`${label}: o valor deve estar em centavos inteiros.`);
  }
  if (!opts.allowNegative && value < 0) {
    throw new Error(`${label}: o valor não pode ser negativo.`);
  }
  return value === 0 ? 0 : value;
}

/** Soma segura de valores em centavos inteiros. Ignora null/undefined. */
export function sumCents(values: (number | null | undefined)[]): number {
  let total = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
      throw new Error('Soma financeira recebeu um valor que não está em centavos inteiros.');
    }
    const next = total + v;
    if (!Number.isSafeInteger(next)) {
      throw new RangeError('Soma financeira ultrapassou o limite seguro de centavos.');
    }
    total = next;
  }
  return total === 0 ? 0 : total;
}

/** Calcula o total da manutenção em centavos. Peças + mão de obra prevalecem quando preenchidos. */
export function maintenanceTotalCents(m: {
  partsCost: number | null | undefined;
  laborCost: number | null | undefined;
  totalCost: number | null | undefined;
}): number | null {
  const hasParts = m.partsCost !== null && m.partsCost !== undefined;
  const hasLabor = m.laborCost !== null && m.laborCost !== undefined;
  if (hasParts || hasLabor) return sumCents([m.partsCost, m.laborCost]);
  return m.totalCost ?? null;
}

/**
 * Converte texto monetário (pt-BR ou EN) para CENTAVOS inteiros sem usar ponto flutuante.
 * Exemplos: "1.234,56" -> 123456, "1,234.56" -> 123456, "R$ 1.234" -> 123400, "10,5" -> 1050.
 * Rejeita valores negativos por padrão e textos com mais de 2 casas decimais.
 */
export function parseBRL(input: string, opts: { allowNegative?: boolean } = {}): number | null {
  if (input === null || input === undefined) return null;
  let s = String(input).trim().replace(/R\$/gi, '').replace(/\s+/g, '');
  if (!s) return null;

  let negative = false;
  if (s.startsWith('-')) {
    if (!opts.allowNegative) return null;
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!s || !/^[0-9.,]+$/.test(s)) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let intPart = '';
  let fracPart = '';

  if (lastComma !== -1 && lastDot !== -1) {
    // O separador mais à direita é o decimal
    if (lastComma > lastDot) {
      // pt-BR: 1.234,56
      intPart = s.slice(0, lastComma).replace(/\./g, '');
      fracPart = s.slice(lastComma + 1);
      if (intPart.includes(',') || !/^\d{1,2}$/.test(fracPart)) return null;
    } else {
      // EN: 1,234.56
      intPart = s.slice(0, lastDot).replace(/,/g, '');
      fracPart = s.slice(lastDot + 1);
      if (intPart.includes('.') || !/^\d{1,2}$/.test(fracPart)) return null;
    }
  } else if (lastComma !== -1) {
    // Apenas vírgula
    const parts = s.split(',');
    if (parts.length > 2) return null;
    if (/^\d{1,2}$/.test(parts[1])) {
      intPart = parts[0];
      fracPart = parts[1];
    } else {
      return null;
    }
  } else if (lastDot !== -1) {
    // Apenas ponto: pode ser milhar (1.234 ou 1.234.567) ou decimal (12.34 ou 12.5)
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
      intPart = s.replace(/\./g, '');
      fracPart = '';
    } else {
      const parts = s.split('.');
      if (parts.length === 2 && /^\d{1,2}$/.test(parts[1])) {
        intPart = parts[0];
        fracPart = parts[1];
      } else {
        return null;
      }
    }
  } else {
    intPart = s;
    fracPart = '';
  }

  if (!/^\d+$/.test(intPart)) return null;
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const cents = Number(intPart) * 100 + Number(paddedFrac);
  if (!Number.isSafeInteger(cents)) return null;
  if (cents === 0) return 0;
  return negative ? -cents : cents;
}

export function formatNumber(v: number | null | undefined, suffix = ''): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return num.format(v) + suffix;
}

export const formatKm = (v: number | null | undefined) => formatNumber(v, ' km');

/** Converte 'AAAA-MM-DD' para Date local (sem problema de fuso). */
export function parseISODate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m && s.length <= 10) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDate(s: string | null | undefined, timeZone = APP_TIMEZONE): string {
  const isoDay = toLocalISODate(s, timeZone);
  if (!isoDay) return '—';
  const [y, m, day] = isoDay.split('-');
  return `${day}/${m}/${y}`;
}

export function formatDateTime(s: string | null | undefined, timeZone = APP_TIMEZONE): string {
  const d = parseISODate(s);
  if (!d) return '—';
  try {
    return d.toLocaleString('pt-BR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return d.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

export function formatMonth(key: string): string {
  // key: AAAA-MM
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, (m || 1) - 1, 1);
  return d.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }).replace('.', '');
}

export function relativeTime(s: string): string {
  const d = parseISODate(s);
  if (!d) return '';
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'agora mesmo';
  if (diff < 3600) return `há ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `há ${Math.floor(diff / 3600)} h`;
  if (diff < 86400 * 30) return `há ${Math.floor(diff / 86400)} dia(s)`;
  return formatDate(s);
}

export function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function addMonths(iso: string, months: number): string {
  const d = parseISODate(iso);
  if (!d) return '';
  const day = d.getDate();
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1);
  const lastDayOfTarget = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDayOfTarget));
  return todayISO(target);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes && bytes !== 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: i === 0 ? 0 : 1 })} ${units[i]}`;
}

export function formatDuration(sec: number | null | undefined): string {
  if (!sec && sec !== 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function sum(values: (number | null | undefined)[]): number {
  return values.reduce<number>((a, b) => a + (typeof b === 'number' && Number.isFinite(b) ? b : 0), 0);
}

export function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

export function pct(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 100);
}

export function normalize(s: string): string {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function matches(query: string, ...fields: (string | null | undefined)[]): boolean {
  const q = normalize(query.trim());
  if (!q) return true;
  return fields.some((f) => normalize(f || '').includes(q));
}

export function groupBy<T, K extends string>(list: T[], key: (t: T) => K): Record<K, T[]> {
  const out = {} as Record<K, T[]>;
  for (const item of list) {
    const k = key(item);
    (out[k] ||= []).push(item);
  }
  return out;
}

export function sortBy<T>(list: T[], key: (t: T) => string | number, dir: 'asc' | 'desc' = 'asc'): T[] {
  const m = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka < kb) return -1 * m;
    if (ka > kb) return 1 * m;
    return 0;
  });
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function truncate(s: string, n: number): string {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function slug(s: string): string {
  return normalize(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Faz download de um Blob (ou abre o seletor "Salvar como" quando suportado). */
export async function saveBlob(blob: Blob, filename: string, description = 'Arquivo'): Promise<'salvo' | 'baixado' | 'cancelado'> {
  const w = window as unknown as {
    showSaveFilePicker?: (opts: unknown) => Promise<{ createWritable: () => Promise<{ write: (b: Blob) => Promise<void>; close: () => Promise<void> }> }>;
  };
  if (w.showSaveFilePicker) {
    try {
      const ext = filename.slice(filename.lastIndexOf('.'));
      const handle = await w.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description, accept: { [blob.type || 'application/octet-stream']: [ext] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return 'salvo';
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return 'cancelado';
      // cai para download tradicional
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'baixado';
}
