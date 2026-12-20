import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import {
  CONVERSATION_TOOLBAR_ACTION_IDS,
  conversationToolbarActionApplies,
  type ConversationToolbarActionId,
  type ConversationToolbarSurface,
  DEFAULT_CONVERSATION_TOOLBAR_PINS,
} from '@/renderer/lib/conversationToolbarPins';
import { isTopmostAriaModal } from '@/renderer/lib/modalZIndex';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { CHECKBOX_CLASS } from '../ui/formClasses';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ACTION_LABEL_KEYS: Record<ConversationToolbarActionId, string> = {
  jumpToDate: 'chatPanel.jumpToDate',
  storeForward: 'chatPanel.fetchStoreForwardHistory',
  reachCheck: 'reachCheck.toolbarButton',
  export: 'chatPanel.exportChat',
  wordFilter: 'wordFilter.toolbar',
  globalSearch: 'globalMessageSearch.openFromChat',
  markUnread: 'chatPanel.markUnread',
  pin: 'chatPanel.pinConversation',
  archive: 'chatPanel.archiveConversation',
  showArchived: 'conversationToolbar.showArchived',
  clearDm: 'chatPanel.clearDmMessages',
  weather: 'weatherFilter.viewTooltip',
  roomDetails: 'roomsPanel.details',
  leaveRoom: 'roomsPanel.leaveRoom',
  manageRoom: 'roomsPanel.manageRoom',
  removeFromRooms: 'roomsPanel.removeFromRooms',
};

export interface ConversationToolbarCustomizeDialogProps {
  surface: ConversationToolbarSurface;
  pins: readonly ConversationToolbarActionId[];
  saveError?: string | null;
  onSave: (pins: readonly ConversationToolbarActionId[]) => void;
  onCancel: () => void;
}

export function ConversationToolbarCustomizeDialog({
  surface,
  pins,
  saveError,
  onSave,
  onCancel,
}: ConversationToolbarCustomizeDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const hintId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCancelRef = useRef(onCancel);
  const [draft, setDraft] = useState(() => new Set(pins));

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  const applicable = useMemo(
    () =>
      CONVERSATION_TOOLBAR_ACTION_IDS.filter((id) => conversationToolbarActionApplies(id, surface)),
    [surface],
  );

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const previouslyFocused =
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
        e.stopPropagation();
        onCancelRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus(focusOpts);
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus(focusOpts);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previouslyFocused?.focus(focusOpts);
    };
  }, []);

  const toggle = (id: ConversationToolbarActionId) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = () => {
    // Preserve relative order of existing pins, then append newly checked ones in registry order.
    const ordered: ConversationToolbarActionId[] = [];
    for (const id of pins) {
      if (draft.has(id) && applicable.includes(id)) ordered.push(id);
    }
    for (const id of applicable) {
      if (draft.has(id) && !ordered.includes(id)) ordered.push(id);
    }
    // Keep pins for the other surface so Chat and Rooms share one list.
    for (const id of pins) {
      if (!applicable.includes(id) && !ordered.includes(id)) ordered.push(id);
    }
    onSave(ordered);
  };

  const dialog = (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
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
        aria-describedby={hintId}
        className="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 w-full max-w-md border p-6"
      >
        <h3 id={titleId} className="text-ink-200 text-lg font-semibold">
          {t('conversationToolbar.customizeTitle')}
        </h3>
        <p id={hintId} className="text-muted mt-1 text-xs leading-relaxed">
          {t('conversationToolbar.customizeHint')}
        </p>
        <ul
          className="mt-4 max-h-72 space-y-1 overflow-y-auto"
          aria-label={t('conversationToolbar.pinList')}
        >
          {applicable.map((id) => (
            <li key={id}>
              <label className="text-ink-200 hover:bg-secondary-dark/50 flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
                <input
                  type="checkbox"
                  className={CHECKBOX_CLASS}
                  checked={draft.has(id)}
                  aria-label={t(asAppTranslationKey(ACTION_LABEL_KEYS[id]))}
                  onChange={() => {
                    toggle(id);
                  }}
                />
                <span>{t(asAppTranslationKey(ACTION_LABEL_KEYS[id]))}</span>
              </label>
            </li>
          ))}
        </ul>
        {saveError ? (
          <p className="mt-3 text-xs text-red-400" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setDraft(new Set(DEFAULT_CONVERSATION_TOOLBAR_PINS));
            }}
            aria-label={t('conversationToolbar.resetDefaults')}
            className="bg-secondary-dark text-ink-300 hover:bg-ink-600 rounded-lg px-3 py-2 text-sm font-medium transition-colors"
          >
            {t('conversationToolbar.resetDefaults')}
          </button>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('common.cancel')}
            className="bg-secondary-dark text-ink-300 hover:bg-ink-600 rounded-lg px-4 py-2 text-sm font-medium transition-colors"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            aria-label={t('common.save')}
            className="bg-brand-green text-app-bg hover:bg-bright-green rounded-lg px-4 py-2 text-sm font-semibold transition-colors"
          >
            {t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}
