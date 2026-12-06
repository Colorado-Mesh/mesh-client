import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshProtocol } from '@/shared/meshProtocol';

import { diagnoseConnection } from '../lib/connectionTroubleshooter';
import {
  selectProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '../stores/connectionDiagnosticsStore';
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
 * in-memory trace and reconnect state. It renders nothing when there is no cause, so healthy
 * connections see no change. "Troubleshoot" opens the on-demand modal with host checks.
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
  const [open, setOpen] = useState(false);
  const findings = useMemo(
    () => diagnoseConnection({ diagnostics, connected }),
    [diagnostics, connected],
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

  // Connected with no cause: stay out of the way. Disconnected always offers the checks.
  if (connected && !top && !open) return null;

  const headingId = `connection-troubleshooter-card-${protocol}`;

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
                ? t(top.titleKey, top.id === 'sibling_port_open' ? { ports: top.detail ?? '' } : {})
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
          </div>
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
        </section>
      ) : null}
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
