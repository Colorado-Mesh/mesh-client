import { afterEach, describe, expect, it } from 'vitest';

import { useBlockStore } from '@/renderer/stores/blockStore';
import { normalizeBlockedHash } from '@/shared/blockedContactHash';
import { bytesToHex } from '@/shared/hexBytes';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  isChatMessageSenderBlocked,
  isLoraBlocklistProtocol,
  isLoraSenderBlocked,
  isLoraTextSenderBlocked,
  isMeshcoreChannelSenderBlocked,
  LORA_BLOCKLIST_SCOPE_ID,
  loraBlockHashesForNode,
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

  it('adds the display-name key for MeshCore when the long name is real', () => {
    expect(loraBlockHashesForNode('meshcore', 7, undefined, 'Alice')).toEqual([
      '7',
      nameKey('Alice'),
    ]);
  });

  it('ignores placeholder long names and empty names for MeshCore', () => {
    expect(loraBlockHashesForNode('meshcore', 7, undefined, '')).toEqual(['7']);
    expect(loraBlockHashesForNode('meshcore', 7, undefined, 'Unknown')).toEqual(['7']);
  });

  it('uses only the node id for MeshCom callsign nodes', () => {
    expect(loraBlockHashesForNode('meshcom', 7)).toEqual(['7']);
    expect(loraBlockHashesForNode('meshcom', 7, undefined, 'DL1ABC')).toEqual(['7']);
  });

  it('returns no keys for protocols without a LoRa blocklist', () => {
    expect(loraBlockHashesForNode('reticulum', 7)).toEqual([]);
  });
});

describe('meshcoreChannelNameBlockKey', () => {
  it('returns null for empty and shared Unknown names', () => {
    expect(meshcoreChannelNameBlockKey('')).toBeNull();
    expect(meshcoreChannelNameBlockKey('   ')).toBeNull();
    expect(meshcoreChannelNameBlockKey(undefined)).toBeNull();
    expect(meshcoreChannelNameBlockKey('Unknown')).toBeNull();
  });

  it('is namespaced and survives normalizeBlockedHash unchanged', () => {
    const key = nameKey('Alice');
    expect(key).toMatch(/^ace\d+$/);
    expect(normalizeBlockedHash(key)).toBe(key);
  });

  it('can never equal a node-id key (digits only) or a pubkey key (64 hex)', () => {
    const key = nameKey('Alice');
    expect(key).not.toMatch(/^\d+$/);
    expect(key.length).toBeLessThan(64);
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

  it.each(REGISTERED_MESH_PROTOCOLS)('is a no-op before %s is hydrated', (p) => {
    expect(isChatMessageSenderBlocked(p, { sender_id: 77, channel: 0 })).toBe(false);
  });
});
