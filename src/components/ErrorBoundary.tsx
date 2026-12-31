import { Component, type ComponentChildren } from 'preact';
import { isChunkLoadError } from '../lib/chunk-recovery';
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
      const chunkErr = isChunkLoadError(this.state.error);
      return (
        <main class="content">
          <div class="state-panel state-panel-error" role="alert">
            <div class="empty-icon">
              <Icon name="alert" size={26} />
            </div>
            <h2>{chunkErr ? 'Atualização necessária para abrir esta seção' : 'Ocorreu um erro inesperado'}</h2>
            <p class="muted">
              {chunkErr
                ? 'Uma nova versão do Classic Garage pode ter sido publicada ou este módulo ainda não está salvo para uso offline. Seus dados locais permanecem protegidos neste dispositivo.'
                : this.state.error.message || 'Tente recarregar a página. Seus dados locais permanecem salvos no navegador.'}
            </p>
            <div class="row-wrap">
              {chunkErr ? (
                <Button variant="primary" icon="refresh" onClick={() => window.location.reload()}>
                  Atualizar aplicativo
                </Button>
              ) : (
                <Button variant="secondary" icon="refresh" onClick={() => this.setState({ error: null })}>
                  Tentar recuperar
                </Button>
              )}
              <Button variant={chunkErr ? 'secondary' : 'primary'} icon="home" onClick={() => (location.hash = '#/', this.setState({ error: null }))}>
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
