/**
 * Regression: MeshCore chat history must hydrate from SQLite on mount (no device
 * connection). Previously message hydration only ran in initConn, so restarts
 * showed an empty thread until a radio connected.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '@/shared/offlineProtocolIdentityIds';

import { packetRouter } from '../lib/drivers/PacketRouter';
import {
  flushMeshcoreMessageWrites,
  type MeshcoreMessageWriteRow,
  resetCoalescedMeshcoreMessageWritesForTests,
} from '../lib/ingest/coalescedMeshcoreMessageWrites';
import { attachMeshcoreIngest } from '../lib/ingest/meshcoreIngest';
import { meshcoreChatStubNodeIdFromDisplayName } from '../lib/meshcoreUtils';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { clearMessageIdentity } from '../stores/messageStore';

const SENDER_ID = 0x12345678;

/** Node that exists only in meshcore_contacts (not as a message sender) — exercises first `savedNodes` hop merge. */
const CONTACT_ONLY_ID = 0xcafe0001;
const CONTACT_ONLY_PUBKEY_HEX = Array.from({ length: 32 }, (_, i) =>
  ((i * 11 + 7) & 0xff).toString(16).padStart(2, '0'),
).join('');

/** Transport metadata line that must not appear as channel chat (regression: DB hydration must filter). */
const ACK_TRANSPORT_PAYLOAD =
  'ack @[Digi Mobile] | ca,18,9c,72,97,69,0a | SNR: 12.0 dB | RSSI: -25 dBm | Received at: 12:56:35';

function sampleMeshcoreDbRow() {
  return {
    id: 42,
    sender_id: SENDER_ID,
    sender_name: 'Alice',
    payload: 'Hello from DB',
    channel_idx: 0,
    timestamp: 1_700_000_000_000,
    status: 'acked',
    packet_id: null as number | null,
    emoji: null as number | null,
    reply_id: null as number | null,
    to_node: null as number | null,
    received_via: 'mqtt' as const,
  };
}

function sampleAckOnlyMeshcoreDbRow() {
  return {
    ...sampleMeshcoreDbRow(),
    id: 99,
    payload: ACK_TRANSPORT_PAYLOAD,
  };
}

function sampleIncomingDmMeshcoreDbRow() {
  return {
    ...sampleMeshcoreDbRow(),
    id: 55,
    channel_idx: -1,
    to_node: 0x11111111,
    payload: 'Incoming DM from DB',
  };
}

function mockMountHydration(opts?: {
  contacts?: unknown[];
  nodes?: unknown[];
  hopHistory?: unknown[];
  messages?: unknown[];
}): void {
  vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
    contacts: opts?.contacts ?? [],
    nodes: (opts?.nodes ?? []) as never[],
    hopHistory: (opts?.hopHistory ?? []) as never[],
    messages: opts?.messages ?? [],
  });
}

describe('useMeshcoreRuntime mount hydration', () => {
  beforeEach(() => {
    mockMountHydration({ messages: [sampleMeshcoreDbRow()] });
  });

  afterEach(() => {
    mockMountHydration();
  });

  it('loads persisted meshcore messages from SQLite on mount without connecting a device', async () => {
    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });

    const m = result.current.messages[0];
    expect(m.payload).toBe('Hello from DB');
    expect(m.sender_name).toBe('Alice');
    expect(m.sender_id).toBe(SENDER_ID);
    expect(m.isHistory).toBeUndefined();
    expect(m.receivedVia).toBe('mqtt');

    expect(result.current.nodes.has(SENDER_ID)).toBe(true);
    expect(result.current.nodes.get(SENDER_ID)?.long_name).toBe('Alice');
  });

  it('hydrates hops_away for message stub senders from nodes table when meshcore_contacts has no row', async () => {
    mockMountHydration({
      messages: [sampleMeshcoreDbRow()],
      nodes: [{ node_id: SENDER_ID, hops: 5, hops_away: null }],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.nodes.get(SENDER_ID)?.hops_away).toBe(5);
    });
  });

  it('hydrates hops from nodes table for both meshcore_contacts rows and message-only stubs in one DB load', async () => {
    mockMountHydration({
      contacts: [
        {
          node_id: CONTACT_ONLY_ID,
          public_key: CONTACT_ONLY_PUBKEY_HEX,
          adv_name: 'ContactOnly',
          contact_type: 2,
          last_advert: 1_700_000_000,
          adv_lat: null as number | null,
          adv_lon: null as number | null,
          last_snr: 0,
          last_rssi: 0,
          favorited: 0,
          nickname: null as string | null,
          hops_away: null as number | null,
          on_radio: 0,
          last_synced_from_radio: null as string | null,
        },
      ],
      messages: [sampleMeshcoreDbRow()],
      nodes: [
        { node_id: CONTACT_ONLY_ID, hops: 3, hops_away: null },
        { node_id: SENDER_ID, hops: 7, hops_away: null },
      ],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.nodes.get(CONTACT_ONLY_ID)?.hops_away).toBe(3);
      expect(result.current.nodes.get(SENDER_ID)?.hops_away).toBe(7);
    });
  });

  it('uses nodes.hops_away when nodes.hops is null for a message stub', async () => {
    mockMountHydration({
      messages: [sampleMeshcoreDbRow()],
      nodes: [{ node_id: SENDER_ID, hops: null, hops_away: 4 }],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.nodes.get(SENDER_ID)?.hops_away).toBe(4);
    });
  });

  it('leaves messages empty when the DB returns no rows', async () => {
    mockMountHydration({ messages: [] });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(window.electronAPI.db.getMeshcoreIdentityHydration).toHaveBeenCalled();
    });

    expect(result.current.messages).toEqual([]);
  });

  it('does not surface persisted ack transport-status lines as chat messages', async () => {
    mockMountHydration({ messages: [sampleAckOnlyMeshcoreDbRow()] });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(window.electronAPI.db.getMeshcoreIdentityHydration).toHaveBeenCalled();
    });

    expect(result.current.messages).toEqual([]);
  });

  it('filters ack transport lines from DB but keeps normal messages', async () => {
    mockMountHydration({
      messages: [sampleAckOnlyMeshcoreDbRow(), { ...sampleMeshcoreDbRow(), id: 43 }],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });

    expect(result.current.messages[0].payload).toBe('Hello from DB');
    expect(result.current.messages[0].sender_name).toBe('Alice');
  });

  it('hydrates persisted incoming DMs with to_node for DM filtering', async () => {
    const dmRow = sampleIncomingDmMeshcoreDbRow();
    mockMountHydration({ messages: [dmRow] });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });

    const dm = result.current.messages[0];
    expect(dm.payload).toBe('Incoming DM from DB');
    expect(dm.to).toBe(dmRow.to_node);
    expect(dm.channel).toBe(-1);
  });

  it('hydrates payloads containing colons as-is when sender_name is set (not wire re-parse)', async () => {
    mockMountHydration({
      messages: [
        {
          ...sampleMeshcoreDbRow(),
          id: 60,
          payload: 'Re: see below — 12:30 meet',
        },
      ],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });

    expect(result.current.messages[0].payload).toBe('Re: see below — 12:30 meet');
    expect(result.current.messages[0].sender_name).toBe('Alice');
  });

  it('hydrates reaction rows with emoji, reply_id, and numeric coercion from DB', async () => {
    const parentTs = 1_700_000_000_100;
    const likeCode = 0x1f44d;
    mockMountHydration({
      messages: [
        {
          ...sampleMeshcoreDbRow(),
          id: 61,
          payload: 'parent text',
          timestamp: parentTs,
          packet_id: 77 as number | null,
        },
        {
          ...sampleMeshcoreDbRow(),
          id: 62,
          sender_id: SENDER_ID + 1,
          sender_name: 'Bob',
          payload: String.fromCodePoint(likeCode),
          timestamp: parentTs + 1000,
          emoji: likeCode,
          reply_id: 77 as number | null,
        },
      ],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(2);
    });

    const reaction = result.current.messages.find((m) => m.emoji != null);
    expect(reaction).toBeDefined();
    expect(reaction!.emoji).toBe(likeCode);
    expect(reaction!.replyId).toBe(77);
    expect(reaction!.payload).toBe(String.fromCodePoint(likeCode));
  });

  it('coerces string emoji and reply_id from DB drivers into numbers', async () => {
    const parentTs = 1_700_000_000_200;
    mockMountHydration({
      messages: [
        {
          ...sampleMeshcoreDbRow(),
          id: 70,
          payload: 'x',
          timestamp: parentTs,
          packet_id: 99 as number | null,
        },
        {
          ...sampleMeshcoreDbRow(),
          id: 71,
          sender_name: 'Bob',
          payload: '👍',
          timestamp: parentTs + 500,
          emoji: '128077' as unknown as number | null,
          reply_id: '99' as unknown as number | null,
        },
      ],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(2);
    });

    const reaction = result.current.messages.find((m) => m.emoji === 128077);
    expect(reaction?.replyId).toBe(99);
  });

  it('legacy DB: Unknown sender + long wire-style line still normalizes once', async () => {
    mockMountHydration({
      messages: [
        {
          ...sampleMeshcoreDbRow(),
          id: 80,
          sender_id: null,
          sender_name: 'Unknown',
          payload: 'NVON 01: legacy full line body',
          timestamp: 1_700_000_000_300,
        },
      ],
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });

    const m = result.current.messages[0];
    expect(m.payload).toBe('legacy full line body');
    expect(m.sender_name).toBe('NVON 01');
  });

  /**
   * Regression: inbound mesh chat must call `saveMeshcoreMessage` (same `addMessage` path as RF).
   * MQTT subscription exercises this without a radio; `flushSync` keeps persist aligned with state.
   */
  it('synthetic mqtt onMeshcoreChat invokes saveMeshcoreMessage (shared path with RF inbound)', async () => {
    mockMountHydration({ messages: [] });
    let meshcoreChatHandler: ((raw: unknown) => void) | undefined;
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
      meshcoreChatHandler = cb;
      return () => {};
    });

    renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(meshcoreChatHandler).toBeDefined();
    });

    const ts = Date.now();
    act(() => {
      meshcoreChatHandler!({
        text: 'SynthUser: synthetic inbound body',
        channelIdx: 0,
        senderName: 'SynthUser',
        senderNodeId: 0xabcd1234,
        timestamp: ts,
      });
    });

    await waitFor(() => {
      expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalled();
    });

    expect(vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        received_via: 'mqtt',
        channel_idx: 0,
        payload: 'synthetic inbound body',
        timestamp: ts,
      }),
    );
  });

  it('saves MQTT chat under the active mesh profile while no radio identity is bound', async () => {
    mockMountHydration({ messages: [] });
    setMeshProfileState({
      profiles: [
        { id: 'home', name: 'Home', notes: '', archived: false, createdAt: 1 },
        { id: 'travel', name: 'Travel', notes: '', archived: false, createdAt: 1 },
      ],
      activeProfileId: 'travel',
      loaded: true,
    });
    try {
      let meshcoreChatHandler: ((raw: unknown) => void) | undefined;
      vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
        meshcoreChatHandler = cb;
        return () => {};
      });
      vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
      renderHook(() => useMeshcoreRuntime());
      await waitFor(() => {
        expect(meshcoreChatHandler).toBeDefined();
      });
      act(() => {
        meshcoreChatHandler!({
          text: 'SynthUser: travel body',
          channelIdx: 0,
          senderName: 'SynthUser',
          senderNodeId: 0xabcd1235,
          timestamp: Date.now(),
        });
      });
      await waitFor(() => {
        expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalled();
      });
      // With no live identity (launch, or after a disconnect) the fallback is the profile, not Home.
      expect(vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          identity_id: meshProfileMtMcIdentityIds('travel').meshcore,
          payload: 'travel body',
        }),
      );
    } finally {
      setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
    }
  });

  it('mqtt placeholder persistence does not overwrite an existing real contact name', async () => {
    const senderNodeId = 0xabcd1234;
    mockMountHydration({
      messages: [
        {
          ...sampleMeshcoreDbRow(),
          id: 74,
          sender_id: senderNodeId,
          sender_name: 'ExistingRealName',
          payload: 'Prior persisted message',
        },
      ],
    });
    let meshcoreChatHandler: ((raw: unknown) => void) | undefined;
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
      meshcoreChatHandler = cb;
      return () => {};
    });

    renderHook(() => useMeshcoreRuntime());
    await waitFor(() => {
      expect(meshcoreChatHandler).toBeDefined();
    });

    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockClear();
    act(() => {
      meshcoreChatHandler!({
        text: 'StaleAlias: mqtt line from unresolved sender',
        channelIdx: 0,
        senderName: 'StaleAlias',
        senderNodeId,
        timestamp: Date.now(),
      });
    });

    await waitFor(() => {
      expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalled();
    });
    const contactUpserts = vi.mocked(window.electronAPI.db.saveMeshcoreContact).mock.calls;
    if (contactUpserts.length > 0) {
      expect(contactUpserts[0]?.[0]).toEqual(
        expect.objectContaining({
          node_id: senderNodeId,
          adv_name: null,
        }),
      );
    }
    expect(window.electronAPI.db.saveMeshcoreContact).not.toHaveBeenCalledWith(
      expect.objectContaining({ adv_name: 'StaleAlias' }),
    );
  });

  it('merges RF history + MQTT duplicate into one message with receivedVia both', async () => {
    const senderName = 'SynthUser';
    const baseTs = 1_700_000_010_000;
    mockMountHydration({
      messages: [
        {
          ...sampleMeshcoreDbRow(),
          id: 91,
          sender_id: meshcoreChatStubNodeIdFromDisplayName(senderName),
          sender_name: senderName,
          payload: 'same dedup body',
          timestamp: baseTs,
          received_via: 'rf',
        },
      ],
    });
    let meshcoreChatHandler: ((raw: unknown) => void) | undefined;
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
      meshcoreChatHandler = cb;
      return () => {};
    });

    const { result } = renderHook(() => useMeshcoreRuntime());
    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
      expect(meshcoreChatHandler).toBeDefined();
    });
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();

    act(() => {
      meshcoreChatHandler!({
        text: `${senderName}: same dedup body`,
        channelIdx: 0,
        senderName,
        senderNodeId: 0xabcd1234,
        timestamp: baseTs + 1000,
      });
    });

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });
    expect(result.current.messages[0].receivedVia).toBe('both');
    // Saved under the key of the RF row, so SQLite updates that row and does not add a second one.
    expect(vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls).toEqual([
      [
        expect.objectContaining({
          identity_id: 'offline-meshcore',
          sender_id: meshcoreChatStubNodeIdFromDisplayName(senderName),
          timestamp: baseTs,
          channel_idx: 0,
          to_node: null,
          payload: 'same dedup body',
          received_via: 'both',
        }),
      ],
    ]);
  });
});

describe('a MeshCore channel message that MQTT brings while its radio copy waits to be saved', () => {
  const RADIO_TIME = 1_700_000_010_000;
  let hearMqtt: ((raw: unknown) => void) | undefined;
  /** `received_via` of each save, in the order main gets them. */
  let saved: [payload: string, channel: number, via: unknown][];
  let detach: () => void;

  beforeEach(async () => {
    resetCoalescedMeshcoreMessageWritesForTests();
    ensureOfflineProtocolIdentities();
    clearMessageIdentity(OFFLINE_MESHCORE_IDENTITY_ID);
    mockMountHydration({ messages: [] });
    saved = [];
    const save = (row: MeshcoreMessageWriteRow) =>
      saved.push([row.payload, row.channel_idx ?? 0, row.received_via]);
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockImplementation((row) => {
      save(row);
      return Promise.resolve();
    });
    vi.mocked(window.electronAPI.db.saveMeshcoreMessages).mockImplementation((rows) => {
      rows.forEach(save);
      return Promise.resolve({ changes: rows.length });
    });
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
      hearMqtt = cb;
      return () => {};
    });
    detach = attachMeshcoreIngest(OFFLINE_MESHCORE_IDENTITY_ID);
    renderHook(() => useMeshcoreRuntime());
    await waitFor(() => {
      expect(hearMqtt).toBeDefined();
    });
    vi.stubEnv('VITEST', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    detach();
    resetCoalescedMeshcoreMessageWritesForTests();
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockReset().mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.saveMeshcoreMessages)
      .mockReset()
      .mockResolvedValue({ changes: 0 });
  });

  function hearRadio(channelIndex: number, text: string): void {
    act(() => {
      packetRouter.dispatch(
        {
          type: 'text_message',
          payload: {
            id: `ch:${channelIndex}:${RADIO_TIME / 1000}:${text}`,
            from: 0,
            to: 0,
            payload: text,
            channelIndex,
            timestamp: RADIO_TIME,
          },
        },
        OFFLINE_MESHCORE_IDENTITY_ID,
      );
    });
  }

  it('is not saved as radio only after that', async () => {
    hearRadio(0, 'Alice: hello');
    hearRadio(1, 'Alice: hello');
    hearRadio(0, 'Alice: bye');
    act(() => {
      hearMqtt?.({
        text: 'Alice: hello',
        channelIdx: 0,
        senderName: 'Alice',
        timestamp: RADIO_TIME + 347,
      });
    });
    await flushMeshcoreMessageWrites();

    const states = (payload: string, channel: number) =>
      saved.filter((row) => row[0] === payload && row[1] === channel).map((row) => row[2]);
    expect(states('hello', 0).at(-1)).toBe('both');
    expect(states('hello', 1)).toEqual(['rf']);
    expect(states('bye', 0)).toEqual(['rf']);
  });

  it('is saved when the save for the MQTT copy fails', async () => {
    const warn = mockConsoleWarn();
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockRejectedValueOnce(new Error('busy'));
    hearRadio(0, 'Alice: hello');
    await act(async () => {
      hearMqtt?.({
        text: 'Alice: hello',
        channelIdx: 0,
        senderName: 'Alice',
        timestamp: RADIO_TIME + 347,
      });
      await flushMeshcoreMessageWrites();
    });
    await flushMeshcoreMessageWrites();

    expect(warn.spy.mock.calls.flat().join(' ')).toContain('mcL1195');
    expect(saved).toEqual([['hello', 0, 'both']]);
    warn.restore();
  });
});

describe('useMeshcoreRuntime disconnect DB rehydration', () => {
  const NODE_ID = 0xabcd1234;
  const REMOTE_PUBKEY_HEX = Array.from({ length: 32 }, (_, i) =>
    ((i * 17 + 3) & 0xff).toString(16).padStart(2, '0'),
  ).join('');

  function sampleContactWithHops(hops: number) {
    return [
      {
        node_id: NODE_ID,
        public_key: REMOTE_PUBKEY_HEX,
        adv_name: 'RemoteHop',
        contact_type: 2,
        last_advert: 1_700_000_000,
        adv_lat: null as number | null,
        adv_lon: null as number | null,
        last_snr: 0,
        last_rssi: 0,
        favorited: 0,
        nickname: null as string | null,
        hops_away: hops,
        on_radio: 0,
        last_synced_from_radio: null as string | null,
      },
    ];
  }

  beforeEach(() => {
    mockMountHydration({ contacts: sampleContactWithHops(4) });
  });

  it('reloads persisted hops from SQLite after disconnect (reconnect merge baseline)', async () => {
    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.nodes.get(NODE_ID)?.hops_away).toBe(4);
    });

    await act(async () => {
      await result.current.disconnect();
    });

    await waitFor(() => {
      expect(result.current.nodes.get(NODE_ID)?.hops_away).toBe(4);
    });
    expect(
      vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mock.calls.length,
    ).toBeGreaterThanOrEqual(2);
  });
});
