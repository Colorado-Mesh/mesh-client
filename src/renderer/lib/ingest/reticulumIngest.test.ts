import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';
import { useBlockStore } from '@/renderer/stores/blockStore';
import type { MessageRecord } from '@/renderer/stores/messageStore';
import {
  RETICULUM_MESSAGE_ID_MAX_CHARS,
  RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS,
} from '@/shared/reticulumMessageSaveLimits';

import {
  ingestReticulumLxmfPayload,
  ingestReticulumLxmfPayloadWithSideEffects,
  isReticulumHashPrefixAlias,
  persistReticulumContactFromPayload,
  persistReticulumHistoryFromPayload,
  persistReticulumOutboundRecord,
  reticulumContactDisplayNameFromPayload,
  type ReticulumLxmfPayload,
} from './reticulumIngest';

const upsertMessage = vi.fn();
const upsertReticulumDestination = vi.fn();
const saveReticulumMessage = vi.fn();
let messagesState: Record<string, Record<string, MessageRecord>> = {};

vi.mock('@/renderer/stores/messageStore', () => ({
  upsertMessage: (...args: unknown[]) => upsertMessage(...args),
  useMessageStore: {
    getState: () => ({ messages: messagesState }),
  },
}));

const restoreDismissedContact = vi.fn();
const getPeer = vi.fn();
const stampHistoryPeer = vi.fn();
const upsertNodeRecordsForIdentity = vi.fn();
/** Identity → node map; missing keys simulate absent buckets (no Proxy auto-create). */
let nodesState: Record<string, Record<number, unknown>> = {};

vi.mock('@/renderer/stores/reticulumPeerStore', () => ({
  reticulumContactToNodeRecordPreservingLabel: (contact: { destination_hash: string }) => ({
    nodeId: 1,
    reticulumDestinationHash: contact.destination_hash,
  }),
  useReticulumPeerStore: {
    getState: () => ({
      restoreDismissedContact,
      getPeer,
      stampHistoryPeer,
      contacts: new Map(),
      history: new Map(),
      peers: new Map(),
    }),
  },
}));

vi.mock('@/renderer/stores/nodeStore', () => ({
  upsertNodeRecordsForIdentity: (...args: unknown[]) => upsertNodeRecordsForIdentity(...args),
  useNodeStore: {
    getState: () => ({
      nodes: nodesState,
    }),
  },
}));

const relayDirectMessageToTak = vi.fn();
vi.mock('@/renderer/lib/tak/takDirectMessages', () => ({
  relayDirectMessageToTak: (...args: unknown[]) => relayDirectMessageToTak(...args),
}));

const queueReticulumInboundAck = vi.fn();
vi.mock('@/renderer/lib/reticulum/reticulumInboundAck', () => ({
  queueReticulumInboundAck: (...args: unknown[]) => queueReticulumInboundAck(...args),
}));

beforeEach(() => {
  relayDirectMessageToTak.mockReset();
  upsertReticulumDestination.mockReset();
  upsertReticulumDestination.mockResolvedValue(undefined);
  saveReticulumMessage.mockReset();
  saveReticulumMessage.mockResolvedValue(undefined);
  restoreDismissedContact.mockReset();
  stampHistoryPeer.mockReset();
  upsertNodeRecordsForIdentity.mockReset();
  getPeer.mockReset();
  getPeer.mockReturnValue(undefined);
  nodesState = {};
  vi.stubGlobal('window', {
    electronAPI: {
      db: { upsertReticulumDestination, saveReticulumMessage },
    },
  });
});

describe('reticulumIngest alias helpers', () => {
  const hash = 'deadbeef'.repeat(4);

  it('detects hash-prefix placeholders', () => {
    expect(isReticulumHashPrefixAlias(hash, 'deadbeefdead')).toBe(true);
    expect(isReticulumHashPrefixAlias(hash, 'Alice')).toBe(false);
  });

  it('omits hash-prefix names from contact upsert payload', () => {
    expect(
      reticulumContactDisplayNameFromPayload({
        sender_hash: hash,
        sender_name: 'deadbeefdead',
      }),
    ).toBeUndefined();
    expect(
      reticulumContactDisplayNameFromPayload({
        sender_hash: hash,
        sender_name: 'Alice',
      }),
    ).toBe('Alice');
  });

  it('extracts server_name from JSON sender_name and rejects RMAP blobs', () => {
    expect(
      reticulumContactDisplayNameFromPayload({
        sender_hash: hash,
        sender_name: '{"server_name": "FOXDPI RetiBBS"}',
      }),
    ).toBe('FOXDPI RetiBBS');
    expect(
      reticulumContactDisplayNameFromPayload({
        sender_hash: hash,
        sender_name: '{"h":"5440f5d4485a00fb8441ad94fbdee46e","ha":"0"}',
      }),
    ).toBeUndefined();
  });

  it('persistReticulumContactFromPayload skips display_name for hash prefix (explicit save helper)', async () => {
    await persistReticulumContactFromPayload({
      sender_hash: hash,
      sender_name: 'deadbeefdead',
      timestamp: 1_700_000_000_000,
    });
    expect(upsertReticulumDestination).toHaveBeenCalledWith({
      destination_hash: hash,
      last_heard: 1_700_000_000,
      is_contact: true,
    });
  });

  it('persistReticulumContactFromPayload keeps real display names (explicit save helper)', async () => {
    await persistReticulumContactFromPayload({
      sender_hash: hash,
      sender_name: 'Alice',
      timestamp: 1_700_000_000_000,
    });
    expect(upsertReticulumDestination).toHaveBeenCalledWith({
      destination_hash: hash,
      display_name: 'Alice',
      last_heard: 1_700_000_000,
      is_contact: true,
    });
  });

  it('persistReticulumContactFromPayload uses to_hash for outbound helper payloads', async () => {
    const peerHash = 'cafebabe'.repeat(4);
    getPeer.mockReturnValue({ display_name: 'Bob' });
    await persistReticulumContactFromPayload({
      sender_hash: hash,
      sender_name: 'Me',
      to_hash: peerHash,
      direction: 'outbound',
      timestamp: 1_700_000_000_000,
    });
    expect(restoreDismissedContact).toHaveBeenCalledWith(peerHash);
    expect(upsertReticulumDestination).toHaveBeenCalledWith({
      destination_hash: peerHash,
      display_name: 'Bob',
      last_heard: 1_700_000_000,
      is_contact: true,
    });
  });

  it('persistReticulumHistoryFromPayload stamps last_heard without is_contact', async () => {
    getPeer.mockReturnValue({
      destination_hash: hash,
      last_heard: 1_700_000_000,
      display_name: 'Alice',
    });
    await persistReticulumHistoryFromPayload({
      sender_hash: hash,
      sender_name: 'Alice',
      timestamp: 1_700_000_000_000,
    });
    expect(restoreDismissedContact).not.toHaveBeenCalled();
    expect(upsertReticulumDestination).toHaveBeenCalledWith({
      destination_hash: hash,
      display_name: 'Alice',
      last_heard: 1_700_000_000,
    });
    expect(stampHistoryPeer).toHaveBeenCalledWith(hash, {
      last_heard: 1_700_000_000,
      display_name: 'Alice',
    });
    expect(upsertNodeRecordsForIdentity).toHaveBeenCalled();
  });
});

describe('reticulumIngest side effects — history stamp, no auto-contact', () => {
  beforeEach(() => {
    upsertMessage.mockClear();
    messagesState = {};
    getPeer.mockImplementation((hash: string) => ({
      destination_hash: hash,
      last_heard: 1_700_000_000,
      display_name: 'Peer',
    }));
    useBlockStore.setState({
      byProtocol: {
        reticulum: { identityId: 'id-1', hashes: new Set(), entries: [], loaded: true },
      },
    });
  });

  it('inbound LXMF stamps history last_heard without is_contact', async () => {
    const hash = 'allowedhash1234567890allowedhash12';
    const ingested = ingestReticulumLxmfPayloadWithSideEffects('id-1', {
      sender_hash: hash,
      sender_name: 'Alice',
      text: 'hello',
      direction: 'inbound',
      timestamp: 1_700_000_000_000,
    });
    expect(ingested).toBe(true);
    expect(upsertMessage).toHaveBeenCalled();
    expect(saveReticulumMessage).toHaveBeenCalled();
    expect(restoreDismissedContact).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(upsertReticulumDestination).toHaveBeenCalledWith({
        destination_hash: hash,
        display_name: 'Alice',
        last_heard: 1_700_000_000,
      });
    });
    const historyUpsert = upsertReticulumDestination.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((row) => row.destination_hash === hash && row.last_heard != null);
    expect(historyUpsert).toBeDefined();
    expect(historyUpsert).not.toHaveProperty('is_contact');
    expect(stampHistoryPeer).toHaveBeenCalled();
  });

  // Every sidecar payload carries `timestamp`; one without it must still give the stored row and
  // the saved row one time, so both get one hash and the saved row keeps the store's receipt.
  it('gives a payload without a timestamp one time for the stored and the saved row', () => {
    let clock = 1_700_000_000_000;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 7));
    upsertMessage.mockImplementation((identityId: string, record: MessageRecord) => {
      messagesState[identityId] = {
        ...messagesState[identityId],
        [record.id]: { ...record, receivedAt: 4_242 },
      };
    });
    try {
      const ingested = ingestReticulumLxmfPayloadWithSideEffects('id-1', {
        sender_hash: 'allowedhash1234567890allowedhash12',
        sender_name: 'Alice',
        text: 'no stamp',
        direction: 'inbound',
      });
      expect(ingested).toBe(true);
      const stored = upsertMessage.mock.calls[0]?.[1] as MessageRecord;
      expect(saveReticulumMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          message_hash: stored.id,
          timestamp: stored.timestamp,
          received_at: 4_242,
        }),
      );
    } finally {
      now.mockRestore();
      upsertMessage.mockReset();
    }
  });

  it('passes replacesMessageHash through to saveReticulumMessage as replaces_message_hash', async () => {
    const selfHash = 'deadbeef'.repeat(4);
    const peerHash = 'cafebabe'.repeat(4);
    const messageHash = 'aa'.repeat(16);
    const pendingId = 'reticulum-pending-1';
    const ingested = ingestReticulumLxmfPayloadWithSideEffects(
      'id-1',
      {
        sender_hash: selfHash,
        sender_name: 'Me',
        to_hash: peerHash,
        text: 'outbound',
        direction: 'outbound',
        timestamp: 1_700_000_000_000,
        message_hash: messageHash,
      },
      { replacesMessageHash: pendingId },
    );
    expect(ingested).toBe(true);
    await vi.waitFor(() => {
      expect(saveReticulumMessage).toHaveBeenCalled();
    });
    const saveArg = saveReticulumMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saveArg.message_hash).toBe(messageHash);
    expect(saveArg.replaces_message_hash).toBe(pendingId);
  });

  // The senders build the pending row, hand it to addMessage (which stamps the receipt in the
  // store) and save the row they built, which has no receipt; the save must take the store's.
  it('saves a pending send with the receipt the store gave it', async () => {
    const pending: MessageRecord = {
      id: 'reticulum-pending-77',
      from: 1,
      to: 2,
      payload: 'pending send',
      channelIndex: 0,
      timestamp: 1_700_000_000_000,
      status: 'sending',
    };
    messagesState['id-1'] = { [pending.id]: { ...pending, receivedAt: 4_242 } };
    persistReticulumOutboundRecord(
      'id-1',
      pending,
      'aa'.repeat(16),
      'Me',
      'bb'.repeat(16),
      'sending',
    );
    await vi.waitFor(() => {
      expect(saveReticulumMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message_hash: pending.id, received_at: 4_242 }),
      );
    });
  });

  it('keeps the receipt a row already carries over the store copy', async () => {
    const row: MessageRecord = {
      id: 'reticulum-pending-78',
      from: 1,
      to: 2,
      payload: 'own receipt',
      channelIndex: 0,
      timestamp: 1_700_000_000_000,
      status: 'acked',
      receivedAt: 5_555,
    };
    messagesState['id-1'] = { [row.id]: { ...row, receivedAt: 4_242 } };
    persistReticulumOutboundRecord('id-1', row, 'aa'.repeat(16), 'Me', 'bb'.repeat(16), 'acked');
    await vi.waitFor(() => {
      expect(saveReticulumMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message_hash: row.id, received_at: 5_555 }),
      );
    });
  });

  it('omits replaces_message_hash when replacesMessageHash is absent', async () => {
    const hash = 'allowedhash1234567890allowedhash12';
    ingestReticulumLxmfPayloadWithSideEffects('id-1', {
      sender_hash: hash,
      sender_name: 'Alice',
      text: 'hello',
      direction: 'inbound',
      timestamp: 1_700_000_000_000,
    });
    await vi.waitFor(() => {
      expect(saveReticulumMessage).toHaveBeenCalled();
    });
    const saveArg = saveReticulumMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saveArg).not.toHaveProperty('replaces_message_hash');
  });

  it('outbound LXMF stamps recipient history without is_contact', async () => {
    const selfHash = 'deadbeef'.repeat(4);
    const peerHash = 'cafebabe'.repeat(4);
    getPeer.mockReturnValue({
      destination_hash: peerHash,
      display_name: 'Bob',
      last_heard: 1_700_000_000,
    });
    const ingested = ingestReticulumLxmfPayloadWithSideEffects('id-1', {
      sender_hash: selfHash,
      sender_name: 'Me',
      to_hash: peerHash,
      text: 'hello',
      direction: 'outbound',
      timestamp: 1_700_000_000_000,
    });
    expect(ingested).toBe(true);
    expect(upsertMessage).toHaveBeenCalled();
    expect(saveReticulumMessage).toHaveBeenCalled();
    expect(restoreDismissedContact).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(upsertReticulumDestination).toHaveBeenCalledWith({
        destination_hash: peerHash,
        display_name: 'Bob',
        last_heard: 1_700_000_000,
      });
    });
    const historyUpsert = upsertReticulumDestination.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((row) => row.destination_hash === peerHash && row.last_heard != null);
    expect(historyUpsert).toBeDefined();
    expect(historyUpsert).not.toHaveProperty('is_contact');
    expect(stampHistoryPeer).toHaveBeenCalledWith(peerHash, {
      last_heard: 1_700_000_000,
      display_name: 'Bob',
    });
  });

  it('history persist tolerates missing identity node bucket', async () => {
    const hash = 'allowedhash1234567890allowedhash12';
    getPeer.mockReturnValue({
      destination_hash: hash,
      display_name: 'Alice',
      last_heard: 1_700_000_000,
    });
    nodesState = {};
    await persistReticulumHistoryFromPayload(
      {
        sender_hash: hash,
        sender_name: 'Alice',
        text: 'hello',
        direction: 'inbound',
        timestamp: 1_700_000_000_000,
      },
      'id-no-bucket',
    );
    expect(upsertNodeRecordsForIdentity).toHaveBeenCalledWith('id-no-bucket', expect.any(Array));
  });
});

describe('reticulumIngest blocked senders', () => {
  beforeEach(() => {
    upsertMessage.mockClear();
    messagesState = {};
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'id-1',
          hashes: new Set(['deadbeef1234567890deadbeef12345678']),
          entries: [],
          loaded: true,
        },
      },
    });
  });

  it('skips ingest for blocked sender_hash', () => {
    const ingested = ingestReticulumLxmfPayload('id-1', {
      sender_hash: 'deadbeef1234567890deadbeef12345678',
      text: 'hello',
      direction: 'inbound',
    });
    expect(ingested).toBe(false);
  });

  it('ingests non-blocked sender', () => {
    const ingested = ingestReticulumLxmfPayload('id-1', {
      sender_hash: 'allowedhash1234567890allowedhash12',
      text: 'hello',
      direction: 'inbound',
    });
    expect(ingested).toBe(true);
  });

  it('leaves no peer icon, DB row, or history stamp for a blocked sender', () => {
    const payload: ReticulumLxmfPayload = {
      sender_hash: 'deadbeef1234567890deadbeef12345678',
      text: 'hello',
      direction: 'inbound',
      timestamp: 1_700_000_000,
      icon_appearance: {
        icon_name: 'rocket',
        foreground_rgb: [1, 2, 3],
        background_rgb: [4, 5, 6],
      },
    };
    const ingested = ingestReticulumLxmfPayloadWithSideEffects('id-1', payload);
    expect(ingested).toBe(false);
    expect(upsertReticulumDestination).not.toHaveBeenCalled();
    expect(saveReticulumMessage).not.toHaveBeenCalled();
    expect(stampHistoryPeer).not.toHaveBeenCalled();
  });

  it('still persists the icon for a non-blocked sender with the same payload', () => {
    const payload: ReticulumLxmfPayload = {
      sender_hash: 'allowedhash1234567890allowedhash12',
      text: 'hello',
      direction: 'inbound',
      timestamp: 1_700_000_000,
      icon_appearance: {
        icon_name: 'rocket',
        foreground_rgb: [1, 2, 3],
        background_rgb: [4, 5, 6],
      },
    };
    ingestReticulumLxmfPayloadWithSideEffects('id-1', payload);
    expect(upsertReticulumDestination).toHaveBeenCalledWith(
      expect.objectContaining({ destination_hash: 'allowedhash1234567890allowedhash12' }),
    );
  });
});

describe('reticulumIngest reactions', () => {
  beforeEach(() => {
    upsertMessage.mockClear();
    messagesState = {};
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'offline-reticulum',
          hashes: new Set(),
          entries: [],
          loaded: true,
        },
      },
    });
  });

  it('stores reaction_target as tapback parent hash', () => {
    const parentHash = 'bb'.repeat(16);
    const ok = ingestReticulumLxmfPayload('offline-reticulum', {
      sender_hash: 'aa'.repeat(16),
      sender_name: 'Peer',
      text: '👍',
      timestamp: 1_700_000_000_000,
      reaction_target: parentHash,
      message_hash: 'cc'.repeat(16),
    });
    expect(ok).toBe(true);
    expect(upsertMessage).toHaveBeenCalled();
    const record = upsertMessage.mock.calls.at(-1)?.[1] as {
      tapback?: boolean;
      reticulumReplyToHash?: string;
    };
    expect(record.tapback).toBe(true);
    expect(record.reticulumReplyToHash).toBe(parentHash);
  });
});

describe('reticulumIngest reply quotes', () => {
  const identityId = 'offline-reticulum';
  const parentHash = 'ab'.repeat(32);
  const childHash = 'cd'.repeat(32);
  const senderHash = '11'.repeat(16);

  beforeEach(() => {
    upsertMessage.mockClear();
    messagesState = {
      [identityId]: {
        [parentHash]: {
          id: parentHash,
          from: 1,
          senderName: 'Alice',
          to: 2,
          payload: 'Original parent body that is long enough to truncate in previews',
          channelIndex: 0,
          timestamp: 1_700_000_000_000,
          status: 'acked',
          reticulumMessageHash: parentHash,
        },
      },
    };
    useBlockStore.setState({
      byProtocol: {
        reticulum: { identityId, hashes: new Set(), entries: [], loaded: true },
      },
    });
  });

  it('enriches replyPreview fields from parent hash in store', () => {
    const ok = ingestReticulumLxmfPayload(identityId, {
      sender_hash: senderHash,
      sender_name: 'Bob',
      text: 'reply body',
      timestamp: 1_700_000_001_000,
      reply_to_hash: parentHash,
      message_hash: childHash,
      direction: 'inbound',
    });
    expect(ok).toBe(true);
    const record = upsertMessage.mock.calls.at(-1)?.[1] as MessageRecord;
    expect(record.reticulumReplyToHash).toBe(parentHash);
    expect(record.replyPreviewSender).toBe('Alice');
    expect(record.replyPreviewText).toBe('Original parent body that is long enough to trunca…');
  });

  it('uses wire reply_preview_text when parent is absent', () => {
    messagesState = {};
    const ok = ingestReticulumLxmfPayload(identityId, {
      sender_hash: senderHash,
      sender_name: 'Bob',
      text: 'reply body',
      timestamp: 1_700_000_001_000,
      reply_to_hash: parentHash,
      reply_preview_text: 'Quoted offline',
      reply_preview_sender: 'Carol',
      message_hash: childHash,
      direction: 'inbound',
    });
    expect(ok).toBe(true);
    const record = upsertMessage.mock.calls.at(-1)?.[1] as MessageRecord;
    expect(record.reticulumReplyToHash).toBe(parentHash);
    expect(record.replyPreviewText).toBe('Quoted offline');
    expect(record.replyPreviewSender).toBe('Carol');
  });
});

describe('Reticulum per-message radio evidence', () => {
  beforeEach(() => {
    upsertMessage.mockClear();
    messagesState = {};
    useBlockStore.setState({ byProtocol: {} });
  });

  it('preserves verified RF measurements including zero independently of the cached route', () => {
    ingestReticulumLxmfPayload('id-1', {
      sender_hash: 'cd'.repeat(16),
      message_hash: 'ab'.repeat(32),
      text: 'RF frame',
      direction: 'inbound',
      received_via: 'tcp',
      rx_radio_transport: 'rf',
      rx_snr: 0,
      rx_rssi: -98,
      rx_hops: 0,
    });
    expect(upsertMessage).toHaveBeenCalledWith(
      'id-1',
      expect.objectContaining({
        receivedVia: 'tcp',
        rxRadioTransport: 'rf',
        rxSnr: 0,
        rxRssi: -98,
        rxHops: 0,
      }),
    );
  });

  it.each(['inbound', 'outbound'])(
    'does not treat a cached RF route or unverified measurements as evidence (%s)',
    (direction) => {
      ingestReticulumLxmfPayload('id-1', {
        sender_hash: 'cd'.repeat(16),
        text: 'route only',
        direction,
        received_via: 'rf',
        rx_snr: 12,
        rx_rssi: -10,
        rx_hops: 2,
        ...(direction === 'outbound' ? { rx_radio_transport: 'rf' as const } : {}),
      });
      const record = upsertMessage.mock.calls[0]?.[1] as MessageRecord;
      expect(record.rxRadioTransport).toBeUndefined();
      expect(record.rxSnr).toBeUndefined();
      expect(record.rxRssi).toBeUndefined();
      expect(record.rxHops).toBeUndefined();
    },
  );
});

describe('reticulumIngest TAK relay', () => {
  const SENDER = 'aa'.repeat(16);
  const inbound = {
    sender_hash: SENDER,
    sender_name: 'Field Laptop',
    text: 'are you there?',
    timestamp: 1_700_000_000_000,
    message_hash: 'cc'.repeat(16),
    direction: 'inbound',
  };

  beforeEach(() => {
    upsertMessage.mockClear();
    messagesState = {};
    useBlockStore.setState({
      byProtocol: {
        reticulum: { identityId: 'id-rt', hashes: new Set(), entries: [], loaded: true },
      },
    });
  });

  it('hands a newly stored LXMF message from a peer to TAK', () => {
    expect(ingestReticulumLxmfPayload('id-rt', inbound)).toBe(true);
    expect(relayDirectMessageToTak).toHaveBeenCalledExactlyOnceWith('id-rt', 'reticulum', {
      nodeId: Number.parseInt(SENDER.slice(0, 12), 16) >>> 0,
      senderName: 'Field Laptop',
      text: 'are you there?',
      timestampMs: 1_700_000_000_000,
    });
  });

  it('leaves out a message already stored, our own sends, and reactions', () => {
    messagesState = { 'id-rt': { ['cc'.repeat(16)]: { id: 'cc'.repeat(16) } as MessageRecord } };
    ingestReticulumLxmfPayload('id-rt', inbound);
    messagesState = {};
    ingestReticulumLxmfPayload('id-rt', { ...inbound, direction: 'outbound' });
    ingestReticulumLxmfPayload('id-rt', {
      ...inbound,
      message_hash: 'dd'.repeat(16),
      reaction_target: 'bb'.repeat(16),
    });
    expect(relayDirectMessageToTak).not.toHaveBeenCalled();
  });
});

describe('reticulumIngest inbound confirmation to the sidecar', () => {
  const blockedSender = 'deadbeef1234567890deadbeef12345678';
  const messageHash = 'ab'.repeat(32);

  function inbound(overrides: Partial<ReticulumLxmfPayload> = {}): ReticulumLxmfPayload {
    return {
      sender_hash: 'senderhash1234567890senderhash1234',
      sender_name: 'Alice',
      text: 'from the local inbox',
      direction: 'inbound',
      timestamp: 1_700_000_000_000,
      message_hash: messageHash,
      delivery_method: 'propagated',
      ...overrides,
    };
  }

  /** Let the fire-and-forget save settle. */
  async function settled(): Promise<void> {
    await vi.waitFor(() => {
      expect(saveReticulumMessage).toHaveBeenCalled();
    });
    await Promise.resolve();
    await Promise.resolve();
  }

  beforeEach(() => {
    queueReticulumInboundAck.mockReset();
    upsertMessage.mockClear();
    messagesState = {};
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'id-1',
          hashes: new Set([blockedSender]),
          entries: [],
          loaded: true,
        },
      },
    });
  });

  it('confirms an inbound message once it is stored', async () => {
    saveReticulumMessage.mockResolvedValue({ changes: 1 });
    expect(ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound())).toBe(true);
    await vi.waitFor(() => {
      expect(queueReticulumInboundAck).toHaveBeenCalledWith(messageHash);
    });
  });

  it('does not confirm a message the database did not store', async () => {
    saveReticulumMessage.mockResolvedValue({ changes: 0 });
    ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound());
    await settled();
    expect(queueReticulumInboundAck).not.toHaveBeenCalled();
  });

  it('does not confirm a message whose save failed', async () => {
    saveReticulumMessage.mockRejectedValue(new Error('db:saveReticulumMessage: closed'));
    ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound());
    await settled();
    expect(queueReticulumInboundAck).not.toHaveBeenCalled();
  });

  it('confirms a blocked sender, whose message the app drops on purpose', () => {
    expect(
      ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound({ sender_hash: blockedSender })),
    ).toBe(false);
    expect(queueReticulumInboundAck).toHaveBeenCalledWith(messageHash);
  });

  it('confirms an inbound message with no text to store', () => {
    expect(ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound({ text: '' }))).toBe(false);
    expect(queueReticulumInboundAck).toHaveBeenCalledWith(messageHash);
  });

  it('confirms at once, without a save, text longer than the database stores', () => {
    const warn = mockConsoleWarn();
    const text = 'x'.repeat(RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS + 1);
    expect(ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound({ text }))).toBe(true);
    expect(queueReticulumInboundAck).toHaveBeenCalledWith(messageHash);
    expect(saveReticulumMessage).not.toHaveBeenCalled();
    expect(warn.spy).toHaveBeenCalledTimes(1);
    const line = String(warn.spy.mock.calls[0]?.[0]);
    expect(line).toContain('mcL1612');
    expect(line.length).toBeLessThan(200);
    warn.restore();
  });

  it('confirms at once, without a save, a sender id longer than the database stores', () => {
    const warn = mockConsoleWarn();
    const sender = 's'.repeat(RETICULUM_MESSAGE_ID_MAX_CHARS + 1);
    ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound({ sender_hash: sender }));
    expect(queueReticulumInboundAck).toHaveBeenCalledWith(messageHash);
    expect(saveReticulumMessage).not.toHaveBeenCalled();
    expect(String(warn.spy.mock.calls[0]?.[0])).toContain('mcL1612');
    warn.restore();
  });

  it('saves text exactly at the limit and confirms it only once stored', async () => {
    saveReticulumMessage.mockResolvedValue({ changes: 1 });
    const text = 'x'.repeat(RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS);
    ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound({ text }));
    expect(queueReticulumInboundAck).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(queueReticulumInboundAck).toHaveBeenCalledWith(messageHash);
    });
    expect(saveReticulumMessage).toHaveBeenCalledWith(expect.objectContaining({ payload: text }));
  });

  it('never confirms our own outbound messages', async () => {
    saveReticulumMessage.mockResolvedValue({ changes: 1 });
    ingestReticulumLxmfPayloadWithSideEffects('id-1', inbound({ direction: 'outbound' }));
    await settled();
    expect(queueReticulumInboundAck).not.toHaveBeenCalled();
  });
});
