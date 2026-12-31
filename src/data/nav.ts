/** Configuração central da navegação principal do Classic Garage. */

export interface NavItem {
  id: string;
  path: string;
  label: string;
  shortLabel: string;
  icon: string;
  section: 'principal' | 'planejamento' | 'sistema';
  description: string;
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: 'dashboard',
    path: '/',
    label: 'Dashboard',
    shortLabel: 'Painel',
    icon: 'dashboard',
    section: 'principal',
    description: 'Visão geral do projeto, inspeções, manutenções e despesas do veículo.',
  },
  {
    id: 'veiculo',
    path: '/veiculo',
    label: 'Meu veículo',
    shortLabel: 'Veículo',
    icon: 'car',
    section: 'principal',
    description: 'Identificação, especificações confirmadas, equipamentos e foto principal.',
  },
  {
    id: 'inspecao',
    path: '/inspecao',
    label: 'Inspeções',
    shortLabel: 'Inspeções',
    icon: 'checkCircle',
    section: 'principal',
    description: 'Avaliação detalhada por área do veículo, status, notas, fotos e vídeos.',
  },
  {
    id: 'projeto',
    path: '/projeto',
    label: 'Meu projeto',
    shortLabel: 'Projeto',
    icon: 'roadmap',
    section: 'planejamento',
    description: 'Planejamento de reparos, melhorias, prioridades, etapas e dependências.',
  },
  {
    id: 'manutencao',
    path: '/manutencao',
    label: 'Manutenção',
    shortLabel: 'Manutenção',
    icon: 'wrench',
    section: 'planejamento',
    description: 'Histórico de serviços realizados e lembretes por data ou quilometragem.',
  },
  {
    id: 'financeiro',
    path: '/financeiro',
    label: 'Despesas e financeiro',
    shortLabel: 'Financeiro',
    icon: 'money',
    section: 'planejamento',
    description: 'Registro de gastos, pendências e controle financeiro do veículo.',
  },
  {
    id: 'galeria',
    path: '/galeria',
    label: 'Galeria',
    shortLabel: 'Galeria',
    icon: 'image',
    section: 'planejamento',
    description: 'Fotos e vídeos locais organizados por área, data e comparação antes/depois.',
  },
  {
    id: 'comparar',
    path: '/comparar',
    label: 'Comparar produtos',
    shortLabel: 'Comparar',
    icon: 'compare',
    section: 'planejamento',
    description: 'Lista de compras, opções básica/intermediária/premium e compatibilidade.',
  },
  {
    id: 'relatorios',
    path: '/relatorios',
    label: 'Relatório',
    shortLabel: 'Relatório',
    icon: 'doc',
    section: 'sistema',
    description: 'Triagem por severidade, dossiê completo e envio direto para o Plano de Ação.',
  },
  {
    id: 'analises',
    path: '/analises',
    label: 'Central de Análise',
    shortLabel: 'Análise',
    icon: 'sparkle',
    section: 'sistema',
    description: 'Diagnósticos priorizados em português via API direta ou Modo Manual com JSON.',
  },
  {
    id: 'plano-de-acao',
    path: '/plano-de-acao',
    label: 'Plano de Ação',
    shortLabel: 'Plano',
    icon: 'roadmap',
    section: 'sistema',
    description: 'Execução de serviços, controle financeiro e fechamento automático da vistoria.',
  },
  {
    id: 'obd',
    path: '/obd',
    label: 'OBD-II e Sintomas',
    shortLabel: 'OBD-II',
    icon: 'bolt',
    section: 'sistema',
    description: 'Diário de códigos de falha, sintomas e gravação curta de ruídos.',
  },
  {
    id: 'eletrica',
    path: '/eletrica',
    label: 'Elétrica e Fusíveis',
    shortLabel: 'Elétrica',
    icon: 'plug',
    section: 'sistema',
    description: 'Fusíveis, relés do cofre e cabine, referências reais e esquemas offline.',
  },
  {
    id: 'scanner',
    path: '/scanner',
    label: 'Scanner Visual',
    shortLabel: 'Scanner',
    icon: 'camera',
    section: 'sistema',
    description: 'Diagnóstico visual por foto do cofre, pneus, manchas ou conectores.',
  },
  {
    id: 'assistente',
    path: '/assistente',
    label: 'Assistente IA',
    shortLabel: 'Assistente',
    icon: 'ai',
    section: 'sistema',
    description: 'Assistente opcional com chave apenas em memória, contexto controlado e aprovação manual.',
  },
  {
    id: 'configuracoes',
    path: '/configuracoes',
    label: 'Configurações',
    shortLabel: 'Ajustes',
    icon: 'gear',
    section: 'sistema',
    description: 'Preferências do projeto, armazenamento local, backup/restauração e IA opcional.',
  },
];

export const NAV_SECTIONS: { key: NavItem['section']; label: string }[] = [
  { key: 'principal', label: 'Garagem' },
  { key: 'planejamento', label: 'Gestão do projeto' },
  { key: 'sistema', label: 'Sistema' },
];

export interface SidebarNavGroup {
  type: 'group';
  id: string;
  section: NavItem['section'];
  label: string;
  icon: string;
  defaultPath: string;
  children: NavItem[];
}

export interface SidebarNavLink {
  type: 'link';
  section: NavItem['section'];
  item: NavItem;
}

export type SidebarNavEntry = SidebarNavLink | SidebarNavGroup;

const GROUPED_WORKFLOW_IDS = new Set([
  'relatorios',
  'analises',
  'plano-de-acao',
  'obd',
  'eletrica',
  'scanner',
]);

/**
 * Grouped sidebar navigation tree (11 top-level items instead of 13) so all primary
 * destinations fit comfortably above the fold on landscape iPad/tablet viewports.
 * `NAV_ITEMS` remains flat for route matching (`findNavByPath`).
 */
export const SIDEBAR_NAV_ENTRIES: SidebarNavEntry[] = (() => {
  const entries: SidebarNavEntry[] = [];
  let workflowInserted = false;

  for (const item of NAV_ITEMS) {
    if (GROUPED_WORKFLOW_IDS.has(item.id)) {
      if (!workflowInserted) {
        workflowInserted = true;
        entries.push({
          type: 'group',
          id: 'diagnostico-plano',
          section: 'sistema',
          label: 'Diagnóstico e Plano',
          icon: 'doc',
          defaultPath: '/relatorios',
          children: NAV_ITEMS.filter((n) => GROUPED_WORKFLOW_IDS.has(n.id)),
        });
      }
      continue;
    }
    entries.push({ type: 'link', section: item.section, item });
  }
  return entries;
})();

/** Atalhos exibidos na barra inferior do celular. */
export const MOBILE_BAR_IDS = ['dashboard', 'veiculo', 'inspecao', 'projeto'] as const;

export function findNavByPath(path: string): NavItem | undefined {
  if (path === '/' || path === '') return NAV_ITEMS[0];
  const segment = '/' + path.split('/').filter(Boolean)[0];
  return NAV_ITEMS.find((n) => n.path === segment);
}
