import type { MqttLinkStatsSnapshot } from '../../shared/mqttLinkStats';
import { formatRelativeOrIsoDate } from './formatRelativeOrIsoDate';
import { MQTT_LINK_STATS_ADVISORY_MS } from './timeConstants';
import type { Translate } from './translateTypes';

export interface MqttActivitySummary {
  /** Short detail parts (counts, TLS, last message), in display order. */
  parts: string[];
  /**
   * Connected for a while with zero inbound publishes on a session that should receive traffic:
   * usually a wrong topic prefix, broker ACL, or an idle region — worth a hint, never an error.
   */
  zeroRxAdvisory: boolean;
}

/**
 * Summarize a session's publish counters for the Connection panel.
 * `expectsInbound` is false for publish-only feeds (MeshCore analyzer), which never receive.
 */
export function summarizeMqttActivity(
  snap: MqttLinkStatsSnapshot,
  now: number,
  t: Translate,
  opts: { expectsInbound: boolean },
): MqttActivitySummary {
  const parts: string[] = [
    t('connectionPanel.mqttActivity.rx', { count: snap.rxPublishes }),
    t('connectionPanel.mqttActivity.tx', { count: snap.txPublishes }),
    snap.tls ? t('connectionPanel.mqttActivity.tlsOn') : t('connectionPanel.mqttActivity.tlsOff'),
  ];
  if (snap.lastRxAt != null) {
    parts.push(
      t('connectionPanel.mqttActivity.lastRx', {
        when: formatRelativeOrIsoDate(snap.lastRxAt, t),
      }),
    );
  }
  const connectedFor = snap.connectedAt == null ? 0 : now - snap.connectedAt;
  const zeroRxAdvisory =
    opts.expectsInbound &&
    snap.connectedAt != null &&
    snap.rxPublishes === 0 &&
    connectedFor >= MQTT_LINK_STATS_ADVISORY_MS;
  return { parts, zeroRxAdvisory };
}
