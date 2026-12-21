import { render } from 'preact';
import './styles.css';
import { App } from './App';

const root = document.getElementById('app');
if (root) {
  // Limpa o splash inicial de index.html antes de montar a árvore Preact
  root.replaceChildren();
  render(<App />, root);
}
