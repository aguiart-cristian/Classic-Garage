/**
 * Shared password unlock modal for protected Classic Garage AI endpoints.
 *
 * - Opened on demand only when an AI feature receives HTTP 401 (or manually from Settings).
 * - Never stores passwords or tokens in IndexedDB, localStorage, or sessionStorage.
 * - Canceling leaves all local/offline features completely usable.
 */
import { useEffect, useState } from 'preact/hooks';
import {
  completeAiAuthModal,
  getAiAuthState,
  loginAiSession,
  subscribeAiAuth,
} from '../services/auth';
import { Alert, Button, Field, Modal, TextInput } from './ui';

export function AiAuthModal() {
  const [auth, setAuth] = useState(getAiAuthState);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribeAiAuth(setAuth), []);

  useEffect(() => {
    if (!auth.modalOpen) {
      setPassword('');
      setError(null);
      setSubmitting(false);
    }
  }, [auth.modalOpen]);

  const handleClose = () => {
    if (submitting) return;
    setPassword('');
    setError(null);
    completeAiAuthModal(false);
  };

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (submitting) return;
    if (password.length === 0) {
      setError('Digite a senha de acesso para desbloquear a IA.');
      return;
    }

    setSubmitting(true);
    setError(null);
    const res = await loginAiSession(password);
    setSubmitting(false);

    if (res.ok) {
      setPassword('');
      setError(null);
      completeAiAuthModal(true);
      return;
    }

    setError(res.reason);
  };

  return (
    <Modal
      open={auth.modalOpen}
      size="sm"
      title="Desbloquear Inteligência Artificial"
      subtitle="Acesso protegido apenas para os recursos de IA. Seus dados locais continuam livres sem login."
      onClose={handleClose}
      dismissable={!submitting}
      footer={
        <>
          <Button variant="ghost" onClick={handleClose} disabled={submitting}>
            Cancelar e continuar sem IA
          </Button>
          <Button
            type="submit"
            form="cg-ai-auth-form"
            variant="primary"
            icon="shield"
            loading={submitting}
          >
            Desbloquear IA
          </Button>
        </>
      }
    >
      <form id="cg-ai-auth-form" class="stack" onSubmit={handleSubmit} noValidate>
        {auth.promptReason && !error && (
          <Alert tone="info">{auth.promptReason}</Alert>
        )}

        {error && (
          <Alert tone="danger" title="Acesso não autorizado">
            {error}
          </Alert>
        )}

        <Field
          label="Senha de acesso"
          htmlFor="cg-ai-auth-password"
          hint="Este dispositivo ficará autenticado por até 30 dias em um cookie seguro."
        >
          <TextInput
            id="cg-ai-auth-password"
            type="password"
            autocomplete="current-password"
            value={password}
            onInput={setPassword}
            placeholder="Digite sua senha de acesso"
            disabled={submitting}
            autoFocus
            required
          />
        </Field>
      </form>
    </Modal>
  );
}
