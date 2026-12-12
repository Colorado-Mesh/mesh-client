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
import { requestOpenTroubleshoot } from '../lib/openTroubleshootRequest';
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
 * While connected with no cause only the compact "Troubleshoot" entry shows, so healthy
 * connections stay quiet. "Troubleshoot" opens the on-demand modal with host checks.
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
  const [host, setHost] = useState<ConnectionHostContext | null>(null);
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
  // Attempt X of N while the shared runner is retrying (and not yet exhausted).
  const reconnectLine =
    reconnect && !reconnect.exhaustedReason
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
      await handler(actionDetail(top));
    } catch (err) {
      console.debug('[renderer/components/ConnectionTroubleshooterCard] action failed:', err);
      setActionFailed(true);
    }
  }, [top, protocol, actions]);

  const headingId = `connection-troubleshooter-card-${protocol}`;
  const openButton = (
    <div className="flex flex-wrap justify-end gap-2">
      <button
        type="button"
        className={buttonClassName('ghost')}
        onClick={() => {
          requestOpenTroubleshoot({ tab: 'now', protocol });
        }}
        aria-label={t('help.openInTroubleshoot')}
      >
        {t('help.openInTroubleshoot')}
      </button>
      <button
        type="button"
        className={buttonClassName(connected && !top ? 'ghost' : 'secondary')}
        onClick={() => {
          setOpen(true);
        }}
        aria-label={t('connectionTroubleshooter.openAria')}
      >
        {t('connectionTroubleshooter.open')}
      </button>
    </div>
  );

  return (
    <>
      {!connected || top ? (
        <section
          aria-labelledby={headingId}
          className="border-ink-700 rounded-card flex flex-wrap items-start justify-between gap-3 border p-3"
        >
          <div className="min-w-0 space-y-1">
            <h3 id={headingId} className="text-ink-200 text-sm font-semibold">
              {top
                ? t(top.titleKey, findingTitleParams(top))
                : t('connectionTroubleshooter.idleTitle')}
            </h3>
            <p className="text-ink-400 text-sm">
              {top ? t(top.fixKey) : t('connectionTroubleshooter.idleBody')}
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
          {openButton}
        </section>
      ) : (
        <div className="flex justify-end">{openButton}</div>
      )}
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
