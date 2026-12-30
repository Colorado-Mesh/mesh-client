import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearReticulumHashRegistry,
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';

import {
  composeIncidentAck,
  incidentAckViewKey,
  parseIncidentAckViewKey,
  resolveIncidentAckRoute,
} from './incidentAck';
import type { EmergencyIncident } from './incidentTypes';

function incident(partial: Partial<EmergencyIncident> = {}): EmergencyIncident {
  return {
    id: 'mecp-1',
    protocol: 'meshtastic',
    protocolsSeen: ['meshtastic'],
    severity: 0,
    codes: ['M01'],
    freetext: '',
    senderId: '42',
    senderName: 'Ada',
    channel: '2',
    receivedAt: 1,
    lastSeenAt: 1,
    coordsSource: null,
    messageIds: [],
    ackCount: 0,
    ackPeerIds: [],
    beaconActive: false,
    beaconAcked: false,
    isDrill: false,
    status: 'open',
    ...partial,
  };
}

describe('composeIncidentAck', () => {
  it('composes a general R01 ACK echoing codes for non-beacon incidents', () => {
    const text = composeIncidentAck(incident({ codes: ['M01', 'T04'] }));
    expect(text).toMatch(/^MECP\/0\/M01 R01 T04/);
    expect(text).not.toContain('B02');
  });

  it('composes a B02 beacon ACK for an unacknowledged active beacon', () => {
    const text = composeIncidentAck(incident({ codes: ['B01'], beaconActive: true }));
    expect(text).toMatch(/^MECP\/0\/B02/);
    expect(text).not.toContain('R01');
  });

  it('retains the drill marker when composing a B02 ACK for a drill beacon', () => {
    const text = composeIncidentAck(
      incident({ codes: ['B01', 'D01'], beaconActive: true, isDrill: true }),
    );
    expect(text).toBe('MECP/0/B02 D01');
  });

  it('falls back to the general ACK once the beacon was already acknowledged', () => {
    const text = composeIncidentAck(
      incident({ codes: ['B01', 'M01'], beaconActive: true, beaconAcked: true }),
    );
    expect(text).toMatch(/^MECP\/0\/B01 M01 R01/);
  });
});

describe('resolveIncidentAckRoute', () => {
  const never = () => false;

  it('uses the active protocol and incident channel when heard there', () => {
    expect(resolveIncidentAckRoute(incident(), 'meshtastic', never)).toEqual({
      protocol: 'meshtastic',
      channel: 2,
      toNode: null,
      viaActiveProtocol: true,
    });
  });

  it('prefers the active protocol from protocolsSeen, on its default channel', () => {
    const route = resolveIncidentAckRoute(
      incident({ protocol: 'meshtastic', protocolsSeen: ['meshtastic', 'meshcore'] }),
      'meshcore',
      never,
    );
    expect(route).toMatchObject({ protocol: 'meshcore', channel: 0, viaActiveProtocol: true });
  });

  it('targets the origin protocol (queued) when not heard on the active protocol', () => {
    const route = resolveIncidentAckRoute(
      incident({
        protocol: 'meshcore',
        protocolsSeen: ['meshtastic', 'meshcore'],
        channel: '2',
      }),
      'reticulum',
      never,
    );
    expect(route).toMatchObject({ protocol: 'meshtastic', channel: 2, viaActiveProtocol: false });
  });

  it('DMs the relay on a non-origin DM-only protocol, else falls back to origin', () => {
    const viaRelay = resolveIncidentAckRoute(
      incident({
        protocol: 'reticulum',
        protocolsSeen: ['meshtastic', 'reticulum'],
        senderId: '!victim',
        relaySenderIds: ['99'],
        channel: '2',
      }),
      'reticulum',
      (p) => p === 'reticulum',
    );
    expect(viaRelay).toMatchObject({
      protocol: 'reticulum',
      channel: 0,
      toNode: 99,
      viaActiveProtocol: true,
    });

    const fallback = resolveIncidentAckRoute(
      incident({
        protocol: 'reticulum',
        protocolsSeen: ['meshtastic', 'reticulum'],
        senderId: '42',
        channel: '2',
      }),
      'reticulum',
      (p) => p === 'reticulum',
    );
    expect(fallback).toMatchObject({
      protocol: 'meshtastic',
      channel: 2,
      toNode: null,
      viaActiveProtocol: true,
    });
  });

  it('DMs the sender on DM-only protocols', () => {
    const route = resolveIncidentAckRoute(
      incident({ protocol: 'reticulum', protocolsSeen: ['reticulum'], channel: '0' }),
      'reticulum',
      (p) => p === 'reticulum',
    );
    expect(route.toNode).toBe(42);
  });

  beforeEach(() => {
    clearReticulumHashRegistry();
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.getState().clearPeers();
  });

  it('defaults malformed channels to 0', () => {
    expect(resolveIncidentAckRoute(incident({ channel: 'x' }), 'meshtastic', never).channel).toBe(
      0,
    );
  });

  it('rejects non-uint32 and unroutable 32-hex RRC senders instead of producing garbage numeric toNode', () => {
    const allDigit32Hex = '12345678901234567890123456789012';
    const route = resolveIncidentAckRoute(
      incident({
        protocol: 'reticulum',
        protocolsSeen: ['reticulum'],
        senderId: allDigit32Hex,
        channel: 'aabbccdd/#emcomm',
      }),
      'reticulum',
      (p) => p === 'reticulum',
    );
    expect(route.toNode).toBeNull();

    const hexNoLxmf = resolveIncidentAckRoute(
      incident({
        protocol: 'reticulum',
        protocolsSeen: ['reticulum'],
        senderId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
        channel: 'aabbccdd/#emcomm',
      }),
      'reticulum',
      (p) => p === 'reticulum',
    );
    expect(hexNoLxmf.toNode).toBeNull();
  });

  it('resolves a 32-hex Reticulum identity hash to its known LXMF delivery uint32 node id', () => {
    const identityHash = '11223344556677889900aabbccddeeff';
    const lxmfHash = 'ffeeddccbbaa00998877665544332211';
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          lxmfHash,
          [
            {
              destination_hash: lxmfHash,
              identity_hash: identityHash,
              aspect: 'lxmf.delivery',
              last_seen: 1000,
              announce_count: 1,
            },
          ],
        ],
      ]),
    });

    const route = resolveIncidentAckRoute(
      incident({
        protocol: 'reticulum',
        protocolsSeen: ['reticulum'],
        senderId: identityHash,
        channel: 'aabbccdd/#emcomm',
      }),
      'reticulum',
      (p) => p === 'reticulum',
    );
    const expectedNodeId = reticulumHashToNodeId(lxmfHash);
    expect(route.toNode).toBe(expectedNodeId);
    expect(resolveReticulumDestinationHash(expectedNodeId)).toBe(lxmfHash);
  });
});

describe('incidentAckViewKey', () => {
  it('round-trips the incident id for channel and DM destinations', () => {
    expect(
      parseIncidentAckViewKey(incidentAckViewKey('mecp-1', { toNode: null, channel: 2 })),
    ).toBe('mecp-1');
    expect(parseIncidentAckViewKey(incidentAckViewKey('mecp-1', { toNode: 42, channel: 0 }))).toBe(
      'mecp-1',
    );
    expect(parseIncidentAckViewKey('ch:0')).toBeNull();
  });
});
