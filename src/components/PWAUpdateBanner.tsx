import { useEffect, useState } from 'preact/hooks';
import { Alert, Button } from './ui';
import {
  applyUpdate,
  dismissUpdateBanner,
  getPWAState,
  subscribePWAState,
} from '../services/pwa';

/** Banner discreto exibido somente quando uma nova versão do Service Worker está pronta. */
export function PWAUpdateBanner() {
  const [pwa, setPwa] = useState(getPWAState);

  useEffect(() => subscribePWAState(setPwa), []);

  if (!pwa.updateReady || pwa.updateDismissed) return null;

  return (
    <div class="pwa-update-wrap" role="status" aria-live="polite">
      <Alert
        tone="info"
        icon="refresh"
        title="Nova versão do Classic Garage disponível"
        action={
          <div class="row-wrap">
            <Button variant="primary" size="sm" onClick={() => applyUpdate()}>
              Atualizar agora
            </Button>
            <Button variant="ghost" size="sm" onClick={() => dismissUpdateBanner()}>
              Depois
            </Button>
          </div>
        }
      >
        A atualização só será aplicada quando você confirmar. Seus dados salvos no IndexedDB serão preservados.
      </Alert>
    </div>
  );
}
