import type { TFunction } from 'i18next';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ConnectionDebugCaptureStatus } from '@/shared/connectionDebugCapture';
import type {
  ConnectionPreflightReport,
  ConnectionPreflightResult,
  PreflightCheck,
  PreflightCheckId,
  PreflightStatus,
  PreflightTransport,
} from '@/shared/connectionPreflight';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import {
  buildConnectionDiscordSummary,
  diagnoseConnection,
  type TroubleshooterFinding,
} from '../lib/connectionTroubleshooter';
import { writeClipboardText } from '../lib/writeClipboardText';
import type { ProtocolConnectionDiagnostics } from '../stores/connectionDiagnosticsStore';
import { buttonClassName } from './ui/Button';

/** Where the read-only host checks point: the last connection target for this protocol. */
export interface ConnectionPreflightTarget {
  transport: PreflightTransport;
  host?: string;
  port?: number;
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
  mdns_resolve: 'connectionTroubleshooter.checks.mdnsResolve',
  tcp_port: 'connectionTroubleshooter.checks.tcpPort',
  tcp_sibling_ports: 'connectionTroubleshooter.checks.tcpSiblingPorts',
  udp_port_bind: 'connectionTroubleshooter.checks.udpPortBind',
  ble_adapter: 'connectionTroubleshooter.checks.bleAdapter',
};

const STATUS_KEYS: Record<PreflightStatus, string> = {
  ok: 'connectionTroubleshooter.status.ok',
  warn: 'connectionTroubleshooter.status.warn',
  fail: 'connectionTroubleshooter.status.fail',
  skipped: 'connectionTroubleshooter.status.skipped',
};

function findingTitle(t: TFunction, f: TroubleshooterFinding): string {
  return f.id === 'sibling_port_open' ? t(f.titleKey, { ports: f.detail ?? '' }) : t(f.titleKey);
}

function checkLine(t: TFunction, c: PreflightCheck): string {
  const status = t(STATUS_KEYS[c.status]);
  const label = t(CHECK_LABEL_KEYS[c.id]);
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
  const [capture, setCapture] = useState<ConnectionDebugCaptureStatus | null>(null);
  const [captureFailed, setCaptureFailed] = useState(false);
  const [runId, setRunId] = useState(0);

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

  useEffect(() => {
    let cancelled = false;
    void (async (): Promise<void> => {
      try {
        const status = await window.electronAPI.log.getConnectionDebugCaptureStatus();
        if (!cancelled) setCapture(status);
      } catch (err) {
        console.debug(
          '[renderer/components/ConnectionTroubleshooterModal] capture status failed:',
          err,
        );
        if (!cancelled) setCapture(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const startCapture = useCallback(async (): Promise<void> => {
    setCaptureFailed(false);
    try {
      setCapture(await window.electronAPI.log.startConnectionDebugCapture());
    } catch (err) {
      console.debug(
        '[renderer/components/ConnectionTroubleshooterModal] start capture failed:',
        err,
      );
      setCaptureFailed(true);
    }
  }, []);

  const rerunChecks = useCallback((): void => {
    setPreflightState('running');
    setRunId((n) => n + 1);
  }, []);

  const findings = diagnoseConnection({ diagnostics, connected, preflight });

  const copySummary = useCallback(async (): Promise<void> => {
    const text = buildConnectionDiscordSummary({
      protocol,
      connected,
      diagnostics,
      findings,
      preflight,
      nowMs: Date.now(),
      appVersion,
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
  }, [protocol, connected, diagnostics, findings, preflight, appVersion]);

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
                  <p className="text-ink-200 text-sm font-medium">{findingTitle(t, f)}</p>
                  <p className="text-ink-400 mt-1 text-sm">{t(f.fixKey)}</p>
                </li>
              ))}
            </ul>
          )}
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
