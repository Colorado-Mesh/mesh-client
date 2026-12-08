import { useTranslation } from 'react-i18next';

import { useMqttLinkStats } from '../hooks/useMqttLinkStats';
import { summarizeMqttActivity } from '../lib/mqttLinkActivity';
import type { MeshProtocol } from '../lib/types';

/** Live RX/TX publish counts, TLS state, and a zero-RX hint for one MQTT session. */
export function MqttLinkActivity({
  protocol,
  connectionId,
  active,
  expectsInbound,
  compact = false,
}: {
  protocol: MeshProtocol;
  /** MeshCore feed id; omit for the Meshtastic / MeshCom session or the MeshCore chat feed. */
  connectionId?: string;
  active: boolean;
  /** False for publish-only feeds, which never receive and so never warrant the zero-RX hint. */
  expectsInbound: boolean;
  /** Compact single-line variant for per-feed rows (no advisory block). */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { reading } = useMqttLinkStats({ protocol, connectionId, active });
  if (!reading) return null;
  const summary = summarizeMqttActivity(reading.stats, reading.readAt, t, { expectsInbound });
  // Rate charts live on MqttProtocolRateSection (all sessions for the protocol).
  return (
    <div
      className={compact ? 'mt-0.5' : 'space-y-1'}
      data-setting-anchor={compact ? undefined : 'connection.mqtt.activity'}
    >
      <p className={compact ? 'text-muted text-2xs block truncate' : 'text-muted text-xs'}>
        {summary.parts.join(' · ')}
      </p>
      {!compact && summary.zeroRxAdvisory ? (
        <p role="status" className="text-xs text-orange-400">
          {t('connectionPanel.mqttActivity.zeroRxAdvisory')}
        </p>
      ) : null}
    </div>
  );
}
