/* eslint-disable react-hooks/set-state-in-effect -- clear counters when inactive; async IPC poll updates state */
import { useEffect, useState } from 'react';

import type { MqttLinkStatsSnapshot } from '../../shared/mqttLinkStats';
import { MQTT_LINK_STATS_POLL_MS } from '../lib/timeConstants';
import type { MeshProtocol } from '../lib/types';

export interface MqttLinkStatsReading {
  stats: MqttLinkStatsSnapshot;
  /** Wall time the snapshot was read; ages are computed against this, not render time. */
  readAt: number;
}

/**
 * Poll one MQTT session's publish counters from main while `active` (broker connected or
 * connecting). Returns null when idle or when main has no session for that protocol/feed.
 */
export function useMqttLinkStats(opts: {
  protocol: MeshProtocol;
  connectionId?: string;
  active: boolean;
}): MqttLinkStatsReading | null {
  const { protocol, connectionId, active } = opts;
  const [snapshot, setSnapshot] = useState<MqttLinkStatsReading | null>(null);

  useEffect(() => {
    if (!active) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    const read = async () => {
      try {
        const next = await window.electronAPI.mqtt.getLinkStats(protocol, connectionId);
        if (!cancelled) setSnapshot(next ? { stats: next, readAt: Date.now() } : null);
      } catch (err) {
        console.debug(
          '[useMqttLinkStats] read failed:',
          err instanceof Error ? err.message : String(err),
        );
        if (!cancelled) setSnapshot(null);
      }
    };
    void read();
    const timer = setInterval(() => {
      void read();
    }, MQTT_LINK_STATS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [active, protocol, connectionId]);

  return active ? snapshot : null;
}
