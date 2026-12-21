import { Component, type ComponentChildren } from 'preact';
import { Button } from './ui';
import { Icon } from './Icon';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ComponentChildren }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('Erro de renderização no Classic Garage:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <main class="content">
          <div class="state-panel state-panel-error" role="alert">
            <div class="empty-icon">
              <Icon name="alert" size={26} />
            </div>
            <h2>Ocorreu um erro inesperado</h2>
            <p class="muted">{this.state.error.message || 'Tente recarregar a página. Seus dados locais permanecem salvos no navegador.'}</p>
            <div class="row-wrap">
              <Button variant="secondary" icon="refresh" onClick={() => this.setState({ error: null })}>
                Tentar recuperar
              </Button>
              <Button variant="primary" icon="home" onClick={() => (location.hash = '#/', this.setState({ error: null }))}>
                Ir para o Dashboard
              </Button>
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
