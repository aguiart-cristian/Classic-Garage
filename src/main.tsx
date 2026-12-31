import { render } from 'preact';
import './styles.css';
import './theme-workshop.css';
import { App } from './App';
import { safeReloadOnceForChunkError } from './lib/chunk-recovery';
import { registerServiceWorker } from './services/pwa';

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (safeReloadOnceForChunkError()) {
      event.preventDefault();
    }
  });
}

const root = document.getElementById('app');
if (root) {
  // Limpa o splash inicial de index.html antes de montar a árvore Preact
  root.replaceChildren();
  render(<App />, root);
}

// Registra o Service Worker apenas em build de produção (com feature detection segura)
registerServiceWorker({ enabled: import.meta.env.PROD });
