import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './Icon';
import type { Option, Tone } from '../data/options';
import { centsToReais, formatBRL, parseBRL } from '../lib/utils';

type Cls = { class?: string };

/* ------------------------------------------------------------------ */
/* Botões                                                              */
/* ------------------------------------------------------------------ */

export interface ButtonProps extends Omit<JSX.IntrinsicElements['button'], 'icon' | 'size' | 'loading' | 'type' | 'disabled'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
  size?: 'sm' | 'md' | 'lg';
  icon?: string;
  iconRight?: string;
  loading?: boolean;
  block?: boolean;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
}

export function Button({ variant = 'secondary', size = 'md', icon, iconRight, loading, block, children, class: cls = '', type = 'button', disabled, ...rest }: ButtonProps) {
  return (
    <button type={type} class={`btn btn-${variant} btn-${size} ${block ? 'btn-block' : ''} ${cls}`} disabled={disabled || loading} {...rest}>
      {loading ? <span class="spinner sm" /> : icon ? <Icon name={icon} size={size === 'sm' ? 16 : 18} /> : null}
      {children && <span>{children}</span>}
      {iconRight && <Icon name={iconRight} size={size === 'sm' ? 16 : 18} />}
    </button>
  );
}

export function IconButton({ icon, label, onClick, variant = 'ghost', size = 'md', class: cls = '', disabled, active }: { icon: string; label: string; onClick?: (e: MouseEvent) => void; variant?: 'ghost' | 'secondary' | 'danger' | 'primary'; size?: 'sm' | 'md'; class?: string; disabled?: boolean; active?: boolean }) {
  return (
    <button type="button" class={`icon-btn icon-btn-${variant} icon-btn-${size} ${active ? 'active' : ''} ${cls}`} onClick={onClick} title={label} aria-label={label} disabled={disabled}>
      <Icon name={icon} size={size === 'sm' ? 16 : 19} />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Estrutura                                                           */
/* ------------------------------------------------------------------ */

export function Card({ title, subtitle, icon, actions, children, class: cls = '', onClick, padded = true, id }: { title?: ComponentChildren; subtitle?: ComponentChildren; icon?: string; actions?: ComponentChildren; children?: ComponentChildren; onClick?: () => void; padded?: boolean; id?: string } & Cls) {
  return (
    <section id={id} class={`card ${onClick ? 'card-link' : ''} ${padded ? '' : 'card-flush'} ${cls}`} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={onClick ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick()) : undefined}>
      {(title || actions) && (
        <header class="card-head">
          <div class="card-title-wrap">
            {icon && (
              <span class="card-icon">
                <Icon name={icon} size={18} />
              </span>
            )}
            <div>
              {title && <h3 class="card-title">{title}</h3>}
              {subtitle && <p class="card-sub">{subtitle}</p>}
            </div>
          </div>
          {actions && <div class="card-actions" onClick={(e) => e.stopPropagation()}>{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions, back, icon }: { title: ComponentChildren; subtitle?: ComponentChildren; actions?: ComponentChildren; back?: string; icon?: string }) {
  return (
    <header class="page-head">
      <div class="page-head-main">
        {back && (
          <a class="back-link" href={back} aria-label="Voltar">
            <Icon name="left" size={18} /> Voltar
          </a>
        )}
        <h1 class="page-title">
          {icon && <Icon name={icon} size={24} class="page-title-icon" />}
          {title}
        </h1>
        {subtitle && <p class="page-sub">{subtitle}</p>}
      </div>
      {actions && <div class="page-actions">{actions}</div>}
    </header>
  );
}

export function Badge({ tone = 'neutral', children, icon, class: cls = '', title }: { tone?: Tone; children: ComponentChildren; icon?: string; title?: string } & Cls) {
  return (
    <span class={`badge tone-${tone} ${cls}`} title={title}>
      {icon && <Icon name={icon} size={13} />}
      {children}
    </span>
  );
}

/** Badge com base em uma lista de opções (rótulo + cor). */
export function OptionBadge<T extends string>({ options, value, icon }: { options: Option<T>[]; value: T | '' | null | undefined; icon?: string }) {
  const o = options.find((x) => x.value === value);
  if (!o) return null;
  return (
    <Badge tone={o.tone || 'neutral'} icon={icon} title={o.hint}>
      {o.label}
    </Badge>
  );
}

export function EmptyState({ icon = 'folder', title, text, action }: { icon?: string; title: string; text?: ComponentChildren; action?: ComponentChildren }) {
  return (
    <div class="empty">
      <div class="empty-icon">
        <Icon name={icon} size={28} />
      </div>
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {action && <div class="empty-action">{action}</div>}
    </div>
  );
}

export function Alert({ tone = 'info', title, children, icon, class: cls = '', action }: { tone?: Tone; title?: ComponentChildren; children?: ComponentChildren; icon?: string; action?: ComponentChildren } & Cls) {
  const ic = icon || (tone === 'danger' || tone === 'warning' ? 'alert' : tone === 'success' ? 'checkCircle' : 'info');
  return (
    <div class={`alert tone-${tone} ${cls}`} role={tone === 'danger' ? 'alert' : 'note'}>
      <Icon name={ic} size={18} class="alert-icon" />
      <div class="alert-body">
        {title && <strong class="alert-title">{title}</strong>}
        {children && <div class="alert-text">{children}</div>}
      </div>
      {action && <div class="alert-action">{action}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div class="spinner-wrap" role="status">
      <span class="spinner" />
      {label && <span>{label}</span>}
    </div>
  );
}

export function ProgressBar({ value, tone = 'accent', label, ariaLabel, showValue }: { value: number; tone?: Tone; label?: string; ariaLabel?: string; showValue?: boolean }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div class="progress-wrap">
      {(label || showValue) && (
        <div class="progress-label">
          <span>{label}</span>
          {showValue && <strong>{v}%</strong>}
        </div>
      )}
      <div class={`progress tone-${tone}`} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={ariaLabel || label}>
        <div class="progress-fill" style={{ width: `${v}%` }} />
      </div>
    </div>
  );
}

export function Stat({ label, value, hint, icon, tone = 'neutral', onClick, href }: { label: string; value: ComponentChildren; hint?: ComponentChildren; icon?: string; tone?: Tone; onClick?: () => void; href?: string }) {
  const inner = (
    <>
      {icon && (
        <span class={`stat-icon tone-${tone}`}>
          <Icon name={icon} size={18} />
        </span>
      )}
      <div class="stat-body">
        <span class="stat-label">{label}</span>
        <strong class="stat-value">{value}</strong>
        {hint && <span class="stat-hint">{hint}</span>}
      </div>
    </>
  );
  if (href)
    return (
      <a class="stat stat-link" href={href}>
        {inner}
      </a>
    );
  return (
    <div class={`stat ${onClick ? 'stat-link' : ''}`} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}>
      {inner}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, class: cls = '' }: { tabs: { value: T; label: string; icon?: string; count?: number }[]; value: T; onChange: (v: T) => void } & Cls) {
  return (
    <div class={`tabs ${cls}`} role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={t.value === value} class={`tab ${t.value === value ? 'active' : ''}`} onClick={() => onChange(t.value)}>
          {t.icon && <Icon name={t.icon} size={16} />}
          <span>{t.label}</span>
          {t.count !== undefined && <span class="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Chips<T extends string>({ options, value, onChange, multi = false, class: cls = '' }: { options: { value: T; label: string; count?: number; icon?: string }[]; value: T[]; onChange: (v: T[]) => void; multi?: boolean } & Cls) {
  return (
    <div class={`chips ${cls}`}>
      {options.map((o) => {
        const active = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            class={`chip ${active ? 'active' : ''}`}
            aria-pressed={active}
            onClick={() => {
              if (multi) onChange(active ? value.filter((v) => v !== o.value) : [...value, o.value]);
              else onChange(active ? [] : [o.value]);
            }}
          >
            {o.icon && <Icon name={o.icon} size={14} />}
            {o.label}
            {o.count !== undefined && <span class="chip-count">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Formulários                                                         */
/* ------------------------------------------------------------------ */

export function Field({ label, hint, error, children, full, class: cls = '', htmlFor }: { label?: ComponentChildren; hint?: ComponentChildren; error?: string | null; children: ComponentChildren; full?: boolean; htmlFor?: string } & Cls) {
  return (
    <div class={`field ${full ? 'field-full' : ''} ${error ? 'has-error' : ''} ${cls}`}>
      {label && (
        <label class="field-label" for={htmlFor}>
          {label}
        </label>
      )}
      {children}
      {hint && !error && <p class="field-hint">{hint}</p>}
      {error && <p class="field-error">{error}</p>}
    </div>
  );
}

type InputBase = { id?: string; placeholder?: string; disabled?: boolean; required?: boolean; class?: string; autoFocus?: boolean };

export type TextInputType = 'text' | 'email' | 'password' | 'search' | 'tel' | 'url' | 'number' | 'date' | 'time' | 'datetime-local' | 'month' | 'week';

export function TextInput({ value, onInput, type = 'text', ...rest }: InputBase & { value: string; onInput: (v: string) => void; type?: TextInputType; list?: string; maxLength?: number; inputMode?: JSX.IntrinsicElements['input']['inputMode']; autocomplete?: string }) {
  const inputProps = {
    class: 'input',
    type,
    value: value ?? '',
    onInput: (e: Event) => onInput((e.target as HTMLInputElement).value),
    ...rest,
  };
  return <input {...(inputProps as JSX.IntrinsicElements['input'])} />;
}

export function TextArea({ value, onInput, rows = 3, ...rest }: InputBase & { value: string; onInput: (v: string) => void; rows?: number }) {
  return <textarea class="input textarea" rows={rows} value={value ?? ''} onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)} {...(rest as object)} />;
}

export function NumberInput({ value, onChange, min, max, step, suffix, ...rest }: InputBase & { value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; suffix?: string }) {
  return (
    <div class="input-affix">
      <input
        class="input"
        type="number"
        inputMode="decimal"
        value={value ?? ''}
        min={min}
        max={max}
        step={step}
        onInput={(e) => {
          const raw = (e.target as HTMLInputElement).value;
          onChange(raw === '' ? null : Number(raw));
        }}
        {...(rest as object)}
      />
      {suffix && <span class="affix">{suffix}</span>}
    </div>
  );
}

/** Campo de valor monetário em CENTAVOS inteiros, exibido em reais (pt-BR). */
export function MoneyInput({ value, onChange, ...rest }: InputBase & { value: number | null; onChange: (cents: number | null) => void }) {
  const fmt = (cents: number | null) => {
    const reais = centsToReais(cents);
    return reais === null ? '' : reais.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(fmt(value));
  }, [value]);
  return (
    <div class="input-affix prefix">
      <span class="affix">R$</span>
      <input
        class="input"
        type="text"
        inputMode="decimal"
        value={text}
        placeholder={rest.placeholder ?? '0,00'}
        onFocus={() => (focused.current = true)}
        onInput={(e) => {
          const t = (e.target as HTMLInputElement).value;
          setText(t);
          if (t.trim() === '') onChange(null);
          else {
            const parsed = parseBRL(t);
            if (parsed !== null) onChange(parsed);
          }
        }}
        onBlur={() => {
          focused.current = false;
          const parsed = parseBRL(text);
          setText(fmt(parsed));
          onChange(parsed);
        }}
        id={rest.id}
        disabled={rest.disabled}
      />
    </div>
  );
}

export function DateInput({ value, onChange, ...rest }: InputBase & { value: string; onChange: (v: string) => void; max?: string; min?: string }) {
  return <input class="input" type="date" value={value || ''} onInput={(e) => onChange((e.target as HTMLInputElement).value)} {...(rest as object)} />;
}

export function Select<T extends string>({ value, onChange, options, placeholder, ...rest }: InputBase & { value: T | ''; onChange: (v: T) => void; options: { value: T | ''; label: string }[]; placeholder?: string }) {
  return (
    <div class="select-wrap">
      <select class="input select" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value as T)} {...(rest as object)}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="down" size={16} class="select-caret" />
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ComponentChildren; hint?: ComponentChildren; disabled?: boolean }) {
  return (
    <label class={`toggle ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span class="toggle-track" aria-hidden="true">
        <span class="toggle-thumb" />
      </span>
      <span class="toggle-text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

export function Checkbox({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ComponentChildren; hint?: ComponentChildren }) {
  return (
    <label class="checkbox">
      <input type="checkbox" checked={checked} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span class="checkbox-box" aria-hidden="true">
        <Icon name="check" size={14} strokeWidth={3} />
      </span>
      <span class="checkbox-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

export function SearchInput({ value, onInput, placeholder = 'Buscar…' }: { value: string; onInput: (v: string) => void; placeholder?: string }) {
  return (
    <div class="search">
      <Icon name="search" size={17} />
      <input class="input" type="search" value={value} placeholder={placeholder} onInput={(e) => onInput((e.target as HTMLInputElement).value)} aria-label={placeholder} />
      {value && <IconButton icon="x" label="Limpar busca" size="sm" onClick={() => onInput('')} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

let openModalCount = 0;

export function Modal({ open, title, subtitle, onClose, children, footer, size = 'md', dismissable = true }: { open: boolean; title: ComponentChildren; subtitle?: ComponentChildren; onClose: () => void; children: ComponentChildren; footer?: ComponentChildren; size?: 'sm' | 'md' | 'lg' | 'xl' | 'full'; dismissable?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    openModalCount += 1;
    document.body.classList.add('modal-open');
    setTimeout(() => {
      const el = ref.current?.querySelector<HTMLElement>('[autofocus], input, textarea, select, button.btn-primary');
      el?.focus();
    }, 30);
    return () => {
      document.removeEventListener('keydown', onKey);
      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) document.body.classList.remove('modal-open');
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div class="modal-backdrop" onMouseDown={(e) => dismissable && e.target === e.currentTarget && onClose()}>
      <div class={`modal modal-${size}`} role="dialog" aria-modal="true" ref={ref}>
        <header class="modal-head">
          <div>
            <h2 class="modal-title">{title}</h2>
            {subtitle && <p class="modal-sub">{subtitle}</p>}
          </div>
          <IconButton icon="x" label="Fechar" onClick={onClose} />
        </header>
        <div class="modal-body">{children}</div>
        {footer && <footer class="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Diversos                                                            */
/* ------------------------------------------------------------------ */

export function Money({ value, short }: { value: number | null | undefined; short?: boolean }) {
  return <span class="money">{formatBRL(value, short)}</span>;
}

export function KeyValue({ items, class: cls = '' }: { items: [ComponentChildren, ComponentChildren][] } & Cls) {
  return (
    <dl class={`kv ${cls}`}>
      {items.map(([k, v], i) => (
        <div class="kv-row" key={i}>
          <dt>{k}</dt>
          <dd>{v === '' || v === null || v === undefined ? <span class="muted">—</span> : v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Disclosure({ title, children, defaultOpen = false, icon }: { title: ComponentChildren; children: ComponentChildren; defaultOpen?: boolean; icon?: string }) {
  return (
    <details class="disclosure" open={defaultOpen}>
      <summary>
        {icon && <Icon name={icon} size={16} />}
        <span>{title}</span>
        <Icon name="down" size={16} class="disclosure-caret" />
      </summary>
      <div class="disclosure-body">{children}</div>
    </details>
  );
}

export function Toolbar({ children, class: cls = '' }: { children: ComponentChildren } & Cls) {
  return <div class={`toolbar ${cls}`}>{children}</div>;
}

/** Texto multilinha preservando quebras. */
export function MultiLine({ text, class: cls = '' }: { text: string } & Cls) {
  if (!text) return null;
  return <p class={`multiline ${cls}`}>{text}</p>;
}

/** Título discreto para separar seções dentro de uma página. */
export function SectionHeader({ title, actions, class: cls = '' }: { title: ComponentChildren; actions?: ComponentChildren } & Cls) {
  return (
    <div class={`section-head ${cls}`}>
      <h2 class="section-title">{title}</h2>
      {actions && <div class="row-wrap">{actions}</div>}
    </div>
  );
}

/** Estado de carregamento acessível em painel. */
export function LoadingState({ label = 'Carregando dados locais…' }: { label?: string }) {
  return (
    <div class="state-panel" role="status" aria-live="polite">
      <Spinner label={label} />
    </div>
  );
}

/** Estado de erro com opção de tentar novamente. */
export function ErrorState({
  title = 'Não foi possível carregar os dados',
  message,
  onRetry,
}: {
  title?: string;
  message?: string | null;
  onRetry?: () => void;
}) {
  return (
    <div class="state-panel state-panel-error" role="alert">
      <div class="empty-icon">
        <Icon name="alert" size={26} />
      </div>
      <h3>{title}</h3>
      {message && <p class="muted">{message}</p>}
      {onRetry && (
        <Button variant="secondary" icon="refresh" onClick={onRetry}>
          Tentar novamente
        </Button>
      )}
    </div>
  );
}

/** Diálogo de confirmação reutilizável e acessível. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  variant = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: ComponentChildren;
  message: ComponentChildren;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      size="sm"
      title={title}
      onClose={onCancel}
      dismissable={!loading}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant={variant} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p class="multiline">{message}</p>
    </Modal>
  );
}
