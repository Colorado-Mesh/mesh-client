import { describe, expect, it } from 'vitest';

import { callsignToNodeId } from '@/renderer/lib/meshcom/meshcomCallsign';
import type { MeshNode } from '@/renderer/lib/types';
import type { TeamMember } from '@/shared/teamRosterTypes';

import { resolveLinkPresence, resolveMemberPresence } from './contactPresence';

function node(partial: Partial<MeshNode> & { node_id: number }): MeshNode {
  return {
    long_name: '',
    short_name: '',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: 0,
    latitude: null,
    longitude: null,
    ...partial,
  };
}

describe('contactPresence', () => {
  it('marks a recently heard meshtastic link online', () => {
    const now = Date.now();
    const snap = resolveLinkPresence(
      { protocol: 'meshtastic', durableKey: '42', nodeId: 42, longName: 'Alpha', onRoster: false },
      {
        meshtastic: new Map([
          [42, node({ node_id: 42, last_heard: now - 60_000, long_name: 'Alpha' })],
        ]),
      },
      new Map(),
      now,
    );
    expect(snap.status).toBe('online');
    expect(snap.peerNodeId).toBe(42);
    expect(snap.displayName).toBe('Alpha');
  });

  it('resolves meshcom by callsignToNodeId when names do not match', () => {
    const now = Date.now();
    const call = 'N0HASH';
    const nodeId = callsignToNodeId(call);
    const snap = resolveLinkPresence(
      { protocol: 'meshcom', durableKey: call, onRoster: false },
      {
        meshcom: new Map([
          [nodeId, node({ node_id: nodeId, last_heard: now - 1000, long_name: 'Other' })],
        ]),
      },
      new Map(),
      now,
    );
    expect(snap.peerNodeId).toBe(nodeId);
    expect(snap.status).toBe('online');
  });

  it('resolves meshcore by pubkey when nodeId is missing', () => {
    const now = Date.now();
    const pubkey = 'ab'.repeat(32);
    const snap = resolveLinkPresence(
      { protocol: 'meshcore', durableKey: pubkey, onRoster: false },
      {
        meshcore: new Map([
          [
            9,
            node({ node_id: 9, last_heard: now - 1000, public_key_hex: pubkey, long_name: 'MC' }),
          ],
        ]),
      },
      new Map(),
      now,
    );
    expect(snap.peerNodeId).toBe(9);
    expect(snap.status).toBe('online');
  });

  it('picks last-active by newest lastHeard and aggregates best status', () => {
    const now = Date.now();
    const member: TeamMember = {
      unitId: 1,
      callsign: 'Ops',
      isSelf: false,
      onRoster: true,
      createdAt: 1,
      updatedAt: 1,
      links: [
        { protocol: 'meshtastic', durableKey: '1', nodeId: 1, onRoster: false },
        { protocol: 'reticulum', durableKey: 'cd'.repeat(16), onRoster: false },
      ],
    };
    const presence = resolveMemberPresence(
      member,
      {
        meshtastic: new Map([
          [1, node({ node_id: 1, last_heard: now - 3 * 3_600_000 })], // stale (meshtastic)
        ]),
      },
      new Map([['cd'.repeat(16), { lastHeardMs: now - 30_000, displayName: 'Peer' }]]),
      now,
    );
    expect(presence.aggregateStatus).toBe('online');
    expect(presence.lastActive?.link.protocol).toBe('reticulum');
  });

  it('rosterLinksOnly ignores non-roster devices for aggregate and last-active', () => {
    const now = Date.now();
    const member: TeamMember = {
      unitId: 2,
      callsign: 'Ops',
      isSelf: false,
      onRoster: true,
      createdAt: 1,
      updatedAt: 1,
      links: [
        { protocol: 'meshtastic', durableKey: '1', nodeId: 1, onRoster: false },
        {
          protocol: 'reticulum',
          durableKey: 'cd'.repeat(16),
          onRoster: true,
        },
      ],
    };
    const presence = resolveMemberPresence(
      member,
      {
        meshtastic: new Map([[1, node({ node_id: 1, last_heard: now - 1000 })]]),
      },
      new Map([['cd'.repeat(16), { lastHeardMs: now - 30_000, displayName: 'Peer' }]]),
      now,
      { rosterLinksOnly: true },
    );
    expect(presence.links).toHaveLength(1);
    expect(presence.links[0]?.link.protocol).toBe('reticulum');
    expect(presence.lastActive?.link.protocol).toBe('reticulum');
  });
});
