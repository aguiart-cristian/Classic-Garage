/**
 * Phase 4 — Global Search Command Palette (`Ctrl+K` / `Cmd+K`).
 * 100% offline over the active vehicle's IndexedDB stores.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  loadVehicleSearchSnapshot,
  searchVehicleSnapshot,
  type GlobalSearchResultItem,
  type GlobalSearchSnapshot,
} from '../lib/global-search';
import { navigate, useApp } from '../state/hooks';
import { Icon } from './Icon';
import { Badge, Modal } from './ui';

export function GlobalSearchModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { vehicle } = useApp();
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [snapshot, setSnapshot] = useState<GlobalSearchSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  // Load vehicle snapshot lazily when opened
  useEffect(() => {
    if (!open || !vehicle.id) return;
    let alive = true;
    setLoading(true);
    setQuery('');
    setDebouncedQuery('');
    setActiveIndex(0);
    loadVehicleSearchSnapshot(vehicle.id)
      .then((snap) => {
        if (alive) {
          setSnapshot(snap);
          setLoading(false);
        }
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    setTimeout(() => inputRef.current?.focus(), 40);
    return () => {
      alive = false;
    };
  }, [open, vehicle.id]);

  // Debounce 180ms
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
      setActiveIndex(0);
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  const groups = useMemo(
    () => (snapshot ? searchVehicleSnapshot(snapshot, debouncedQuery) : []),
    [snapshot, debouncedQuery],
  );

  const flatItems = useMemo<GlobalSearchResultItem[]>(
    () => groups.flatMap((g) => g.items),
    [groups],
  );

  function selectResult(item: GlobalSearchResultItem) {
    onClose();
    navigate(item.route);
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatItems.length > 0) setActiveIndex((i) => (i + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatItems.length > 0) setActiveIndex((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'Enter' && flatItems[activeIndex]) {
      e.preventDefault();
      selectResult(flatItems[activeIndex]);
    }
  }

  let runningIndex = -1;

  return (
    <Modal
      open={open}
      size="md"
      title="Busca Global"
      subtitle={`Pesquisa offline em todos os registros de ${vehicle.make} ${vehicle.model}`}
      onClose={onClose}
    >
      <div class="stack" onKeyDown={handleKeyDown}>
        <div class="search">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            class="input"
            type="search"
            value={query}
            placeholder="Buscar inspeção, peça, OBD, pneu, fusível, gasto, esquema…"
            aria-label="Buscar em todo o aplicativo"
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
        </div>

        {loading && (
          <div class="photo-skeleton" style={{ height: '120px', borderRadius: '10px' }} aria-label="Carregando índice local" />
        )}

        {!loading && debouncedQuery.trim().length < 2 && (
          <p class="muted" style={{ fontSize: '13.5px', textAlign: 'center', padding: '16px 0' }}>
            Digite pelo menos 2 caracteres para buscar em Inspeções, Peças, OBD-II, Abastecimentos, Manutenção, Pneus, Plano de Ação, Financeiro, Galeria, Elétrica e Scanner Visual.
          </p>
        )}

        {!loading && debouncedQuery.trim().length >= 2 && groups.length === 0 && (
          <p class="muted" style={{ fontSize: '13.5px', textAlign: 'center', padding: '16px 0' }}>
            Nenhum resultado encontrado para “{debouncedQuery.trim()}”.
          </p>
        )}

        {!loading && groups.length > 0 && (
          <div class="global-search-results" role="listbox" aria-label="Resultados da busca">
            {groups.map((grp) => (
              <div key={grp.key} class="global-search-group">
                <div class="global-search-group-head">
                  <span class="row-wrap" style={{ gap: '6px' }}>
                    <Icon name={grp.icon} size={14} />
                    <strong>{grp.label}</strong>
                  </span>
                  <Badge tone="muted">{grp.items.length}</Badge>
                </div>
                <div class="stack-sm">
                  {grp.items.map((item) => {
                    runningIndex += 1;
                    const idx = runningIndex;
                    const isSelected = idx === activeIndex;
                    return (
                      <button
                        key={`${grp.key}-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        class={`global-search-item ${isSelected ? 'active' : ''}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => selectResult(item)}
                      >
                        <div class="global-search-item-main">
                          <strong>{item.title}</strong>
                          {item.subtitle && <small class="muted">{item.subtitle}</small>}
                        </div>
                        <Badge tone="neutral">{item.badge}</Badge>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
