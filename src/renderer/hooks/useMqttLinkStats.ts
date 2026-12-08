/* eslint-disable react-hooks/set-state-in-effect -- clear counters when inactive; async IPC poll updates state */
import { useEffect, useRef, useState } from 'react';

import type { MqttLinkStatsSnapshot } from '../../shared/mqttLinkStats';
import {
  MQTT_RATE_MAX_SAMPLES,
  type MqttCounterSample,
  type MqttRatePoint,
  nextMqttRateStep,
  pushCappedSample,
  type RingSample,
} from '../lib/charts';
import { MQTT_LINK_STATS_POLL_MS } from '../lib/timeConstants';
import type { MeshProtocol } from '../lib/types';

export interface MqttLinkStatsReading {
  stats: MqttLinkStatsSnapshot;
  /** Wall time the snapshot was read; ages are computed against this, not render time. */
  readAt: number;
}

export interface MqttLinkStatsModel {
  reading: MqttLinkStatsReading | null;
  /** Per-minute RX/TX deltas since the previous poll. Empty until a second reading arrives. */
  rateSamples: RingSample<MqttRatePoint>[];
}

/**
 * Poll one MQTT session's publish counters from main while `active` (broker connected or
 * connecting). `reading` is null when idle or when main has no session for that protocol/feed.
 * `rateSamples` is a short in-memory ring of RX/TX per-minute deltas between polls.
 */
export function useMqttLinkStats(opts: {
  protocol: MeshProtocol;
  connectionId?: string;
  active: boolean;
}): MqttLinkStatsModel {
  const { protocol, connectionId, active } = opts;
  const [snapshot, setSnapshot] = useState<MqttLinkStatsReading | null>(null);
  const [rateSamples, setRateSamples] = useState<RingSample<MqttRatePoint>[]>([]);
  const prevCounters = useRef<MqttCounterSample | null>(null);

  useEffect(() => {
    prevCounters.current = null;
    setRateSamples([]);
    if (!active) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    const read = async () => {
      try {
        const next = await window.electronAPI.mqtt.getLinkStats(protocol, connectionId);
        if (cancelled) return;
        if (!next) {
          prevCounters.current = null;
          setSnapshot(null);
          setRateSamples([]);
          return;
        }
        const readAt = Date.now();
        const current: MqttCounterSample = {
          rxPublishes: next.rxPublishes,
          txPublishes: next.txPublishes,
          readAt,
        };
        const step = nextMqttRateStep(prevCounters.current, current);
        prevCounters.current = current;
        setSnapshot({ stats: next, readAt });
        if (step.kind === 'reset') setRateSamples([]);
        else if (step.kind === 'sample') {
          setRateSamples((cur) => pushCappedSample(cur, step.point, MQTT_RATE_MAX_SAMPLES, readAt));
        }
      } catch (err) {
        console.debug(
          '[useMqttLinkStats] read failed:',
          err instanceof Error ? err.message : String(err),
        );
        if (!cancelled) {
          prevCounters.current = null;
          setSnapshot(null);
          setRateSamples([]);
        }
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

  return {
    reading: active ? snapshot : null,
    rateSamples: active ? rateSamples : [],
  };
}
