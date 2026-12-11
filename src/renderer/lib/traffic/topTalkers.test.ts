import { describe, expect, it } from 'vitest';

import { buildTopTalkers } from './topTalkers';

const now = Date.now();
const label = (key: string) => `node-${key}`;

function meshtastic(fromNodeId: number, ts: number, packetId: number, viaMqtt = false) {
  return {
    ts,
    snr: 1,
    rssi: -100,
    raw: new Uint8Array(20),
    fromNodeId,
    portLabel: 'TEXT',
    viaMqtt,
    packetId,
  };
}

describe('buildTopTalkers', () => {
  it('ranks nodes by packets and computes share', () => {
    const rows = buildTopTalkers(
      'meshtastic',
      [meshtastic(1, now - 1000, 1), meshtastic(1, now - 2000, 2), meshtastic(2, now - 3000, 3)],
      { windowMin: 15, rfOnly: true, labelFor: label },
    );
    expect(rows[0]?.key).toBe('1');
    expect(rows[0]?.packets).toBe(2);
    expect(rows[0]?.share).toBeCloseTo(2 / 3);
    expect(rows[1]?.key).toBe('2');
  });

  it('detects repeated payload identities and flags flooding', () => {
    const packets = Array.from({ length: 6 }, (_, index) => meshtastic(9, now - index * 1000, 42));
    const rows = buildTopTalkers('meshtastic', packets, {
      windowMin: 15,
      rfOnly: true,
      labelFor: label,
    });
    expect(rows[0]?.distinct).toBe(1);
    expect(rows[0]?.repeats).toBe(5);
    expect(rows[0]?.floodLikely).toBe(true);
  });

  it('drops traffic outside the window and MQTT rows when RF only', () => {
    const rows = buildTopTalkers(
      'meshtastic',
      [meshtastic(1, now - 60 * 60_000, 1), meshtastic(2, now - 1000, 2, true)],
      { windowMin: 5, rfOnly: true, labelFor: label },
    );
    expect(rows).toEqual([]);
  });

  it('keeps remote RF packets (isLocal=false) but drops local telemetry in RF-only mode', () => {
    const remote = { ...meshtastic(1, now - 1000, 1), isLocal: false };
    const local = { ...meshtastic(2, now - 1000, 2), isLocal: true };
    const rows = buildTopTalkers('meshtastic', [remote, local], {
      windowMin: 15,
      rfOnly: true,
      labelFor: label,
    });
    expect(rows.map((row) => row.key)).toEqual(['1']);
  });

  it('uses nowMs for window and rate calculations', () => {
    const packet = meshtastic(1, 1_000_000, 1);
    const inside = buildTopTalkers('meshtastic', [packet], {
      windowMin: 5,
      rfOnly: true,
      labelFor: label,
      nowMs: 1_000_000 + 60_000,
    });
    expect(inside).toHaveLength(1);
    expect(inside[0]?.txPerMin).toBeCloseTo(1 / 5);
    const outside = buildTopTalkers('meshtastic', [packet], {
      windowMin: 5,
      rfOnly: true,
      labelFor: label,
      nowMs: 1_000_000 + 6 * 60_000,
    });
    expect(outside).toEqual([]);
  });

  it('counts identical Reticulum frames captured at different times as repeats', () => {
    const raw = new Uint8Array([1, 2, 3, 4]);
    const rows = buildTopTalkers(
      'reticulum',
      [
        {
          ts: now - 1000,
          direction: 'rx',
          interfaceId: 1,
          interfaceName: 'RNode',
          raw,
          destinationHash: 'abcd',
        },
        {
          ts: now - 500,
          direction: 'rx',
          interfaceId: 1,
          interfaceName: 'RNode',
          raw,
          destinationHash: 'abcd',
        },
      ],
      { windowMin: 15, rfOnly: true, labelFor: label },
    );
    expect(rows[0]?.packets).toBe(2);
    expect(rows[0]?.distinct).toBe(1);
    expect(rows[0]?.repeats).toBe(1);
  });

  it('normalizes MeshCore, MeshCom and Reticulum sender keys', () => {
    const meshcore = buildTopTalkers(
      'meshcore',
      [
        {
          ts: now - 1000,
          snr: 1,
          rssi: -90,
          raw: new Uint8Array(12),
          routeTypeString: null,
          payloadTypeString: null,
          hopCount: 0,
          pathBytes: [],
          pathHashSizeBytes: 1,
          fromNodeId: 7,
          messageFingerprintHex: 'aa',
          transportScopeCode: null,
          transportReturnCode: null,
          advertName: null,
          advertLat: null,
          advertLon: null,
          advertTimestampSec: null,
          parseOk: true,
        },
      ],
      { windowMin: 15, rfOnly: true, labelFor: label },
    );
    expect(meshcore[0]?.key).toBe('7');

    const meshcom = buildTopTalkers(
      'meshcom',
      [
        {
          ts: now - 1000,
          snr: null,
          rssi: null,
          kind: 'msg',
          transport: 'extudp',
          originCallsign: 'N0CALL',
          digis: [],
          hopsAway: 0,
          fromNodeId: null,
          raw: new Uint8Array(8),
        },
      ],
      { windowMin: 15, rfOnly: true, labelFor: label },
    );
    expect(meshcom[0]?.key).toBe('N0CALL');

    const reticulum = buildTopTalkers(
      'reticulum',
      [
        {
          ts: now - 1000,
          direction: 'rx',
          interfaceId: 1,
          interfaceName: 'RNode',
          raw: new Uint8Array(8),
          destinationHash: 'abcd',
        },
      ],
      { windowMin: 15, rfOnly: true, labelFor: label },
    );
    expect(reticulum[0]?.key).toBe('abcd');
  });
});
