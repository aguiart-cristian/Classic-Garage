/**
 * Lightweight, theme-faithful toast notification system (no external libraries).
 *
 * - Non-blocking container (`pointer-events: none`), interactive only on toast cards.
 * - Max 3 stacked toasts, subtle fade/slide animation, 3000ms auto-dismiss.
 * - Desktop: bottom-right; Mobile/Safari: top-center respecting env(safe-area-inset-top).
 */
import { createContext, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks';
import { uid } from '../lib/utils';
import { Icon } from './Icon';

export type ToastVariant = 'success' | 'info' | 'error';

export interface ToastEntry {
  id: string;
  message: string;
  variant: ToastVariant;
}

export interface ToastContextValue {
  showToast: (message: string, variant?: ToastVariant, durationMs?: number) => void;
  dismissToast: (id: string) => void;
}

const MAX_TOASTS = 3;
const DEFAULT_DURATION_MS = 3000;

const noopToast: ToastContextValue = {
  showToast: () => {},
  dismissToast: () => {},
};

const ToastContext = createContext<ToastContextValue>(noopToast);

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

const VARIANT_ICON: Record<ToastVariant, string> = {
  success: 'checkCircle',
  info: 'info',
  error: 'alert',
};

export function ToastProvider({ children }: { children: ComponentChildren }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastVariant = 'info', durationMs = DEFAULT_DURATION_MS) => {
      const clean = message.trim();
      if (!clean) return;
      const id = uid();

      setToasts((prev) => {
        const next = [...prev, { id, message: clean, variant }];
        if (next.length <= MAX_TOASTS) return next;
        const dropped = next.slice(0, next.length - MAX_TOASTS);
        for (const item of dropped) {
          const t = timersRef.current.get(item.id);
          if (t) {
            clearTimeout(t);
            timersRef.current.delete(item.id);
          }
        }
        return next.slice(next.length - MAX_TOASTS);
      });

      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [],
  );

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current.values()) {
        clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ showToast, dismissToast }}>
      {children}
      <div class="toast-region" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            class={`toast-card toast-${toast.variant}`}
            role={toast.variant === 'error' ? 'alert' : 'status'}
          >
            <span class="toast-icon" aria-hidden="true">
              <Icon name={VARIANT_ICON[toast.variant]} size={16} />
            </span>
            <span class="toast-message">{toast.message}</span>
            <button
              type="button"
              class="toast-dismiss"
              aria-label="Fechar notificação"
              onClick={() => dismissToast(toast.id)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
