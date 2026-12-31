import { Suspense } from 'preact/compat';
import { useEffect, useMemo } from 'preact/hooks';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { PlaceholderPage, type PlaceholderSpec } from './components/PlaceholderPage';
import { AiAuthModal } from './components/AiAuthModal';
import { ToastProvider } from './components/ToastProvider';
import { FirstVehicleWelcome } from './components/VehicleWizardModal';
import { Alert, Button, EmptyState, ErrorState, LoadingState } from './components/ui';
import { findNavByPath } from './data/nav';
import { ensureInitialData, getSettings, listVehicles } from './db/repo';
import { lazyWithRetry } from './lib/chunk-recovery';
import { computeDashboardMetrics } from './lib/dashboard';
import { formatBRL, formatNumber } from './lib/utils';
import { DashboardPage } from './pages/DashboardPage';

const ElectricalPage = lazyWithRetry(() =>
  import('./pages/ElectricalPage').then((m) => ({ default: m.ElectricalPage })),
);
const VisualScannerPage = lazyWithRetry(() =>
  import('./pages/VisualScannerPage').then((m) => ({ default: m.VisualScannerPage })),
);
const ActionPlanPage = lazyWithRetry(() =>
  import('./pages/ActionPlanPage').then((m) => ({ default: m.ActionPlanPage })),
);
const AnalysisCenterPage = lazyWithRetry(() =>
  import('./pages/AnalysisCenterPage').then((m) => ({ default: m.AnalysisCenterPage })),
);
const AssistantPage = lazyWithRetry(() =>
  import('./pages/AssistantPage').then((m) => ({ default: m.AssistantPage })),
);
const FinancePage = lazyWithRetry(() =>
  import('./pages/FinancePage').then((m) => ({ default: m.FinancePage })),
);
const GalleryPage = lazyWithRetry(() =>
  import('./pages/GalleryPage').then((m) => ({ default: m.GalleryPage })),
);
const InspectionPage = lazyWithRetry(() =>
  import('./pages/InspectionPage').then((m) => ({ default: m.InspectionPage })),
);
const MaintenancePage = lazyWithRetry(() =>
  import('./pages/MaintenancePage').then((m) => ({ default: m.MaintenancePage })),
);
const ObdJournalPage = lazyWithRetry(() =>
  import('./pages/ObdJournalPage').then((m) => ({ default: m.ObdJournalPage })),
);
const ProductsPage = lazyWithRetry(() =>
  import('./pages/ProductsPage').then((m) => ({ default: m.ProductsPage })),
);
const ProjectPage = lazyWithRetry(() =>
  import('./pages/ProjectPage').then((m) => ({ default: m.ProjectPage })),
);
const ReportsPage = lazyWithRetry(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const SettingsPage = lazyWithRetry(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const VehiclePage = lazyWithRetry(() =>
  import('./pages/VehiclePage').then((m) => ({ default: m.VehiclePage })),
);

function PageSkeleton() {
  return (
    <div class="page-skeleton-shell" role="status" aria-label="Carregando seção">
      <div class="photo-skeleton" style={{ height: '56px', borderRadius: '10px' }} />
      <div class="photo-skeleton" style={{ height: '140px', borderRadius: '12px' }} />
      <div class="photo-skeleton" style={{ height: '220px', borderRadius: '12px' }} />
    </div>
  );
}
import { AppContext, navigate, useApp, useCollection, useLive, useOnline, useRoute } from './state/hooks';
import type {
  AIAnalysis,
  AppSettings,
  Expense,
  InspectionCategory,
  InspectionItem,
  MaintenanceRecord,
  MediaRecord,
  ProjectItem,
  Purchase,
  Recommendation,
  Reminder,
  Vehicle,
} from './types';

function Workspace() {
  const route = useRoute();
  const isFuelShortcut = route.path === '/combustivel';
  const activeNav = findNavByPath(isFuelShortcut ? '/manutencao' : route.path);
  const { vehicle, settings } = useApp();

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [route.path]);

  const categories = useCollection<InspectionCategory>('inspectionCategories', vehicle.id);
  const items = useCollection<InspectionItem>('inspectionItems', vehicle.id);
  const projectItems = useCollection<ProjectItem>('projectItems', vehicle.id);
  const expenses = useCollection<Expense>('expenses', vehicle.id);
  const reminders = useCollection<Reminder>('reminders', vehicle.id);
  const maintenance = useCollection<MaintenanceRecord>('maintenance', vehicle.id);
  const media = useCollection<MediaRecord>('media', vehicle.id);
  const purchases = useCollection<Purchase>('purchases', vehicle.id);
  const recommendations = useCollection<Recommendation>('recommendations', vehicle.id);
  const analyses = useCollection<AIAnalysis>('analyses', vehicle.id);

  const overdueCount = useMemo(() => {
    return computeDashboardMetrics({
      vehicle,
      categories,
      items,
      projectItems,
      expenses,
      reminders,
      activities: [],
      settings,
    }).maintenance.overdueCount;
  }, [vehicle, categories, items, projectItems, expenses, reminders, settings]);

  const placeholderSpecs: Record<string, PlaceholderSpec> = {
    veiculo: {
      stageLabel: 'Módulo Meu veículo',
      plannedFeatures: [
        'Edição completa de versão, motor, combustível, câmbio, cor e quilometragem.',
        'Confirmação explícita de equipamentos existentes e ausentes.',
        'Upload e seleção da foto principal e fotos adicionais do veículo.',
        'Suporte a múltiplos veículos na mesma garagem.',
      ],
      dataFacts: [
        ['Veículo cadastrado', `${vehicle.make} ${vehicle.model} ${vehicle.year ?? ''}`.trim()],
        ['Versão confirmada', vehicle.version || 'Ainda não informada'],
        ['Equipamentos confirmados', String(vehicle.equipment.length)],
        ['Foto principal', vehicle.mainPhotoId ? 'Definida' : 'Não definida'],
      ],
    },
    inspecao: {
      stageLabel: 'Módulo Inspeções',
      plannedFeatures: [
        'Checklist completo por categoria e status editável de cada componente.',
        'Explicações simples para leigos e marcação de itens "se equipado".',
        'Vínculo de fotos, vídeos, notas, prioridade e custos estimados/reais.',
        'Criação de categorias e itens personalizados com exclusão atômica.',
      ],
      dataFacts: [
        ['Categorias no banco', formatNumber(categories.length)],
        ['Itens cadastrados', formatNumber(items.length)],
        ['Itens já avaliados', formatNumber(items.filter((i) => i.status !== 'nao-avaliado').length)],
      ],
    },
    projeto: {
      stageLabel: 'Módulo Meu projeto',
      plannedFeatures: [
        'Organização de reparos, substituições, acessórios e personalizações.',
        'Fluxo completo de status (quero fazer, pesquisando, em andamento, concluído).',
        'Roteiro visual, reordenação e dependências entre tarefas.',
        'Vínculo com itens de inspeção, compras e recomendações.',
      ],
      dataFacts: [
        ['Tarefas no projeto', formatNumber(projectItems.length)],
        ['Concluídas', formatNumber(projectItems.filter((p) => p.status === 'concluido').length)],
        ['Recomendações salvas', formatNumber(recommendations.length)],
      ],
    },
    manutencao: {
      stageLabel: 'Módulo Manutenção',
      plannedFeatures: [
        'Registro de trocas de óleo, filtros, freios, pneus, bateria e revisões.',
        'Cálculo automático de peças + mão de obra.',
        'Lembretes configuráveis por data e/ou quilometragem.',
        'Atualização automática de quilometragem e último serviço.',
      ],
      dataFacts: [
        ['Serviços registrados', formatNumber(maintenance.length)],
        ['Lembretes cadastrados', formatNumber(reminders.length)],
        ['Lembretes atrasados', formatNumber(overdueCount)],
      ],
    },
    financeiro: {
      stageLabel: 'Módulo Despesas e financeiro',
      plannedFeatures: [
        'Registro de peças, mão de obra, acessórios, limpeza e documentação.',
        'Controle exato de valores (R$) e status de pagamento.',
        'Orçamento total, mensal e limites por categoria.',
        'Gráficos claros de evolução e distribuição dos gastos.',
      ],
      dataFacts: [
        ['Lançamentos', formatNumber(expenses.length)],
        ['Orçamento total', settings.budgetTotal !== null ? formatBRL(settings.budgetTotal) : 'Não definido'],
        ['Orçamento mensal', settings.budgetMonthly !== null ? formatBRL(settings.budgetMonthly) : 'Não definido'],
      ],
    },
    galeria: {
      stageLabel: 'Módulo Galeria',
      plannedFeatures: [
        'Upload e captura de fotos e vídeos salvos localmente no dispositivo.',
        'Player de vídeo integrado e extração de quadros para análise visual.',
        'Organização por área do veículo, data, projeto e item de inspeção.',
        'Comparação lado a lado antes e depois.',
      ],
      dataFacts: [
        ['Arquivos de mídia', formatNumber(media.length)],
        ['Fotos', formatNumber(media.filter((m) => m.kind === 'image').length)],
        ['Vídeos', formatNumber(media.filter((m) => m.kind === 'video').length)],
      ],
    },
    comparar: {
      stageLabel: 'Módulo Comparar produtos',
      plannedFeatures: [
        'Lista de desejos e planejamento de compras futuras.',
        'Comparação lado a lado de opções básica, intermediária e premium.',
        'Rótulos de compatibilidade (confirmado, provável, verificar, incompatível).',
        'Links de lojas, adaptações necessárias e decisão de compra.',
      ],
      dataFacts: [
        ['Produtos salvos', formatNumber(purchases.length)],
        ['Escolhidos', formatNumber(purchases.filter((p) => p.chosen).length)],
        ['Recomendações vinculáveis', formatNumber(recommendations.length)],
      ],
    },
    relatorios: {
      stageLabel: 'Módulo Relatórios',
      plannedFeatures: [
        'Consolidado completo do veículo, inspeções, reparos e melhorias.',
        'Demonstrativo financeiro e histórico de manutenções.',
        'Exportação amigável para impressão e PDF direto do navegador.',
      ],
      dataFacts: [
        ['Itens avaliados', formatNumber(items.filter((i) => i.status !== 'nao-avaliado').length)],
        ['Tarefas no projeto', formatNumber(projectItems.length)],
        ['Gastos registrados', formatNumber(expenses.length)],
        ['Manutenções', formatNumber(maintenance.length)],
      ],
    },
    configuracoes: {
      stageLabel: 'Módulo Configurações',
      plannedFeatures: [
        'Preferências do projeto (original, discreto, conforto, tecnologia, áudio...).',
        'Tema escuro/claro e cor de destaque.',
        'Exportação e importação de backup com validação (sem expor chave de API).',
        'Monitoramento de espaço local e configuração opcional de provedor de IA.',
      ],
      dataFacts: [
        ['Tema atual', settings.theme],
        ['Cor de destaque', settings.accent],
        ['Análises de IA salvas', formatNumber(analyses.length)],
        ['Último backup', settings.lastBackupAt ? 'Registrado' : 'Nenhum backup realizado'],
      ],
    },
  };

  let pageTitle = activeNav?.label ?? 'Página não encontrada';
  let pageSubtitle: string | undefined =
    activeNav?.id === 'dashboard'
      ? `${vehicle.make} ${vehicle.model}${vehicle.year ? ' ' + vehicle.year : ''} · dados salvos neste dispositivo`
      : activeNav?.description;

  let content;
  if (!activeNav) {
    content = (
      <EmptyState
        icon="search"
        title="Página não encontrada"
        text={`O endereço "#${route.path}" não existe no Classic Garage.`}
        action={
          <a class="btn btn-primary btn-sm" href="#/">
            Ir para o Dashboard
          </a>
        }
      />
    );
  } else if (activeNav.id === 'dashboard') {
    content = <DashboardPage />;
  } else if (activeNav.id === 'veiculo') {
    content = <VehiclePage />;
  } else if (activeNav.id === 'inspecao') {
    content = <InspectionPage routeParts={route.parts} query={route.query} />;
  } else if (activeNav.id === 'projeto') {
    content = <ProjectPage routeParts={route.parts} query={route.query} />;
  } else if (activeNav.id === 'manutencao') {
    content = (
      <MaintenancePage
        routeParts={isFuelShortcut ? ['manutencao'] : route.parts}
        query={isFuelShortcut ? new URLSearchParams('tab=abastecimento') : route.query}
      />
    );
  } else if (activeNav.id === 'financeiro') {
    content = <FinancePage query={route.query} />;
  } else if (activeNav.id === 'galeria') {
    content = <GalleryPage />;
  } else if (activeNav.id === 'comparar') {
    content = <ProductsPage routeParts={route.parts} query={route.query} />;
  } else if (activeNav.id === 'relatorios') {
    content = <ReportsPage />;
  } else if (activeNav.id === 'analises') {
    content = <AnalysisCenterPage />;
  } else if (activeNav.id === 'plano-de-acao') {
    content = <ActionPlanPage />;
  } else if (activeNav.id === 'obd') {
    content = <ObdJournalPage />;
  } else if (activeNav.id === 'eletrica') {
    content = <ElectricalPage query={route.query} />;
  } else if (activeNav.id === 'scanner') {
    content = <VisualScannerPage query={route.query} />;
  } else if (activeNav.id === 'assistente') {
    content = <AssistantPage />;
  } else if (activeNav.id === 'configuracoes') {
    content = <SettingsPage />;
  } else {
    content = <PlaceholderPage nav={activeNav} spec={placeholderSpecs[activeNav.id]} />;
  }

  return (
    <AppShell
      activeNav={activeNav}
      pageTitle={pageTitle}
      pageSubtitle={pageSubtitle}
      overdueRemindersCount={overdueCount}
    >
      <PWAUpdateBanner />
      <ErrorBoundary>
        <Suspense fallback={<PageSkeleton />}>{content}</Suspense>
      </ErrorBoundary>
    </AppShell>
  );
}

import { newVehicle } from './db/repo';
import { useRef } from 'preact/hooks';

function EmptyGarageView() {
  const route = useRoute();
  if (route.path === '/configuracoes') {
    return (
      <AppShell
        activeNav={findNavByPath('/configuracoes')}
        pageTitle="Configurações"
        pageSubtitle="Restaurar backup ou ajustar preferências"
      >
        <div class="mb">
          <Alert
            tone="info"
            title="Nenhum veículo cadastrado ainda"
            action={
              <Button variant="primary" size="sm" icon="car" onClick={() => navigate('/')}>
                Cadastrar meu carro
              </Button>
            }
          >
            Você pode importar um backup anterior abaixo ou voltar para cadastrar o seu primeiro carro.
          </Alert>
        </div>
        <ErrorBoundary>
          <Suspense fallback={<PageSkeleton />}>
            <SettingsPage />
          </Suspense>
        </ErrorBoundary>
      </AppShell>
    );
  }
  return <FirstVehicleWelcome onRestoreBackupClick={() => navigate('/configuracoes')} />;
}

export function App() {
  const online = useOnline();
  const initializedRef = useRef(false);

  const { data, loading, error, reload } = useLive<{
    settings: AppSettings;
    vehicle: Vehicle | null;
    vehicles: Vehicle[];
  }>(
    async () => {
      if (!initializedRef.current) {
        await ensureInitialData();
        initializedRef.current = true;
      }
      const [settings, vehicles] = await Promise.all([getSettings(), listVehicles()]);
      const active = vehicles.find((v) => v.id === settings.activeVehicleId) || vehicles[0] || null;
      return { settings, vehicle: active, vehicles };
    },
    [],
    ['settings', 'vehicles'],
  );

  // Mantém atributos de tema e acento sincronizados no <html>
  if (typeof document !== 'undefined' && data?.settings) {
    const root = document.documentElement;
    const theme =
      data.settings.theme === 'sistema'
        ? window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'claro'
          : 'escuro'
        : data.settings.theme;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-accent', data.settings.accent);
  }

  if (loading && !data) {
    return (
      <main class="boot">
        <div class="boot-logo">CG</div>
        <LoadingState label="Inicializando painel local…" />
      </main>
    );
  }

  if (error || !data) {
    return (
      <main class="content">
        <ErrorState
          title="Não foi possível abrir o Classic Garage"
          message={error || 'Erro desconhecido ao acessar o armazenamento local (IndexedDB).'}
          onRetry={reload}
        />
      </main>
    );
  }

  if (!data.vehicle) {
    const emptyVehicle = newVehicle({ make: '', model: '', year: null });
    return (
      <ToastProvider>
        <AppContext.Provider value={{ settings: data.settings, vehicle: emptyVehicle, vehicles: [], online }}>
          <EmptyGarageView />
          <AiAuthModal />
        </AppContext.Provider>
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <AppContext.Provider value={{ settings: data.settings, vehicle: data.vehicle, vehicles: data.vehicles, online }}>
        <Workspace />
        <AiAuthModal />
      </AppContext.Provider>
    </ToastProvider>
  );
}
