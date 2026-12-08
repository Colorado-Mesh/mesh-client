/* eslint-disable react-hooks/set-state-in-effect -- clear counters when inactive; async IPC poll updates state */
import { useEffect, useRef, useState } from 'react';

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

/**
 * Poll aggregated MQTT publish counters for one protocol (every broker/feed) while `active`.
 * Used by the single protocol-level rate chart on Connection.
 */
export function useMqttProtocolRateStats(opts: {
  protocol: MeshProtocol;
  active: boolean;
}): RingSample<MqttRatePoint>[] {
  const { protocol, active } = opts;
  const [rateSamples, setRateSamples] = useState<RingSample<MqttRatePoint>[]>([]);
  const prevCounters = useRef<MqttCounterSample | null>(null);

  useEffect(() => {
    prevCounters.current = null;
    setRateSamples([]);
    if (!active) return;
    let cancelled = false;
    const read = async () => {
      try {
        const next = await window.electronAPI.mqtt.getAggregatedLinkStats(protocol);
        if (cancelled) return;
        if (!next) {
          prevCounters.current = null;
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
        if (step.kind === 'reset') setRateSamples([]);
        else if (step.kind === 'seed') {
          // Show a zero baseline immediately so the chart appears without waiting for a second poll.
          setRateSamples((cur) =>
            pushCappedSample(cur, { rxPerMin: 0, txPerMin: 0 }, MQTT_RATE_MAX_SAMPLES, readAt),
          );
        } else if (step.kind === 'sample') {
          setRateSamples((cur) => pushCappedSample(cur, step.point, MQTT_RATE_MAX_SAMPLES, readAt));
        }
      } catch (err) {
        console.debug(
          '[useMqttProtocolRateStats] read failed:',
          err instanceof Error ? err.message : String(err),
        );
        if (!cancelled) {
          prevCounters.current = null;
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
  }, [active, protocol]);

  return active ? rateSamples : [];
}
