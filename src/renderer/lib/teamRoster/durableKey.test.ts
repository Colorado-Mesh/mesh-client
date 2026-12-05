import { describe, expect, it } from 'vitest';

import { teamLinkFromLoraNode, teamLinkFromReticulumPeer } from './durableKey';

describe('team roster durable keys', () => {
  it('builds a meshtastic link from node id', () => {
    expect(
      teamLinkFromLoraNode({
        protocol: 'meshtastic',
        nodeId: 42,
        longName: 'Base',
      }),
    ).toEqual({
      protocol: 'meshtastic',
      durableKey: '42',
      nodeId: 42,
      longName: 'Base',
      identityId: null,
    });
  });

  it('prefers meshcore pubkey and falls back to node id without a key', () => {
    expect(
      teamLinkFromLoraNode({
        protocol: 'meshcore',
        nodeId: 1,
        publicKeyHex: 'ab',
      }),
    ).toEqual({
      protocol: 'meshcore',
      durableKey: '1',
      nodeId: 1,
      longName: null,
      identityId: null,
    });
    expect(
      teamLinkFromLoraNode({
        protocol: 'meshcore',
        nodeId: 99,
      })?.durableKey,
    ).toBe('99');
    expect(
      teamLinkFromLoraNode({
        protocol: 'meshcore',
        nodeId: 1,
        publicKeyHex: 'AB'.repeat(32),
      })?.durableKey,
    ).toBe('ab'.repeat(32));
  });

  it('builds a MeshCom link from callsign', () => {
    expect(
      teamLinkFromLoraNode({
        protocol: 'meshcom',
        nodeId: 99,
        callsign: 'n0peer-1',
        longName: 'N0PEER-1',
      }),
    ).toEqual({
      protocol: 'meshcom',
      durableKey: 'N0PEER-1',
      nodeId: 99,
      longName: 'N0PEER-1',
      identityId: null,
    });
    expect(
      teamLinkFromLoraNode({
        protocol: 'meshcom',
        nodeId: 1,
        longName: '!!!',
      }),
    ).toBeNull();
  });

  it('canonicalizes reticulum destination hashes', () => {
    expect(
      teamLinkFromReticulumPeer({
        destinationHash: 'CD'.repeat(16),
        displayName: 'Peer',
        nodeId: 7,
      }),
    ).toEqual({
      protocol: 'reticulum',
      durableKey: 'cd'.repeat(16),
      nodeId: 7,
      longName: 'Peer',
      identityId: null,
    });
    expect(teamLinkFromReticulumPeer({ destinationHash: 'short' })).toBeNull();
  });
});
