import type { NavItem } from '../data/nav';
import { Icon } from './Icon';
import { Alert, Badge, Button, Card, KeyValue, PageHeader } from './ui';

export interface PlaceholderSpec {
  stageLabel: string;
  plannedFeatures: string[];
  dataFacts?: [string, string][];
}

export function PlaceholderPage({ nav, spec }: { nav: NavItem; spec: PlaceholderSpec }) {
  return (
    <>
      <PageHeader
        icon={nav.icon}
        title={nav.label}
        subtitle={nav.description}
        actions={
          <a class="btn btn-secondary btn-sm" href="#/">
            <Icon name="left" size={16} />
            <span>Voltar ao Dashboard</span>
          </a>
        }
      />

      <Alert tone="info" title="Módulo aguardando implementação" class="mb">
        Esta seção já está integrada à navegação e ao banco de dados local ({spec.stageLabel}).
        As telas e controles interativos serão implementados na etapa correspondente, sem dados
        ou ações simuladas.
      </Alert>

      <div class="placeholder-grid">
        <Card
          title="Escopo planejado para este módulo"
          subtitle="Tudo já está contemplado na arquitetura local-first do Classic Garage."
          icon="list"
        >
          <ul class="feature-checklist">
            {spec.plannedFeatures.map((feat, i) => (
              <li key={i}>
                <Icon name="checkCircle" size={16} />
                <span>{feat}</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card
          title="Dados já presentes no dispositivo"
          subtitle="Contagem real lida diretamente do IndexedDB."
          icon="database"
          actions={<Badge tone="neutral">Somente leitura</Badge>}
        >
          {spec.dataFacts && spec.dataFacts.length > 0 ? (
            <KeyValue items={spec.dataFacts} />
          ) : (
            <p class="muted">Nenhum registro encontrado ainda para este módulo.</p>
          )}
          <div class="mt">
            <Button variant="secondary" size="sm" icon="dashboard" onClick={() => (location.hash = '#/')}>
              Ver resumo no Dashboard
            </Button>
          </div>
        </Card>
      </div>
    </>
  );
}
