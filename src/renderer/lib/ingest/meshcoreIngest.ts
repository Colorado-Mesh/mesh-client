/**
 * Post-`PacketRouter` MeshCore side effects: tapback parsing, SQLite persistence.
 *
 * Failure point: DB IPC errors — logged; Zustand store remains authoritative for UI.
 * Fallback: skip DB write; live UI still updates from store upserts.
 */
import {
  isMeshcoreRoomChatMessage,
  meshcoreReconcileChannelSenderIds,
  messageToDbRow,
} from '../../hooks/meshcore/meshcoreHookPreamble';
import { getConnection } from '../../stores/connectionStore';
import { useDiagnosticsStore } from '../../stores/diagnosticsStore';
import {
  deleteMessage,
  type MessageRecord,
  subscribeMessageStoreEvents,
  useMessageStore,
} from '../../stores/messageStore';
import {
  type NodeRecord,
  patchMeshcoreNodeLastHeardAt,
  upsertNode,
  useNodeStore,
} from '../../stores/nodeStore';
import { packetRouter, type PacketRouterListener } from '../drivers/PacketRouter';
import { isMeshcoreChannelSenderBlocked } from '../loraBlocklist';
import { ensureMeshcoreChatSenderInNodeStore } from '../meshcore/meshcoreChatSenderNode';
import {
  persistMeshcoreNodeInfoAfterAdvert,
  persistMeshcorePathUpdatedNewContact,
} from '../meshcore/meshcoreLiveContactPersist';
import {
  registerMeshcorePubKey,
  seedMeshcoreFourBytePrefixLookupMap,
} from '../meshcore/meshcorePubKeyRegistry';
import {
  buildMeshcoreRoomIncomingMessage,
  meshcoreMessageMatchesReplyKey,
  normalizeMeshcoreIncomingText,
  parseMeshcoreChannelIncomingFromThread,
  parseMeshcoreDmIncomingFromThread,
  resolveMeshcoreChannelMessageSender,
} from '../meshcoreChannelText';
import {
  type ChatCorrelateRxLike,
  resolveMeshcoreIngestPathMeta,
} from '../meshcoreRawPacketCorrelate';
import {
  isMeshcoreRoomOwnLine,
  isMeshcoreRoomServerHwModel,
  meshcoreRoomMessageId,
  meshcoreRoomPostBodyFromWire,
  meshcoreRoomWireLooksLikeRoom,
  shouldStripRoomPostAuthorPrefix,
} from '../meshcoreRoomMessageRouting';
import { meshcoreSortedStorePrior, upsertMeshcoreMessageWithDedup } from '../meshcoreStoreDedup';
import {
  MESHCORE_UNKNOWN_SENDER_STUB_ID,
  meshcoreChatStubNodeIdFromDisplayName,
  meshcoreIsChatStubNodeId,
  meshcoreMinimalNodeFromAdvertEvent,
} from '../meshcoreUtils';
import { effectiveMessageTimestampMs } from '../nodeStatus';
import type { DomainEvent } from '../protocols/Protocol';
import { setWithMaxSize } from '../sessionMemoryCaps';
import { messageRecordToChatMessage } from '../storeRecordAdapters';
import { relayMeshcoreChannelToTak } from '../tak/takChannelRelay';
import { relayDirectMessageToTak } from '../tak/takDirectMessages';
import type { TakReplyContext } from '../tak/takReplyText';
import type { ChatMessage, IdentityId } from '../types';
import {
  enqueueMeshcoreMessageWrite,
  retractMeshcoreMessageWrite,
} from './coalescedMeshcoreMessageWrites';

const MAX_UNRESOLVED_ROOM_AUTHOR_PREFIXES = 2_000;

/** Original 4-byte author prefix for an unresolved room post, scoped by identity + sender-0 store id. */
const unresolvedRoomAuthorPrefix = new Map<string, string>();

function unresolvedRoomAuthorPrefixKey(identityId: IdentityId, messageId: string): string {
  return `${identityId}\u0000${messageId}`;
}

subscribeMessageStoreEvents((event) => {
  if (event.type !== 'deleted') return;
  unresolvedRoomAuthorPrefix.delete(
    unresolvedRoomAuthorPrefixKey(event.identityId, event.messageId),
  );
});

export function resetUnresolvedRoomAuthorPrefixesForTests(): void {
  unresolvedRoomAuthorPrefix.clear();
}

function unresolvedRoomAuthorPrefixFromWire(
  wire: string,
  txtType: number | undefined,
  isKnownRoomNode: boolean,
): string | null {
  if (!shouldStripRoomPostAuthorPrefix(wire, txtType, isKnownRoomNode) || wire.length <= 4) {
    return null;
  }
  return wire.slice(0, 4);
}

function rememberUnresolvedRoomAuthorPrefix(
  identityId: IdentityId,
  roomServerId: number,
  wireTimestampMs: number,
  payload: string,
  wire: string,
  txtType: number | undefined,
  isKnownRoomNode: boolean,
): void {
  const prefix = unresolvedRoomAuthorPrefixFromWire(wire, txtType, isKnownRoomNode);
  if (prefix == null) return;
  const id = meshcoreRoomMessageId(
    roomServerId,
    Math.trunc(wireTimestampMs / 1000),
    undefined,
    payload,
  );
  const key = unresolvedRoomAuthorPrefixKey(identityId, id);
  if (!unresolvedRoomAuthorPrefix.has(key)) {
    setWithMaxSize(unresolvedRoomAuthorPrefix, key, prefix, MAX_UNRESOLVED_ROOM_AUTHOR_PREFIXES);
  }
}

export interface MeshcoreIngestOptions {
  /** Runtime hook for path-updated side effects (outPath refresh, ping-route epoch). */
  onPathUpdated?: (nodeId: number, publicKey: Uint8Array, isNewContact: boolean) => void;
  /** Recent RF raw packet log rows for hop correlation when protocol events omit hopCount. */
  rawPacketsForHopCorrelation?: () => readonly ChatCorrelateRxLike[];
}

function handleNodeInfo(
  identityId: IdentityId,
  event: Extract<DomainEvent, { type: 'node_info' }>,
): void {
  persistMeshcoreNodeInfoAfterAdvert(identityId, event.payload);
}

function handlePathUpdated(
  identityId: IdentityId,
  event: Extract<DomainEvent, { type: 'meshcore_path_updated' }>,
  options: MeshcoreIngestOptions,
): void {
  const { nodeId, publicKey } = event.payload;
  if (nodeId === 0 || publicKey.length !== 32) return;

  registerMeshcorePubKey(nodeId, publicKey);
  useDiagnosticsStore.getState().recordPathUpdated(nodeId);

  const nowSec = Math.floor(Date.now() / 1000);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const existing = useNodeStore.getState().nodes[identityId]?.[nodeId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  const isNew = existing == null;
  if (isNew) {
    persistMeshcorePathUpdatedNewContact(identityId, nodeId, publicKey, nowSec);
    const built = meshcoreMinimalNodeFromAdvertEvent(publicKey, { nowSec });
    if (built) {
      upsertNode(identityId, {
        nodeId,
        longName: built.node.long_name,
        hwModel: built.node.hw_model,
        lastHeardAt: built.lastHeardSec,
        publicKey,
      });
    }
  } else {
    patchMeshcoreNodeLastHeardAt(identityId, nodeId, nowSec);
  }

  options.onPathUpdated?.(nodeId, publicKey, isNew);
}

function listChatMessages(identityId: IdentityId): ChatMessage[] {
  return meshcoreSortedStorePrior(identityId);
}

function buildPrefixToNodeIdMap(identityId: IdentityId): Map<string, number> {
  const map = new Map<string, number>();
  seedMeshcoreFourBytePrefixLookupMap(map);
  const nodes = useNodeStore.getState().nodes[identityId] ?? {};
  for (const node of Object.values(nodes)) {
    let key: Uint8Array | undefined =
      node.publicKey instanceof Uint8Array && node.publicKey.length >= 4
        ? node.publicKey
        : undefined;
    if (!key && typeof node.publicKeyHex === 'string') {
      const hex = node.publicKeyHex.replace(/\s/g, '').toLowerCase();
      if (/^[0-9a-f]{8,}$/.test(hex)) {
        const pairs = hex.slice(0, 8).match(/.{2}/g);
        if (pairs) key = new Uint8Array(pairs.map((b) => parseInt(b, 16)));
      }
    }
    if (!key || key.length < 4 || node.nodeId === 0) continue;
    const prefix = Array.from(key.slice(0, 4))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    if (!map.has(prefix)) map.set(prefix, node.nodeId);
  }
  return map;
}

function chatSourceFromReceivedVia(receivedVia: string | undefined): {
  source: 'rf' | 'mqtt';
  heardViaMqtt: boolean;
} {
  if (receivedVia === 'mqtt') return { source: 'mqtt', heardViaMqtt: true };
  if (receivedVia === 'both') return { source: 'rf', heardViaMqtt: true };
  return { source: 'rf', heardViaMqtt: false };
}

function bumpMeshcoreChatSenderLastHeard(
  identityId: IdentityId,
  nodeId: number,
  opts: {
    timestampMs: number;
    displayName?: string;
    receivedVia?: string;
    hopCount?: number;
  },
): void {
  if (nodeId <= 0) return;
  const { source, heardViaMqtt } = chatSourceFromReceivedVia(opts.receivedVia);
  ensureMeshcoreChatSenderInNodeStore(identityId, nodeId, {
    lastHeardAtMs: opts.timestampMs,
    displayName: opts.displayName,
    source,
    heardViaMqtt,
    ...(opts.hopCount != null ? { hopsAway: opts.hopCount } : {}),
  });
}

function resolveRoomServerIdForIngest(
  identityId: IdentityId,
  event: Extract<DomainEvent, { type: 'text_message' }>['payload'],
): number {
  if (event.roomServerId != null && event.roomServerId !== 0) {
    return event.roomServerId;
  }
  if (
    event.from !== 0 &&
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
    isMeshcoreRoomServerHwModel(useNodeStore.getState().nodes[identityId]?.[event.from]?.hwModel)
  ) {
    return event.from;
  }
  return event.from;
}

/**
 * What a MeshCore channel reply or reaction answers, for the TAK line: the sender of the message
 * Chat linked it to, or else the `@[name]` the sender addressed, and for a reaction the text it
 * reacts to. None for a message that answers nobody.
 */
function meshcoreTakReplyContext(
  stored: ChatMessage,
  wireText: string,
  thread: readonly ChatMessage[],
): TakReplyContext | undefined {
  const replyId = stored.replyId;
  const parent =
    replyId != null
      ? thread.find(
          (m) =>
            m.channel === stored.channel &&
            m.emoji == null &&
            m.timestamp < stored.timestamp &&
            meshcoreMessageMatchesReplyKey(m, replyId),
        )
      : undefined;
  const to =
    stored.replyPreviewSender?.trim() ||
    parent?.sender_name.trim() ||
    normalizeMeshcoreIncomingText(wireText).bracketTargetName?.trim();
  if (!to) return undefined;
  const reaction = stored.emoji != null;
  const quote = stored.replyPreviewText ?? parent?.payload;
  return { reaction, to, ...(reaction && quote ? { quote } : {}) };
}

/**
 * Hand a MeshCore channel message that arrived only over MQTT to TAK, using the same
 * fields as RF ingest. `inserted` is the dedup result: a copy already stored from RF is not sent again.
 */
export function relayInsertedMeshcoreMqttChannel(args: {
  inserted: boolean;
  identityId: IdentityId;
  message: ChatMessage;
  wireText: string;
  displayName: string;
  prior: readonly ChatMessage[];
}): void {
  if (!args.inserted) return;
  if (isMeshcoreRoomChatMessage(args.message)) return;
  const myNodeNum = getConnection(args.identityId)?.myNodeNum ?? 0;
  if (myNodeNum > 0 && args.message.sender_id === myNodeNum) return;
  const reply = meshcoreTakReplyContext(args.message, args.wireText, args.prior);
  const identityNodes = useNodeStore.getState().nodes[args.identityId] as
    Record<number, NodeRecord> | undefined;
  const senderNode = identityNodes?.[args.message.sender_id];
  relayMeshcoreChannelToTak(args.identityId, {
    channelIndex: args.message.channel,
    senderName: args.displayName,
    text: args.message.payload,
    wireText: args.wireText,
    ...(reply ? { reply } : {}),
    timestampMs: args.message.timestamp,
    // Unresolved local node stays false so consumeTakEcho can drop this app's own echo.
    fromOther: myNodeNum > 0 && args.message.sender_id !== myNodeNum,
    ...(args.message.rxHops != null ? { hops: args.message.rxHops } : {}),
    ...(senderNode?.latitude != null && senderNode.longitude != null
      ? { latitude: senderNode.latitude, longitude: senderNode.longitude }
      : {}),
  });
}

function readMeshcoreIngestRecord(
  identityId: IdentityId,
  messageId: string,
): MessageRecord | undefined {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  return useMessageStore.getState().messages[identityId]?.[messageId];
}

function resolveMeshcoreIngestHops(
  event: Extract<DomainEvent, { type: 'text_message' }>,
  isChannel: boolean,
  options: MeshcoreIngestOptions,
): { hopCount: number | undefined; pathHashSizeBytes: 1 | 2 | 3 | undefined } {
  const eventPathHashSizeBytes =
    event.payload.pathHashSizeBytes === 1 ||
    event.payload.pathHashSizeBytes === 2 ||
    event.payload.pathHashSizeBytes === 3
      ? event.payload.pathHashSizeBytes
      : undefined;
  // Direct companion pathLen 0xFF yields hopCount 0 and no hash width — do not consume a TXT_MSG
  // raw-log row to invent a width. Correlate only when hops are missing.
  const needsPathCorrelation = event.payload.hopCount == null;
  const correlatedPath = needsPathCorrelation
    ? resolveMeshcoreIngestPathMeta(
        options.rawPacketsForHopCorrelation?.() ?? [],
        isChannel,
        Date.now(),
        isChannel ? undefined : { fromNodeId: event.payload.from },
      )
    : {};
  return {
    hopCount: event.payload.hopCount ?? correlatedPath.hopCount,
    pathHashSizeBytes:
      eventPathHashSizeBytes ??
      (event.payload.hopCount == null ? correlatedPath.pathHashSizeBytes : undefined),
  };
}

function resolveMeshcoreRoomFlags(
  identityId: IdentityId,
  event: Extract<DomainEvent, { type: 'text_message' }>,
): { isKnownRoomNode: boolean; isRoomEvent: boolean; roomServerId: number } {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const fromNode = useNodeStore.getState().nodes[identityId]?.[event.payload.from];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent when its identity bucket is missing.
  const isKnownRoomNode = isMeshcoreRoomServerHwModel(fromNode?.hwModel);
  const looksLikeRoom = meshcoreRoomWireLooksLikeRoom({
    txtType: event.payload.txtType,
    roomServerId: event.payload.roomServerId,
    channelIndex: event.payload.channelIndex,
    messageId: event.payload.id,
    senderNodeId: event.payload.from,
    isKnownRoomNode,
  });
  const roomServerId = resolveRoomServerIdForIngest(identityId, event.payload);
  return { isKnownRoomNode, isRoomEvent: looksLikeRoom && roomServerId !== 0, roomServerId };
}

interface MeshcoreIngestPriorReply {
  replyId: number | undefined;
  previewText: string | undefined;
  previewSender: string | undefined;
}

function readMeshcoreIngestPriorReply(record: MessageRecord): MeshcoreIngestPriorReply {
  return {
    replyId: record.replyTo != null ? Number(record.replyTo) : undefined,
    previewText: record.replyPreviewText,
    previewSender: record.replyPreviewSender,
  };
}

function isMeshcoreIngestReplyUpgraded(
  stored: ChatMessage,
  prior: MeshcoreIngestPriorReply,
): boolean {
  return (
    stored.replyId !== prior.replyId ||
    stored.replyPreviewText !== prior.previewText ||
    stored.replyPreviewSender !== prior.previewSender
  );
}

function mergeMeshcoreIngestRecord(parsedRaw: ChatMessage, record: MessageRecord): ChatMessage {
  return {
    ...parsedRaw,
    rxSnr: record.rxSnr,
    rxRssi: record.rxRssi,
    localOrder: record.localOrder,
    receivedAt: record.receivedAt,
    status: record.status ?? parsedRaw.status,
    receivedVia: record.receivedVia ?? parsedRaw.receivedVia,
  };
}

function resolveMeshcoreDmFlags(
  event: Extract<DomainEvent, { type: 'text_message' }>,
  senderId: number,
  isChannel: boolean,
): { isDm: boolean; mayBumpDmSender: boolean } {
  const isDm = !isChannel && event.payload.channelIndex === -1;
  const mayBumpDmSender =
    !isDm ||
    (event.payload.from > 0 &&
      senderId === event.payload.from &&
      senderId !== MESHCORE_UNKNOWN_SENDER_STUB_ID &&
      !meshcoreIsChatStubNodeId(senderId));
  return { isDm, mayBumpDmSender };
}

interface MeshcoreIngestParseContext {
  isChannel: boolean;
  event: Extract<DomainEvent, { type: 'text_message' }>;
  sortedPrior: ChatMessage[];
  senderId: number;
  displayName: string;
  wireTimestampMs: number;
  hopCount: number | undefined;
  pathHashSizeBytes: 1 | 2 | 3 | undefined;
  myNodeNum: number;
}

function parseMeshcoreIngestRaw(ctx: MeshcoreIngestParseContext): ChatMessage {
  const {
    isChannel,
    event,
    sortedPrior,
    senderId,
    displayName,
    wireTimestampMs,
    hopCount,
    pathHashSizeBytes,
    myNodeNum,
  } = ctx;
  return isChannel
    ? parseMeshcoreChannelIncomingFromThread(sortedPrior, {
        rawText: event.payload.payload,
        senderId,
        displayName,
        channel: event.payload.channelIndex,
        timestamp: wireTimestampMs,
        receivedVia: 'rf',
        rxHops: hopCount,
        rxPathHashSizeBytes: pathHashSizeBytes,
      })
    : parseMeshcoreDmIncomingFromThread(sortedPrior, {
        rawText: event.payload.payload,
        senderId,
        displayName,
        timestamp: wireTimestampMs,
        receivedVia: 'rf',
        peerNodeId: senderId,
        myNodeId: myNodeNum,
        to: myNodeNum > 0 ? myNodeNum : undefined,
        rxHops: hopCount,
        rxPathHashSizeBytes: pathHashSizeBytes,
      });
}

function reconcileMeshcoreIngestRow(
  isChannel: boolean,
  messages: ChatMessage[],
  merged: ChatMessage,
): ChatMessage {
  if (!isChannel || messages.length === 0) return merged;
  return meshcoreReconcileChannelSenderIds([...messages, merged]).at(-1) ?? merged;
}

function shouldPersistMeshcoreIngestRow(
  inserted: boolean,
  storeUpdated: boolean,
  replyUpgraded: boolean,
  isDm: boolean,
  isEcho: boolean,
): boolean {
  return (inserted || storeUpdated || replyUpgraded || isDm) && !isEcho;
}

interface MeshcoreRoomIngestContext {
  identityId: IdentityId;
  event: Extract<DomainEvent, { type: 'text_message' }>;
  record: MessageRecord;
  myNodeNum: number;
  roomServerId: number;
  isKnownRoomNode: boolean;
  wireTimestampMs: number;
  hopCount: number | undefined;
  pathHashSizeBytes: 1 | 2 | 3 | undefined;
}

function handleMeshcoreRoomIngest(ctx: MeshcoreRoomIngestContext): void {
  const {
    identityId,
    event,
    record,
    myNodeNum,
    roomServerId,
    isKnownRoomNode,
    wireTimestampMs,
    hopCount,
    pathHashSizeBytes,
  } = ctx;
  const prefixMap = buildPrefixToNodeIdMap(identityId);
  const { authorId: prefixAuthorId, payload } = meshcoreRoomPostBodyFromWire(
    event.payload.payload,
    event.payload.txtType,
    prefixMap,
    { isKnownRoomNode },
  );
  // A line with no author prefix (a PLAIN line such as "Bot Stats (24h):") is written by the
  // room server itself, so the room is its author.
  const authorId = isMeshcoreRoomOwnLine(
    event.payload.payload,
    event.payload.txtType,
    isKnownRoomNode,
  )
    ? roomServerId
    : prefixAuthorId;
  const authorNode =
    authorId !== 0
      ? // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
        useNodeStore.getState().nodes[identityId]?.[authorId]
      : undefined;
  const authorName =
    authorNode?.longName?.trim() ||
    (authorId !== 0 ? `Node-${authorId.toString(16).toUpperCase()}` : 'Unknown');
  // The router checked the room server's id, not this author. A blocked author (id, pubkey, or
  // name-only filter) is dropped, and so is the raw copy the router stored under this event id.
  if (isMeshcoreChannelSenderBlocked({ senderId: authorId, displayName: authorName })) {
    const routerCopy = readMeshcoreIngestRecord(identityId, event.payload.id);
    if (routerCopy != null && routerCopy.status == null) {
      deleteMessage(identityId, event.payload.id);
    }
    // A replay after the author resolves uses a different id than the earlier sender-0 row.
    const unresolvedId = meshcoreRoomMessageId(
      roomServerId,
      Math.trunc(wireTimestampMs / 1000),
      undefined,
      payload,
    );
    if (unresolvedId !== event.payload.id) {
      const prior = readMeshcoreIngestRecord(identityId, unresolvedId);
      const priorName = prior?.senderName?.trim() ?? '';
      const incomingPrefix = unresolvedRoomAuthorPrefixFromWire(
        event.payload.payload,
        event.payload.txtType,
        isKnownRoomNode,
      );
      const unresolvedKey = unresolvedRoomAuthorPrefixKey(identityId, unresolvedId);
      const rememberedPrefix = unresolvedRoomAuthorPrefix.get(unresolvedKey);
      // The unresolved id omits the author, so the same body and second can belong to someone else.
      if (
        prior?.from === 0 &&
        (priorName === '' || priorName === 'Unknown') &&
        incomingPrefix != null &&
        rememberedPrefix === incomingPrefix
      ) {
        deleteMessage(identityId, unresolvedId);
        unresolvedRoomAuthorPrefix.delete(unresolvedKey);
        void retractMeshcoreMessageWrite(
          messageToDbRow(messageRecordToChatMessage(prior), myNodeNum, identityId),
        );
      }
    }
    return;
  }
  // Keep unresolved authors as sender_id 0 — never attribute them to self (myNodeNum).
  const merged = buildMeshcoreRoomIncomingMessage({
    rawText: payload,
    roomServerId,
    authorId,
    authorName,
    timestamp: wireTimestampMs,
    receivedVia: record.receivedVia ?? 'rf',
    rxHops: hopCount,
    rxPathHashSizeBytes: pathHashSizeBytes,
  });
  // PacketRouter has just stored this event's raw copy under its id. A record there with no
  // status was written only by the router (ingested, reloaded and own sending rows all carry
  // one), so it is this post, not an earlier one: drop it, or the dedup below takes a line whose
  // raw text is already its body (a PLAIN line) for a repeat of itself and never saves it.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const routerCopy = useMessageStore.getState().messages[identityId]?.[event.payload.id];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Message may be absent when its identity bucket is missing.
  if (routerCopy != null && routerCopy.status == null) {
    deleteMessage(identityId, event.payload.id);
  }
  const { inserted, message: stored } = upsertMeshcoreMessageWithDedup(
    identityId,
    // The router copy was this post's first sighting; the rebuilt row keeps its receipt.
    { ...merged, receivedAt: record.receivedAt },
    event.payload.id,
  );
  const isEcho = myNodeNum > 0 && authorId === myNodeNum;
  if (!isEcho) {
    bumpMeshcoreChatSenderLastHeard(identityId, authorId, {
      timestampMs: wireTimestampMs,
      displayName: authorName !== 'Unknown' ? authorName : undefined,
      receivedVia: record.receivedVia,
      hopCount,
    });
  }
  if (authorId === 0) {
    rememberUnresolvedRoomAuthorPrefix(
      identityId,
      roomServerId,
      wireTimestampMs,
      payload,
      event.payload.payload,
      event.payload.txtType,
      isKnownRoomNode,
    );
  }
  if (inserted && !isEcho) {
    enqueueMeshcoreMessageWrite(messageToDbRow(stored, myNodeNum, identityId));
  }
}

type MeshcoreChannelSender = ReturnType<typeof resolveMeshcoreChannelMessageSender>;

function resolveMeshcoreIngestSender(
  event: Extract<DomainEvent, { type: 'text_message' }>,
  record: MessageRecord,
  isChannel: boolean,
): { displayName: string; senderId: number; channelSender: MeshcoreChannelSender | null } {
  const channelSender = isChannel
    ? resolveMeshcoreChannelMessageSender({
        rawText: event.payload.payload,
        fromNodeId: event.payload.from,
        recordSenderName: record.senderName,
      })
    : null;
  const displayName = isChannel
    ? channelSender!.displayName
    : record.senderName?.trim() || 'Unknown';
  const senderId = isChannel
    ? channelSender!.senderId
    : event.payload.from !== 0
      ? event.payload.from
      : displayName !== 'Unknown'
        ? meshcoreChatStubNodeIdFromDisplayName(displayName)
        : 0;
  return { displayName, senderId, channelSender };
}

interface MeshcoreChannelTakRelayContext {
  identityId: IdentityId;
  event: Extract<DomainEvent, { type: 'text_message' }>;
  stored: ChatMessage;
  messages: ChatMessage[];
  displayName: string;
  channelSender: NonNullable<MeshcoreChannelSender>;
  wireTimestampMs: number;
  hopCount: number | undefined;
}

function relayMeshcoreChannelIngestToTak(ctx: MeshcoreChannelTakRelayContext): void {
  const { identityId, event, stored, messages, displayName, channelSender, wireTimestampMs } = ctx;
  const identityNodes = useNodeStore.getState().nodes[identityId] as
    Record<number, NodeRecord> | undefined;
  const senderNode = identityNodes?.[channelSender.senderId];
  const reply = meshcoreTakReplyContext(stored, event.payload.payload, messages);
  relayMeshcoreChannelToTak(identityId, {
    channelIndex: event.payload.channelIndex,
    senderName: displayName,
    text: channelSender.payload,
    wireText: event.payload.payload,
    ...(reply ? { reply } : {}),
    timestampMs: wireTimestampMs,
    // This radio's own sends are left out above, so this is always another node.
    fromOther: true,
    ...(ctx.hopCount != null ? { hops: ctx.hopCount } : {}),
    ...(senderNode?.latitude != null && senderNode.longitude != null
      ? { latitude: senderNode.latitude, longitude: senderNode.longitude }
      : {}),
  });
}

function handleTextMessage(
  identityId: IdentityId,
  event: Extract<DomainEvent, { type: 'text_message' }>,
  options: MeshcoreIngestOptions = {},
): void {
  const record = readMeshcoreIngestRecord(identityId, event.payload.id);

  if (!record) return;

  const priorReply = readMeshcoreIngestPriorReply(record);

  const myNodeNum = getConnection(identityId)?.myNodeNum ?? 0;
  const messages = listChatMessages(identityId);
  const wireTimestampMs = effectiveMessageTimestampMs(event.payload.timestamp);
  const isChannel = event.payload.id.startsWith('ch:');
  const { hopCount, pathHashSizeBytes } = resolveMeshcoreIngestHops(event, isChannel, options);
  const { isKnownRoomNode, isRoomEvent, roomServerId } = resolveMeshcoreRoomFlags(
    identityId,
    event,
  );

  // Room BBS branch: SignedPlain strip + plain store — not `parseMeshcoreChannelIncomingFromThread`.
  // See `meshcoreRoomMessageRouting.ts` for wire vs chat and protocol-alignment notes.
  if (isRoomEvent) {
    handleMeshcoreRoomIngest({
      identityId,
      event,
      record,
      myNodeNum,
      roomServerId,
      isKnownRoomNode,
      wireTimestampMs,
      hopCount,
      pathHashSizeBytes,
    });
    return;
  }

  const { displayName, senderId, channelSender } = resolveMeshcoreIngestSender(
    event,
    record,
    isChannel,
  );

  const sortedPrior = messages;

  const parsedRaw = parseMeshcoreIngestRaw({
    isChannel,
    event,
    sortedPrior,
    senderId,
    displayName,
    wireTimestampMs,
    hopCount,
    pathHashSizeBytes,
    myNodeNum,
  });

  const merged = mergeMeshcoreIngestRecord(parsedRaw, record);
  const reconciled = reconcileMeshcoreIngestRow(isChannel, messages, merged);

  if (isMeshcoreRoomChatMessage(reconciled)) {
    return;
  }

  const {
    inserted,
    storeUpdated,
    message: stored,
  } = upsertMeshcoreMessageWithDedup(identityId, reconciled, event.payload.id);

  const isEcho = myNodeNum > 0 && senderId === myNodeNum;
  const { isDm, mayBumpDmSender } = resolveMeshcoreDmFlags(event, senderId, isChannel);
  if (isChannel && inserted && !isEcho && channelSender) {
    relayMeshcoreChannelIngestToTak({
      identityId,
      event,
      stored,
      messages,
      displayName,
      channelSender,
      wireTimestampMs,
      hopCount,
    });
  }
  // PacketRouter has stored a DM before this runs, so `inserted` cannot tell a first copy from
  // a retry; the TAK relay drops retried copies itself.
  if (isDm && !isEcho && mayBumpDmSender && senderId > 0) {
    relayDirectMessageToTak(identityId, 'meshcore', {
      nodeId: senderId,
      senderName: displayName,
      text: stored.payload,
      timestampMs: wireTimestampMs,
    });
  }
  if (!isEcho && mayBumpDmSender && senderId > 0) {
    bumpMeshcoreChatSenderLastHeard(identityId, senderId, {
      timestampMs: wireTimestampMs,
      displayName: displayName !== 'Unknown' ? displayName : undefined,
      receivedVia: record.receivedVia,
      hopCount,
    });
  }
  const replyUpgraded = isMeshcoreIngestReplyUpgraded(stored, priorReply);
  // PacketRouter already inserts plain DMs; they still need their first local order saved.
  if (shouldPersistMeshcoreIngestRow(inserted, storeUpdated, replyUpgraded, isDm, isEcho)) {
    enqueueMeshcoreMessageWrite(messageToDbRow(stored, myNodeNum, identityId));
  }
}

function createListener(
  identityId: IdentityId,
  options: MeshcoreIngestOptions,
): PacketRouterListener {
  return (event, routedIdentityId) => {
    if (routedIdentityId !== identityId) return;
    switch (event.type) {
      case 'text_message':
        handleTextMessage(identityId, event, options);
        break;
      case 'node_info':
        handleNodeInfo(identityId, event);
        break;
      case 'meshcore_path_updated':
        handlePathUpdated(identityId, event, options);
        break;
      case 'position': {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
        const record = useNodeStore.getState().nodes[identityId]?.[event.payload.nodeId];
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent when its identity bucket is missing.
        if (record?.publicKey instanceof Uint8Array) {
          persistMeshcoreNodeInfoAfterAdvert(
            identityId,
            {
              nodeId: event.payload.nodeId,
              publicKey: record.publicKey,
              lastHeardAt: Math.floor(event.payload.timestamp / 1000),
            },
            {
              latitudeDeg: event.payload.latitude,
              longitudeDeg: event.payload.longitude,
            },
          );
        }
        break;
      }
      case 'device_contacts':
        break;
      default:
        break;
    }
  };
}

export function attachMeshcoreIngest(
  identityId: IdentityId,
  options: MeshcoreIngestOptions = {},
): () => void {
  return packetRouter.addListener(createListener(identityId, options));
}

/** @internal Exported for tests. */
export { handleTextMessage as meshcoreIngestHandleTextMessage };
