import { afterEach, describe, expect, it } from 'vitest';

import { useBlockStore } from '@/renderer/stores/blockStore';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { normalizeBlockedHash } from '@/shared/blockedContactHash';
import { bytesToHex } from '@/shared/hexBytes';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import { isReticulumLxmfSenderBlocked } from './ingest/reticulumIngest';
import {
  decodeMeshcoreChannelNameBlockKey,
  isChatMessageSenderBlocked,
  isLoraBlocklistProtocol,
  isLoraSenderBlocked,
  isLoraTextSenderBlocked,
  isMeshcoreChannelSenderBlocked,
  LORA_BLOCKLIST_SCOPE_ID,
  loraBlockHashesForNode,
  loraNameBlockHashForNode,
  meshcoreChannelNameBlockKey,
  senderBlocklistKind,
} from './loraBlocklist';
import { registerMeshcorePubKey } from './meshcore/meshcorePubKeyRegistry';
import { meshcoreChatStubNodeIdFromDisplayName } from './meshcoreUtils';

type Protocol = (typeof REGISTERED_MESH_PROTOCOLS)[number];

function setBlocked(protocol: Protocol, hashes: string[]): void {
  useBlockStore.setState({
    byProtocol: {
      [protocol]: {
        identityId: LORA_BLOCKLIST_SCOPE_ID,
        hashes: new Set(hashes),
        entries: [],
        loaded: true,
      },
    },
  });
}

/** Name key for a MeshCore channel sender; the helper returns null for empty names. */
function nameKey(name: string): string {
  const key = meshcoreChannelNameBlockKey(name);
  if (key == null) throw new Error(`no name key for ${name}`);
  return key;
}

afterEach(() => {
  useBlockStore.setState({ byProtocol: {} });
});

describe('senderBlocklistKind / isLoraBlocklistProtocol', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)(
    'derives the blocklist kind for %s from its capability',
    (p) => {
      const expected = p === 'reticulum' ? 'reticulum-lxmf' : 'lora-node';
      expect(senderBlocklistKind(p)).toBe(expected);
      expect(isLoraBlocklistProtocol(p)).toBe(p !== 'reticulum');
    },
  );

  it('treats unknown protocols as having no blocklist', () => {
    expect(senderBlocklistKind('zigbee')).toBe('none');
    expect(isLoraBlocklistProtocol('zigbee')).toBe(false);
  });
});

describe('loraBlockHashesForNode', () => {
  it('uses only the node id for Meshtastic', () => {
    expect(loraBlockHashesForNode('meshtastic', 7)).toEqual(['7']);
  });

  it('checks both node id and pubkey for MeshCore', () => {
    const pubKeyHex = 'ab'.repeat(32);
    expect(loraBlockHashesForNode('meshcore', 7, pubKeyHex)).toEqual(['7', pubKeyHex]);
  });

  it('keeps node blocks identity-bound: never includes a display-name key', () => {
    const pubKeyHex = 'ab'.repeat(32);
    for (const p of REGISTERED_MESH_PROTOCOLS) {
      for (const key of loraBlockHashesForNode(p, 7, pubKeyHex)) {
        expect(decodeMeshcoreChannelNameBlockKey(key)).toBeNull();
        expect(key).not.toBe(nameKey('Alice'));
      }
    }
  });

  it('uses only the node id for MeshCom callsign nodes', () => {
    expect(loraBlockHashesForNode('meshcom', 7)).toEqual(['7']);
  });

  it('returns no keys for protocols without a LoRa blocklist', () => {
    expect(loraBlockHashesForNode('reticulum', 7)).toEqual([]);
  });
});

describe('loraNameBlockHashForNode (explicit name filter)', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('only MeshCore offers a name filter (%s)', (p) => {
    expect(loraNameBlockHashForNode(p, 7, 'Alice')).toBe(
      p === 'meshcore' ? nameKey('Alice') : null,
    );
  });

  it('returns null for empty, Unknown, and placeholder long names', () => {
    expect(loraNameBlockHashForNode('meshcore', 7, '')).toBeNull();
    expect(loraNameBlockHashForNode('meshcore', 7, '   ')).toBeNull();
    expect(loraNameBlockHashForNode('meshcore', 7, undefined)).toBeNull();
    expect(loraNameBlockHashForNode('meshcore', 7, 'Unknown')).toBeNull();
    // Default hex-derived labels (Node-<ID hex>) are not real identities.
    expect(loraNameBlockHashForNode('meshcore', 0xabcd, 'Node-ABCD')).toBeNull();
  });
});

describe('meshcoreChannelNameBlockKey', () => {
  it('returns null for empty and shared Unknown names', () => {
    expect(meshcoreChannelNameBlockKey('')).toBeNull();
    expect(meshcoreChannelNameBlockKey('   ')).toBeNull();
    expect(meshcoreChannelNameBlockKey(undefined)).toBeNull();
    expect(meshcoreChannelNameBlockKey('Unknown')).toBeNull();
  });

  it('is `ace` + hex of the trimmed UTF-8 name and survives normalizeBlockedHash unchanged', () => {
    expect(nameKey('Alice')).toBe('ace416c696365');
    expect(nameKey('  Alice  ')).toBe(nameKey('Alice'));
    expect(normalizeBlockedHash(nameKey('Alice'))).toBe(nameKey('Alice'));
    expect(nameKey('Zoë ✈')).toMatch(/^ace[0-9a-f]+$/);
  });

  it('gives two names with the same 28-bit stub id different keys', () => {
    // FNV-1a over these two names collides in the low 28 bits, so the old stub-id key was shared.
    const [a, b] = ['Relay29164', 'Relay68000'];
    expect(meshcoreChatStubNodeIdFromDisplayName(a)).toBe(meshcoreChatStubNodeIdFromDisplayName(b));
    expect(nameKey(a)).not.toBe(nameKey(b));
  });

  it('round-trips through decodeMeshcoreChannelNameBlockKey', () => {
    for (const name of ['Alice', 'Zoë ✈', '山田 太郎', 'a b', 'x'.repeat(62)]) {
      expect(decodeMeshcoreChannelNameBlockKey(nameKey(name))).toBe(name);
    }
  });

  it('can never equal a node-id key (digits only) or a pubkey key (64 hex)', () => {
    for (const name of ['Alice', 'x'.repeat(62), '0', '12345678']) {
      const key = nameKey(name);
      expect(key).not.toMatch(/^\d+$/);
      expect(key.length % 2).toBe(1);
      expect(key.length).not.toBe(64);
    }
  });

  it('refuses names whose key would exceed the 128-char IPC limit instead of truncating', () => {
    expect(nameKey('x'.repeat(62)).length).toBe(127);
    expect(meshcoreChannelNameBlockKey('x'.repeat(63))).toBeNull();
    expect(meshcoreChannelNameBlockKey('é'.repeat(32))).toBeNull(); // 64 UTF-8 bytes
  });
});

describe('decodeMeshcoreChannelNameBlockKey', () => {
  it('returns null for node ids, pubkeys, and malformed keys', () => {
    expect(decodeMeshcoreChannelNameBlockKey('12345')).toBeNull();
    expect(decodeMeshcoreChannelNameBlockKey('ab'.repeat(32))).toBeNull();
    expect(decodeMeshcoreChannelNameBlockKey(`ace${'ab'.repeat(30)}c`)).toBeNull(); // 64 chars
    expect(decodeMeshcoreChannelNameBlockKey('ace')).toBeNull();
    expect(decodeMeshcoreChannelNameBlockKey('ace41g')).toBeNull();
    expect(decodeMeshcoreChannelNameBlockKey('aceff')).toBeNull(); // invalid UTF-8
    expect(decodeMeshcoreChannelNameBlockKey('ace20')).toBeNull(); // whitespace-only name
  });
});

describe('name-filter spoofing (PR 1673 security review)', () => {
  // Honest and attacker share a channel and a display name. Blocking the attacker's node must not
  // silence the honest sender; only the explicit name filter does, and it is the user's choice.
  const pubKey = new Uint8Array(32).map((_, i) => i + 9);
  const attackerId = 0x31415926;
  const channelLine = { from: 0, rawText: 'Relay: hello', isChannel: true } as const;

  it('does not hide an honest sender who shares the blocked node display name', () => {
    registerMeshcorePubKey(attackerId, pubKey);
    setBlocked('meshcore', loraBlockHashesForNode('meshcore', attackerId));
    expect(isLoraSenderBlocked('meshcore', attackerId)).toBe(true);
    expect(isLoraTextSenderBlocked('meshcore', channelLine)).toBe(false);
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1234, displayName: 'Relay' })).toBe(false);
    expect(
      isChatMessageSenderBlocked('meshcore', { sender_id: 1234, sender_name: 'Relay', channel: 0 }),
    ).toBe(false);
  });

  it('hides every sender using the name only after the explicit name filter is added', () => {
    const filter = loraNameBlockHashForNode('meshcore', attackerId, 'Relay');
    expect(filter).not.toBeNull();
    setBlocked('meshcore', [filter ?? '']);
    expect(isLoraTextSenderBlocked('meshcore', channelLine)).toBe(true);
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1234, displayName: 'Relay' })).toBe(true);
    // A different name that collided under the old 28-bit stub id stays visible.
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1234, displayName: 'Relay2' })).toBe(false);
  });

  it('keeps a colliding name visible when a name filter exists for the other name', () => {
    setBlocked('meshcore', [nameKey('Relay29164')]);
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1, displayName: 'Relay29164' })).toBe(true);
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1, displayName: 'Relay68000' })).toBe(false);
  });
});

describe('name keys do not collide with real MeshCore node ids', () => {
  // The stub range overlaps real node ids, so a crafted name can map to a real contact's id.
  const stubId = meshcoreChatStubNodeIdFromDisplayName('Alice');

  it('does not treat a contact whose node id equals a blocked name stub as blocked', () => {
    setBlocked('meshcore', [nameKey('Alice')]);
    expect(isLoraSenderBlocked('meshcore', stubId)).toBe(false);
    expect(
      isLoraTextSenderBlocked('meshcore', { from: stubId, rawText: 'hi', isChannel: false }),
    ).toBe(false);
    expect(isChatMessageSenderBlocked('meshcore', { sender_id: stubId, channel: -1 })).toBe(false);
  });

  it('still blocks that contact once its node id is blocked explicitly', () => {
    setBlocked('meshcore', [String(stubId)]);
    expect(isLoraSenderBlocked('meshcore', stubId)).toBe(true);
  });
});

describe('isLoraSenderBlocked', () => {
  it('matches Meshtastic senders by decimal node id', () => {
    setBlocked('meshtastic', ['305419896']);
    expect(isLoraSenderBlocked('meshtastic', 0x12345678)).toBe(true);
    expect(isLoraSenderBlocked('meshtastic', 0x12345679)).toBe(false);
  });

  it('matches MeshCom senders by callsign-derived node id', () => {
    setBlocked('meshcom', ['42']);
    expect(isLoraSenderBlocked('meshcom', 42)).toBe(true);
    expect(isLoraSenderBlocked('meshcom', 43)).toBe(false);
  });

  it('matches MeshCore senders by their registered pubkey', () => {
    const pubKey = new Uint8Array(32).map((_, i) => i + 1);
    const nodeId = 0x0a0b0c0d;
    registerMeshcorePubKey(nodeId, pubKey);
    setBlocked('meshcore', [bytesToHex(pubKey)]);
    expect(isLoraSenderBlocked('meshcore', nodeId)).toBe(true);
    expect(isLoraSenderBlocked('meshcore', nodeId + 1)).toBe(false);
  });

  it('never blocks Reticulum, unknown protocols, or unknown senders here', () => {
    setBlocked('reticulum', ['5']);
    expect(isLoraSenderBlocked('reticulum', 5)).toBe(false);
    expect(isLoraSenderBlocked('zigbee', 5)).toBe(false);
    setBlocked('meshtastic', ['0']);
    expect(isLoraSenderBlocked('meshtastic', 0)).toBe(false);
  });

  it('allows everything before the blocklist is hydrated', () => {
    expect(isLoraSenderBlocked('meshtastic', 77)).toBe(false);
  });
});

describe('isLoraTextSenderBlocked (PacketRouter ingest)', () => {
  it('blocks a MeshCore channel line by its sender name even though from is 0', () => {
    setBlocked('meshcore', [nameKey('Spammer')]);
    expect(
      isLoraTextSenderBlocked('meshcore', {
        from: 0,
        rawText: 'Spammer: buy now',
        isChannel: true,
      }),
    ).toBe(true);
  });

  it('does not apply the name key to MeshCore direct messages', () => {
    setBlocked('meshcore', [nameKey('Spammer')]);
    expect(
      isLoraTextSenderBlocked('meshcore', {
        from: 0,
        rawText: 'Spammer: buy now',
        isChannel: false,
      }),
    ).toBe(false);
  });

  it('does not apply the name key to other LoRa protocols', () => {
    setBlocked('meshtastic', [nameKey('Spammer')]);
    expect(
      isLoraTextSenderBlocked('meshtastic', {
        from: 0,
        rawText: 'Spammer: buy now',
        isChannel: true,
      }),
    ).toBe(false);
  });

  it('still blocks by node id for MeshCom text', () => {
    setBlocked('meshcom', ['9']);
    expect(isLoraTextSenderBlocked('meshcom', { from: 9, rawText: 'hi', isChannel: true })).toBe(
      true,
    );
  });
});

describe('isMeshcoreChannelSenderBlocked (waiting queue and MQTT)', () => {
  it('blocks a resolved channel post by display name', () => {
    setBlocked('meshcore', [nameKey('Spammer')]);
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1234, displayName: 'Spammer' })).toBe(true);
    expect(isMeshcoreChannelSenderBlocked({ senderId: 1234, displayName: 'Friend' })).toBe(false);
  });
});

describe('isChatMessageSenderBlocked (display layer)', () => {
  it.each(['meshtastic', 'meshcom'] as const)('hides %s rows by sender id', (p) => {
    setBlocked(p, ['77']);
    expect(isChatMessageSenderBlocked(p, { sender_id: 77, channel: 0 })).toBe(true);
    expect(isChatMessageSenderBlocked(p, { sender_id: 78, channel: 0 })).toBe(false);
  });

  it('never hides your own rows, even if the id is blocked', () => {
    setBlocked('meshtastic', ['77']);
    expect(isChatMessageSenderBlocked('meshtastic', { sender_id: 77, channel: 0 }, 77)).toBe(false);
  });

  it('never hides rows with sender 0', () => {
    setBlocked('meshtastic', ['0']);
    expect(isChatMessageSenderBlocked('meshtastic', { sender_id: 0, channel: 0 })).toBe(false);
  });

  it('hides MeshCore channel rows by name and DM rows by pubkey', () => {
    const pubKey = new Uint8Array(32).map((_, i) => 200 - i);
    const nodeId = 0x11223344;
    registerMeshcorePubKey(nodeId, pubKey);
    setBlocked('meshcore', [nameKey('Spammer'), bytesToHex(pubKey)]);

    expect(
      isChatMessageSenderBlocked('meshcore', {
        sender_id: 999,
        sender_name: 'Spammer',
        channel: 0,
      }),
    ).toBe(true);
    expect(
      isChatMessageSenderBlocked('meshcore', {
        sender_id: 999,
        sender_name: 'Spammer',
        channel: -1,
      }),
    ).toBe(false);
    expect(
      isChatMessageSenderBlocked('meshcore', {
        sender_id: 999,
        sender_name: 'Spammer',
        channel: -2,
      }),
    ).toBe(true);
    expect(isChatMessageSenderBlocked('meshcore', { sender_id: nodeId, channel: -1 })).toBe(true);
  });

  it('hides Reticulum rows by LXMF sender hash', () => {
    const hash = 'a'.repeat(32);
    setBlocked('reticulum', [hash]);
    expect(
      isChatMessageSenderBlocked('reticulum', {
        sender_id: 0,
        channel: 0,
        reticulum_sender_hash: hash.toUpperCase(),
      }),
    ).toBe(true);
    expect(
      isChatMessageSenderBlocked('reticulum', {
        sender_id: 0,
        channel: 0,
        reticulum_sender_hash: 'b'.repeat(32),
      }),
    ).toBe(false);
  });

  it('hides an LXMF sender when the blocked key is the correlated RRC identity hash', () => {
    const identity = 'c'.repeat(32);
    const lxmf = 'd'.repeat(32);
    setBlocked('reticulum', [identity]);
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          lxmf,
          [
            {
              destination_hash: lxmf,
              identity_hash: identity,
              aspect: 'lxmf.delivery',
              hops: 1,
              last_seen: 1,
            },
          ],
        ],
      ]),
    });
    expect(
      isChatMessageSenderBlocked('reticulum', {
        sender_id: 0,
        channel: 0,
        reticulum_sender_hash: lxmf,
      }),
    ).toBe(true);
    expect(isReticulumLxmfSenderBlocked(lxmf)).toBe(true);
    expect(isReticulumLxmfSenderBlocked('e'.repeat(32))).toBe(false);
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
  });

  it.each(REGISTERED_MESH_PROTOCOLS)('is a no-op before %s is hydrated', (p) => {
    expect(isChatMessageSenderBlocked(p, { sender_id: 77, channel: 0 })).toBe(false);
  });
});
