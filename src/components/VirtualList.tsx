/**
 * Reusable dynamic-height virtualized list powered by `@tanstack/react-virtual`.
 * - Smooth inertial scrolling on Safari / iPadOS (`-webkit-overflow-scrolling: touch`).
 * - Automatically falls back to plain rendering for short lists (<= threshold) so zero overhead.
 * - Supports imperative `scrollToId` for Global Search `?highlight=<id>`.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { useVirtualizer } from '@tanstack/react-virtual';

export interface VirtualListProps<T> {
  items: T[];
  getItemKey: (item: T) => string;
  renderItem: (item: T, index: number) => ComponentChildren;
  estimateSize?: number;
  overscan?: number;
  threshold?: number;
  scrollToId?: string | null;
  class?: string;
  ariaLabel?: string;
  maxHeight?: string;
}

export function VirtualList<T>({
  items,
  getItemKey,
  renderItem,
  estimateSize = 84,
  overscan = 6,
  threshold = 24,
  scrollToId,
  class: cls = '',
  ariaLabel,
  maxHeight = '70vh',
}: VirtualListProps<T>) {
  const parentRef = useRef<HTMLDivElement>(null);
  const useVirtual = items.length > threshold;

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimateSize,
    overscan,
    getItemKey: (idx) => getItemKey(items[idx]),
    measureElement: (el) => el.getBoundingClientRect().height,
  });

  useEffect(() => {
    if (!scrollToId || !useVirtual || items.length === 0) return;
    const idx = items.findIndex((it) => getItemKey(it) === scrollToId);
    if (idx < 0 || !parentRef.current) return;

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    raf1 = requestAnimationFrame(() => {
      if (cancelled || !parentRef.current) return;
      virtualizer.scrollToIndex(idx, { align: 'center', behavior: 'auto' });

      // Second settle pass after Safari/iPadOS finishes measuring dynamic card heights around target
      settleTimer = setTimeout(() => {
        if (cancelled || !parentRef.current) return;
        raf2 = requestAnimationFrame(() => {
          if (cancelled || !parentRef.current) return;
          const scroller = parentRef.current;
          const targetEl = scroller.querySelector<HTMLElement>(`[data-index="${idx}"]`);
          if (!targetEl) {
            virtualizer.scrollToIndex(idx, { align: 'center', behavior: 'auto' });
            return;
          }
          const scrollerRect = scroller.getBoundingClientRect();
          const targetRect = targetEl.getBoundingClientRect();
          const outOfView =
            targetRect.top < scrollerRect.top + 8 || targetRect.bottom > scrollerRect.bottom - 8;
          if (outOfView) {
            virtualizer.scrollToIndex(idx, { align: 'center', behavior: 'auto' });
          }
        });
      }, 80);
    });

    return () => {
      cancelled = true;
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      if (settleTimer) clearTimeout(settleTimer);
    };
  }, [scrollToId, items, useVirtual]);

  if (!useVirtual) {
    return (
      <div class={cls} role="list" aria-label={ariaLabel}>
        {items.map((item, idx) => (
          <div key={getItemKey(item)} role="listitem">
            {renderItem(item, idx)}
          </div>
        ))}
      </div>
    );
  }

  const totalSize = virtualizer.getTotalSize();
  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      ref={parentRef}
      class={`virtual-scroll-container ${cls}`}
      style={{ maxHeight }}
      role="list"
      aria-label={ariaLabel}
    >
      <div
        style={{
          height: `${totalSize}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualItems.map((vi) => {
          const item = items[vi.index];
          return (
            <div
              key={vi.key}
              data-index={vi.index}
              ref={virtualizer.measureElement}
              role="listitem"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${vi.start}px)`,
                paddingBottom: '8px',
              }}
            >
              {renderItem(item, vi.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
