import { useState } from 'preact/hooks';
import type { GroupProgress } from '../lib/dashboard';
import { navigate } from '../state/hooks';
import type { AreaGroup } from '../types';
import { Icon } from './Icon';
import { Badge } from './ui';

export interface VehicleBlueprintProps {
  vehicleName: string;
  groups: GroupProgress[];
}

export function VehicleBlueprint({ vehicleName, groups }: VehicleBlueprintProps) {
  const [hovered, setHovered] = useState<AreaGroup | null>(null);

  const byId = new Map(groups.map((g) => [g.group, g]));

  const colorFor = (group: AreaGroup): string => {
    const g = byId.get(group);
    if (!g) return 'var(--border-strong)';
    if (hovered === group) return 'var(--accent)';
    if (g.critical > 0) return 'var(--danger)';
    if (g.attention > 0 || g.issues > 0) return 'var(--warning)';
    if (g.ok === g.applicable && g.applicable > 0) return 'var(--success)';
    if (g.evaluated > 0) return 'var(--info)';
    return 'var(--text-muted)';
  };

  const zoneStatusClass = (group: AreaGroup): string => {
    const g = byId.get(group);
    if (!g) return '';
    if (g.critical > 0) return 'is-critical';
    if (g.attention > 0 || g.issues > 0) return 'is-attention';
    if (g.ok === g.applicable && g.applicable > 0) return 'is-ok';
    return '';
  };

  const openGroup = (group: AreaGroup) => {
    navigate(`/inspecao?group=${encodeURIComponent(group)}`);
  };

  const zoneHandlers = (group: AreaGroup) => ({
    role: 'button' as const,
    tabIndex: 0,
    onMouseEnter: () => setHovered(group),
    onMouseLeave: () => setHovered(null),
    onFocus: () => setHovered(group),
    onBlur: () => setHovered(null),
    onClick: () => openGroup(group),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openGroup(group);
      }
    },
  });

  const activeInfo = hovered ? byId.get(hovered) : null;

  return (
    <div class="blueprint-card">
      <div class="blueprint-stage">
        <div class="blueprint-header-strip">
          <span>DIAGRAMA TÉCNICO · 7 ZONAS</span>
          <span>{vehicleName.toUpperCase()}</span>
        </div>

        <svg
          class="blueprint-svg"
          viewBox="0 0 420 190"
          role="img"
          aria-label={`Diagrama técnico interativo de inspeção do ${vehicleName}`}
        >
          {/* Linhas de cota e referência */}
          <line x1="28" y1="168" x2="392" y2="168" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" />
          <line x1="28" y1="162" x2="28" y2="174" stroke="var(--border-strong)" stroke-width="1" />
          <line x1="392" y1="162" x2="392" y2="174" stroke="var(--border-strong)" stroke-width="1" />
          <line x1="108" y1="158" x2="108" y2="172" stroke="var(--border)" stroke-width="1" />
          <line x1="312" y1="158" x2="312" y2="172" stroke="var(--border)" stroke-width="1" />

          {/* Exterior (carroceria sedan 3 volumes) */}
          <g class={`bp-zone ${zoneStatusClass('exterior')} ${hovered === 'exterior' ? 'active' : ''}`} aria-label="Inspecionar Exterior" {...zoneHandlers('exterior')}>
            <path
              d="M42 126 L36 108 L44 92 L126 82 L166 48 L272 48 L314 78 L374 84 L386 104 L382 126 L342 126 A30 30 0 0 0 282 126 L138 126 A30 30 0 0 0 78 126 Z"
              fill={hovered === 'exterior' ? 'var(--accent-soft)' : 'transparent'}
              stroke={colorFor('exterior')}
              stroke-width="2.2"
              stroke-linejoin="round"
            />
          </g>

          {/* Interior (cabine e bancos) */}
          <g class={`bp-zone ${zoneStatusClass('interior')} ${hovered === 'interior' ? 'active' : ''}`} aria-label="Inspecionar Interior" {...zoneHandlers('interior')}>
            <path
              d="M172 56 L266 56 L298 80 L142 80 Z"
              fill={hovered === 'interior' ? 'var(--accent-soft)' : 'transparent'}
              stroke={colorFor('interior')}
              stroke-width="1.6"
              stroke-linejoin="round"
            />
            <line x1="220" y1="56" x2="220" y2="80" stroke={colorFor('interior')} stroke-width="1.2" />
          </g>

          {/* Mecânica (cofre do motor e transmissão) */}
          <g class={`bp-zone ${zoneStatusClass('mecanica')} ${hovered === 'mecanica' ? 'active' : ''}`} aria-label="Inspecionar Mecânica" {...zoneHandlers('mecanica')}>
            <rect
              x="58"
              y="88"
              width="66"
              height="28"
              rx="2"
              fill={hovered === 'mecanica' ? 'var(--accent-soft)' : 'transparent'}
              stroke={colorFor('mecanica')}
              stroke-width="1.6"
              stroke-dasharray="4 2"
            />
            <text x="91" y="105" text-anchor="middle" fill={colorFor('mecanica')} font-family="var(--font-mono)" font-size="8.5">
              MOTOR
            </text>
          </g>

          {/* Elétrica (chicote farol -> painel -> lanterna) */}
          <g class={`bp-zone ${zoneStatusClass('eletrica')} ${hovered === 'eletrica' ? 'active' : ''}`} aria-label="Inspecionar Elétrica" {...zoneHandlers('eletrica')}>
            <path
              d="M44 98 L142 98 L174 90 L372 92"
              fill="none"
              stroke={colorFor('eletrica')}
              stroke-width="2"
              stroke-dasharray="2 3"
            />
            <circle cx="46" cy="98" r="4" fill={colorFor('eletrica')} />
            <circle cx="372" cy="92" r="4" fill={colorFor('eletrica')} />
          </g>

          {/* Conforto e tecnologia (console e ventilação) */}
          <g class={`bp-zone ${zoneStatusClass('conforto')} ${hovered === 'conforto' ? 'active' : ''}`} aria-label="Inspecionar Conforto e tecnologia" {...zoneHandlers('conforto')}>
            <rect
              x="166"
              y="90"
              width="86"
              height="24"
              rx="2"
              fill={hovered === 'conforto' ? 'var(--accent-soft)' : 'transparent'}
              stroke={colorFor('conforto')}
              stroke-width="1.5"
            />
            <text x="209" y="105" text-anchor="middle" fill={colorFor('conforto')} font-family="var(--font-mono)" font-size="8">
              CABINE / SOM
            </text>
          </g>

          {/* Segurança (rodas, freios e suspensão) */}
          <g class={`bp-zone ${zoneStatusClass('seguranca')} ${hovered === 'seguranca' ? 'active' : ''}`} aria-label="Inspecionar Segurança (freios, rodas e suspensão)" {...zoneHandlers('seguranca')}>
            <circle cx="108" cy="130" r="24" fill="var(--bg-elev)" stroke={colorFor('seguranca')} stroke-width="2.2" />
            <circle cx="108" cy="130" r="10" fill="none" stroke={colorFor('seguranca')} stroke-width="1.4" />
            <circle cx="108" cy="130" r="3" fill={colorFor('seguranca')} />
            <circle cx="312" cy="130" r="24" fill="var(--bg-elev)" stroke={colorFor('seguranca')} stroke-width="2.2" />
            <circle cx="312" cy="130" r="10" fill="none" stroke={colorFor('seguranca')} stroke-width="1.4" />
            <circle cx="312" cy="130" r="3" fill={colorFor('seguranca')} />
          </g>

          {/* Documentação (selo técnico superior direito) */}
          <g class={`bp-zone ${zoneStatusClass('documentacao')} ${hovered === 'documentacao' ? 'active' : ''}`} aria-label="Inspecionar Documentação" {...zoneHandlers('documentacao')}>
            <rect
              x="332"
              y="14"
              width="74"
              height="24"
              rx="2"
              fill={hovered === 'documentacao' ? 'var(--accent-soft)' : 'transparent'}
              stroke={colorFor('documentacao')}
              stroke-width="1.4"
            />
            <text x="369" y="29" text-anchor="middle" fill={colorFor('documentacao')} font-family="var(--font-mono)" font-size="9">
              DOC / REG
            </text>
          </g>
        </svg>

        <div class="blueprint-caption">
          <span>{activeInfo ? activeInfo.label : 'CLIQUE EM UMA ZONA PARA FILTRAR'}</span>
          <span>
            {activeInfo
              ? `${activeInfo.critical} CRÍT. · ${activeInfo.attention} ATEN. · ${activeInfo.ok} ÍNT.`
              : 'ORDENADO POR RISCO'}
          </span>
        </div>

        <div class="blueprint-legend" aria-label="Legenda de status">
          <span><i class="bp-dot" style={{ background: 'var(--success)' }} /> Íntegro</span>
          <span><i class="bp-dot" style={{ background: 'var(--warning)' }} /> Atenção</span>
          <span><i class="bp-dot" style={{ background: 'var(--danger)' }} /> Crítico</span>
          <span><i class="bp-dot" style={{ background: 'var(--border-strong)' }} /> Não avaliado</span>
        </div>
      </div>

      <div class="area-list">
        <div class="stacked-legend" aria-hidden="true">
          <span><i class="bp-dot" style={{ background: 'var(--success)' }} /> Íntegro</span>
          <span><i class="bp-dot" style={{ background: 'var(--warning)' }} /> Atenção</span>
          <span><i class="bp-dot" style={{ background: 'var(--danger)' }} /> Crítico</span>
          <span><i class="bp-dot" style={{ background: 'var(--border-strong)' }} /> Não avaliado</span>
        </div>

        {groups.map((g) => {
          const denom = g.applicable || g.total || 1;
          const okPct = (g.ok / denom) * 100;
          const attPct = (g.attention / denom) * 100;
          const critPct = (g.critical / denom) * 100;
          const uninspPct = (g.uninspected / denom) * 100;
          const summaryLabel = `${g.label}: ${g.ok} íntegro(s), ${g.attention} atenção, ${g.critical} crítico(s), ${g.uninspected} não avaliado(s)`;

          return (
            <a
              href={`#/inspecao?group=${encodeURIComponent(g.group)}`}
              key={g.group}
              class={`area-row area-row-clickable ${hovered === g.group ? 'highlighted' : ''}`}
              onMouseEnter={() => setHovered(g.group)}
              onMouseLeave={() => setHovered(null)}
            >
              <div class="area-row-head">
                <span class="area-row-name">
                  <Icon name={g.icon} size={15} />
                  {g.label}
                </span>
                <span class="area-row-meta tabular">
                  {g.critical > 0 && <Badge tone="danger">{g.critical} crít.</Badge>}
                  {g.attention > 0 && <Badge tone="warning">{g.attention} aten.</Badge>}
                  {g.critical === 0 && g.attention === 0 && g.wishes > 0 && (
                    <Badge tone="purple">{g.wishes} melh.</Badge>
                  )}
                  <span>
                    {g.evaluated}/{g.applicable}
                  </span>
                </span>
              </div>
              <div class="stacked-bar" role="img" aria-label={summaryLabel} title={summaryLabel}>
                {okPct > 0 && <span class="stacked-seg stacked-seg-ok" style={{ width: `${okPct}%` }} />}
                {attPct > 0 && <span class="stacked-seg stacked-seg-attention" style={{ width: `${attPct}%` }} />}
                {critPct > 0 && <span class="stacked-seg stacked-seg-critical" style={{ width: `${critPct}%` }} />}
                {uninspPct > 0 && (
                  <span class="stacked-seg stacked-seg-uninspected" style={{ width: `${uninspPct}%` }} />
                )}
              </div>
            </a>
          );
        })}
      </div>
    </div>
  );
}
