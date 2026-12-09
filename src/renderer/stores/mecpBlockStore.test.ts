import { beforeEach, describe, expect, it } from 'vitest';

import { reticulumHashToNodeId } from '@/renderer/lib/reticulum/destHash';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';

import { isMecpSenderBlocked, MAX_MECP_BLOCKED_SENDERS, useMecpBlockStore } from './mecpBlockStore';

describe('mecpBlockStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useMecpBlockStore.setState({ blocked: {} });
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.setState({
      contacts: new Map(),
      history: new Map(),
      peers: new Map(),
    });
  });

  it('blocks per protocol and sender, and unblocks', () => {
    useMecpBlockStore.getState().block('meshtastic', '9', 'Spammer');
    expect(isMecpSenderBlocked('meshtastic', '9')).toBe(true);
    expect(isMecpSenderBlocked('meshcore', '9')).toBe(false);
    expect(useMecpBlockStore.getState().blocked['meshtastic:9']?.label).toBe('Spammer');

    useMecpBlockStore.getState().unblock('meshtastic', '9');
    expect(isMecpSenderBlocked('meshtastic', '9')).toBe(false);
  });

  it('falls back to the sender id as the label', () => {
    useMecpBlockStore.getState().block('reticulum', '42', '  ');
    expect(useMecpBlockStore.getState().blocked['reticulum:42']?.label).toBe('42');
  });

  it('caps the list, dropping the oldest entries', () => {
    const blocked: Record<
      string,
      { protocol: 'meshtastic'; senderId: string; label: string; createdAt: number }
    > = {};
    for (let i = 0; i < MAX_MECP_BLOCKED_SENDERS; i++) {
      blocked[`meshtastic:${i}`] = {
        protocol: 'meshtastic',
        senderId: String(i),
        label: String(i),
        createdAt: i,
      };
    }
    useMecpBlockStore.setState({ blocked });
    useMecpBlockStore.getState().block('meshtastic', 'new', 'New');
    const state = useMecpBlockStore.getState().blocked;
    expect(Object.keys(state)).toHaveLength(MAX_MECP_BLOCKED_SENDERS);
    expect(state['meshtastic:0']).toBeUndefined();
    expect(state['meshtastic:new']).toBeDefined();
  });

  it('persists to localStorage and drops malformed rows on rehydrate', async () => {
    useMecpBlockStore.getState().block('meshcore', '7', 'Seven');
    expect(localStorage.getItem('mesh-client:mecpBlockedSenders')).toContain('meshcore:7');

    localStorage.setItem(
      'mesh-client:mecpBlockedSenders',
      JSON.stringify({
        state: {
          blocked: {
            good: { protocol: 'meshtastic', senderId: '5', label: 'Five', createdAt: 1 },
            badProto: { protocol: 'zigbee', senderId: '6', label: 'x', createdAt: 1 },
            badId: { protocol: 'meshtastic', senderId: '', label: 'x', createdAt: 1 },
          },
        },
        version: 1,
      }),
    );
    await useMecpBlockStore.persist.rehydrate();
    expect(Object.keys(useMecpBlockStore.getState().blocked)).toEqual(['meshtastic:5']);
  });

  it('enforces the sender cap when importing a stored list', async () => {
    const blocked = Object.fromEntries(
      Array.from({ length: MAX_MECP_BLOCKED_SENDERS + 2 }, (_, index) => [
        String(index),
        { protocol: 'meshcore', senderId: String(index), label: String(index), createdAt: index },
      ]),
    );
    localStorage.setItem(
      'mesh-client:mecpBlockedSenders',
      JSON.stringify({ state: { blocked }, version: 1 }),
    );
    await useMecpBlockStore.persist.rehydrate();
    expect(Object.keys(useMecpBlockStore.getState().blocked)).toHaveLength(
      MAX_MECP_BLOCKED_SENDERS,
    );
    expect(isMecpSenderBlocked('meshcore', '0')).toBe(false);
    expect(isMecpSenderBlocked('meshcore', String(MAX_MECP_BLOCKED_SENDERS + 1))).toBe(true);
  });

  it('correlates distinct RRC identity_hash and LXMF destination_hash symmetrically without uint32 collision false positives', () => {
    const peerIdentityHash = '11111111111111111111111111111111';
    const peerLxmfDestHash = '22222222222222222222222222222222';
    // Distinct 32-hex attacker hash sharing the same 12-hex prefix (identical 32-bit reticulumHashToNodeId)
    const victimLxmfDestHash = 'abcdef01234567890000000000000001';
    const collidingAttackerRrcHash = 'abcdef0123456789ffffffffffffffff';
    expect(reticulumHashToNodeId(victimLxmfDestHash)).toBe(
      reticulumHashToNodeId(collidingAttackerRrcHash),
    );

    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          peerLxmfDestHash,
          [
            {
              destination_hash: peerLxmfDestHash,
              identity_hash: peerIdentityHash,
              aspect: 'lxmf.delivery',
              hops: 1,
              last_seen: 1000,
              display_name: 'Peer',
            },
          ],
        ],
      ]),
    });

    // Block on LXMF dest hash -> matches RRC identity hash.
    useMecpBlockStore.getState().block('reticulum', peerLxmfDestHash, 'Spammer');
    expect(isMecpSenderBlocked('reticulum', peerIdentityHash)).toBe(true);
    expect(isMecpSenderBlocked('reticulum', peerLxmfDestHash)).toBe(true);

    // Block on RRC identity hash -> matches LXMF dest hash.
    useMecpBlockStore.setState({ blocked: {} });
    useMecpBlockStore.getState().block('reticulum', peerIdentityHash, 'Spammer');
    expect(
      isMecpSenderBlocked(
        'reticulum',
        String(reticulumHashToNodeId(peerLxmfDestHash)),
        peerLxmfDestHash,
      ),
    ).toBe(true);

    // Codex P2: blocking an attacker RRC hash with colliding uint32 MUST NOT block the victim LXMF sender.
    useMecpBlockStore.setState({ blocked: {} });
    useMecpBlockStore.getState().block('reticulum', collidingAttackerRrcHash, 'Attacker');
    expect(
      isMecpSenderBlocked(
        'reticulum',
        String(reticulumHashToNodeId(victimLxmfDestHash)),
        victimLxmfDestHash,
      ),
    ).toBe(false);
    expect(
      isMecpSenderBlocked('reticulum', String(reticulumHashToNodeId(victimLxmfDestHash))),
    ).toBe(false);
  });
});
