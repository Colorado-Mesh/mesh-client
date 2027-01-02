import { beforeEach, describe, expect, it } from 'vitest';

import type { MeshNode } from '../types';
import {
  detectCuSpike,
  diagnoseConnectedNode,
  diagnoseOtherNode,
  diagnoseRemoteRfSnapshot,
  forgetCuSpikeCooldown,
  resetCuSpikeCooldown,
  supportsNodeRfDiagnosticFindings,
} from './RFDiagnosticEngine';

function baseNode(overrides: Partial<MeshNode> = {}): MeshNode {
  return {
    node_id: 0x1,
    long_name: 'N',
    short_name: 'N',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: Date.now(),
    latitude: null,
    longitude: null,
    num_packets_rx: 100,
    num_packets_rx_bad: 0,
    num_rx_dupe: 0,
    ...overrides,
  };
}

describe('detectCuSpike', () => {
  beforeEach(() => {
    resetCuSpikeCooldown();
  });

  it('returns null when sample count below gate', () => {
    expect(
      detectCuSpike(50, { average: 10, sampleCount: 5, spanMs: 60 * 60 * 1000 }, 1),
    ).toBeNull();
  });

  it('returns null when span below gate', () => {
    expect(
      detectCuSpike(50, { average: 10, sampleCount: 20, spanMs: 10 * 60 * 1000 }, 1),
    ).toBeNull();
  });

  it('returns null when current not over 2x average', () => {
    expect(
      detectCuSpike(15, { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 }, 1),
    ).toBeNull();
  });

  it('returns finding when gates pass', () => {
    const f = detectCuSpike(50, { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 }, 1);
    expect(f).not.toBeNull();
    expect(f!.condition).toBe('Channel Utilization Spike');
  });

  it('returns null for NaN or Infinity CU inputs', () => {
    const valid = { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 };
    expect(detectCuSpike(Number.NaN, valid, 1)).toBeNull();
    expect(detectCuSpike(Number.POSITIVE_INFINITY, valid, 1)).toBeNull();
    expect(detectCuSpike(50, { ...valid, average: Number.NaN }, 1)).toBeNull();
    expect(detectCuSpike(50, { ...valid, sampleCount: Number.NaN }, 1)).toBeNull();
    expect(detectCuSpike(50, { ...valid, spanMs: Number.NaN }, 1)).toBeNull();
  });
});

describe('diagnoseConnectedNode Hidden Terminal', () => {
  it('does not add Hidden Terminal when industrial interference present', () => {
    const node = baseNode({
      channel_utilization: 50,
      num_packets_rx_bad: 25,
      num_packets_rx: 100,
    });
    const findings = diagnoseConnectedNode(node);
    const conditions = findings.map((f) => f.condition);
    expect(conditions).toContain('900MHz Industrial Interference');
    expect(conditions).not.toContain('Hidden Terminal Risk');
  });

  it('adds Hidden Terminal in moderate bad band with high CU', () => {
    const node = baseNode({
      channel_utilization: 45,
      num_packets_rx_bad: 8,
      num_packets_rx: 100,
    });
    const findings = diagnoseConnectedNode(node);
    expect(findings.some((f) => f.condition === 'Hidden Terminal Risk')).toBe(true);
  });

  it('does not flag Non-LoRa RFI when num_packets_rx_bad is absent', () => {
    const node = baseNode({
      channel_utilization: 50,
      num_packets_rx: 100,
      num_packets_rx_bad: undefined,
    });
    const findings = diagnoseConnectedNode(node);
    expect(findings.some((f) => f.condition === 'Non-LoRa Noise / RFI')).toBe(false);
  });
});

describe('diagnoseRemoteRfSnapshot', () => {
  it.each([0, NaN, Infinity, Date.now() - 3_600_000, Date.now() + 86_400_000])(
    'ignores unknown, expired or implausible last contact (%s)',
    (last_heard) => {
      expect(
        diagnoseRemoteRfSnapshot(baseNode({ last_heard, channel_utilization: 32, air_util_tx: 4 })),
      ).toBeNull();
    },
  );
});

describe('diagnoseOtherNode', () => {
  it.each([undefined, NaN])(
    'does not infer low TX from a missing or invalid value (%s)',
    (air_util_tx) => {
      expect(diagnoseOtherNode(baseNode({ channel_utilization: 32, air_util_tx }))).toBeNull();
    },
  );

  it('accepts optional CU context for spike', () => {
    resetCuSpikeCooldown();
    const node = baseNode({
      node_id: 0x2,
      channel_utilization: 60,
      air_util_tx: 10,
    });
    const findings = diagnoseOtherNode(node, {
      cuStats24h: { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 },
    });
    expect(findings).not.toBeNull();
    expect(findings!.some((f) => f.condition === 'Channel Utilization Spike')).toBe(true);
  });

  it('returns null immediately when hasRfStats is false', () => {
    const node = baseNode({ channel_utilization: 80, air_util_tx: 1 });
    expect(diagnoseOtherNode(node, { capabilities: { hasRfStats: false } as never })).toBeNull();
  });
});

describe('diagnoseConnectedNode', () => {
  it('returns [] immediately when hasRfStats is false', () => {
    const node = baseNode({ channel_utilization: 80, num_packets_rx_bad: 30, num_packets_rx: 100 });
    expect(
      diagnoseConnectedNode(node, { capabilities: { hasRfStats: false } as never }),
    ).toHaveLength(0);
  });
});

describe('supportsNodeRfDiagnosticFindings', () => {
  it('requires MeshCom LocalStats for our node and CU for remotes', () => {
    const overheard = baseNode({
      channel_utilization: 0.1,
      snr: 5,
      rssi: -99,
      num_packets_rx: undefined,
      num_packets_rx_bad: undefined,
      num_rx_dupe: undefined,
    });
    expect(supportsNodeRfDiagnosticFindings('meshcom', overheard, true)).toBe(false);
    expect(supportsNodeRfDiagnosticFindings('meshcom', overheard, false)).toBe(true);
    const withStats = baseNode({ num_packets_rx: 10, channel_utilization: 0.1 });
    expect(supportsNodeRfDiagnosticFindings('meshcom', withStats, true)).toBe(true);
    expect(supportsNodeRfDiagnosticFindings('meshtastic', overheard, true)).toBe(true);
  });
});

describe('detectCuSpike cooldown', () => {
  beforeEach(() => {
    resetCuSpikeCooldown();
  });

  it('suppresses repeat spike for the same nodeId within cooldown window', () => {
    const stats = { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 };
    const first = detectCuSpike(50, stats, 42);
    expect(first).not.toBeNull();
    const second = detectCuSpike(50, stats, 42);
    expect(second).toBeNull();
  });

  it('does not suppress spike for a different nodeId', () => {
    const stats = { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 };
    detectCuSpike(50, stats, 42);
    const other = detectCuSpike(50, stats, 99);
    expect(other).not.toBeNull();
  });

  it('does not suppress when nodeId is undefined (anonymous path)', () => {
    const stats = { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 };
    const first = detectCuSpike(50, stats, undefined);
    expect(first).not.toBeNull();
    const second = detectCuSpike(50, stats, undefined);
    expect(second).not.toBeNull();
  });

  it('forgetCuSpikeCooldown re-allows a spike for that node only', () => {
    const stats = { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 };
    detectCuSpike(50, stats, 42);
    expect(detectCuSpike(50, stats, 42)).toBeNull();

    forgetCuSpikeCooldown(42);
    expect(detectCuSpike(50, stats, 42)).not.toBeNull();
    // A different node still gets its own fresh cooldown entry.
    detectCuSpike(50, stats, 99);
    expect(detectCuSpike(50, stats, 99)).toBeNull();
  });
});

describe('diagnoseConnectedNode — MeshCore stats', () => {
  it('flags Elevated Noise Floor when noiseFloor > -95 dBm', () => {
    const node = baseNode({
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 0,
        noiseFloor: -90,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const findings = diagnoseConnectedNode(node);
    expect(findings.some((f) => f.condition === 'Elevated Noise Floor')).toBe(true);
  });

  it('does not flag Elevated Noise Floor when noiseFloor <= -95 dBm', () => {
    const node = baseNode({
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 0,
        noiseFloor: -100,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const findings = diagnoseConnectedNode(node);
    expect(findings.some((f) => f.condition === 'Elevated Noise Floor')).toBe(false);
  });

  it('does not flag a flood-heavy MeshCore companion (cumulative counters are traffic mix, not health)', () => {
    const node = baseNode({
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 0,
        noiseFloor: -110,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 95,
        nSentDirect: 5,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const findings = diagnoseConnectedNode(node);
    expect(findings.some((f) => f.condition === 'Excessive Flooding')).toBe(false);
  });

  it('flags High Companion TX Queue as warning when queueLen > 200', () => {
    const node = baseNode({
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 201,
        noiseFloor: -110,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const findings = diagnoseConnectedNode(node);
    const row = findings.find((f) => f.condition === 'High Companion TX Queue');
    expect(row).toBeDefined();
    expect(row?.severity).toBe('warning');
  });

  it('flags High Companion TX Queue as error when queueLen > 250', () => {
    const node = baseNode({
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 251,
        noiseFloor: -110,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const findings = diagnoseConnectedNode(node);
    const row = findings.find((f) => f.condition === 'High Companion TX Queue');
    expect(row).toBeDefined();
    expect(row?.severity).toBe('error');
  });

  it('does not flag High Companion TX Queue when queueLen <= 200', () => {
    const node = baseNode({
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 200,
        noiseFloor: -110,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const findings = diagnoseConnectedNode(node);
    expect(findings.some((f) => f.condition === 'High Companion TX Queue')).toBe(false);
  });

  it('does not false-fire Elevated Noise Floor on firmware default 0 sentinel or non-finite values', () => {
    for (const noiseFloor of [0, 5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const node = baseNode({
        meshcore_local_stats: {
          batteryMilliVolts: 0,
          uptimeSecs: 0,
          queueLen: 0,
          noiseFloor,
          lastRssi: 0,
          lastSnr: 0,
          txAirSecs: 0,
          rxAirSecs: 0,
          recv: 0,
          sent: 0,
          nSentFlood: 0,
          nSentDirect: 0,
          nRecvFlood: 0,
          nRecvDirect: 0,
        },
      });
      const findings = diagnoseConnectedNode(node);
      expect(findings.some((f) => f.condition === 'Elevated Noise Floor')).toBe(false);
    }
  });

  it('ignores non-finite telemetry fields in diagnoseConnectedNode and diagnoseOtherNode', () => {
    const node = baseNode({
      channel_utilization: Number.NaN,
      air_util_tx: Number.NaN,
      snr: Number.NaN,
      hops_away: 0,
    });
    expect(diagnoseConnectedNode(node)).toEqual([]);
    expect(diagnoseOtherNode(node)).toBeNull();
  });
});
