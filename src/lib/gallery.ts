/**
 * Lógica pura da Galeria e Histórico Visual.
 * Trabalha exclusivamente sobre os registros de mídia existentes (sem duplicar Blobs).
 */
import { matches, toLocalISODate } from './utils';
import type { ID, MediaComparison, MediaKind, MediaPhase, MediaRecord, RefKey } from '../types';

export interface ParsedMediaRefs {
  vehicleIds: ID[];
  categoryIds: ID[];
  inspectionIds: ID[];
  projectIds: ID[];
  maintenanceIds: ID[];
  expenseIds: ID[];
  purchaseIds: ID[];
  analysisIds: ID[];
}

export function parseMediaRefs(refs: RefKey[]): ParsedMediaRefs {
  const out: ParsedMediaRefs = {
    vehicleIds: [],
    categoryIds: [],
    inspectionIds: [],
    projectIds: [],
    maintenanceIds: [],
    expenseIds: [],
    purchaseIds: [],
    analysisIds: [],
  };
  for (const r of refs) {
    const idx = r.indexOf(':');
    if (idx < 0) continue;
    const type = r.slice(0, idx);
    const id = r.slice(idx + 1);
    if (!id) continue;
    if (type === 'vehicle') out.vehicleIds.push(id);
    else if (type === 'category') out.categoryIds.push(id);
    else if (type === 'inspection') out.inspectionIds.push(id);
    else if (type === 'project') out.projectIds.push(id);
    else if (type === 'maintenance') out.maintenanceIds.push(id);
    else if (type === 'expense') out.expenseIds.push(id);
    else if (type === 'purchase') out.purchaseIds.push(id);
    else if (type === 'analysis') out.analysisIds.push(id);
  }
  return out;
}

export type GallerySort = 'newest' | 'oldest';

export interface GalleryFilter {
  query?: string;
  kind?: MediaKind | '';
  phase?: MediaPhase | '';
  categoryId?: ID | '';
  inspectionItemId?: ID | '';
  projectItemId?: ID | '';
  maintenanceId?: ID | '';
  fromDate?: string;
  toDate?: string;
}

/** Deduplica por ID por segurança (nunca exibe o mesmo Blob duas vezes na galeria). */
export function uniqueMediaById(list: MediaRecord[]): MediaRecord[] {
  const seen = new Set<ID>();
  const out: MediaRecord[] = [];
  for (const item of list) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function filterAndSortMedia(
  media: MediaRecord[],
  filter: GalleryFilter,
  sort: GallerySort = 'newest',
): MediaRecord[] {
  const unique = uniqueMediaById(media);
  const filtered = unique.filter((m) => {
    if (filter.kind && m.kind !== filter.kind) return false;
    if (filter.phase && m.phase !== filter.phase) return false;
    if (filter.categoryId && m.categoryId !== filter.categoryId && !m.refs.includes(`category:${filter.categoryId}`)) {
      return false;
    }
    if (filter.inspectionItemId && !m.refs.includes(`inspection:${filter.inspectionItemId}`)) return false;
    if (filter.projectItemId && !m.refs.includes(`project:${filter.projectItemId}`)) return false;
    if (filter.maintenanceId && !m.refs.includes(`maintenance:${filter.maintenanceId}`)) return false;
    if (filter.fromDate && m.takenAt < filter.fromDate) return false;
    if (filter.toDate && m.takenAt > filter.toDate) return false;
    if (filter.query && !matches(filter.query, m.description, m.notes, m.name)) return false;
    return true;
  });

  const dir = sort === 'oldest' ? 1 : -1;
  return filtered.sort((a, b) => {
    const ka = `${a.takenAt}|${a.createdAt}|${a.id}`;
    const kb = `${b.takenAt}|${b.createdAt}|${b.id}`;
    return ka < kb ? -1 * dir : ka > kb ? 1 * dir : 0;
  });
}

export interface TimelineGroup {
  date: string; // 'AAAA-MM-DD'
  items: MediaRecord[];
}

export function groupMediaByTimeline(media: MediaRecord[]): TimelineGroup[] {
  const map = new Map<string, MediaRecord[]>();
  for (const m of media) {
    const key = m.takenAt || toLocalISODate(m.createdAt);
    const list = map.get(key) ?? [];
    list.push(m);
    map.set(key, list);
  }
  return [...map.entries()].map(([date, items]) => ({ date, items }));
}

export function validateComparisonSelection(
  before: MediaRecord | undefined,
  after: MediaRecord | undefined,
): string | null {
  if (!before || !after) return 'Selecione duas fotos existentes para comparar.';
  if (before.kind !== 'image' || after.kind !== 'image') {
    return 'A comparação lado a lado aceita apenas fotos.';
  }
  if (before.id === after.id) {
    return 'Escolha duas fotos diferentes para a comparação.';
  }
  return null;
}

export function findBrokenComparisonIds(
  comparisons: MediaComparison[],
  media: MediaRecord[],
): ID[] {
  const ids = new Set(media.map((m) => m.id));
  return comparisons
    .filter((c) => !ids.has(c.beforeMediaId) || !ids.has(c.afterMediaId))
    .map((c) => c.id);
}
