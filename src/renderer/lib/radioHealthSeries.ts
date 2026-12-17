import type { RadioHealthSample } from '@/shared/radioHealth';

export const RADIO_HEALTH_MAX_GAP_MS = 5 * 60 * 1000;

export interface RadioHealthPoint {
  at: number;
  /** Total sampled channel load (Rx + Tx airtime divided by elapsed wall time), 0–100%. */
  loadPct: number | null;
  rxPct: number | null;
  txPct: number | null;
  /** Damaged frames as a share of frames the radio reported received or damaged, 0–100%. */
  errorPct: number | null;
  noiseFloorDbm: number | null;
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function safeDelta(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null) return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const delta = current - previous;
  return delta >= 0 ? delta : null;
}

/**
 * Turn raw cumulative samples into per-interval rates. A counter reset, missing counter,
 * clock step, or sampling gap breaks the line at that point instead of drawing a fake value.
 */
export function buildRadioHealthSeries(samples: readonly RadioHealthSample[]): RadioHealthPoint[] {
  const ordered = [...samples].toSorted(
    (a, b) => a.recordedAt - b.recordedAt || a.radioId - b.radioId,
  );
  const points: RadioHealthPoint[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const sample = ordered[i];
    const point: RadioHealthPoint = {
      at: sample.recordedAt,
      loadPct: null,
      rxPct: null,
      txPct: null,
      errorPct: null,
      noiseFloorDbm:
        sample.noiseFloorDbm != null && Number.isFinite(sample.noiseFloorDbm)
          ? sample.noiseFloorDbm
          : null,
    };
    const previous = i > 0 ? ordered[i - 1] : null;
    let breakNoise = false;
    if (previous) {
      const elapsedMs = sample.recordedAt - previous.recordedAt;
      if (elapsedMs === 0) {
        // Duplicate timestamp: replace the previous sample's noise reading in place without
        // inventing a zero-width gap separator or dividing by zero.
        points[points.length - 1] = {
          ...points[points.length - 1],
          noiseFloorDbm: point.noiseFloorDbm ?? points[points.length - 1].noiseFloorDbm,
        };
        continue;
      }
      if (elapsedMs > 0 && elapsedMs <= RADIO_HEALTH_MAX_GAP_MS) {
        const elapsedSec = elapsedMs / 1000;
        const rx = safeDelta(sample.rxAirSecs, previous.rxAirSecs);
        const tx = safeDelta(sample.txAirSecs, previous.txAirSecs);
        let countersReset = false;
        if (
          (sample.rxAirSecs != null &&
            previous.rxAirSecs != null &&
            sample.rxAirSecs < previous.rxAirSecs) ||
          (sample.txAirSecs != null &&
            previous.txAirSecs != null &&
            sample.txAirSecs < previous.txAirSecs) ||
          (sample.recvPackets != null &&
            previous.recvPackets != null &&
            sample.recvPackets < previous.recvPackets) ||
          (sample.recvErrors != null &&
            previous.recvErrors != null &&
            sample.recvErrors < previous.recvErrors)
        ) {
          countersReset = true;
          breakNoise = true;
        }
        if (!countersReset && rx != null && tx != null) {
          const rxPct = clampPct((rx / elapsedSec) * 100);
          const txPct = clampPct((tx / elapsedSec) * 100);
          point.rxPct = rxPct;
          point.txPct = txPct;
          point.loadPct = clampPct(rxPct + txPct);
        }
        if (!countersReset) {
          const packets = safeDelta(sample.recvPackets, previous.recvPackets);
          const errors = safeDelta(sample.recvErrors, previous.recvErrors);
          if (packets != null && errors != null) {
            const total = packets + errors;
            if (total > 0) point.errorPct = clampPct((errors / total) * 100);
          }
        }
      } else {
        breakNoise = true;
      }
      if (breakNoise) {
        // Null separator between samples across a gap or counter reset breaks the noise line
        // without dropping the real post-gap reading from the latest-value summary.
        const separatorAt = previous.recordedAt + (elapsedMs > 1 ? Math.floor(elapsedMs / 2) : 0);
        points.push({
          at: separatorAt,
          loadPct: null,
          rxPct: null,
          txPct: null,
          errorPct: null,
          noiseFloorDbm: null,
        });
      }
    }
    points.push(point);
  }
  return points;
}

export function latestDefinedValue(
  points: readonly RadioHealthPoint[],
  field: 'loadPct' | 'errorPct' | 'noiseFloorDbm',
): number | null {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const value = points[i][field];
    if (value != null) return value;
  }
  return null;
}
