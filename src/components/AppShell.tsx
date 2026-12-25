import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { MOBILE_BAR_IDS, NAV_ITEMS, NAV_SECTIONS, type NavItem } from '../data/nav';
import { saveSettings, selectActiveVehicle } from '../db/repo';
import { formatVehicleTitle } from '../lib/catalog-filter';
import { formatDate, formatKm } from '../lib/utils';
import { useApp } from '../state/hooks';
import type { AppSettings } from '../types';
import { Icon } from './Icon';
import { IconButton } from './ui';
import { VehiclePhoto } from './VehiclePhoto';

const ACCENT_SWATCHES: { value: AppSettings['accent']; label: string; color: string }[] = [
  { value: 'ambar', label: 'Âmbar de painel', color: '#f59e0b' },
  { value: 'ciano', label: 'Ciano telemetria', color: '#22d3ee' },
  { value: 'azul', label: 'Azul cobalto', color: '#60a5fa' },
  { value: 'verde', label: 'Verde osciloscópio', color: '#22c55e' },
];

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
            const items = NAV_ITEMS.filter((i) => i.section === sec.key);
            return (
              <div class="nav-section" key={sec.key}>
                <div class="nav-section-label">{sec.label}</div>
                <ul class="nav-list">
                  {items.map((item) => {
                    const active = activeNav?.id === item.id;
                    const badgeCount = item.id === 'manutencao' ? overdueRemindersCount : 0;
                    return (
                      <li key={item.id}>
                        <a
                          href={`#${item.path}`}
                          class={`nav-item ${active ? 'active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                        >
                          <Icon name={item.icon} size={18} />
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

          <div class="accent-dot-row">
            <span class="accent-dot-label">Acento</span>
            <div class="accent-dots" role="group" aria-label="Cor de destaque">
              {ACCENT_SWATCHES.map((sw) => (
                <button
                  key={sw.value}
                  type="button"
                  class={`accent-dot-btn ${settings.accent === sw.value ? 'active' : ''}`}
                  style={{ background: sw.color }}
                  title={sw.label}
                  aria-label={sw.label}
                  aria-pressed={settings.accent === sw.value}
                  onClick={() => saveSettings({ accent: sw.value })}
                />
              ))}
            </div>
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
    </div>
  );
}
