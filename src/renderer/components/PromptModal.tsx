import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { INPUT_CLASS } from './ui/formClasses';

export interface PromptModalProps {
  title: string;
  label: string;
  /** Optional helper text shown under the input. */
  hint?: string;
  /** Initial input value when the modal mounts. */
  defaultValue?: string;
  placeholder?: string;
  confirmLabel: string;
  /** Defaults to `common.cancel`. */
  cancelLabel?: string;
  /** Return an error string to keep the dialog open and display inline feedback. */
  validate?: (value: string) => string | null | undefined;
  /** Optional stacking override when opened over another modal (defaults to `z-50`). */
  zIndexClass?: string;
  /**
   * Submit handler. Return an error string (or resolve to one) to keep the dialog open and
   * display inline feedback; the draft is retained for editing/retry.
   */
  onSubmit: (value: string) => unknown;
  onCancel: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible text-input modal dialog with mount-once focus trapping.
 * Replaces native browser prompt dialogs (unsupported in Electron) with inline validation and keyboard support.
 */
export function PromptModal({
  title,
  label,
  hint,
  defaultValue = '',
  placeholder,
  confirmLabel,
  cancelLabel,
  validate,
  zIndexClass = 'z-50',
  onSubmit,
  onCancel,
}: Readonly<PromptModalProps>) {
  const { t } = useTranslation();
  const titleId = useId();
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const [value, setValue] = useState(defaultValue);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const resolvedCancelLabel = cancelLabel ?? t('common.cancel');

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  // Focus once on mount only; keep onCancel in a ref so parent re-renders never steal focus.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusOpts = { preventScroll: true } as const;
    const input = inputRef.current;
    if (input) {
      input.focus(focusOpts);
      if (input.value.length > 0) {
        input.select();
      }
    }

    const focusables = () =>
      [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCancelRef.current();
        return;
      }
      if (e.key !== 'Tab') return;

      const nodes = focusables();
      if (nodes.length === 0) return;

      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !panel.contains(active)) {
          e.preventDefault();
          last.focus(focusOpts);
        }
      } else if (active === last || !panel.contains(active)) {
        e.preventDefault();
        first.focus(focusOpts);
      }
    };

    // Capture phase so Escape closes this dialog before any underlying modal listener runs.
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const prev = previouslyFocusedRef.current;
      if (prev && document.contains(prev)) {
        prev.focus(focusOpts);
      }
    };
  }, []);

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    const validationError = validate?.(value);
    if (validationError) {
      setError(validationError);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const submissionError = await onSubmit(value);
      if (typeof submissionError === 'string' && submissionError) {
        setError(submissionError);
        inputRef.current?.focus();
      }
    } catch (e: unknown) {
      console.debug('[renderer/components/PromptModal] catch:', e);
      setError(t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  const describedBy =
    [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div className={`fixed inset-0 ${zIndexClass} flex items-center justify-center`}>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('common.close')}
        className="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0 backdrop-blur-sm"
        onClick={onCancel}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 w-full max-w-sm border p-6"
      >
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <h3 id={titleId} className="text-ink-200 text-lg font-semibold">
            {title}
          </h3>
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="text-ink-200 block text-sm font-medium">
              {label}
            </label>
            <input
              ref={inputRef}
              id={inputId}
              type="text"
              value={value}
              placeholder={placeholder}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
              onChange={(e) => {
                setValue(e.target.value);
                if (error) setError(null);
              }}
              className={INPUT_CLASS}
            />
            {hint ? (
              <p id={hintId} className="text-muted text-xs leading-relaxed">
                {hint}
              </p>
            ) : null}
            {error ? (
              <p id={errorId} role="alert" className="text-xs text-red-400">
                {error}
              </p>
            ) : null}
          </div>
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onCancel}
              aria-label={resolvedCancelLabel}
              className="bg-secondary-dark text-ink-300 hover:bg-ink-600 flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors"
            >
              {resolvedCancelLabel}
            </button>
            <button
              type="submit"
              aria-label={confirmLabel}
              disabled={submitting}
              className="bg-brand-green text-app-bg hover:bg-bright-green flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
