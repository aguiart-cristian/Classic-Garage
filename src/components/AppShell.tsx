import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import {
  MOBILE_BAR_IDS,
  NAV_ITEMS,
  NAV_SECTIONS,
  SIDEBAR_NAV_ENTRIES,
  type NavItem,
} from '../data/nav';
import { saveSettings, selectActiveVehicle } from '../db/repo';
import { formatVehicleTitle } from '../lib/catalog-filter';
import { formatDate, formatKm } from '../lib/utils';
import { useApp } from '../state/hooks';
import { GlobalSearchModal } from './GlobalSearchModal';
import { Icon } from './Icon';
import { IconButton } from './ui';
import { VehiclePhoto } from './VehiclePhoto';

export interface AppShellProps {
  activeNav: NavItem | undefined;
  pageTitle: string;
  pageSubtitle?: string;
  topbarActions?: ComponentChildren;
  overdueRemindersCount?: number;
  children: ComponentChildren;
}

export function AppShell({
  activeNav,
  pageTitle,
  pageSubtitle,
  topbarActions,
  overdueRemindersCount = 0,
  children,
}: AppShellProps) {
  const { vehicle, vehicles, settings, online } = useApp();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  function toggleGroup(groupId: string) {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  }

  // Global Ctrl+K / Cmd+K shortcut (never fires when another input is focused)
  useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toLowerCase();
        const isTyping =
          tag === 'input' ||
          tag === 'textarea' ||
          tag === 'select' ||
          Boolean(target?.isContentEditable);
        if (isTyping) return;
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);

  // Fecha o menu lateral móvel ao trocar de rota ou apertar Escape
  useEffect(() => {
    const close = () => setDrawerOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('hashchange', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('hashchange', close);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const hasVehicle = vehicles.length > 0;
  const vehicleName = hasVehicle ? formatVehicleTitle(vehicle) || 'Meu veículo' : 'Garagem vazia';
  const vehicleMeta = hasVehicle
    ? [
        vehicle.year ? String(vehicle.year) : '',
        vehicle.version || '',
        vehicle.mileage !== null ? formatKm(vehicle.mileage) : '',
      ]
        .filter(Boolean)
        .join(' · ') || 'Complete os dados do veículo'
    : 'Cadastre seu primeiro carro';

  const isLightTheme =
    settings.theme === 'claro' ||
    (settings.theme === 'sistema' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: light)').matches);

  const mobileBarItems = MOBILE_BAR_IDS.map((id) => NAV_ITEMS.find((n) => n.id === id)!).filter(Boolean);

  return (
    <div class="shell">
      <a class="skip-link" href="#conteudo-principal">
        Ir para o conteúdo principal
      </a>

      {drawerOpen && (
        <div
          class="drawer-backdrop"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <aside class={`sidebar ${drawerOpen ? 'open' : ''}`} aria-label="Navegação principal">
        <div class="sidebar-brand">
          <div class="brand-mark" aria-hidden="true">
            CG
          </div>
          <div class="brand-text">
            <div class="brand-name">Classic Garage</div>
            <div class="brand-sub">Oficina pessoal</div>
          </div>
          <IconButton
            icon="x"
            label="Fechar menu"
            class="sidebar-close"
            onClick={() => setDrawerOpen(false)}
          />
        </div>

        <a
          class="sidebar-vehicle"
          href="#/veiculo"
          aria-label={`Ver perfil do veículo ${vehicleName}`}
        >
          <div class="sidebar-vehicle-thumb">
            <VehiclePhoto mediaId={vehicle.mainPhotoId} alt={vehicleName} variant="thumb" />
          </div>
          <div class="sidebar-vehicle-info">
            <div class="sidebar-vehicle-name">{vehicleName}</div>
            <div class="sidebar-vehicle-meta">{vehicleMeta}</div>
          </div>
          <Icon name="right" size={16} class="muted" />
        </a>

        {vehicles.length > 1 && (
          <div class="sidebar-vehicle-switcher">
            <label class="sr-only" htmlFor="sidebar-vehicle-select">
              Trocar veículo ativo
            </label>
            <select
              id="sidebar-vehicle-select"
              class="sidebar-vehicle-select"
              value={vehicle.id}
              onChange={(e) => {
                const nextId = (e.currentTarget as HTMLSelectElement).value;
                if (nextId && nextId !== vehicle.id) {
                  void selectActiveVehicle(nextId);
                }
              }}
            >
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {formatVehicleTitle(v)}
                </option>
              ))}
            </select>
          </div>
        )}

        <nav class="sidebar-nav">
          {NAV_SECTIONS.map((sec) => {
            const entries = SIDEBAR_NAV_ENTRIES.filter((e) => e.section === sec.key);
            return (
              <div class="nav-section" key={sec.key}>
                <div class="nav-section-label">{sec.label}</div>
                <ul class="nav-list">
                  {entries.map((entry) => {
                    if (entry.type === 'group') {
                      const hasActiveChild = entry.children.some((c) => c.id === activeNav?.id);
                      const isExpanded = Boolean(expandedGroups[entry.id]);
                      return (
                        <li key={entry.id} class="nav-group">
                          <div class={`nav-group-row ${hasActiveChild ? 'active' : ''}`}>
                            <a
                              href={`#${entry.defaultPath}`}
                              class={`nav-item nav-group-link ${hasActiveChild ? 'active' : ''}`}
                              aria-current={hasActiveChild ? 'page' : undefined}
                            >
                              <Icon name={entry.icon} size={17} />
                              <span class="nav-item-label">{entry.label}</span>
                            </a>
                            <button
                              type="button"
                              class="nav-group-toggle"
                              aria-expanded={isExpanded}
                              aria-label={`${isExpanded ? 'Recolher' : 'Expandir'} opções de ${entry.label}`}
                              onClick={() => toggleGroup(entry.id)}
                            >
                              <Icon name={isExpanded ? 'down' : 'right'} size={14} />
                            </button>
                          </div>
                          {isExpanded && (
                            <ul class="nav-sublist" aria-label={entry.label}>
                              {entry.children.map((child) => {
                                const childActive = activeNav?.id === child.id;
                                return (
                                  <li key={child.id}>
                                    <a
                                      href={`#${child.path}`}
                                      class={`nav-item nav-subitem ${childActive ? 'active' : ''}`}
                                      aria-current={childActive ? 'page' : undefined}
                                    >
                                      <Icon name={child.icon} size={15} />
                                      <span class="nav-item-label">{child.label}</span>
                                    </a>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    }

                    const item = entry.item;
                    const active = activeNav?.id === item.id;
                    const badgeCount = item.id === 'manutencao' ? overdueRemindersCount : 0;
                    return (
                      <li key={item.id}>
                        <a
                          href={`#${item.path}`}
                          class={`nav-item ${active ? 'active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                        >
                          <Icon name={item.icon} size={17} />
                          <span class="nav-item-label">{item.label}</span>
                          {badgeCount > 0 && (
                            <span
                              class="nav-badge"
                              title={`${badgeCount} lembrete(s) vencido(s)`}
                              aria-label={`${badgeCount} lembrete(s) vencido(s)`}
                            >
                              {badgeCount}
                            </span>
                          )}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div class="sidebar-controls">
          <div class="theme-switch-bar" role="group" aria-label="Alternar tema visual">
            <button
              type="button"
              class={`theme-switch-btn ${!isLightTheme ? 'active' : ''}`}
              aria-pressed={!isLightTheme}
              onClick={() => saveSettings({ theme: 'escuro' })}
            >
              <Icon name="moon" size={12} />
              <span>Painel</span>
            </button>
            <button
              type="button"
              class={`theme-switch-btn ${isLightTheme ? 'active' : ''}`}
              aria-pressed={isLightTheme}
              onClick={() => saveSettings({ theme: 'claro' })}
            >
              <Icon name="sun" size={12} />
              <span>Manual</span>
            </button>
          </div>
        </div>

        <div class="sidebar-foot">
          <span class={`status-pill ${online ? '' : 'offline'}`}>
            <span class="status-dot" aria-hidden="true" />
            {online ? 'Local · online' : 'Modo offline'}
          </span>
          <a
            href="#/configuracoes"
            class="sidebar-backup-link"
            title={
              settings.lastBackupAt
                ? `Último backup em ${formatDate(settings.lastBackupAt)}`
                : 'Nenhum backup exportado ainda — clique para proteger seus dados'
            }
          >
            <Icon name="archive" size={12} />
            <span>{settings.lastBackupAt ? `Backup ${formatDate(settings.lastBackupAt)}` : 'Fazer backup'}</span>
          </a>
        </div>
      </aside>

      <div class="shell-main">
        <header class="topbar">
          <div class="topbar-left">
            <IconButton
              icon="menu"
              label="Abrir menu de navegação"
              variant="secondary"
              class="topbar-menu-btn"
              onClick={() => setDrawerOpen(true)}
            />
            <div class="topbar-title-wrap">
              <div class="topbar-title">{pageTitle}</div>
              {pageSubtitle && <div class="topbar-sub">{pageSubtitle}</div>}
            </div>
          </div>
          <div class="topbar-actions">
            {hasVehicle && (
              <button
                type="button"
                class="topbar-search-btn"
                aria-label="Busca global (Ctrl+K)"
                title="Busca global (Ctrl+K)"
                onClick={() => setSearchOpen(true)}
              >
                <Icon name="search" size={16} />
                <kbd class="topbar-search-kbd" aria-hidden="true">Ctrl+K</kbd>
              </button>
            )}
            {hasVehicle && (
              <a href="#/veiculo" class="topbar-telemetry" title="Abrir perfil do veículo">
                <Icon name="car" size={13} />
                <span>{vehicleName}</span>
                {vehicle.mileage !== null && <span>· {formatKm(vehicle.mileage)}</span>}
              </a>
            )}
            {!online && (
              <span class="status-pill offline" role="status">
                <Icon name="wifiOff" size={13} />
                Offline
              </span>
            )}
            {topbarActions}
          </div>
        </header>

        <main id="conteudo-principal" class="content" tabIndex={-1}>
          {children}
        </main>
      </div>

      <nav class="bottom-nav" aria-label="Atalhos de navegação">
        {mobileBarItems.map((item) => {
          const active = activeNav?.id === item.id;
          return (
            <a
              key={item.id}
              href={`#${item.path}`}
              class={`bottom-nav-item ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              <Icon name={item.icon} size={20} />
              <span>{item.shortLabel}</span>
            </a>
          );
        })}
        <button
          type="button"
          class={`bottom-nav-item ${drawerOpen ? 'active' : ''}`}
          aria-expanded={drawerOpen}
          aria-label="Abrir todas as seções"
          onClick={() => setDrawerOpen(true)}
        >
          <Icon name="menu" size={20} />
          <span>Menu</span>
        </button>
      </nav>

      {hasVehicle && (
        <GlobalSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
      )}
    </div>
  );
}
