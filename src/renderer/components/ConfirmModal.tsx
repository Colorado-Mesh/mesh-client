import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { isTopmostAriaModal } from '@/renderer/lib/modalZIndex';

export interface ConfirmModalProps {
  title: string;
  message: string;
  confirmLabel: string;
  /** Defaults to `common.cancel`. */
  cancelLabel?: string;
  danger?: boolean;
  /** Optional second positive action (e.g. a choice between two destinations). */
  altActionLabel?: string;
  onAltAction?: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  preserveFavorites?: boolean;
  onPreserveFavoritesChange?: (value: boolean) => void;
  confirmDisabled?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal confirm/cancel dialog with a mount-once focus trap.
 * Keeps the latest `onCancel` in a ref so parent re-renders do not re-focus or steal focus.
 */
export function ConfirmModal({
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  altActionLabel,
  onAltAction,
  onConfirm,
  onCancel,
  preserveFavorites,
  onPreserveFavoritesChange,
  confirmDisabled,
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const messageId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const resolvedCancelLabel = cancelLabel ?? t('common.cancel');

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  // Focus once on mount only. Do not depend on onCancel — parents often pass an inline
  // callback that changes every render; re-focusing the first control snaps scroll / steals focus.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusOpts = { preventScroll: true } as const;
    const focusables = () =>
      [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
        (el) => !el.closest('[hidden]'),
      );

    focusables()[0]?.focus(focusOpts);

    const isTopmostModal = () => {
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (activeEl?.closest('[data-popup-menu-open]')) return false;
      return isTopmostAriaModal(panel);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopmostModal()) return;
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
          e.stopImmediatePropagation();
          last.focus(focusOpts);
        }
      } else if (active === last || !panel.contains(active)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        first.focus(focusOpts);
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const prev = previouslyFocusedRef.current;
      if (prev && document.contains(prev)) {
        prev.focus(focusOpts);
      }
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <button
        type="button"
        aria-label={t('common.cancel')}
        className="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0 backdrop-blur-sm"
        onClick={onCancel}
      />
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        className="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 w-full max-w-sm space-y-4 border p-6"
      >
        <h3 id={titleId} className="text-ink-200 text-lg font-semibold">
          {title}
        </h3>
        <p id={messageId} className="text-muted text-sm leading-relaxed">
          {message}
        </p>
        {onPreserveFavoritesChange != null && (
          <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={preserveFavorites ?? false}
              onChange={(e) => {
                onPreserveFavoritesChange(e.target.checked);
              }}
              className="accent-brand-green"
              aria-label={t('radioPanel.resetNodeDbPreserveFavorites')}
            />
            {t('radioPanel.resetNodeDbPreserveFavorites')}
          </label>
        )}
        <div className="flex gap-3 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="bg-secondary-dark text-ink-300 hover:bg-ink-600 flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors"
          >
            {resolvedCancelLabel}
          </button>
          {altActionLabel != null && onAltAction != null && (
            <button
              type="button"
              onClick={onAltAction}
              className="flex-1 rounded-lg bg-cyan-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-cyan-600"
            >
              {altActionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirmDisabled}
            className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-50 ${
              danger
                ? 'bg-red-600 text-white hover:bg-red-500'
                : 'bg-brand-green text-app-bg hover:brightness-110'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
