import { useTranslation } from 'react-i18next';

import { useMqttLinkStats } from '../hooks/useMqttLinkStats';
import { summarizeMqttActivity } from '../lib/mqttLinkActivity';
import type { MeshProtocol } from '../lib/types';
import { MqttRateChart } from './charts/MqttRateChart';
import { PersistedCollapsible } from './ui/PersistedCollapsible';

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
  const { reading, rateSamples } = useMqttLinkStats({ protocol, connectionId, active });
  if (!reading) return null;
  const summary = summarizeMqttActivity(reading.stats, reading.readAt, t, { expectsInbound });
  // Compact feed rows stay a single line; the rate chart is the full activity block only.
  const showRate = !compact && rateSamples.length > 0;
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
      {showRate ? (
        <PersistedCollapsible
          sectionId="mqtt.rate"
          title={t('charts.mqttRateTitle')}
          className="mt-1"
        >
          <MqttRateChart samples={rateSamples} />
        </PersistedCollapsible>
      ) : null}
    </div>
  );
}
