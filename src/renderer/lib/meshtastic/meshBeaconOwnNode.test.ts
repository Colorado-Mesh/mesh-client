import { describe, expect, it } from 'vitest';

import type { ChatMessage } from '../types';
import {
  annotateOwnMeshBeaconTextMessages,
  buildMeshBeaconOwnNodeFingerprint,
  normalizeMeshBeaconOwnNodeFingerprint,
  ownNodeMeshBeaconTextMeta,
} from './meshBeaconOwnNode';

const SELF = 0x12345678;

function ownMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    sender_id: SELF,
    sender_name: 'ME',
    payload: 'coloradomesh.org',
    channel: 0,
    timestamp: 1000,
    receivedVia: 'mqtt',
    ...overrides,
  };
}

describe('meshBeaconOwnNode', () => {
  it('builds a fingerprint only while broadcast is enabled with message text', () => {
    expect(
      buildMeshBeaconOwnNodeFingerprint(SELF, {
        flags: 1,
        broadcastMessage: 'coloradomesh.org',
        broadcastIntervalSecs: 3600,
      }),
    ).toBeNull();
    const fp = buildMeshBeaconOwnNodeFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    });
    expect(fp).toMatchObject({
      nodeNum: SELF,
      message: 'coloradomesh.org',
      channelIndices: [0],
      intervalSecs: 3600,
    });
  });

  it('includes explicit broadcast target channels and primary fallback', () => {
    const fp = buildMeshBeaconOwnNodeFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'beacon text',
      broadcastIntervalSecs: 7200,
      broadcastTargets: [{ channelIndex: 2 }, { region: 1 }, { channelIndex: 9 }],
    });
    expect(fp?.channelIndices).toEqual([0, 2]);
    expect(fp?.intervalSecs).toBe(7200);
  });

  it('matches own MQTT text rows only on the configured message/channel', () => {
    const fp = buildMeshBeaconOwnNodeFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    })!;
    expect(ownNodeMeshBeaconTextMeta(ownMsg(), fp)).toEqual({
      source: 'own-text',
      ownBroadcastIntervalSecs: 3600,
    });
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ payload: 'hello' }), fp)).toBeNull();
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ channel: 1 }), fp)).toBeNull();
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ sender_id: 2 }), fp)).toBeNull();
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ to: 2 }), fp)).toBeNull();
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ receivedVia: 'rf' }), fp)).toBeNull();
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ mqttStatus: 'acked' }), fp)).toBeNull();
    expect(ownNodeMeshBeaconTextMeta(ownMsg({ status: 'sending' }), fp)).toBeNull();
  });

  it('keeps an acknowledged app send ordinary after an MQTT duplicate upgrades it to both', () => {
    const fp = buildMeshBeaconOwnNodeFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    })!;
    const outbound = ownMsg({
      localOutbound: true,
      status: 'acked',
      receivedVia: 'both',
      timestamp: 2000,
    });
    expect(ownNodeMeshBeaconTextMeta(outbound, fp)).toBeNull();
    const annotated = annotateOwnMeshBeaconTextMessages([outbound], { [SELF]: fp });
    expect(annotated[0]?.meshBeacon).toBeUndefined();
  });

  it('annotates matching rows without overwriting real port-37 beacons', () => {
    const fp = buildMeshBeaconOwnNodeFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    })!;
    const plain = ownMsg({ id: 1 });
    const port37 = ownMsg({
      id: 2,
      meshBeacon: { source: 'port37', offerChannelName: 'Ops' },
    });
    const other = ownMsg({ id: 3, payload: 'hi' });
    const messages = [plain, port37, other];
    const annotated = annotateOwnMeshBeaconTextMessages(messages, { [SELF]: fp });
    expect(annotated).not.toBe(messages);
    expect(annotated[0]?.meshBeacon).toEqual({
      source: 'own-text',
      ownBroadcastIntervalSecs: 3600,
    });
    expect(annotated[1]).toBe(port37);
    expect(annotated[2]).toBe(other);
    expect(annotateOwnMeshBeaconTextMessages([other], { [SELF]: fp })).toEqual([other]);
  });

  it('rejects corrupt stored fingerprints', () => {
    expect(normalizeMeshBeaconOwnNodeFingerprint({ nodeNum: 0 })).toBeNull();
    expect(
      normalizeMeshBeaconOwnNodeFingerprint({
        nodeNum: SELF,
        message: 'x',
        channelIndices: [9, -1],
        intervalSecs: 3600,
      }),
    ).toBeNull();
    expect(
      normalizeMeshBeaconOwnNodeFingerprint({
        nodeNum: SELF,
        message: 'x',
        channelIndices: [0],
        intervalSecs: 3600,
        updatedAt: 5,
      }),
    ).toMatchObject({ nodeNum: SELF, channelIndices: [0], intervalSecs: 3600, updatedAt: 5 });
  });
});
