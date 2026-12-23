import type { ReactNode } from 'react';

import type { MQTTStatus } from '../lib/types';
import { CHECKBOX_CLASS } from './ui/formClasses';

function statusDotClass(status: MQTTStatus): string {
  switch (status) {
    case 'connected':
      return 'bg-green-500';
    case 'connecting':
      return 'bg-orange-400';
    case 'error':
      return 'bg-red-500';
    default:
      return 'bg-ink-600';
  }
}

export interface MqttBrokerRowLabels {
  connectAria: string;
  cancelAria: string;
  disconnectAria: string;
  reconnectAria: string;
  editAria: string;
  enabledAria: string;
  deleteAria: string;
  connect: string;
  cancel: string;
  disconnect: string;
  reconnect: string;
  edit: string;
  autoConnect: string;
  deleteLabel: string;
}

export interface MqttBrokerRowProps {
  name: string;
  /** Role badge text (Chat / Feed). */
  roleLabel: string;
  status: MQTTStatus;
  statusLabel: string;
  /** `host:port`. */
  endpoint: string;
  topic: string;
  enabled: boolean;
  /** Disable actions while this row is being reset/replaced. */
  disabled?: boolean;
  /** Live session has unsaved setting edits, so offer Reconnect. */
  dirty?: boolean;
  /** Inline editor is open under this row (Meshtastic publish-only feeds). */
  editExpanded?: boolean;
  /** Optional per-row live session readout (MeshCore analyzer feeds). */
  activity?: ReactNode;
  /** Inline editor under the row (Meshtastic publish-only feeds). */
  children?: ReactNode;
  labels: MqttBrokerRowLabels;
  onConnect: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
  onReconnect: () => void;
  onEdit: () => void;
  onToggleEnabled: (next: boolean) => void;
  onDelete?: () => void;
}

/**
 * One MQTT broker connection row shared by the MeshCore broker list and the Meshtastic
 * publish-only feed list, so status, actions, and auto-connect stay in the same order.
 */
export function MqttBrokerRow({
  name,
  roleLabel,
  status,
  statusLabel,
  endpoint,
  topic,
  enabled,
  disabled = false,
  dirty = false,
  editExpanded,
  activity,
  children,
  labels,
  onConnect,
  onCancel,
  onDisconnect,
  onReconnect,
  onEdit,
  onToggleEnabled,
  onDelete,
}: MqttBrokerRowProps) {
  return (
    <li className="space-y-1.5">
      <div className="border-ink-700 bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5">
        {/* The minimum width sends the actions to their own line on a phone. */}
        <span className="flex min-w-[10rem] flex-1 items-start gap-2">
          <span
            aria-hidden
            className={`mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full ${statusDotClass(status)}`}
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <span
                className={`truncate ${status === 'disconnected' ? 'text-muted' : 'text-ink-200'}`}
              >
                {name}
              </span>
              <span className="border-ink-600 text-muted rounded-badge text-2xs border px-1.5">
                {roleLabel}
              </span>
              <span className="text-muted text-2xs">{statusLabel}</span>
            </span>
            <span className="text-muted text-2xs mt-0.5 block truncate">
              {endpoint} · {topic}
            </span>
            {activity}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-3">
          {status === 'connecting' ? (
            <button
              type="button"
              disabled={disabled}
              className="text-xs text-orange-400 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={labels.cancelAria}
              onClick={onCancel}
            >
              {labels.cancel}
            </button>
          ) : status === 'connected' ? (
            <>
              {dirty ? (
                <button
                  type="button"
                  disabled={disabled}
                  className="text-xs text-sky-400 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label={labels.reconnectAria}
                  onClick={onReconnect}
                >
                  {labels.reconnect}
                </button>
              ) : null}
              <button
                type="button"
                disabled={disabled}
                className="text-xs text-orange-400 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={labels.disconnectAria}
                onClick={onDisconnect}
              >
                {labels.disconnect}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={disabled}
              className="text-xs text-green-400 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={labels.connectAria}
              onClick={onConnect}
            >
              {labels.connect}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            className="text-xs text-sky-400 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={labels.editAria}
            aria-expanded={editExpanded}
            onClick={onEdit}
          >
            {labels.edit}
          </button>
          <label className="text-ink-300 flex cursor-pointer items-center gap-1 text-xs has-disabled:cursor-not-allowed has-disabled:opacity-60">
            <input
              type="checkbox"
              disabled={disabled}
              checked={enabled}
              aria-label={labels.enabledAria}
              onChange={(e) => {
                onToggleEnabled(e.target.checked);
              }}
              className={CHECKBOX_CLASS}
            />
            {labels.autoConnect}
          </label>
          {onDelete ? (
            <button
              type="button"
              disabled={disabled}
              className="text-xs text-red-400 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={labels.deleteAria}
              onClick={onDelete}
            >
              {labels.deleteLabel}
            </button>
          ) : null}
        </span>
      </div>
      {children}
    </li>
  );
}
