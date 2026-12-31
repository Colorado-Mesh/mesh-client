import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshProtocol } from '@/shared/meshProtocol';

import { useTroubleshooterActions } from '../hooks/useTroubleshooterActions';
import {
  collectConnectionHostContext,
  type ConnectionHostContext,
} from '../lib/connectionHostContext';
import {
  actionDetail,
  actionForFinding,
  diagnoseConnection,
  findingTitleParams,
} from '../lib/connectionTroubleshooter';
import { registerConnectionTroubleshooterModalClose } from '../lib/connectionTroubleshooterModalClose';
import { asAppTranslationKey } from '../lib/i18nKeys';
import {
  selectProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '../stores/connectionDiagnosticsStore';
import { ConnectionFindingAction } from './ConnectionFindingAction';
import {
  type ConnectionPreflightTarget,
  ConnectionTroubleshooterModal,
} from './ConnectionTroubleshooterModal';
import { buttonClassName } from './ui/Button';

export interface ConnectionTroubleshooterCardProps {
  protocol: MeshProtocol;
  connected: boolean;
  /** Last connection target for read-only host checks; null when the protocol has none yet. */
  target: ConnectionPreflightTarget | null;
  appVersion?: string;
}

/**
 * Inline root-cause card for the connection panel. Shows the most severe likely cause from the
 * in-memory trace, reconnect state, and host facts, with a one-click fix when the app can do it.
 * Always uses the same bordered card chrome as the rest of Connection; when connected with no
 * cause the title is "Connection Troubleshooter" and Open launches the host-checks modal.
 */
export function ConnectionTroubleshooterCard({
  protocol,
  connected,
  target,
  appVersion,
}: ConnectionTroubleshooterCardProps) {
  const { t } = useTranslation();
  const diagnostics = useConnectionDiagnosticsStore((s) =>
    selectProtocolConnectionDiagnostics(s, protocol),
  );
  const actions = useTroubleshooterActions(protocol);
  const [open, setOpen] = useState(false);
  const [checkedHost, setHost] = useState<ConnectionHostContext | null>(null);
  const host = checkedHost?.protocol === protocol ? checkedHost : null;
  const [actionFailed, setActionFailed] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    return registerConnectionTroubleshooterModalClose(() => {
      setOpen(false);
    });
  }, [open]);

  // Host facts are only worth reading while there is a problem to explain.
  const targetTransport = target?.transport ?? null;
  const targetPeripheralId = target?.peripheralId;
  // Serial/network host facts are cheap local reads, so they run up front; BLE facts talk to the
  // adapter (coexistence, WinRT pair state), so they wait until a failure or reconnect exists.
  const hasProblemToExplain =
    targetTransport !== 'ble' || diagnostics.lastFailure !== null || diagnostics.reconnect !== null;
  useEffect(() => {
    if (connected || !hasProblemToExplain) return undefined;
    let cancelled = false;
    void collectConnectionHostContext({
      protocol,
      transport: targetTransport,
      platform: window.electronAPI.getPlatform(),
      peripheralId: targetPeripheralId,
    }).then((ctx) => {
      if (!cancelled) setHost(ctx);
    });
    return () => {
      cancelled = true;
    };
  }, [protocol, connected, hasProblemToExplain, targetTransport, targetPeripheralId]);

  const findings = useMemo(
    () => diagnoseConnection({ diagnostics, connected, host: connected ? null : host }),
    [diagnostics, connected, host],
  );
  const top = findings[0];
  const reconnect = diagnostics.reconnect;
  // Attempt X of N while the shared runner is retrying. Hide once the radio is up so a
  // leftover progress record cannot contradict Configured / Disconnect on the same panel.
  const reconnectLine =
    !connected && reconnect && !reconnect.exhaustedReason
      ? t('connectionTroubleshooter.reconnect.attempt', {
          attempt: reconnect.attempt,
          max: reconnect.maxAttempts,
        })
      : null;

  const runTopAction = useCallback(async (): Promise<void> => {
    if (!top) return;
    const id = actionForFinding(top, protocol);
    const handler = id ? actions[id] : undefined;
    if (!handler) return;
    setActionFailed(false);
    try {
      await handler(actionDetail(top), top.peripheralId);
    } catch (err) {
      console.debug('[renderer/components/ConnectionTroubleshooterCard] action failed:', err);
      setActionFailed(true);
    }
  }, [top, protocol, actions]);

  const headingId = `connection-troubleshooter-card-${protocol}`;
  const title = top
    ? t(asAppTranslationKey(top.titleKey), findingTitleParams(top))
    : connected
      ? t('connectionTroubleshooter.cardTitle')
      : t('connectionTroubleshooter.idleTitle');

  return (
    <>
      <section
        aria-labelledby={headingId}
        className="border-ink-700 rounded-card flex flex-wrap items-start justify-between gap-3 border p-3"
      >
        <div className="min-w-0 space-y-1">
          <h3 id={headingId} className="text-ink-200 text-sm font-semibold">
            {title}
          </h3>
          <p className="text-ink-400 text-sm">
            {top ? t(asAppTranslationKey(top.fixKey)) : t('connectionTroubleshooter.idleBody')}
          </p>
          {reconnectLine ? (
            <p role="status" className="text-ink-300 text-sm">
              {reconnectLine}
            </p>
          ) : null}
          {top ? (
            <ConnectionFindingAction
              finding={top}
              protocol={protocol}
              actions={actions}
              onRun={() => void runTopAction()}
            />
          ) : null}
          {actionFailed ? (
            <p role="alert" className="text-ink-400 text-sm">
              {t('connectionTroubleshooter.actionFailed')}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={buttonClassName('secondary')}
            onClick={() => {
              setOpen(true);
            }}
            aria-label={t('connectionTroubleshooter.openAria')}
          >
            {t('connectionTroubleshooter.open')}
          </button>
        </div>
      </section>
      {open ? (
        <ConnectionTroubleshooterModal
          protocol={protocol}
          connected={connected}
          diagnostics={diagnostics}
          target={target}
          appVersion={appVersion}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
