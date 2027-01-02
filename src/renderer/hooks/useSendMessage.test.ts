import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeAppSetting } from '../lib/appSettingsStorage';
import { nextChatReceivedAt, resetChatReceiptClockForTests } from '../lib/chatReceiveOrder';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { packetRouter } from '../lib/drivers/PacketRouter';
import { resetCoalescedMeshcoreMessageWritesForTests } from '../lib/ingest/coalescedMeshcoreMessageWrites';
import { attachMeshcoreIngest } from '../lib/ingest/meshcoreIngest';
import { resetHeardRepeatWindowsForTests } from '../lib/meshcore/heardRepeatTracker';
import {
  isMeshcoreFirmwareContactsFullActive,
  registerMeshcoreContactsFullOffloadRunner,
  resetMeshcoreContactCapacityPushForTests,
  writeMeshcoreAutoOffloadWhenFull,
} from '../lib/meshcore/meshcoreContactCapacityPush';
import { armMeshcoreDmAckPending } from '../lib/meshcore/meshcoreDmAckRuntime';
import type { MeshCoreConnection } from '../lib/meshcore/meshcoreHookTypes';
import { setMeshcoreTcpOpenHopDeadAccepted } from '../lib/meshcore/meshcoreTcpInitBurst';
import {
  buildMeshcoreChannelIncomingMessage,
  meshcoreChatMessagesForDisplay,
  parseMeshcoreDmIncomingFromThread,
} from '../lib/meshcoreChannelText';
import { setMeshcoreDmAckPendingImpl } from '../lib/meshcoreDmAckDelivery';
import {
  checkListedMeshcoreContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../lib/meshcoreLocallyDeletedContacts';
import { MeshcoreRadioRejectedError } from '../lib/meshcoreRadioErr';
import {
  ingestMeshcoreChannelMessage,
  listChatMessagesFromStore,
  upsertMeshcoreMessageWithDedup,
} from '../lib/meshcoreStoreDedup';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../lib/protocols/MeshtasticProtocol';
import { reticulumProtocol } from '../lib/protocols/ReticulumProtocol';
import { useRelayCoverageStore } from '../lib/relayCoverage/relayCoverageStore';
import { registerReticulumDestinationHash } from '../lib/reticulum/destHash';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { type MeshcoreSessionApi, registerMeshcoreSession } from '../lib/sessions/meshcoreSession';
import {
  type MeshtasticSessionApi,
  registerMeshtasticSession,
} from '../lib/sessions/meshtasticSession';
import {
  registerReticulumSession,
  type ReticulumSessionApi,
} from '../lib/sessions/reticulumSession';
import { computeMeshcoreDmAckWaitMs, MESHCORE_DM_ACK_TIMEOUT_MIN_MS } from '../lib/timeConstants';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { setConnection } from '../stores/connectionStore';
import { addIdentity, useIdentityStore } from '../stores/identityStore';
import { addMessage, clearMessageIdentity, useMessageStore } from '../stores/messageStore';
import { upsertNode, useNodeStore } from '../stores/nodeStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import { attachMeshcoreConnSideEffects } from './meshcore/meshcoreConnSideEffects';
import type { MeshcoreConnSideEffectsCtx } from './meshcore/meshcoreConnSideEffectsCtx';
import type { PendingDmAckEntry } from './meshcore/meshcoreHookPreamble';
import { useSendMessage } from './useSendMessage';

const ID_MC_FAIL = 'id-send-mc-fail';
const ID_MC_DM = 'id-send-mc-dm';

const ID_MT = 'id-send-mt';

/** Little-endian first word = nodeId; remaining zeros → pubkeyToNodeId === nodeId. */
function meshcoreKeyForNodeId(nodeId: number): Uint8Array {
  const b = new Uint8Array(32);
  b[0] = nodeId & 0xff;
  b[1] = (nodeId >>> 8) & 0xff;
  b[2] = (nodeId >>> 16) & 0xff;
  b[3] = (nodeId >>> 24) & 0xff;
  return b;
}
const ID_MC = 'id-send-mc';
const ID_RT = 'id-send-rt';

vi.mock('../lib/drivers/ConnectionDriver', () => ({
  connectionDriver: {
    getHandle: vi.fn(),
  },
}));

function createMeshtasticSessionStub(): MeshtasticSessionApi {
  return {
    prepareRfConnect: vi.fn(),
    attachRfSession: vi.fn(),
    handleRfConnectFailure: vi.fn(),
    finalizeDriverDisconnect: vi.fn(),
    connectAutomatic: vi.fn(),
    sendChatMessage: vi.fn(),
  };
}

function createMeshcoreSessionStub(
  overrides: Partial<MeshcoreSessionApi> = {},
): MeshcoreSessionApi {
  return {
    connect: vi.fn(),
    prepareRfConnect: vi.fn(),
    attachRfSession: vi.fn(),
    handleRfConnectFailure: vi.fn(),
    finalizeDriverDisconnect: vi.fn(),
    connectAutomatic: vi.fn(),
    ...overrides,
  };
}

function ref<T>(current: T): { current: T } {
  return { current };
}

/** Stand-in for the mounted MeshCore runtime: same pending map event 130 reads. */
function registerHopAckTracker(selfId: number): Map<number, PendingDmAckEntry> {
  const pendingAcks = new Map<number, PendingDmAckEntry>();
  setMeshcoreDmAckPendingImpl((params) => {
    const hopsAway =
      params.destNodeId != null
        ? (useNodeStore.getState().nodes[params.identityId]?.[params.destNodeId]?.hopsAway ?? 0)
        : 0;
    const effectiveWaitMs = computeMeshcoreDmAckWaitMs(params.estTimeoutMs, hopsAway);
    armMeshcoreDmAckPending(
      { ...params, estTimeoutMs: effectiveWaitMs },
      {
        pendingAcks,
        getSelfNodeId: () => selfId,
        hopsAway,
      },
    );
  });
  return pendingAcks;
}

function clearHopAckTracker(pendingAcks: Map<number, PendingDmAckEntry>): void {
  for (const entry of new Set(pendingAcks.values())) {
    clearTimeout(entry.timeoutId);
  }
  pendingAcks.clear();
  setMeshcoreDmAckPendingImpl(null);
}

function attachDmAckSideEffects(
  identityId: string,
  pendingAcks: Map<number, PendingDmAckEntry>,
  selfId: number,
): () => void {
  const conn = {
    close: vi.fn().mockResolvedValue(undefined),
    getWaitingMessages: vi.fn().mockResolvedValue([]),
    syncNextMessage: vi.fn().mockResolvedValue(null),
  } as unknown as MeshCoreConnection;
  const ctx: MeshcoreConnSideEffectsCtx = {
    resolveIdentityId: () => identityId,
    meshcoreIdentityIdRef: ref<string | null>(identityId),
    meshcoreDriverConnectedRef: ref(true),
    connRef: ref<MeshCoreConnection | null>(conn),
    lastPacketLogPublishFailureLogAtRef: ref(0),
    meshcoreContactsRefreshTimerRef: ref<ReturnType<typeof setTimeout> | null>(null),
    meshcoreHookMountedRef: ref(true),
    meshcoreSessionPathUpdatedNodeIdsRef: ref(new Set<number>()),
    meshcoreWaitingMessagesPollRef: ref<ReturnType<typeof setInterval> | null>(null),
    meshcoreConnectTypeRef: ref<'ble' | 'serial' | 'tcp'>('ble'),
    isMqttPublishEligible: () => false,
    myNodeNumRef: ref(selfId),
    nicknameMapRef: ref(new Map<number, string>()),
    readNodes: () => new Map(),
    pendingAcksRef: ref(pendingAcks),
    processWaitingMessagesRef: ref(null),
    pubKeyMapRef: ref(new Map<number, Uint8Array>()),
    pubKeyPrefixMapRef: ref(new Map<string, number>()),
    rawPacketsRef: ref([]),
    repeaterCommandServiceRef: ref(null),
    selfInfoRef: ref(null),
    setDeviceLogs: () => undefined,
    setMeshcorePingRouteReadyEpoch: () => undefined,
    setMessages: () => undefined,
    setQueueStatus: () => undefined,
    setRawPackets: () => undefined,
    setSignalTelemetry: () => undefined,
    setState: () => undefined,
    setWaitingMessagesCount: () => undefined,
    setWaitingMessagesSyncActive: () => undefined,
    setWaitingMessagesSyncProgress: () => undefined,
    setWaitingMessagesSilentDrainActive: () => undefined,
    setWaitingMessagesDrainDeferred: () => undefined,
    addMessagesBatch: () => undefined,
    addCliHistoryEntry: () => undefined,
    teardownMeshcoreConnEventListeners: () => undefined,
    handleConnectionLostRef: ref(() => undefined),
    meshcoreExplicitDisconnectRef: ref(false),
  };
  return attachMeshcoreConnSideEffects(conn, ctx);
}

function seedMeshcoreDmSender(identityId: string, peerId: number, hopsAway?: number): void {
  addIdentity({
    id: identityId,
    protocol: meshcoreProtocol,
    signature: `sig-${identityId}`,
    transports: [],
    createdAt: 1,
    lastSeenAt: 1,
  });
  setConnection(identityId, { status: 'configured', myNodeNum: 7 });
  upsertNode(identityId, {
    nodeId: peerId,
    longName: 'Peer',
    publicKey: meshcoreKeyForNodeId(peerId),
    ...(hopsAway != null ? { hopsAway } : {}),
  });
}

describe('useSendMessage', () => {
  beforeEach(() => {
    vi.mocked(connectionDriver.getHandle).mockClear();
    registerMeshtasticSession(null);
    registerMeshcoreSession(null);
    registerReticulumSession(null);
    // Unrelated DM sends stay pending without the "tracker not registered" warning.
    // Hop-ACK tests replace this with the real arm helper.
    setMeshcoreDmAckPendingImpl(() => undefined);
    setMeshcoreTcpOpenHopDeadAccepted(false);
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {} });
    useRelayCoverageStore.setState({ coverage: {} });
    resetHeardRepeatWindowsForTests();
    resetCoalescedMeshcoreMessageWritesForTests();
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
    const saveMeshcoreMessage = vi
      .spyOn(window.electronAPI.db, 'saveMeshcoreMessage')
      .mockResolvedValue(undefined);
    // Vitest coalesce path prefers saveMeshcoreMessages; fan out so existing single-row asserts hold.
    vi.spyOn(window.electronAPI.db, 'saveMeshcoreMessages').mockImplementation(async (rows) => {
      for (const row of rows) {
        await saveMeshcoreMessage(row);
      }
      return { changes: rows.length };
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'persists DMs independently of the selected channel and keeps a same-second reply after the command on %s',
    async (platform) => {
      const platformSpy = vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      const sendSpy = vi
        .spyOn(meshcoreProtocol, 'sendMessage')
        .mockResolvedValue({ packetId: 456 });
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_576);
      vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
      seedMeshcoreDmSender(ID_MC_DM, 10);
      const detach = attachMeshcoreIngest(ID_MC_DM);
      try {
        const { result } = renderHook(() => useSendMessage(ID_MC_DM));
        result.current('command', 0, 10);
        const command = Object.values(useMessageStore.getState().messages[ID_MC_DM])[0];
        expect(command.channelIndex).toBe(-1);
        expect(command.localOrder).toBeDefined();
        packetRouter.dispatch(
          {
            type: 'text_message',
            payload: {
              id: '10:1700000000',
              from: 10,
              to: 7,
              channelIndex: -1,
              timestamp: 1_700_000_000_000,
              payload: 'response',
            },
          },
          ID_MC_DM,
        );
        const order = () => meshcoreChatMessagesForDisplay(listChatMessagesFromStore(ID_MC_DM));
        expect(order().map((m) => m.payload)).toEqual(['command', 'response']);
        await vi.waitFor(() => {
          expect(useMessageStore.getState().messages[ID_MC_DM]['456']).toBeDefined();
        });
        expect(order().map((m) => m.payload)).toEqual(['command', 'response']);
        expect(order()[0].localOrder).toBe(command.localOrder);
        expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            identity_id: ID_MC_DM,
            payload: 'command',
            channel_idx: -1,
            to_node: 10,
            local_order: command.localOrder,
          }),
        );
        const response = order()[1];
        expect(response.localOrder).toBeGreaterThan(command.localOrder!);
        expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            payload: 'response',
            channel_idx: -1,
            local_order: response.localOrder,
          }),
        );
      } finally {
        detach();
        platformSpy.mockRestore();
        sendSpy.mockRestore();
        nowSpy.mockRestore();
      }
    },
  );

  it('delegates to Meshtastic runtime sendChatMessage when MQTT-only (no RF handle)', () => {
    const session = createMeshtasticSessionStub();
    registerMeshtasticSession(session);
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MT, { mqttStatus: 'connected', status: 'disconnected', myNodeNum: 42 });

    const { result } = renderHook(() => useSendMessage(ID_MT));
    result.current('hello mqtt', 0, undefined, '42');

    expect(session.sendChatMessage).toHaveBeenCalledWith('hello mqtt', 0, undefined, 42);
  });

  it('warns when Meshtastic has no handle, no session, and MQTT is disconnected', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MT, { mqttStatus: 'disconnected', status: 'disconnected', myNodeNum: 0 });

    const { result } = renderHook(() => useSendMessage(ID_MT));
    result.current('hello', 0);

    expect(warn).toHaveBeenCalledWith(
      'mcL1124 [useSendMessage] Meshtastic runtime not mounted and no RF handle',
    );
    warn.mockRestore();
  });

  it('delegates hybrid Meshtastic send to runtime TransportManager when session mounted', () => {
    const session = createMeshtasticSessionStub();
    registerMeshtasticSession(session);
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MT, { mqttStatus: 'connected', status: 'configured', myNodeNum: 42 });

    const { result } = renderHook(() => useSendMessage(ID_MT));
    result.current('hello hybrid', 0);

    expect(session.sendChatMessage).toHaveBeenCalledWith('hello hybrid', 0, undefined, undefined);
  });

  it('persists Meshtastic optimistic send to SQLite with temp packet_id via runtime session', () => {
    const saveMessage = vi.spyOn(window.electronAPI.db, 'saveMessage').mockResolvedValue(undefined);
    const session = createMeshtasticSessionStub();
    registerMeshtasticSession(session);
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MT, { status: 'configured', myNodeNum: 42, mqttStatus: 'connected' });

    const { result } = renderHook(() => useSendMessage(ID_MT));
    result.current('persist me', 0);

    expect(session.sendChatMessage).toHaveBeenCalledWith('persist me', 0, undefined, undefined);
    saveMessage.mockRestore();
  });

  it('sends via protocol when RF handle exists', async () => {
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({ packetId: 1 });
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('hi meshcore', 1);

    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith(
        handle,
        expect.objectContaining({ text: 'hi meshcore', channelIndex: 1 }),
      );
    });
    sendSpy.mockRestore();
  });

  it('opens MeshCore heard-repeat window for channel sends (not DMs)', async () => {
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('heard window', 8);

    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalled();
    });
    const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
    expect(rows).toHaveLength(1);
    const msgId = rows[0].id;
    expect(msgId.startsWith('out:')).toBe(true);
    expect(useRelayCoverageStore.getState().coverageFor(ID_MC, msgId)).toMatchObject({
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [],
    });
    sendSpy.mockRestore();
  });

  it('removes empty MeshCore coverage from a prior channel send when sending again', async () => {
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('first', 0);
    await vi.waitFor(() => {
      expect(Object.values(useMessageStore.getState().messages[ID_MC] ?? {})).toHaveLength(1);
    });
    const firstRow = Object.values(useMessageStore.getState().messages[ID_MC] ?? {})[0];
    expect(firstRow).toBeDefined();
    if (!firstRow) throw new Error('expected first outbound message');
    const firstId = firstRow.id;
    expect(useRelayCoverageStore.getState().coverageFor(ID_MC, firstId)?.heardRepeaters).toEqual(
      [],
    );

    result.current('second', 0);
    await vi.waitFor(() => {
      expect(
        Object.values(useMessageStore.getState().messages[ID_MC] ?? {}).length,
      ).toBeGreaterThanOrEqual(2);
    });
    const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
    const secondRow = rows.find((r) => r.id !== firstId);
    expect(secondRow).toBeDefined();
    if (!secondRow) throw new Error('expected second outbound message');
    const secondId = secondRow.id;
    expect(useRelayCoverageStore.getState().coverageFor(ID_MC, firstId)).toBeUndefined();
    expect(useRelayCoverageStore.getState().coverageFor(ID_MC, secondId)?.heardRepeaters).toEqual(
      [],
    );
    sendSpy.mockRestore();
  });

  it('sends MeshCore channel reply with keyless @[Name] wire prefix when parent is in store', async () => {
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });
    addMessage(ID_MC, {
      id: '99',
      from: 10,
      senderName: 'durk',
      to: 0xffffffff,
      payload: 'flight data',
      channelIndex: 25,
      timestamp: 1_700_000_000_000,
      status: 'acked',
    });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('reply test', 25, undefined, '99');

    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith(
        handle,
        expect.objectContaining({ text: '@[durk] reply test', channelIndex: 25 }),
      );
    });
    const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
    const outbound = rows.find((m) => m.payload === 'reply test');
    expect(outbound?.payload).toBe('reply test');
    expect(outbound?.replyTo).toBe('99');
    sendSpy.mockRestore();
  });

  describe.each(['linux', 'darwin', 'win32'] as const)('MeshCore replies on %s', (platform) => {
    describe.each(['node', 'session', 'blank node'] as const)(
      'sender name from %s',
      (nameSource) => {
        it.each([
          { kind: 'channel reply', channel: 0, body: 'oh wow congratulations!' },
          { kind: 'channel tapback', channel: 0, body: '🎉' },
          { kind: 'DM reply', channel: -1, body: 'oh wow congratulations!' },
        ])('matches an incoming $kind to a newly sent message', async ({ channel, body }) => {
          const platformSpy = vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
          const selfName = '👻 NØCALL 03';
          const peerId = 10;
          const destination = channel === -1 ? peerId : undefined;
          const sendSpy = vi
            .spyOn(meshcoreProtocol, 'sendMessage')
            .mockResolvedValue(destination != null ? { packetId: 0xabcd } : {});
          vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
          addIdentity({
            id: ID_MC,
            protocol: meshcoreProtocol,
            signature: 'sig-mc',
            transports: [],
            createdAt: 1,
            lastSeenAt: 1,
          });
          setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });
          registerMeshcoreSession(
            createMeshcoreSessionStub({
              getSelfName: (nodeId) =>
                nodeId === 7 ? (nameSource === 'node' ? 'Session fallback' : selfName) : undefined,
            }),
          );
          if (nameSource !== 'session') {
            upsertNode(ID_MC, { nodeId: 7, longName: nameSource === 'node' ? selfName : ' ' });
          }
          upsertNode(ID_MC, {
            nodeId: peerId,
            longName: 'Peer',
            publicKey: meshcoreKeyForNodeId(peerId),
          });
          addMessage(ID_MC, {
            id: 'older-message',
            from: 7,
            senderName: selfName,
            to: destination ?? 0xffffffff,
            payload: 'keeping it to one cup of coffee',
            channelIndex: channel,
            timestamp: Date.now() - 60_000,
            status: 'acked',
          });

          const payload = 'my baby slept through the night';
          const { result } = renderHook(() => useSendMessage(ID_MC));
          result.current(payload, channel, destination);

          const receiveReply = () => {
            const prior = listChatMessagesFromStore(ID_MC);
            const sent = prior.find((m) => m.payload === payload)!;
            const opts = {
              senderId: peerId,
              displayName: 'Peer',
              timestamp: sent.timestamp + 60_000,
              receivedVia: 'rf' as const,
            };
            const reply =
              destination != null
                ? parseMeshcoreDmIncomingFromThread(prior, {
                    ...opts,
                    rawText: `@[${selfName}] ${body}`,
                    peerNodeId: peerId,
                    myNodeId: 7,
                    to: 7,
                  })
                : ingestMeshcoreChannelMessage(ID_MC, {
                    ...opts,
                    rawText: `Peer: @[${selfName}] ${body}`,
                    channel,
                  });
            expect(reply.replyId).toBe(sent.packetId ?? sent.timestamp);
            if (body !== '🎉') {
              expect(reply.replyPreviewText).toBe(payload);
              expect(reply.replyPreviewSender).toBe(selfName);
            }
            return reply;
          };

          // The sender must be available before the asynchronous send finishes, too.
          receiveReply();
          await vi.waitFor(() => {
            const sent = listChatMessagesFromStore(ID_MC).find((m) => m.payload === payload);
            if (destination != null) {
              // Companion accept renames the row to the ACK CRC and leaves it pending.
              expect(sent?.status).toBe('sending');
              expect(Number(sent?.id)).toBe(0xabcd);
            } else {
              expect(sent?.status).toBe('acked');
            }
          });
          const reply = receiveReply();
          upsertMeshcoreMessageWithDedup(ID_MC, reply);
          const displayed = meshcoreChatMessagesForDisplay(listChatMessagesFromStore(ID_MC));
          expect(displayed.find((m) => m.payload === body)?.replyId).toBe(reply.replyId);
          expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalledWith(
            expect.objectContaining({ payload, sender_name: selfName }),
          );
          sendSpy.mockRestore();
          platformSpy.mockRestore();
        });
      },
    );
  });

  it('does not open heard-repeat window for MeshCore DMs', async () => {
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: 0xabcd,
    });
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    const peerId = 0x22;
    addIdentity({
      id: ID_MC_DM,
      protocol: meshcoreProtocol,
      signature: 'sig-mc-dm',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC_DM, { status: 'configured', myNodeNum: 7 });
    upsertNode(ID_MC_DM, {
      nodeId: peerId,
      longName: 'Peer',
      publicKey: meshcoreKeyForNodeId(peerId),
    });

    const { result } = renderHook(() => useSendMessage(ID_MC_DM));
    result.current('dm hello', -1, peerId);

    await vi.waitFor(() => {
      const rows = Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {});
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('sending');
    });
    const rows = Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {});
    const msgId = rows[0].id;
    expect(useRelayCoverageStore.getState().coverageFor(ID_MC_DM, msgId)).toBeUndefined();
    sendSpy.mockRestore();
  });

  it('does not take a MeshCore DM the radio could not send for a full contact list', async () => {
    const destination = 0x22;
    vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
    addIdentity({
      id: ID_MC_DM,
      protocol: meshcoreProtocol,
      signature: 'sig-mc-dm',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC_DM, { status: 'configured', myNodeNum: 7 });
    upsertNode(ID_MC_DM, {
      nodeId: destination,
      longName: 'Peer',
      publicKey: meshcoreKeyForNodeId(destination),
    });
    // The firmware answers a DM with this code when it has no free packet to send it.
    const sendSpy = vi
      .spyOn(meshcoreProtocol, 'sendMessage')
      .mockRejectedValue(new MeshcoreRadioRejectedError('MeshCore sendTextMessage rejected', 3));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runner = vi.fn().mockResolvedValue(0);
    resetMeshcoreContactCapacityPushForTests();
    writeMeshcoreAutoOffloadWhenFull(true);
    registerMeshcoreContactsFullOffloadRunner(runner);
    try {
      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('dm hello', -1, destination);
      await vi.waitFor(() => {
        const rows = Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {});
        expect(rows.map((row) => row.status)).toEqual(['failed']);
      });

      expect(runner).not.toHaveBeenCalled();
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(false);
    } finally {
      sendSpy.mockRestore();
      writeMeshcoreAutoOffloadWhenFull(false);
      resetMeshcoreContactCapacityPushForTests();
    }
  });

  it('takes back the Remove of a DM contact in the profile that sent it', async () => {
    const destination = 0x23;
    const radio = 0x1001;
    const askedToRemove = (profileId: string) =>
      checkListedMeshcoreContact(destination, meshcoreContactListOrigin(radio), profileId);
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({ packetId: 1 });
    // The app does not have the key, so it asks the radio. Another profile is opened meanwhile.
    vi.mocked(connectionDriver.getHandle).mockReturnValue({
      getContacts: () => {
        setMeshProfileState({ activeProfileId: 'travel' });
        return Promise.resolve([{ publicKey: meshcoreKeyForNodeId(destination) }]);
      },
    });
    seedMeshcoreDmSender(ID_MC_DM, 10);
    for (const profileId of ['travel', 'home']) {
      setMeshProfileState({ activeProfileId: profileId });
      requestMeshcoreRadioRemove(destination, radio);
    }
    try {
      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('dm hello', -1, destination);
      await vi.waitFor(() => {
        expect(sendSpy).toHaveBeenCalled();
      });

      expect(askedToRemove('home')).toBe('keep');
      expect(askedToRemove('travel')).toBe('remove');
    } finally {
      sendSpy.mockRestore();
      setMeshProfileState({ activeProfileId: null });
      resetMeshcoreLocallyDeletedContactsForTests();
    }
  });

  it('sends MeshCore GIF as g: wire when Open compat is enabled', async () => {
    mergeAppSetting('meshcoreOpenWireCompatEnabled', true, 'useSendMessage.test');
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('https://giphy.com/gifs/funny-a5viI92PAF89q', 1);

    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith(
        handle,
        expect.objectContaining({ text: 'g:a5viI92PAF89q', channelIndex: 1 }),
      );
    });
    const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
    expect(rows[0]?.payload).toBe('g:a5viI92PAF89q');
    mergeAppSetting('meshcoreOpenWireCompatEnabled', false, 'useSendMessage.test');
    sendSpy.mockRestore();
  });

  it('sends keyed MeshCore channel reply when Open compat is enabled', async () => {
    mergeAppSetting('meshcoreOpenWireCompatEnabled', true, 'useSendMessage.test');
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });
    addMessage(ID_MC, {
      id: '99',
      from: 10,
      senderName: 'durk',
      to: 0xffffffff,
      payload: 'flight data',
      channelIndex: 25,
      timestamp: 1_700_000_000_000,
      status: 'acked',
    });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('reply test', 25, undefined, '99');

    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith(
        handle,
        expect.objectContaining({ text: '@[durk#99] reply test', channelIndex: 25 }),
      );
    });
    mergeAppSetting('meshcoreOpenWireCompatEnabled', false, 'useSendMessage.test');
    sendSpy.mockRestore();
  });

  it('OpenHop dead-accepted: sends via runMeshcoreUserTxWithLiveTcp without RF handle', async () => {
    setMeshcoreTcpOpenHopDeadAccepted(true);
    const liveHandle = { kind: 'openhop-live' };
    let runTxCalls = 0;
    const runTx: NonNullable<MeshcoreSessionApi['runMeshcoreUserTxWithLiveTcp']> = async (op) => {
      runTxCalls += 1;
      vi.mocked(connectionDriver.getHandle).mockReturnValue(liveHandle);
      return op();
    };
    registerMeshcoreSession(
      createMeshcoreSessionStub({
        runMeshcoreUserTxWithLiveTcp: runTx,
      }),
    );
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: 0xbeef01,
    });
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('openhop hi', 1);

    await vi.waitFor(() => {
      expect(runTxCalls).toBe(1);
      expect(sendSpy).toHaveBeenCalledWith(
        liveHandle,
        expect.objectContaining({ text: 'openhop hi', channelIndex: 1 }),
      );
      const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('acked');
      expect(rows[0]?.id).toBe(String(0xbeef01));
    });
    sendSpy.mockRestore();
  });

  it('OpenHop link reopening for another send: waits its turn, with or without a handle', async () => {
    const liveHandle = { kind: 'openhop-live' };
    const parked: (() => Promise<unknown>)[] = [];
    const runTx: NonNullable<MeshcoreSessionApi['runMeshcoreUserTxWithLiveTcp']> = (op) =>
      new Promise((resolve) => {
        parked.push(async () => {
          resolve(await op());
        });
      });
    registerMeshcoreSession(
      createMeshcoreSessionStub({
        runMeshcoreUserTxWithLiveTcp: runTx,
        isOpenHopReopening: () => true,
      }),
    );
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });
    const { result } = renderHook(() => useSendMessage(ID_MC));

    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
    result.current('while it opens', 1);
    vi.mocked(connectionDriver.getHandle).mockReturnValue(liveHandle);
    result.current('while the other send runs', 1);

    const statuses = () =>
      Object.values(useMessageStore.getState().messages[ID_MC] ?? {}).map((m) => m.status);
    await vi.waitFor(() => {
      expect(parked).toHaveLength(2);
    });
    expect(sendSpy).not.toHaveBeenCalled();
    expect(statuses()).toEqual(['sending', 'sending']);
    for (const run of parked) await run();
    await vi.waitFor(() => {
      expect(statuses()).toEqual(['acked', 'acked']);
    });
    expect(sendSpy.mock.calls.map(([handle, opts]) => [handle, opts.text])).toEqual([
      [liveHandle, 'while it opens'],
      [liveHandle, 'while the other send runs'],
    ]);
    sendSpy.mockRestore();
  });

  it('OpenHop dead-accepted: falls back to ensureTcpLiveForUserTx when runTx missing', async () => {
    setMeshcoreTcpOpenHopDeadAccepted(true);
    const liveHandle = { kind: 'openhop-ensure' };
    const ensureTcpLiveForUserTx = vi.fn(() => {
      vi.mocked(connectionDriver.getHandle).mockReturnValue(liveHandle);
      return Promise.resolve();
    });
    registerMeshcoreSession(
      createMeshcoreSessionStub({
        ensureTcpLiveForUserTx,
      }),
    );
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: 0xbeef2,
    });
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('openhop ensure', 2);

    await vi.waitFor(() => {
      expect(ensureTcpLiveForUserTx).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(
        liveHandle,
        expect.objectContaining({ text: 'openhop ensure', channelIndex: 2 }),
      );
      const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
      expect(rows[0]?.status).toBe('acked');
    });
    sendSpy.mockRestore();
  });

  it('OpenHop dead-accepted: marks failed when live reopen yields no handle', async () => {
    setMeshcoreTcpOpenHopDeadAccepted(true);
    const { spy: warn, restore } = mockConsoleWarn();
    try {
      registerMeshcoreSession(
        createMeshcoreSessionStub({
          runMeshcoreUserTxWithLiveTcp: vi.fn((op) => op()),
        }),
      );
      vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
      addIdentity({
        id: ID_MC,
        protocol: meshcoreProtocol,
        signature: 'sig-mc',
        transports: [],
        createdAt: 1,
        lastSeenAt: 1,
      });
      setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

      const { result } = renderHook(() => useSendMessage(ID_MC));
      result.current('openhop fail', 1);

      await vi.waitFor(() => {
        const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
        expect(rows).toHaveLength(1);
        expect(rows[0]?.status).toBe('failed');
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('OpenHop live reopen failed'));
    } finally {
      restore();
    }
  });

  it('keeps a MeshCore DM pending until matching event 130 then acked', async () => {
    const estTimeoutMs = 5_000;
    const ackCrc = 0xabcd;
    const peerId = 0x22;
    const pendingAcks = registerHopAckTracker(7);
    const detach = attachDmAckSideEffects(ID_MC_DM, pendingAcks, 7);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: ackCrc,
      estTimeoutMs,
    });
    try {
      vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
      seedMeshcoreDmSender(ID_MC_DM, peerId);

      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('dm hello', -1, peerId);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      const pendingRow = Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0];
      expect(pendingRow?.status).toBe('sending');
      expect(pendingRow?.id).toBe(String(ackCrc >>> 0));
      expect(pendingAcks.has(ackCrc)).toBe(true);
      expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: 'dm hello',
          status: 'sending',
          packet_id: ackCrc,
        }),
      );

      packetRouter.dispatch({ type: 'meshcore_dm_ack', payload: { ackCode: 0x1111 } }, ID_MC_DM);
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      packetRouter.dispatch({ type: 'meshcore_dm_ack', payload: { ackCode: ackCrc } }, ID_MC_DM);
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'acked',
      );
      expect(pendingAcks.size).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(estTimeoutMs);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'acked',
      );
    } finally {
      detach();
      clearHopAckTracker(pendingAcks);
      sendSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('marks a MeshCore DM failed after the hop-ACK floor when no hop ACK arrives', async () => {
    const estTimeoutMs = 5_000;
    const ackCrc = 0xabcd;
    const peerId = 0x22;
    const pendingAcks = registerHopAckTracker(7);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: ackCrc,
      estTimeoutMs,
    });
    try {
      vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
      seedMeshcoreDmSender(ID_MC_DM, peerId);

      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('dm timeout', -1, peerId);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(estTimeoutMs);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MESHCORE_DM_ACK_TIMEOUT_MIN_MS - estTimeoutMs - 1);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'failed',
      );
      expect(pendingAcks.size).toBe(0);
    } finally {
      clearHopAckTracker(pendingAcks);
      sendSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps a multi-hop MeshCore DM pending until the 45s floor despite short firmware estTimeout', async () => {
    const estTimeoutMs = 5_000;
    const ackCrc = 0xabcd;
    const peerId = 0x22;
    const pendingAcks = registerHopAckTracker(7);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: ackCrc,
      estTimeoutMs,
    });
    try {
      vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
      seedMeshcoreDmSender(ID_MC_DM, peerId, 2);

      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('dm multi-hop', -1, peerId);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MESHCORE_DM_ACK_TIMEOUT_MIN_MS - 1);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'failed',
      );
    } finally {
      clearHopAckTracker(pendingAcks);
      sendSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('honors a MeshCore DM firmware estTimeout longer than the 45s floor', async () => {
    const estTimeoutMs = 60_000;
    const ackCrc = 0xabcd;
    const peerId = 0x22;
    const pendingAcks = registerHopAckTracker(7);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: ackCrc,
      estTimeoutMs,
    });
    try {
      vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
      seedMeshcoreDmSender(ID_MC_DM, peerId, 2);

      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('dm long wait', -1, peerId);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MESHCORE_DM_ACK_TIMEOUT_MIN_MS);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(estTimeoutMs - MESHCORE_DM_ACK_TIMEOUT_MIN_MS - 1);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'sending',
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {})[0]?.status).toBe(
        'failed',
      );
    } finally {
      clearHopAckTracker(pendingAcks);
      sendSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps an OpenHop MeshCore DM pending for hop ACK', async () => {
    const ackCrc = 0xbeef01;
    const peerId = 0x22;
    const pendingAcks = registerHopAckTracker(7);
    setMeshcoreTcpOpenHopDeadAccepted(true);
    const liveHandle = { kind: 'openhop-live' };
    registerMeshcoreSession(
      createMeshcoreSessionStub({
        runMeshcoreUserTxWithLiveTcp: async (op) => {
          vi.mocked(connectionDriver.getHandle).mockReturnValue(liveHandle);
          return op();
        },
      }),
    );
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      packetId: ackCrc,
      estTimeoutMs: 5_000,
    });
    try {
      vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
      seedMeshcoreDmSender(ID_MC_DM, peerId);

      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('openhop dm', -1, peerId);

      await vi.waitFor(() => {
        const rows = Object.values(useMessageStore.getState().messages[ID_MC_DM] ?? {});
        expect(rows).toHaveLength(1);
        expect(rows[0]?.status).toBe('sending');
        expect(rows[0]?.id).toBe(String(ackCrc >>> 0));
      });
      expect(pendingAcks.has(ackCrc)).toBe(true);
      expect(sendSpy).toHaveBeenCalledWith(
        liveHandle,
        expect.objectContaining({ text: 'openhop dm', destination: peerId }),
      );
    } finally {
      clearHopAckTracker(pendingAcks);
      sendSpy.mockRestore();
    }
  });

  it('still marks MeshCore channel sends acked without hop-ACK tracking', async () => {
    const pendingAcks = registerHopAckTracker(7);
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({
      estTimeoutMs: 5_000,
    });
    try {
      vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
      addIdentity({
        id: ID_MC,
        protocol: meshcoreProtocol,
        signature: 'sig-mc',
        transports: [],
        createdAt: 1,
        lastSeenAt: 1,
      });
      setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

      const { result } = renderHook(() => useSendMessage(ID_MC));
      result.current('channel hi', 1);

      await vi.waitFor(() => {
        const rows = Object.values(useMessageStore.getState().messages[ID_MC] ?? {});
        expect(rows).toHaveLength(1);
        expect(rows[0]?.status).toBe('acked');
      });
      expect(pendingAcks.size).toBe(0);
      expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalledWith(
        expect.objectContaining({ payload: 'channel hi', status: 'acked' }),
      );
    } finally {
      clearHopAckTracker(pendingAcks);
      sendSpy.mockRestore();
    }
  });

  it('persists MeshCore outbound to meshcore_messages after send resolves', async () => {
    const saveMeshcoreMessage = vi
      .spyOn(window.electronAPI.db, 'saveMeshcoreMessage')
      .mockResolvedValue(undefined);
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC));
    result.current('persist meshcore', 6);

    await vi.waitFor(() => {
      expect(saveMeshcoreMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: 'persist meshcore',
          channel_idx: 6,
          sender_id: 7,
          sender_name: 'Me',
          status: 'acked',
        }),
      );
    });
    sendSpy.mockRestore();
    saveMeshcoreMessage.mockRestore();
  });

  it('marks optimistic message failed when protocol send rejects', async () => {
    const sendSpy = vi
      .spyOn(meshcoreProtocol, 'sendMessage')
      .mockImplementation(() => Promise.reject(new Error('rf down')));
    const handle = { kind: 'rf' };
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
    addIdentity({
      id: ID_MC_FAIL,
      protocol: meshcoreProtocol,
      signature: 'sig-mc-fail',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC_FAIL, { status: 'configured', myNodeNum: 7 });

    const { result } = renderHook(() => useSendMessage(ID_MC_FAIL));
    result.current('fail payload', 0);

    await vi.waitFor(() => {
      const rows = Object.values(useMessageStore.getState().messages[ID_MC_FAIL] ?? {});
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('failed');
      expect(rows[0]?.error).toContain('rf down');
      const msgId = rows[0].id;
      expect(useRelayCoverageStore.getState().coverageFor(ID_MC_FAIL, msgId)).toBeUndefined();
    });
    sendSpy.mockRestore();
  });

  it('persists optimistic Reticulum outbound to SQLite', () => {
    const saveReticulum = vi
      .spyOn(window.electronAPI.db, 'saveReticulumMessage')
      .mockResolvedValue({ changes: 1 });
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    registerReticulumSession({
      connect: vi.fn(),
      connectAutomatic: vi.fn(),
      disconnect: vi.fn(),
      finalizeDriverDisconnect: vi.fn(),
      selfNodeId: 0xabcd,
      getFullNodeLabel: () => 'Self',
      sendMessage,
    } satisfies ReticulumSessionApi);
    registerReticulumDestinationHash(0xabcd, 'cc'.repeat(16));
    registerReticulumDestinationHash(0x1234, 'dd'.repeat(16));
    addIdentity({
      id: ID_RT,
      protocol: reticulumProtocol,
      signature: 'sig-rt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });

    const { result } = renderHook(() => useSendMessage(ID_RT));
    result.current('hello lxmf', 0, 0x1234);

    const rows = Object.values(useMessageStore.getState().messages[ID_RT] ?? {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('sending');
    expect(saveReticulum).toHaveBeenCalledWith(
      expect.objectContaining({
        identity_id: ID_RT,
        payload: 'hello lxmf',
        delivery_status: 'sending',
      }),
    );
    saveReticulum.mockRestore();
  });

  it('sends Reticulum reply with truncated preview when parent is in store', () => {
    const saveReticulum = vi
      .spyOn(window.electronAPI.db, 'saveReticulumMessage')
      .mockResolvedValue({ changes: 1 });
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    registerReticulumSession({
      connect: vi.fn(),
      connectAutomatic: vi.fn(),
      disconnect: vi.fn(),
      finalizeDriverDisconnect: vi.fn(),
      selfNodeId: 0xabcd,
      getFullNodeLabel: () => 'Self',
      sendMessage,
    } satisfies ReticulumSessionApi);
    registerReticulumDestinationHash(0xabcd, 'cc'.repeat(16));
    registerReticulumDestinationHash(0x1234, 'dd'.repeat(16));
    addIdentity({
      id: ID_RT,
      protocol: reticulumProtocol,
      signature: 'sig-rt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const parentHash = 'aa'.repeat(32);
    const longPayload = 'x'.repeat(80);
    addMessage(ID_RT, {
      id: 'parent-1',
      from: 0x1234,
      senderName: 'Peer',
      to: 0xabcd,
      payload: longPayload,
      channelIndex: 0,
      timestamp: 1000,
      status: 'acked',
      reticulumMessageHash: parentHash,
    });

    const { result } = renderHook(() => useSendMessage(ID_RT));
    result.current('reply body', 0, 0x1234, parentHash);

    expect(sendMessage).toHaveBeenCalledWith(
      'reply body',
      'dd'.repeat(16),
      parentHash,
      expect.any(String),
      expect.stringMatching(/^x{50}…$/),
    );
    const rows = Object.values(useMessageStore.getState().messages[ID_RT] ?? {});
    const outbound = rows.find((r) => r.payload === 'reply body');
    expect(outbound?.reticulumReplyToHash).toBe(parentHash);
    expect(outbound?.replyPreviewText).toMatch(/^x{50}…$/);
    expect(outbound?.replyPreviewSender).toBe('Peer');
    saveReticulum.mockRestore();
  });

  it('sends Reticulum reply without preview when parent is missing', () => {
    const saveReticulum = vi
      .spyOn(window.electronAPI.db, 'saveReticulumMessage')
      .mockResolvedValue({ changes: 1 });
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    registerReticulumSession({
      connect: vi.fn(),
      connectAutomatic: vi.fn(),
      disconnect: vi.fn(),
      finalizeDriverDisconnect: vi.fn(),
      selfNodeId: 0xabcd,
      getFullNodeLabel: () => 'Self',
      sendMessage,
    } satisfies ReticulumSessionApi);
    registerReticulumDestinationHash(0xabcd, 'cc'.repeat(16));
    registerReticulumDestinationHash(0x1234, 'dd'.repeat(16));
    addIdentity({
      id: ID_RT,
      protocol: reticulumProtocol,
      signature: 'sig-rt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const missingHash = 'bb'.repeat(32);

    const { result } = renderHook(() => useSendMessage(ID_RT));
    result.current('orphan reply', 0, 0x1234, missingHash);

    expect(sendMessage).toHaveBeenCalledWith(
      'orphan reply',
      'dd'.repeat(16),
      missingHash,
      expect.any(String),
      undefined,
    );
    const rows = Object.values(useMessageStore.getState().messages[ID_RT] ?? {});
    const outbound = rows.find((r) => r.payload === 'orphan reply');
    expect(outbound?.reticulumReplyToHash).toBe(missingHash);
    expect(outbound?.replyPreviewText).toBeUndefined();
    saveReticulum.mockRestore();
  });

  it('reuses the failed Reticulum row on retry instead of adding a second bubble', () => {
    const saveReticulum = vi
      .spyOn(window.electronAPI.db, 'saveReticulumMessage')
      .mockResolvedValue({ changes: 1 });
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    registerReticulumSession({
      connect: vi.fn(),
      connectAutomatic: vi.fn(),
      disconnect: vi.fn(),
      finalizeDriverDisconnect: vi.fn(),
      selfNodeId: 0xabcd,
      getFullNodeLabel: () => 'Self',
      sendMessage,
    } satisfies ReticulumSessionApi);
    registerReticulumDestinationHash(0xabcd, 'cc'.repeat(16));
    registerReticulumDestinationHash(0x1234, 'dd'.repeat(16));
    addIdentity({
      id: ID_RT,
      protocol: reticulumProtocol,
      signature: 'sig-rt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const failedHash = 'ee'.repeat(32);
    const failedAt = 1_700_000_000_000;
    addMessage(ID_RT, {
      id: failedHash,
      from: 0xabcd,
      senderName: 'Self',
      to: 0x1234,
      payload: 'retry me',
      channelIndex: 0,
      timestamp: failedAt,
      status: 'failed',
      error: 'delivery failed',
      reticulumMessageHash: failedHash,
      reticulumDeliveryMethod: 'propagated',
      receivedVia: 'tcp',
    });

    const { result } = renderHook(() => useSendMessage(ID_RT));
    result.current('retry me', 0, 0x1234, undefined, failedHash);

    const byId = useMessageStore.getState().messages[ID_RT] ?? {};
    expect(Object.keys(byId)).toHaveLength(1);
    expect(byId[failedHash]).toMatchObject({
      id: failedHash,
      payload: 'retry me',
      timestamp: failedAt,
      status: 'sending',
      error: undefined,
      reticulumDeliveryMethod: undefined,
      reticulumMessageHash: undefined,
    });
    expect(byId[failedHash]?.reticulumMessageHash).toBeUndefined();
    expect(sendMessage).toHaveBeenCalledWith(
      'retry me',
      'dd'.repeat(16),
      undefined,
      failedHash,
      undefined,
    );
    saveReticulum.mockRestore();
  });

  it('returns undefined while Reticulum runtime/peers are unhydrated and null for permanent routing blocks', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const saveReticulum = vi
      .spyOn(window.electronAPI.db, 'saveReticulumMessage')
      .mockResolvedValue({ changes: 1 });
    const prevPeers = useReticulumPeerStore.getState();
    try {
      useReticulumPeerStore.setState({
        peers: new Map(),
        contacts: new Map(),
        history: new Map(),
        lastRefreshAt: null,
      });
      useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
      addIdentity({
        id: ID_RT,
        protocol: reticulumProtocol,
        signature: 'sig-rt',
        transports: [],
        createdAt: 1,
        lastSeenAt: 1,
      });

      const { result } = renderHook(() => useSendMessage(ID_RT));

      // 1. Runtime not mounted yet -> transient retryable undefined.
      expect(result.current('before mount', 0, 0x9999)).toBeUndefined();

      // 2. selfNodeId not numeric yet -> transient retryable undefined.
      registerReticulumSession({
        connect: vi.fn(),
        connectAutomatic: vi.fn(),
        disconnect: vi.fn(),
        finalizeDriverDisconnect: vi.fn(),
        selfNodeId: null,
        getFullNodeLabel: () => 'Self',
        sendMessage: vi.fn().mockResolvedValue(undefined),
      } satisfies ReticulumSessionApi);
      expect(result.current('before self id', 0, 0x9999)).toBeUndefined();

      // 3. Session mounted, but peer store not yet hydrated -> transient retryable undefined (no blocked bubble).
      registerReticulumSession({
        connect: vi.fn(),
        connectAutomatic: vi.fn(),
        disconnect: vi.fn(),
        finalizeDriverDisconnect: vi.fn(),
        selfNodeId: 0xabcd,
        getFullNodeLabel: () => 'Self',
        sendMessage: vi.fn().mockResolvedValue(undefined),
      } satisfies ReticulumSessionApi);
      registerReticulumDestinationHash(0xabcd, 'cc'.repeat(16));
      expect(result.current('before peer hydrate', 0, 0x9999)).toBeUndefined();
      expect(saveReticulum).not.toHaveBeenCalled();

      // 4. Telephony-only peer (missing_lxmf) -> permanent null even before peer hydration.
      const telephonyHash = 'ee'.repeat(16);
      registerReticulumDestinationHash(0x7777, telephonyHash);
      useReticulumIdentityActivityStore.setState({
        byDestination: new Map([
          [
            telephonyHash,
            [
              {
                destination_hash: telephonyHash,
                identity_hash: 'ff'.repeat(16),
                aspect: 'lxst.telephony',
                hops: 1,
                last_seen: 1000,
                display_name: 'Phone',
              },
            ],
          ],
        ]),
      });
      expect(result.current('to telephony', 0, 0x7777)).toBeNull();

      // 5. After peer hydration finishes, unknown orphan destination -> permanent null.
      useReticulumPeerStore.setState({ lastRefreshAt: Date.now() });
      expect(result.current('hello orphan', 0, 0x9999)).toBeNull();
    } finally {
      useReticulumPeerStore.setState({
        peers: prevPeers.peers,
        contacts: prevPeers.contacts,
        history: prevPeers.history,
        lastRefreshAt: prevPeers.lastRefreshAt,
      });
      useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
      saveReticulum.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('a MeshCore reply whose parent took the time of the radio copy', () => {
  const RADIO_TIME = 1_700_000_010_000;
  const MQTT_TIME = RADIO_TIME + 347;
  const SELF = 7;

  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    clearMessageIdentity(ID_MC);
    vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
    addIdentity({
      id: ID_MC,
      protocol: meshcoreProtocol,
      signature: 'sig-mc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection(ID_MC, { status: 'configured', myNodeNum: SELF });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
  });

  function hear(
    receivedVia: 'mqtt' | 'rf',
    text = 'hello',
    sender = 'Alice',
    mqttTime = MQTT_TIME,
  ): void {
    upsertMeshcoreMessageWithDedup(
      ID_MC,
      buildMeshcoreChannelIncomingMessage([], {
        rawText: `${sender}: ${text}`,
        senderId: sender.length,
        displayName: sender,
        channel: 0,
        timestamp: receivedVia === 'rf' ? RADIO_TIME : mqttTime,
        receivedVia,
      }),
    );
  }

  const messages = () => listChatMessagesFromStore(ID_MC);
  const ownReply = () => messages().find((m) => m.payload === 'hi back');

  it('goes out with the mention of its parent', async () => {
    const send = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    hear('mqtt');
    const picked = messages()[0].timestamp;
    hear('rf');
    expect(messages().map((m) => m.timestamp)).toEqual([RADIO_TIME]);
    addMessage(ID_MC, {
      id: 'other-channel',
      from: 10,
      senderName: 'Robert',
      to: 0xffffffff,
      payload: 'elsewhere',
      channelIndex: 1,
      timestamp: picked,
      status: 'acked',
    });

    sendChatOnIdentity(ID_MC, { text: 'hi back', channelIndex: 0, replyTo: String(picked) });

    await vi.waitFor(() => {
      expect(ownReply()?.status).toBe('acked');
    });
    expect(send.mock.calls.map(([, sent]) => sent.text)).toEqual(['@[Alice] hi back']);
    expect(ownReply()?.replyId).toBe(RADIO_TIME);
  });

  it.each([
    ['accepts', 'acked'],
    ['refuses', 'failed'],
  ])('is saved with its parent when the radio %s it after that', async (_what, status) => {
    const warn = mockConsoleWarn();
    const save = vi
      .spyOn(window.electronAPI.db, 'saveMeshcoreMessage')
      .mockResolvedValue(undefined);
    let answer: () => void = () => {};
    vi.spyOn(meshcoreProtocol, 'sendMessage').mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = () => {
            if (status === 'acked') resolve({});
            else reject(new Error('rf down'));
          };
        }),
    );
    hear('mqtt');
    sendChatOnIdentity(ID_MC, { text: 'hi back', channelIndex: 0, replyTo: String(MQTT_TIME) });
    hear('rf');
    answer();

    await vi.waitFor(() => {
      expect(ownReply()?.status).toBe(status);
    });
    expect(ownReply()?.replyId).toBe(RADIO_TIME);
    const saved = save.mock.calls.map(([row]) => [row.payload, row.status, row.reply_id]);
    expect(saved).toEqual([['hi back', status, RADIO_TIME]]);
    warn.spy.mockRestore();
  });

  it('names another message that has the picked time now', async () => {
    const send = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    hear('mqtt');
    hear('rf');
    hear('mqtt', 'bye', 'Robert');

    sendChatOnIdentity(ID_MC, { text: 'hi back', channelIndex: 0, replyTo: String(MQTT_TIME) });

    await vi.waitFor(() => {
      expect(ownReply()?.status).toBe('acked');
    });
    expect(send.mock.calls.map(([, sent]) => sent.text)).toEqual(['@[Robert] hi back']);
    expect(ownReply()?.replyId).toBe(MQTT_TIME);
  });

  /** What the radio gets for a reply to the message picked at `picked`. */
  async function replyTo(picked: number): Promise<string[]> {
    const send = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    sendChatOnIdentity(ID_MC, { text: 'hi back', channelIndex: 0, replyTo: String(picked) });
    await vi.waitFor(() => {
      expect(ownReply()?.status).toBe('acked');
    });
    return send.mock.calls.map(([, sent]) => sent.text);
  }

  it('names the author of its parent when another person wrote in that second', async () => {
    hear('rf', 'bye', 'Robert');
    hear('mqtt');
    hear('rf');

    expect(await replyTo(MQTT_TIME)).toEqual(['@[Alice] hi back']);
  });

  it('names nobody when two people wrote at the picked time', async () => {
    for (const sender of ['Robert', 'Alice']) hear('mqtt', 'hello', sender);
    for (const sender of ['Robert', 'Alice']) hear('rf', 'hello', sender);

    expect(await replyTo(MQTT_TIME)).toEqual(['hi back']);
  });

  it.each([
    ['its author when nobody else', 'Alice', '@[Alice] hi back'],
    ['nobody when another person', 'Robert', 'hi back'],
  ])(
    'names %s wrote first in the second of a parent that was picked after that',
    async (_who, other, sent) => {
      hear('rf', 'bye', other);
      hear('mqtt');
      hear('rf');

      expect(await replyTo(RADIO_TIME)).toEqual([sent]);
    },
  );

  it.each([
    ['a direct message', { to: SELF, channelIndex: -1, payload: 'psst' }],
    ['a reaction', { to: 0xffffffff, channelIndex: 0, payload: '🎉', tapback: true, replyTo: '5' }],
  ])('names its author when %s of another person came first in that second', async (_what, row) => {
    addMessage(ID_MC, {
      id: 'row-1',
      from: 10,
      senderName: 'Robert',
      timestamp: RADIO_TIME,
      status: 'acked',
      ...row,
    });
    hear('mqtt');
    hear('rf');

    expect(await replyTo(RADIO_TIME)).toEqual(['@[Alice] hi back']);
  });

  it('names the first one of that second when the others have one copy', async () => {
    hear('mqtt');
    hear('rf');
    hear('rf', 'bye', 'Robert');

    expect(await replyTo(RADIO_TIME)).toEqual(['@[Alice] hi back']);
  });

  it('keeps a direct message with that time as its parent', () => {
    const PEER = 10;
    vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    upsertNode(ID_MC, { nodeId: PEER, longName: 'Robert', publicKey: meshcoreKeyForNodeId(PEER) });
    hear('mqtt');
    hear('rf');
    addMessage(ID_MC, {
      id: 'dm-1',
      from: PEER,
      senderName: 'Robert',
      to: SELF,
      payload: 'psst',
      channelIndex: -1,
      timestamp: MQTT_TIME,
      status: 'acked',
    });

    sendChatOnIdentity(ID_MC, {
      text: 'hi back',
      channelIndex: 0,
      destination: PEER,
      replyTo: String(MQTT_TIME),
    });

    expect(ownReply()).toMatchObject({
      replyId: MQTT_TIME,
      meshcoreWireText: '@[Robert] hi back',
    });
  });
});

describe('own MeshCore sends save their receipt', () => {
  const HOUR = 3_600_000;

  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {} });
    setMeshcoreDmAckPendingImpl(() => undefined);
    resetCoalescedMeshcoreMessageWritesForTests();
    vi.mocked(connectionDriver.getHandle).mockReturnValue({ kind: 'rf' });
    const saveMeshcoreMessage = vi
      .spyOn(window.electronAPI.db, 'saveMeshcoreMessage')
      .mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.db, 'saveMeshcoreMessages').mockImplementation(async (rows) => {
      for (const row of rows) {
        await saveMeshcoreMessage(row);
      }
      return { changes: rows.length };
    });
    // Receipts run ahead of the wall clock after a set-back (or a same-millisecond backlog), so
    // a saved stamp of Date.now() would not hold the place the live row has.
    nextChatReceivedAt(Date.now() + HOUR);
  });

  afterEach(() => {
    resetChatReceiptClockForTests();
    resetCoalescedMeshcoreMessageWritesForTests();
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
  });

  function storedReceipt(identityId: string, payload: string): number | undefined {
    return Object.values(useMessageStore.getState().messages[identityId] ?? {}).find(
      (m) => m.payload === payload,
    )?.receivedAt;
  }

  function savedReceipts(payload: string, status: string): unknown[] {
    return vi
      .mocked(window.electronAPI.db.saveMeshcoreMessage)
      .mock.calls.map(([row]) => row)
      .filter((row) => row.payload === payload && row.status === status)
      .map((row) => row.received_at);
  }

  it('saves a channel send with the receipt the live row holds', async () => {
    const sendSpy = vi.spyOn(meshcoreProtocol, 'sendMessage').mockResolvedValue({});
    try {
      addIdentity({
        id: ID_MC,
        protocol: meshcoreProtocol,
        signature: 'sig-mc',
        transports: [],
        createdAt: 1,
        lastSeenAt: 1,
      });
      setConnection(ID_MC, { status: 'configured', myNodeNum: 7 });
      const { result } = renderHook(() => useSendMessage(ID_MC));
      result.current('receipt channel', 3);
      await vi.waitFor(() => {
        expect(savedReceipts('receipt channel', 'acked')).toHaveLength(1);
      });
      const live = storedReceipt(ID_MC, 'receipt channel');
      expect(live).toBeGreaterThan(Date.now());
      expect(savedReceipts('receipt channel', 'acked')).toEqual([live]);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('saves a pending DM with the receipt the live row holds', async () => {
    const sendSpy = vi
      .spyOn(meshcoreProtocol, 'sendMessage')
      .mockResolvedValue({ packetId: 0x5151, estTimeoutMs: 5_000 });
    try {
      seedMeshcoreDmSender(ID_MC_DM, 0x22);
      const { result } = renderHook(() => useSendMessage(ID_MC_DM));
      result.current('receipt dm', -1, 0x22);
      await vi.waitFor(() => {
        expect(savedReceipts('receipt dm', 'sending')).toHaveLength(1);
      });
      const live = storedReceipt(ID_MC_DM, 'receipt dm');
      expect(live).toBeGreaterThan(Date.now());
      expect(savedReceipts('receipt dm', 'sending')).toEqual([live]);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('saves a failed send with the receipt the live row holds', async () => {
    const sendSpy = vi
      .spyOn(meshcoreProtocol, 'sendMessage')
      .mockImplementation(() => Promise.reject(new Error('rf down')));
    try {
      addIdentity({
        id: ID_MC_FAIL,
        protocol: meshcoreProtocol,
        signature: 'sig-mc-fail',
        transports: [],
        createdAt: 1,
        lastSeenAt: 1,
      });
      setConnection(ID_MC_FAIL, { status: 'configured', myNodeNum: 7 });
      const { result } = renderHook(() => useSendMessage(ID_MC_FAIL));
      result.current('receipt failed', 0);
      await vi.waitFor(() => {
        expect(savedReceipts('receipt failed', 'failed')).toHaveLength(1);
      });
      const live = storedReceipt(ID_MC_FAIL, 'receipt failed');
      expect(live).toBeGreaterThan(Date.now());
      expect(savedReceipts('receipt failed', 'failed')).toEqual([live]);
    } finally {
      sendSpy.mockRestore();
    }
  });
});
