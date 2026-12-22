import { ChevronDown, RadioTower } from 'lucide-react-motion';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  isValidMeshcoreDefaultFloodScopeName,
  normalizeMeshcoreDefaultFloodScopeName,
} from '@/renderer/lib/meshcoreDefaultFloodScope';

import { PromptModal } from './PromptModal';
import { useToast } from './Toast';
import { Menu, type MenuEntry, type MenuItem, menuTriggerAria, useMenuState } from './ui/Menu';

type AdvertKind = 'flood' | 'zeroHop';

export interface Props {
  disabled: boolean;
  onSend: () => Promise<void>;
  /** Zero-hop advert (radios in direct range only), offered from a chevron beside Flood Advert. */
  onSendZeroHop?: () => Promise<void>;
  /** Persisted radio default flood scope can be read/changed (firmware v1.15+). */
  floodScopeSupported?: boolean;
  /** Current radio default flood scope name (plain or with `#`), or null when unscoped. */
  floodScopeName?: string | null;
  /** False when the current radio scope was not verified (unread/read failed). */
  floodScopeKnown?: boolean;
  /** Saved region presets shown as quick choices in the advert scope dropdown. */
  floodScopePresets?: readonly string[];
  /** Persist a new default flood scope for flood adverts; empty string clears it. */
  onChangeFloodScope?: (name: string) => Promise<void>;
}

const HEADER_BUTTON_CLASS =
  'text-muted hover:border-brand-green hover:text-bright-green border-ink-700 inline-flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40';

export function MeshcoreFloodAdvertHeaderButton({
  disabled,
  onSend,
  onSendZeroHop,
  floodScopeSupported = false,
  floodScopeName = null,
  floodScopeKnown = true,
  floodScopePresets = [],
  onChangeFloodScope,
}: Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [sending, setSending] = useState(false);
  const [scopeBusy, setScopeBusy] = useState(false);
  const [customScopeOpen, setCustomScopeOpen] = useState(false);
  const { open, close, toggle, menuId } = useMenuState();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const currentScope = floodScopeKnown
    ? normalizeMeshcoreDefaultFloodScopeName(floodScopeName ?? '')
    : '';
  const currentScopeValid =
    floodScopeKnown && currentScope !== '' && isValidMeshcoreDefaultFloodScopeName(currentScope);
  const hasScopeControl = Boolean(floodScopeSupported && onChangeFloodScope);
  const hasMenu = Boolean(onSendZeroHop ?? hasScopeControl);

  const scopeChoices = useMemo(() => {
    const seen = new Set<string>();
    for (const tag of floodScopePresets) {
      const name = normalizeMeshcoreDefaultFloodScopeName(tag);
      if (isValidMeshcoreDefaultFloodScopeName(name)) seen.add(name);
    }
    if (currentScopeValid) seen.add(currentScope);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [currentScope, currentScopeValid, floodScopePresets]);

  async function handleSend(kind: AdvertKind): Promise<void> {
    const send = kind === 'flood' ? onSend : onSendZeroHop;
    if (!send || disabled || sending || scopeBusy) return;
    setSending(true);
    try {
      await send();
      addToast(
        t(kind === 'flood' ? 'radioPanel.floodAdvertSent' : 'radioPanel.zeroHopAdvertSent'),
        'success',
      );
    } catch (error) {
      const message = errLikeToLogString(error);
      const what = kind === 'flood' ? 'send' : 'zero-hop send';
      console.warn(`mcL0456 [MeshcoreFloodAdvertHeaderButton] ${what} failed ${message}`);
      addToast(t('radioPanel.advertFailed', { message }), 'error');
    } finally {
      setSending(false);
    }
  }

  const applyScope = useCallback(
    async (input: string): Promise<string | null> => {
      if (!onChangeFloodScope) return null;
      const name = normalizeMeshcoreDefaultFloodScopeName(input);
      if (name && !isValidMeshcoreDefaultFloodScopeName(name)) {
        return t('nodeListPanel.advertFloodScopeInvalid');
      }
      if (scopeBusy) return null;
      setScopeBusy(true);
      try {
        await onChangeFloodScope(name);
        addToast(
          name
            ? t('nodeListPanel.advertFloodScopeChanged', { scope: name })
            : t('nodeListPanel.advertFloodScopeCleared'),
          'success',
        );
        return null;
      } catch (error) {
        const message = errLikeToLogString(error);
        console.warn(`mcL1663 [MeshcoreFloodAdvertHeaderButton] change scope failed ${message}`);
        addToast(t('nodeListPanel.advertFloodScopeChangeFailed', { message }), 'error');
        return message;
      } finally {
        setScopeBusy(false);
      }
    },
    [addToast, onChangeFloodScope, scopeBusy, t],
  );

  const menuEntries: MenuEntry[] = [];
  if (hasScopeControl) {
    const scopeItems: MenuItem[] = [
      {
        id: 'flood-advert-scope-none',
        label: t('nodeListPanel.advertFloodScopeNone'),
        checked: currentScopeValid ? false : floodScopeKnown,
        disabled: scopeBusy,
        onSelect: () => {
          void applyScope('');
        },
      },
      ...scopeChoices.map((name): MenuItem => ({
        id: `flood-advert-scope-${name}`,
        label: name,
        checked: currentScopeValid && currentScope === name,
        disabled: scopeBusy,
        onSelect: () => {
          void applyScope(name);
        },
      })),
      {
        id: 'flood-advert-scope-custom',
        label: t('nodeListPanel.advertFloodScopeCustom'),
        disabled: scopeBusy,
        onSelect: () => {
          setCustomScopeOpen(true);
        },
      },
    ];
    menuEntries.push({
      id: 'flood-advert-scope',
      label: t('nodeListPanel.advertFloodScopeGroup'),
      items: scopeItems,
    });
  }
  if (hasScopeControl && onSendZeroHop) menuEntries.push('separator');
  if (onSendZeroHop) {
    menuEntries.push({
      id: 'zero-hop-advert',
      label: t('radioPanel.zeroHopAdvertButton'),
      description: t('nodeListPanel.zeroHopAdvertHint'),
      icon: <RadioTower aria-hidden className="h-4 w-4" size={16} />,
      onSelect: () => {
        void handleSend('zeroHop');
      },
    });
  }

  const floodButtonTitle = disabled
    ? t('nodeListPanel.sendFloodAdvertUnavailable')
    : hasScopeControl
      ? !floodScopeKnown
        ? t('nodeListPanel.sendFloodAdvertScopeUnknown')
        : currentScopeValid
          ? t('nodeListPanel.sendFloodAdvertWithScope', { scope: currentScope })
          : t('nodeListPanel.sendFloodAdvertUnscoped')
      : t('nodeListPanel.sendFloodAdvert');

  // Disabled, the tooltips say why instead of naming an action that cannot run.
  const floodButton = (
    <button
      type="button"
      onClick={() => void handleSend('flood')}
      disabled={disabled || sending || scopeBusy}
      aria-label={t('nodeListPanel.sendFloodAdvert')}
      aria-busy={sending || scopeBusy}
      title={floodButtonTitle}
      className={hasMenu ? `${HEADER_BUTTON_CLASS} rounded-r-none` : HEADER_BUTTON_CLASS}
    >
      <RadioTower
        aria-hidden
        className={`h-3.5 w-3.5 ${sending || scopeBusy ? 'motion-status animate-pulse' : ''}`}
        size={14}
      />
      <span className="hidden xl:inline">{t('radioPanel.floodAdvertButton')}</span>
    </button>
  );
  if (!hasMenu) return floodButton;

  return (
    <>
      <div
        role="group"
        aria-label={t('radioPanel.floodAdvertButton')}
        className="inline-flex shrink-0"
      >
        {floodButton}
        <button
          ref={triggerRef}
          type="button"
          onClick={toggle}
          disabled={disabled || sending || scopeBusy}
          aria-label={t('nodeListPanel.advertOptions')}
          title={t(
            disabled ? 'nodeListPanel.sendFloodAdvertUnavailable' : 'nodeListPanel.advertOptions',
          )}
          {...menuTriggerAria(open, menuId)}
          className={`${HEADER_BUTTON_CLASS} -ml-px rounded-l-none px-1`}
        >
          <ChevronDown aria-hidden className="h-3.5 w-3.5" size={14} />
        </button>
        <Menu
          id={menuId}
          open={open}
          onClose={close}
          anchorRef={triggerRef}
          aria-label={t('nodeListPanel.advertOptions')}
          entries={menuEntries}
        />
      </div>
      {customScopeOpen && (
        <PromptModal
          title={t('nodeListPanel.advertFloodScopeCustomTitle')}
          label={t('nodeListPanel.advertFloodScopeCustomLabel')}
          hint={t('nodeListPanel.advertFloodScopeCustomHint')}
          defaultValue={currentScopeValid ? currentScope : ''}
          placeholder={t('nodeListPanel.advertFloodScopeCustomPlaceholder')}
          confirmLabel={t('nodeListPanel.advertFloodScopeCustomApply')}
          validate={(value) => {
            const name = normalizeMeshcoreDefaultFloodScopeName(value);
            return isValidMeshcoreDefaultFloodScopeName(name)
              ? null
              : t('nodeListPanel.advertFloodScopeInvalid');
          }}
          onSubmit={async (value) => {
            const error = await applyScope(value);
            if (error === null) {
              setCustomScopeOpen(false);
              return undefined;
            }
            return error;
          }}
          onCancel={() => {
            setCustomScopeOpen(false);
          }}
        />
      )}
    </>
  );
}
