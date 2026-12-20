import { PARENT_HOVER_ATTR, ZapOff } from 'lucide-react-motion';
import type { KeyboardEvent } from 'react';
import { useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { CONNECTION_HEADER_PULSE_RED_TEXT } from '@/renderer/lib/connectionHeaderStatus';
import { emptyAttentionRecord } from '@/renderer/lib/deviceAttentionAck';
import { IconWarning } from '@/renderer/lib/icons/statusIcons';
import {
  getPendingProtocolSelection,
  subscribePendingProtocolSelection,
} from '@/renderer/lib/protocolSwitchUiStore';
import { PROTOCOL_THEME, RAIL_PROTOCOL_INACTIVE_CLASS } from '@/renderer/lib/protocolTheme';
import { type MeshProtocol, REGISTERED_MESH_PROTOCOLS } from '@/renderer/lib/types';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ProtocolUnreadBadge } from './ProtocolUnreadBadge';

export interface ProtocolSwitcherProps {
  protocol: MeshProtocol;
  /** Per-protocol unread for inactive protocols (Reticulum includes RRC). */
  unreadByProtocol: Record<MeshProtocol, number>;
  /** Per-protocol Connection attention (ZapOff) for inactive protocols. */
  attentionByProtocol?: Record<MeshProtocol, boolean>;
  /** Per-protocol firmware update available (IconWarning), including the active protocol. */
  firmwareUpdateByProtocol?: Record<MeshProtocol, boolean>;
  onProtocolChange: (protocol: MeshProtocol) => void;
  /** Protocols to offer (App → Protocols); defaults to every registered protocol. */
  protocols?: readonly MeshProtocol[];
  /** `vertical` at the top of the rail; `horizontal` in the phone More sheet. */
  orientation?: 'vertical' | 'horizontal';
  /**
   * When true, highlight follows {@link getPendingProtocolSelection} so the rail can paint
   * without waiting for AppContent to re-render the committed protocol.
   */
  followPendingSelection?: boolean;
}

/**
 * Single-select protocol switcher (a radio group drawn as a segmented control, so it reads as one
 * choice rather than three buttons). The rail shows MT / MC / RN with the active protocol's full
 * name under the track; the phone sheet has room for full names on the segments. Arrow keys move
 * and select, like `SegmentedControl`.
 */
export function ProtocolSwitcher({
  protocol,
  unreadByProtocol,
  attentionByProtocol = emptyAttentionRecord(),
  firmwareUpdateByProtocol = emptyAttentionRecord(),
  onProtocolChange,
  protocols = REGISTERED_MESH_PROTOCOLS,
  orientation = 'vertical',
  followPendingSelection = false,
}: ProtocolSwitcherProps) {
  const { t } = useTranslation();
  const vertical = orientation === 'vertical';
  const refs = useRef<Partial<Record<MeshProtocol, HTMLButtonElement | null>>>({});
  const pending = useSyncExternalStore(
    followPendingSelection ? subscribePendingProtocolSelection : () => () => {},
    followPendingSelection ? getPendingProtocolSelection : () => null,
    () => null,
  );
  const effectiveProtocol = followPendingSelection ? (pending ?? protocol) : protocol;

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = protocols.length;
    let next: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (index + 1) % count;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (index - 1 + count) % count;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    if (next === null) return;
    e.preventDefault();
    const target = protocols[next];
    if (!target) return;
    onProtocolChange(target);
    refs.current[target]?.focus();
  };

  const activeTheme = PROTOCOL_THEME[effectiveProtocol];

  return (
    <div
      className={
        vertical
          ? 'flex shrink-0 flex-col items-center gap-1.5'
          : 'flex w-full max-w-full shrink-0 flex-col items-center gap-1.5'
      }
    >
      <div
        role="radiogroup"
        aria-label={t('aria.protocolSwitcher')}
        aria-orientation={orientation}
        className={`bg-app-bg border-ink-800 flex items-center gap-1 rounded-xl border p-1 ${
          vertical ? 'shrink-0 flex-col' : 'max-w-full flex-wrap justify-center'
        }`}
      >
        {protocols.map((proto, index) => {
          const theme = PROTOCOL_THEME[proto];
          const isActive = effectiveProtocol === proto;
          const unread = unreadByProtocol[proto] ?? 0;
          const showUnread = unread > 0 && !isActive;
          const showAttention = attentionByProtocol[proto] && !isActive;
          const showFirmware = firmwareUpdateByProtocol[proto];
          const baseAria = showUnread
            ? t(asAppTranslationKey(theme.ariaSwitchWithUnreadKey), { count: unread })
            : t(asAppTranslationKey(theme.ariaSwitchKey));
          let ariaLabel = baseAria;
          if (showAttention) {
            ariaLabel = t('shell.navBadgeDetail', {
              label: ariaLabel,
              detail: t('shell.section.deviceNeedsAttention'),
            });
          }
          if (showFirmware) {
            ariaLabel = t('shell.navBadgeDetail', {
              label: ariaLabel,
              detail: t('shell.section.firmwareUpdateAvailable'),
            });
          }
          return (
            <button
              key={proto}
              ref={(el) => {
                refs.current[proto] = el;
              }}
              type="button"
              role="radio"
              aria-checked={isActive}
              tabIndex={isActive ? 0 : -1}
              aria-label={ariaLabel}
              title={theme.displayName}
              onClick={() => {
                onProtocolChange(proto);
              }}
              onKeyDown={(e) => {
                handleKeyDown(e, index);
              }}
              className={`text-body relative flex items-center justify-center rounded-[10px] font-medium transition-colors ${
                vertical
                  ? 'h-10 w-10 shrink-0 font-mono'
                  : 'min-h-9 max-w-full min-w-0 flex-initial px-2.5 py-1.5 sm:px-3.5'
              } ${isActive ? theme.railActiveClass : RAIL_PROTOCOL_INACTIVE_CLASS}`}
              {...(showAttention || showFirmware ? { [PARENT_HOVER_ATTR]: '' } : {})}
            >
              <span aria-hidden="true" className={vertical ? undefined : 'truncate'}>
                {vertical ? theme.monogram : theme.displayName}
              </span>
              {showAttention ? (
                <span
                  aria-hidden="true"
                  data-protocol-attention=""
                  className={`absolute -bottom-1 -left-1.5 ${CONNECTION_HEADER_PULSE_RED_TEXT}`}
                >
                  <ZapOff size={12} strokeWidth={2.5} />
                </span>
              ) : null}
              {showFirmware ? (
                <span
                  aria-hidden="true"
                  data-protocol-firmware-update=""
                  className="absolute -top-1 -left-1.5 text-orange-500"
                >
                  <IconWarning className="h-3 w-3 shrink-0" />
                </span>
              ) : null}
              {showUnread && (
                <ProtocolUnreadBadge
                  count={unread}
                  fillClass={theme.unreadBadgeFillClass}
                  positionClass="absolute -top-1.5 -right-2"
                />
              )}
            </button>
          );
        })}
      </div>
      {vertical && (
        // The radio names already carry it; this is for sighted users who do not know the
        // monograms yet.
        <span
          aria-hidden="true"
          className={`text-2xs max-w-full truncate font-medium ${activeTheme.nameTextClass}`}
        >
          {activeTheme.displayName}
        </span>
      )}
    </div>
  );
}
