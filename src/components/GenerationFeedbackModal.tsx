/**
 * Generation feedback pop-up modal for Action Plan and Analysis Center flows.
 * Reuses the existing Modal, Button, and Icon primitives with strict Classic Garage theme tokens.
 */
import { formatBRL } from '../lib/utils';
import type { Cents } from '../types';
import { Icon } from './Icon';
import { Button, Modal } from './ui';

export interface GenerationFeedbackData {
  variant: 'success' | 'error';
  context: 'action_plan' | 'analysis';
  title?: string;
  summary?: string;
  itemCount?: number;
  totalEstimatedCents?: Cents;
  errorReason?: string;
}

export interface GenerationFeedbackModalProps {
  feedback: GenerationFeedbackData | null;
  onClose: () => void;
  onPrimarySuccess?: () => void;
  onRetry?: () => void;
  onSwitchToManual?: () => void;
}

export function GenerationFeedbackModal({
  feedback,
  onClose,
  onPrimarySuccess,
  onRetry,
  onSwitchToManual,
}: GenerationFeedbackModalProps) {
  if (!feedback) return null;

  const isSuccess = feedback.variant === 'success';
  const isPlan = feedback.context === 'action_plan';

  const resolvedTitle =
    feedback.title ||
    (isSuccess
      ? isPlan
        ? 'Plano de Ação gerado!'
        : 'Análise concluída!'
      : isPlan
        ? 'Não foi possível gerar o plano'
        : 'Não foi possível concluir a análise');

  const countLabel = isPlan
    ? `${feedback.itemCount ?? 0} ${(feedback.itemCount ?? 0) === 1 ? 'tarefa' : 'tarefas'}`
    : `${feedback.itemCount ?? 0} ${(feedback.itemCount ?? 0) === 1 ? 'recomendação' : 'recomendações'}`;

  const primarySuccessLabel = isPlan ? 'Ver Plano de Ação' : 'Ver Recomendações';

  return (
    <Modal
      open={Boolean(feedback)}
      onClose={onClose}
      title={resolvedTitle}
      size="sm"
      footer={
        isSuccess ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              Fechar
            </Button>
            {onPrimarySuccess && (
              <Button variant="primary" icon="checkCircle" onClick={onPrimarySuccess}>
                {primarySuccessLabel}
              </Button>
            )}
          </>
        ) : (
          <div class="gen-fb-err-footer">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Fechar
            </Button>
            <div class="gen-fb-err-actions">
              {onRetry && (
                <Button variant="secondary" size="sm" icon="refresh" onClick={onRetry}>
                  Tentar novamente
                </Button>
              )}
              {onSwitchToManual && (
                <Button variant="primary" size="sm" icon="edit" onClick={onSwitchToManual}>
                  Ir para o Modo Manual
                </Button>
              )}
            </div>
          </div>
        )
      }
    >
      <div class="gen-fb-body">
        <div class={`gen-fb-icon-wrap ${isSuccess ? 'is-success' : 'is-error'}`} aria-hidden="true">
          <Icon name={isSuccess ? 'checkCircle' : 'alert'} size={26} />
        </div>

        {isSuccess ? (
          <div class="gen-fb-content">
            {feedback.summary && <p class="gen-fb-summary">{feedback.summary}</p>}

            <div class="gen-fb-stats">
              <div class="gen-fb-stat-box">
                <span class="gen-fb-stat-label">{isPlan ? 'Tarefas no plano' : 'Recomendações'}</span>
                <strong class="gen-fb-stat-value tabular">{countLabel}</strong>
              </div>
              {feedback.totalEstimatedCents !== undefined && (
                <div class="gen-fb-stat-box">
                  <span class="gen-fb-stat-label">Custo estimado total</span>
                  <strong class="gen-fb-stat-value tabular">
                    {formatBRL(feedback.totalEstimatedCents)}
                  </strong>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div class="gen-fb-content">
            <p class="gen-fb-error-text">
              {feedback.errorReason ||
                'Ocorreu uma instabilidade temporária ao gerar o resultado. Você pode tentar novamente ou usar o Modo Manual.'}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
