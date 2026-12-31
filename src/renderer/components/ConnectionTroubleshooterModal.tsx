import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Translate } from '@/renderer/lib/translateTypes';
import type {
  ConnectionPreflightReport,
  ConnectionPreflightResult,
  PreflightCheck,
  PreflightCheckId,
  PreflightStatus,
  PreflightTransport,
} from '@/shared/connectionPreflight';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { useConnectionDebugCapture } from '../hooks/useConnectionDebugCapture';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { useTroubleshooterActions } from '../hooks/useTroubleshooterActions';
import {
  collectConnectionHostContext,
  type ConnectionHostContext,
} from '../lib/connectionHostContext';
import {
  actionDetail,
  actionForFinding,
  buildConnectionDiscordSummary,
  diagnoseConnection,
  findingTitleParams,
  type TroubleshooterFinding,
} from '../lib/connectionTroubleshooter';
import { asAppTranslationKey } from '../lib/i18nKeys';
import { LOG_ANALYZER_CATEGORY_LABEL_KEYS } from '../lib/logAnalyzerI18n';
import { requestOpenTroubleshoot } from '../lib/openTroubleshootRequest';
import { writeClipboardText } from '../lib/writeClipboardText';
import type { ProtocolConnectionDiagnostics } from '../stores/connectionDiagnosticsStore';
import { ConnectionFindingAction } from './ConnectionFindingAction';
import { buttonClassName } from './ui/Button';

/** Where the read-only host checks point: the last connection target for this protocol. */
export interface ConnectionPreflightTarget {
  transport: PreflightTransport;
  host?: string;
  port?: number;
  /** Saved BLE peripheral id, for the Windows pair-state check. */
  peripheralId?: string;
}

export interface ConnectionTroubleshooterModalProps {
  protocol: MeshProtocol;
  connected: boolean;
  diagnostics: ProtocolConnectionDiagnostics;
  target: ConnectionPreflightTarget | null;
  appVersion?: string;
  onClose: () => void;
}

const CHECK_LABEL_KEYS: Record<PreflightCheckId, string> = {
  serial_device_access: 'connectionTroubleshooter.checks.serialDeviceAccess',
  serial_group_membership: 'connectionTroubleshooter.checks.serialGroupMembership',
  mdns_resolve: 'connectionTroubleshooter.checks.mdnsResolve',
  tcp_subnet: 'connectionTroubleshooter.checks.tcpSubnet',
  tcp_port: 'connectionTroubleshooter.checks.tcpPort',
  tcp_sibling_ports: 'connectionTroubleshooter.checks.tcpSiblingPorts',
  udp_port_bind: 'connectionTroubleshooter.checks.udpPortBind',
  ble_adapter: 'connectionTroubleshooter.checks.bleAdapter',
  ble_dbus: 'connectionTroubleshooter.checks.bleDbus',
};

const STATUS_KEYS: Record<PreflightStatus, string> = {
  ok: 'connectionTroubleshooter.status.ok',
  warn: 'connectionTroubleshooter.status.warn',
  fail: 'connectionTroubleshooter.status.fail',
  skipped: 'connectionTroubleshooter.status.skipped',
};

function checkLine(t: Translate, c: PreflightCheck): string {
  const status = t(asAppTranslationKey(STATUS_KEYS[c.status]));
  const label = t(asAppTranslationKey(CHECK_LABEL_KEYS[c.id]));
  return c.detail ? `${label}: ${status} (${c.detail})` : `${label}: ${status}`;
}

/**
 * On-demand troubleshooter. Runs the read-only host preflight once on open (and on "Run checks
 * again"), lists likely causes, and copies a Discord-ready summary. Escape or Close dismisses.
 */
export function ConnectionTroubleshooterModal({
  protocol,
  connected,
  diagnostics,
  target,
  appVersion,
  onClose,
}: ConnectionTroubleshooterModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [preflight, setPreflight] = useState<ConnectionPreflightReport | null>(null);
  const [preflightState, setPreflightState] = useState<'idle' | 'running' | 'unavailable'>(
    target ? 'running' : 'idle',
  );
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const { capture, failed: captureFailed, start: startCapture } = useConnectionDebugCapture();
  const [runId, setRunId] = useState(0);
  const [checkedHost, setHost] = useState<ConnectionHostContext | null>(null);
  const host = checkedHost?.protocol === protocol ? checkedHost : null;
  const [actionFailed, setActionFailed] = useState(false);
  const actions = useTroubleshooterActions(protocol);

  useModalFocusTrap(panelRef, onClose);

  // Primitive target fields keep the effect from re-running when the parent re-renders with an
  // equal-but-new target object.
  const targetTransport = target?.transport;
  const targetHost = target?.host;
  const targetPort = target?.port;
  const hasTarget = targetTransport !== undefined;

  useEffect(() => {
    if (!targetTransport) return undefined;
    let cancelled = false;
    const run = async (): Promise<void> => {
      let result: ConnectionPreflightResult;
      try {
        result = await window.electronAPI.connectionPreflight.runPreflight({
          protocol,
          transport: targetTransport,
          host: targetHost,
          port: targetPort,
        });
      } catch (err) {
        console.debug(
          '[renderer/components/ConnectionTroubleshooterModal] preflight IPC failed:',
          err,
        );
        result = { ok: false, error: 'failed' };
      }
      if (cancelled) return;
      if (result.ok) {
        setPreflight(result.report);
        setPreflightState('idle');
      } else {
        setPreflight(null);
        setPreflightState('unavailable');
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [protocol, targetTransport, targetHost, targetPort, runId]);

  const targetPeripheralId = target?.peripheralId;
  useEffect(() => {
    let cancelled = false;
    void collectConnectionHostContext({
      protocol,
      transport: targetTransport ?? null,
      platform: window.electronAPI.getPlatform(),
      peripheralId: targetPeripheralId,
    }).then((ctx) => {
      if (!cancelled) setHost(ctx);
    });
    return () => {
      cancelled = true;
    };
  }, [protocol, targetTransport, targetPeripheralId, runId]);

  const rerunChecks = useCallback((): void => {
    setPreflightState('running');
    setRunId((n) => n + 1);
  }, []);

  const findings = diagnoseConnection({ diagnostics, connected, preflight, host });

  const runAction = useCallback(
    async (finding: TroubleshooterFinding): Promise<void> => {
      const id = actionForFinding(finding, protocol);
      const handler = id ? actions[id] : undefined;
      if (!handler) return;
      setActionFailed(false);
      try {
        await handler(actionDetail(finding), finding.peripheralId);
      } catch (err) {
        console.debug('[renderer/components/ConnectionTroubleshooterModal] action failed:', err);
        setActionFailed(true);
      }
    },
    [actions, protocol],
  );

  const copySummary = useCallback(async (): Promise<void> => {
    const text = buildConnectionDiscordSummary({
      protocol,
      connected,
      diagnostics,
      findings,
      preflight,
      nowMs: Date.now(),
      appVersion,
      capture,
      host,
    });
    try {
      await writeClipboardText(text);
      setCopyStatus('copied');
    } catch (err) {
      console.debug(
        '[renderer/components/ConnectionTroubleshooterModal] copy summary failed:',
        err,
      );
      setCopyStatus('failed');
    }
  }, [protocol, connected, diagnostics, findings, preflight, appVersion, capture, host]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 max-h-[85vh] w-full max-w-lg space-y-4 overflow-y-auto border p-6"
      >
        <h3 id={titleId} className="text-ink-200 text-lg font-semibold">
          {t('connectionTroubleshooter.modalTitle')}
        </h3>
        <p className="text-ink-400 text-sm">{t('connectionTroubleshooter.modalIntro')}</p>

        <section aria-labelledby={`${titleId}-causes`} className="space-y-2">
          <h4 id={`${titleId}-causes`} className="text-ink-200 text-sm font-semibold">
            {t('connectionTroubleshooter.causesHeading')}
          </h4>
          {findings.length === 0 ? (
            <p className="text-ink-400 text-sm">{t('connectionTroubleshooter.noCauses')}</p>
          ) : (
            <ul className="space-y-2">
              {findings.map((f) => (
                <li key={f.id} className="border-ink-700 rounded-card border p-3">
                  <p className="text-ink-200 text-sm font-medium">
                    {t(asAppTranslationKey(f.titleKey), findingTitleParams(f))}
                  </p>
                  <p className="text-ink-400 mt-1 text-sm">{t(asAppTranslationKey(f.fixKey))}</p>
                  <ConnectionFindingAction
                    finding={f}
                    protocol={protocol}
                    actions={actions}
                    onRun={() => void runAction(f)}
                  />
                </li>
              ))}
            </ul>
          )}
          {actionFailed ? (
            <p role="alert" className="text-ink-400 text-sm">
              {t('connectionTroubleshooter.actionFailed')}
            </p>
          ) : null}
          {host && (host.logErrors > 0 || host.logWarnings > 0) ? (
            <div className="space-y-2">
              <p className="text-ink-400 text-sm">
                {t('connectionTroubleshooter.host.logSummary', {
                  errors: host.logErrors,
                  warnings: host.logWarnings,
                })}
              </p>
              {host.logCategoryIds.length > 0 ? (
                <p className="text-ink-400 text-sm">
                  {t('connectionTroubleshooter.host.logCategories', {
                    categories: host.logCategoryIds
                      .slice(0, 3)
                      .map((id) => {
                        const key = LOG_ANALYZER_CATEGORY_LABEL_KEYS[id];
                        return key ? t(asAppTranslationKey(key)) : id;
                      })
                      .join(', '),
                  })}
                </p>
              ) : null}
              <button
                type="button"
                className={buttonClassName('secondary')}
                onClick={() => {
                  onClose();
                  requestOpenTroubleshoot({ tab: 'now', protocol });
                }}
                aria-label={t('connectionTroubleshooter.host.openFindingsAria')}
              >
                {t('connectionTroubleshooter.host.openFindings')}
              </button>
            </div>
          ) : null}
          {host && host.snapshotWarningCodes.length > 0 ? (
            <p className="text-ink-400 text-sm">
              {t('connectionTroubleshooter.host.snapshotWarnings', {
                count: host.snapshotWarningCodes.length,
              })}
            </p>
          ) : null}
        </section>

        <section aria-labelledby={`${titleId}-capture`} className="space-y-2">
          <h4 id={`${titleId}-capture`} className="text-ink-200 text-sm font-semibold">
            {t('connectionTroubleshooter.capture.heading')}
          </h4>
          <p className="text-ink-400 text-sm">
            {capture?.active && capture.untilMs
              ? t('connectionTroubleshooter.capture.active', {
                  time: new Date(capture.untilMs).toLocaleTimeString(),
                })
              : capture && capture.linesCaptured > 0
                ? t('connectionTroubleshooter.capture.done', { count: capture.linesCaptured })
                : t('connectionTroubleshooter.capture.idle')}
          </p>
          <button
            type="button"
            className={buttonClassName('secondary')}
            onClick={() => void startCapture()}
            aria-label={t('connectionTroubleshooter.capture.startAria')}
          >
            {t('connectionTroubleshooter.capture.start')}
          </button>
          {captureFailed ? (
            <p role="alert" className="text-ink-400 text-sm">
              {t('connectionTroubleshooter.capture.failed')}
            </p>
          ) : null}
        </section>

        <section aria-labelledby={`${titleId}-report`} className="space-y-2">
          <h4 id={`${titleId}-report`} className="text-ink-200 text-sm font-semibold">
            {t('connectionTroubleshooter.report.heading')}
          </h4>
          <ol className="text-ink-300 list-decimal space-y-1 pl-5 text-sm">
            <li>{t('connectionTroubleshooter.report.stepCapture')}</li>
            <li>{t('connectionTroubleshooter.report.stepReproduce')}</li>
            <li>{t('connectionTroubleshooter.report.stepExport')}</li>
            <li>{t('connectionTroubleshooter.report.stepAttach')}</li>
          </ol>
        </section>

        <section aria-labelledby={`${titleId}-checks`} className="space-y-2">
          <h4 id={`${titleId}-checks`} className="text-ink-200 text-sm font-semibold">
            {t('connectionTroubleshooter.checksHeading')}
          </h4>
          {preflightState === 'running' ? (
            <p role="status" className="text-ink-400 text-sm">
              {t('connectionTroubleshooter.running')}
            </p>
          ) : null}
          {preflightState === 'unavailable' ? (
            <p className="text-ink-400 text-sm">
              {t('connectionTroubleshooter.preflightUnavailable')}
            </p>
          ) : null}
          {!hasTarget ? (
            <p className="text-ink-400 text-sm">{t('connectionTroubleshooter.noTarget')}</p>
          ) : null}
          {preflight ? (
            <ul className="text-ink-300 space-y-1 text-sm">
              {preflight.checks.map((c) => (
                <li key={c.id}>{checkLine(t, c)}</li>
              ))}
            </ul>
          ) : null}
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonClassName('secondary')}
            onClick={rerunChecks}
            disabled={!hasTarget || preflightState === 'running'}
            aria-label={t('connectionTroubleshooter.runChecksAria')}
          >
            {t('connectionTroubleshooter.runChecks')}
          </button>
          <button
            type="button"
            className={buttonClassName('primary')}
            onClick={() => {
              setCopyStatus('idle');
              void copySummary();
            }}
            aria-label={t('connectionTroubleshooter.copySummaryAria')}
          >
            {t('connectionTroubleshooter.copySummary')}
          </button>
          <button
            type="button"
            className={buttonClassName('ghost')}
            onClick={onClose}
            aria-label={t('connectionTroubleshooter.closeAria')}
          >
            {t('connectionTroubleshooter.close')}
          </button>
        </div>
        <p role="status" aria-live="polite" className="text-ink-400 min-h-5 text-xs">
          {copyStatus === 'copied' ? t('connectionTroubleshooter.copied') : null}
          {copyStatus === 'failed' ? t('connectionTroubleshooter.copyFailed') : null}
        </p>
      </div>
    </div>
  );
}
