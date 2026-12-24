import { render } from 'preact';
import './styles.css';
import './theme-workshop.css';
import { App } from './App';
import { registerServiceWorker } from './services/pwa';

const root = document.getElementById('app');
if (root) {
  // Limpa o splash inicial de index.html antes de montar a árvore Preact
  root.replaceChildren();
  render(<App />, root);
}

// Registra o Service Worker apenas em build de produção (com feature detection segura)
registerServiceWorker({ enabled: import.meta.env.PROD });
