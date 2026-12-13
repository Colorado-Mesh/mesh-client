import { Ellipsis, PARENT_HOVER_ATTR, Settings2 } from 'lucide-react-motion';
import {
  type ComponentProps,
  type ReactNode,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';

import {
  conversationToolbarActionApplies,
  type ConversationToolbarActionId,
  type ConversationToolbarSurface,
  overflowActionsForSurface,
  pinnedActionsForSurface,
  readConversationToolbarPins,
  writeConversationToolbarPins,
} from '@/renderer/lib/conversationToolbarPins';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';

import { HelpTooltip } from '../HelpTooltip';
import { MenuButton, type MenuEntry } from '../ui/Menu';
import { ConversationToolbarCustomizeDialog } from './ConversationToolbarCustomizeDialog';

const TOOLBAR_BUTTON_BASE =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors';
const TOOLBAR_BUTTON_WITH_COUNT_BASE =
  'flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-lg px-1.5 transition-colors';

/** Icon buttons in the conversation header: idle, toggled on, or a warning state (muted). */
export function conversationToolbarButtonClass(
  state: 'idle' | 'active' | 'starred' | 'warn' = 'idle',
  withCount = false,
): string {
  const base = withCount ? TOOLBAR_BUTTON_WITH_COUNT_BASE : TOOLBAR_BUTTON_BASE;
  switch (state) {
    case 'active':
      return `${base} bg-sidebar-active-bg text-bright-green`;
    case 'starred':
      return `${base} bg-sidebar-active-bg text-orange-400`;
    case 'warn':
      return `${base} text-orange-400 hover:bg-sidebar-active-bg hover:text-orange-300`;
    default:
      return `${base} text-muted hover:bg-sidebar-active-bg hover:text-ink-200`;
  }
}

export function ConversationToolbarTooltipButton({
  tooltip,
  children,
  className,
  ...buttonProps
}: {
  tooltip: string;
  children: ReactNode;
  className?: string;
} & Omit<ComponentProps<'button'>, 'children'>) {
  return (
    <HelpTooltip text={tooltip} className="shrink-0">
      <button
        type="button"
        {...{ [PARENT_HOVER_ATTR]: '' }}
        className={className ?? conversationToolbarButtonClass()}
        {...buttonProps}
      >
        {children}
      </button>
    </HelpTooltip>
  );
}

export interface ConversationToolbarActionBase {
  /** Visible label for overflow / customize / aria. */
  label: string;
  tooltip: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  state?: 'idle' | 'active' | 'starred' | 'warn';
  withCount?: boolean;
  countChip?: ReactNode;
  /** When true the action is omitted from both the pin row and overflow. */
  hidden?: boolean;
  /** Second line under the label in the overflow menu. */
  description?: string;
  /** Extra class for the button (e.g. aria-disabled styling). */
  className?: string;
  /** Extra ARIA attrs on the button. */
  ariaBusy?: boolean;
  ariaDisabled?: boolean;
}

/** Always-visible icons (search, starred, mute) — not stored in pin preferences. */
export interface ConversationToolbarAlwaysAction extends ConversationToolbarActionBase {
  id: string;
}

export interface ConversationToolbarAction extends ConversationToolbarActionBase {
  id: ConversationToolbarActionId;
}

export interface ConversationToolbarProps {
  surface: ConversationToolbarSurface;
  /** Catch up controls (always visible). */
  catchUp: ReactNode;
  /** Fixed always-visible icons after Catch up (search, starred, mute). */
  alwaysActions: readonly ConversationToolbarAlwaysAction[];
  /** Customizable actions; only those that apply to `surface` and are not `hidden` render. */
  actions: readonly ConversationToolbarAction[];
  /** Optional leading control before Catch up (e.g. ChatOrderButton). */
  leading?: ReactNode;
  /** Aria label for the whole toolbar group. */
  toolbarLabel: string;
}

const pinsListeners = new Set<() => void>();
let pinsSnapshot = readConversationToolbarPins().join('\0');

function subscribePins(onChange: () => void): () => void {
  pinsListeners.add(onChange);
  return () => {
    pinsListeners.delete(onChange);
  };
}

function getPinsSnapshot(): string {
  return pinsSnapshot;
}

function notifyPinsChanged(): void {
  pinsSnapshot = readConversationToolbarPins().join('\0');
  for (const listener of pinsListeners) listener();
}

function useToolbarPins(): ConversationToolbarActionId[] {
  const raw = useSyncExternalStore(subscribePins, getPinsSnapshot, () => '');
  return useMemo(
    () =>
      raw ? (raw.split('\0') as ConversationToolbarActionId[]) : readConversationToolbarPins(),
    [raw],
  );
}

function ToolbarActionButton({ action }: { action: ConversationToolbarActionBase }) {
  return (
    <ConversationToolbarTooltipButton
      tooltip={action.tooltip}
      aria-label={action.label}
      aria-pressed={action.pressed}
      aria-busy={action.ariaBusy || undefined}
      aria-disabled={action.ariaDisabled || undefined}
      disabled={action.disabled}
      className={
        action.className ??
        conversationToolbarButtonClass(action.state ?? 'idle', action.withCount === true)
      }
      onClick={action.onClick}
    >
      {action.icon}
      {action.countChip}
    </ConversationToolbarTooltipButton>
  );
}

/**
 * Shared Chat / Rooms quick-action bar: Catch up + always-visible icons, user-pinned actions,
 * then an overflow menu for the rest and Customize.
 */
export function ConversationToolbar({
  surface,
  catchUp,
  alwaysActions,
  actions,
  leading,
  toolbarLabel,
}: ConversationToolbarProps) {
  const { t } = useTranslation();
  const parentIconTrigger = useParentIconTrigger();
  const pins = useToolbarPins();
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [customizeSaveFailed, setCustomizeSaveFailed] = useState(false);

  const byId = useMemo(() => {
    const map = new Map<ConversationToolbarActionId, ConversationToolbarAction>();
    for (const action of actions) {
      if (action.hidden || !conversationToolbarActionApplies(action.id, surface)) {
        continue;
      }
      map.set(action.id, action);
    }
    return map;
  }, [actions, surface]);

  const pinnedVisible = useMemo(() => {
    return pinnedActionsForSurface(pins, surface)
      .map((id) => byId.get(id))
      .filter((a): a is ConversationToolbarAction => a != null);
  }, [byId, pins, surface]);

  const overflowVisible = useMemo(() => {
    return overflowActionsForSurface(pins, surface)
      .map((id) => byId.get(id))
      .filter((a): a is ConversationToolbarAction => a != null);
  }, [byId, pins, surface]);

  const overflowEntries = useMemo((): MenuEntry[] => {
    const entries: MenuEntry[] = overflowVisible.map((action) => ({
      id: action.id,
      label: action.label,
      description: action.description,
      icon: action.icon,
      disabled: action.disabled || action.ariaDisabled === true,
      ...(action.pressed !== undefined ? { checked: action.pressed } : {}),
      onSelect: action.onClick,
    }));
    if (entries.length > 0) entries.push('separator');
    entries.push({
      id: 'customize',
      label: t('conversationToolbar.customize'),
      icon: <Settings2 aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
      onSelect: () => {
        setCustomizeSaveFailed(false);
        setCustomizeOpen(true);
      },
    });
    return entries;
  }, [overflowVisible, parentIconTrigger, t]);

  return (
    <>
      <div
        role="group"
        aria-label={toolbarLabel}
        className="border-secondary-dark bg-deep-black flex max-w-full shrink-0 flex-wrap items-center justify-end gap-0.5 rounded-lg border p-0.5"
      >
        {leading}
        {catchUp}
        {alwaysActions
          .filter((a) => !a.hidden)
          .map((action) => (
            <ToolbarActionButton key={action.id} action={action} />
          ))}
        {pinnedVisible.map((action) => (
          <ToolbarActionButton key={action.id} action={action} />
        ))}
        <MenuButton
          aria-label={t('conversationToolbar.moreActions')}
          menuLabel={t('conversationToolbar.moreActions')}
          icon={<Ellipsis aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />}
          entries={overflowEntries}
          size="sm"
        />
      </div>
      {customizeOpen ? (
        <ConversationToolbarCustomizeDialog
          surface={surface}
          pins={pins}
          saveError={customizeSaveFailed ? t('conversationToolbar.saveFailed') : null}
          onSave={(next) => {
            if (!writeConversationToolbarPins(next)) {
              setCustomizeSaveFailed(true);
              return;
            }
            notifyPinsChanged();
            setCustomizeSaveFailed(false);
            setCustomizeOpen(false);
          }}
          onCancel={() => {
            setCustomizeSaveFailed(false);
            setCustomizeOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
