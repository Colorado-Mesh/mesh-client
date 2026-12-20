import { isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';
import { TAK_GEOCHAT_CALLSIGN_MAX_LEN, TAK_GEOCHAT_TEXT_MAX_LEN } from '@/shared/tak-types';

import { getConnection } from '../../stores/connectionStore';
import { isMecpSenderBlocked } from '../../stores/mecpBlockStore';
import { type NodeRecord, useNodeStore } from '../../stores/nodeStore';
import { getTakRelayPrefs } from '../../stores/takRelayPrefsStore';
import { isTakSinkActive } from '../../stores/takSinkStore';
import { recordTakTrackerFix } from '../../stores/takTrackerStore';
import { getIdentityChatMessages } from '../identityStoreReads';
import { isLoraSenderBlocked, isMeshcoreChannelSenderBlocked } from '../loraBlocklist';
import { tryParseMecp } from '../mecp/mecpMessages';
import { parseMt1Payload } from '../meshcore/mt1Tracker';
import { meshcoreIsChatStubNodeId } from '../meshcoreUtils';
import { meshtasticPacketIdsEqual } from '../meshtasticMessageDedup';
import { effectiveMessageTimestampMs } from '../nodeStatus';
import { reactionDisplayGlyph } from '../reactions';
import type { ChatMessage, IdentityId } from '../types';
import { relayDirectMessageToTak } from './takDirectMessages';
import { consumeTakEcho } from './takEchoGuard';
import { pushTakGeochat } from './takGeochatPush';
import { takMecpText } from './takMecpText';
import { capTakText, formatTakReplyText, type TakReplyContext } from './takReplyText';
import { isFirstSeen } from './takSeenOnce';
import { findServedChannel } from './takServedChannels';

/** True when text begins with `[CALLSIGN]` or `@[Name] [CALLSIGN]` (followed by whitespace or end). */
function hasTakCallsignTagPrefix(text: string): boolean {
  let pos = 0;
  if (text.startsWith('@[')) {
    const mentionEnd = text.indexOf(']', 2);
    if (mentionEnd <= 2 || text.slice(2, mentionEnd).includes('\n')) return false;
    pos = mentionEnd + 1;
    let sawSpace = false;
    while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) {
      sawSpace = true;
      pos += 1;
    }
    if (!sawSpace) return false;
  }
  if (text[pos] !== '[') return false;
  const tagEnd = text.indexOf(']', pos + 1);
  if (tagEnd <= pos + 1 || text.slice(pos + 1, tagEnd).includes('\n')) return false;
  const nextPos = tagEnd + 1;
  return nextPos === text.length || /\s/.test(text[nextPos]);
}

/** Extract the body portion of a MeshCore wire string (`"Sender: body"` → `"body"`). */
function extractWireBody(wireText: string | undefined, sender: string): string | undefined {
  if (!wireText) return undefined;
  const trimmed = wireText.trim();
  if (!trimmed) return undefined;
  if (sender && trimmed.startsWith(`${sender}: `)) {
    return trimmed.slice(sender.length + 2).trim() || undefined;
  }
  const sep = trimmed.indexOf(': ');
  if (sep >= 0) {
    return trimmed.slice(sep + 2).trim() || undefined;
  }
  return trimmed;
}

function consumeTakEchoCandidates(
  identityId: IdentityId,
  channelIndex: number,
  candidates: readonly string[],
): boolean {
  for (const candidate of candidates) {
    if (candidate && consumeTakEcho(identityId, channelIndex, candidate)) return true;
  }
  return false;
}

function isMeshcoreSelfDisplayName(identityId: IdentityId, senderName: string): boolean {
  const trimmed = senderName.trim().toLowerCase();
  if (!trimmed) return false;
  const myNodeNum = getConnection(identityId)?.myNodeNum ?? 0;
  if (myNodeNum <= 0) return false;
  const identityNodes = useNodeStore.getState().nodes[identityId] as
    Record<number, NodeRecord | undefined> | undefined;
  const selfNode = identityNodes?.[myNodeNum];
  if (!selfNode) return false;
  return (
    selfNode.longName?.trim().toLowerCase() === trimmed ||
    selfNode.shortName?.trim().toLowerCase() === trimmed
  );
}

function isMeshcoreMecpBlocked(
  identityId: IdentityId,
  senderId: number | undefined,
  senderName: string,
): boolean {
  if (senderId != null && senderId > 0 && isMecpSenderBlocked('meshcore', String(senderId))) {
    return true;
  }
  const trimmed = senderName.trim();
  if (!trimmed) return false;
  if (isMecpSenderBlocked('meshcore', trimmed)) return true;
  if (senderId == null) {
    const identityNodes = useNodeStore.getState().nodes[identityId] as
      Record<number, NodeRecord | undefined> | undefined;
    if (identityNodes) {
      const needle = trimmed.toLowerCase();
      for (const node of Object.values(identityNodes)) {
        if (!node) continue;
        if (
          (node.longName?.trim().toLowerCase() === needle ||
            node.shortName?.trim().toLowerCase() === needle) &&
          isMecpSenderBlocked('meshcore', String(node.nodeId))
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export interface TakChannelMessage {
  channelIndex: number;
  /** Optional numeric sender node id when known (for blocklist and echo checks). */
  senderId?: number;
  /** Sender name as heard; a tracker's callsign. */
  senderName: string;
  /** Message text without the `NAME: ` prefix. */
  text: string;
  timestampMs: number;
  /**
   * The packet's id where the protocol has one (Meshtastic), so two packets alike in every other
   * way are two messages; every copy of one packet carries the same id.
   */
  packetId?: number;
  /**
   * The text exactly as it came off the radio, where the protocol has no packet id (MeshCore):
   * `text` loses a reply's `@[name]` target, so two replies alike but for whom they answer
   * would otherwise match. Every copy of one packet carries the same wire text.
   */
  wireText?: string;
  /** Set for a reply or reaction: what it answers, which TAK clients see with it. */
  reply?: TakReplyContext;
  hops?: number;
  /**
   * Known to come from another node, so it cannot be this radio's own send heard back. Matters
   * for a message sent without a callsign, whose text another node may well send too (`!ping`).
   */
  fromOther?: boolean;
  /** Sender's last known position, for the GeoChat point. */
  latitude?: number;
  longitude?: number;
}

/** Another copy of a channel message arrives within this long of the first. */
const RELAYED_CHANNEL_TTL_MS = 10 * 60 * 1000;
const RELAYED_CHANNEL_MAX = 512;
/** Channel messages already handed to TAK, by radio, channel, sender, send time and text. */
const relayedChannelLines = new Map<string, number>();

/**
 * True the first time a channel message is seen within the window. ATAK gives every message it
 * is handed a new id, so a second copy shows twice there. The radio can hand mesh-client the
 * same packet more than once, and Chat merges the copies by parsing them, which a reply or
 * reaction can come out of differently each time; the sender's own send time and text do not.
 */
function isFirstChannelCopy(key: string, nowMs: number): boolean {
  return isFirstSeen(relayedChannelLines, key, nowMs, RELAYED_CHANNEL_TTL_MS, RELAYED_CHANNEL_MAX);
}

/** Forget which channel messages were relayed; for tests. */
export function resetTakRelayedChannelLines(): void {
  relayedChannelLines.clear();
}

/** Hand one channel message to TAK clients, if its channel is served to them. */
function bridgeChannelToGeochat(
  identityId: IdentityId,
  msg: TakChannelMessage,
  opts: { allowMeshcoreStubEcho?: boolean } = {},
): void {
  const channel = findServedChannel(identityId, msg.channelIndex);
  const text = capTakText(msg.text.trim(), TAK_GEOCHAT_TEXT_MAX_LEN);
  const sender = msg.senderName
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, TAK_GEOCHAT_CALLSIGN_MAX_LEN);
  if (!channel || !text) return;
  const wireBody = extractWireBody(msg.wireText, sender);
  const echoCandidates: string[] = [text];
  if (wireBody && wireBody !== text) echoCandidates.push(wireBody);
  if (msg.reply && !msg.reply.reaction && msg.reply.to) {
    const replyWire = `@[${msg.reply.to}] ${text}`;
    if (!echoCandidates.includes(replyWire)) echoCandidates.push(replyWire);
  }
  const hasTakCallsignTag = echoCandidates.some((c) => hasTakCallsignTagPrefix(c));
  const checkEcho =
    !msg.fromOther ||
    (opts.allowMeshcoreStubEcho === true &&
      ((msg.senderId != null && meshcoreIsChatStubNodeId(msg.senderId)) ||
        isMeshcoreSelfDisplayName(identityId, sender) ||
        hasTakCallsignTag));
  if (!sender) {
    // Never shown, but it can still be this radio's own send heard back: clear its echo so a
    // later message with the same words is not taken for it.
    if (checkEcho) consumeTakEchoCandidates(identityId, msg.channelIndex, echoCandidates);
    return;
  }
  // Before the echo check: a TAK client's own message can be heard back more than once, and the
  // echo guard only catches the first copy.
  const copyKey = [
    identityId,
    msg.channelIndex,
    msg.packetId ?? '',
    msg.wireText ?? '',
    sender,
    msg.timestampMs,
    text,
  ].join('\u0000');
  if (!isFirstChannelCopy(copyKey, Date.now())) return;
  // A TAK client's own message heard back off the mesh: the clients already have it.
  if (checkEcho && consumeTakEchoCandidates(identityId, msg.channelIndex, echoCandidates)) return;
  pushTakGeochat({
    channelKey: channel.key,
    senderCallsign: sender,
    // An MECP report is shown in words, with its code line below; a reply keeps its @Name.
    text: capTakText(
      formatTakReplyText(takMecpText(text) ?? text, msg.reply),
      TAK_GEOCHAT_TEXT_MAX_LEN,
    ),
    timeMs: msg.timestampMs,
    ...(msg.latitude != null && msg.longitude != null
      ? { latitude: msg.latitude, longitude: msg.longitude }
      : {}),
  });
}

/**
 * Hand one newly heard MeshCore channel message to the TAK relay: a `!MT1` fix on a tracker
 * channel becomes a marker, and a message on a served channel goes to TAK clients.
 * Does nothing unless a TAK sink is up and the user enabled the channel. This direction never
 * transmits on RF; TAK-to-mesh sending is `relayTakChatToMesh`.
 */
export function relayMeshcoreChannelToTak(identityId: IdentityId, msg: TakChannelMessage): void {
  if (!isTakSinkActive()) return;
  if (
    isMeshcoreChannelSenderBlocked({ senderId: msg.senderId ?? 0, displayName: msg.senderName })
  ) {
    return;
  }
  if (
    tryParseMecp(msg.text.trim()) &&
    isMeshcoreMecpBlocked(identityId, msg.senderId, msg.senderName)
  ) {
    return;
  }
  const prefs = getTakRelayPrefs(identityId);
  if (prefs.trackerChannels.includes(msg.channelIndex)) {
    const fix = parseMt1Payload(msg.text, msg.senderName);
    if (fix) {
      recordTakTrackerFix(fix, Date.now(), msg.hops);
      return;
    }
  }
  bridgeChannelToGeochat(identityId, msg, { allowMeshcoreStubEcho: true });
}

/**
 * Hand one newly heard Meshtastic message (RF or MQTT) to TAK clients: a channel message if its
 * channel is served, with what a reply or reaction answers; a direct message to this radio if
 * direct messages are on for it. Skips history replay, reactions in direct messages and DMs
 * between other nodes. This direction never transmits on RF.
 */
export function relayMeshtasticChatToTak(identityId: IdentityId, chat: ChatMessage): void {
  if (!isTakSinkActive()) return;
  if (chat.isHistory) return;
  if (isLoraSenderBlocked('meshtastic', chat.sender_id)) return;
  const reaction = Boolean(chat.emoji);
  if (chat.to != null && !isMeshtasticBroadcastNodeNum(chat.to)) {
    if (reaction) return;
    const myNodeNum = getConnection(identityId)?.myNodeNum ?? 0;
    if (myNodeNum <= 0 || chat.to !== myNodeNum || chat.sender_id === myNodeNum) return;
    relayDirectMessageToTak(identityId, 'meshtastic', {
      nodeId: chat.sender_id,
      senderName: chat.sender_name,
      text: chat.payload,
      timestampMs: effectiveMessageTimestampMs(chat.timestamp),
    });
    return;
  }
  const text = reaction ? reactionDisplayGlyph(chat.emoji, chat.payload) : chat.payload;
  if (
    !reaction &&
    tryParseMecp(text.trim()) &&
    isMecpSenderBlocked('meshtastic', String(chat.sender_id))
  ) {
    return;
  }
  const identityNodes = useNodeStore.getState().nodes[identityId] as
    Record<number, NodeRecord | undefined> | undefined;
  const sender = identityNodes?.[chat.sender_id];
  const myNodeNum = getConnection(identityId)?.myNodeNum ?? 0;
  const reply = meshtasticReplyContext(identityId, chat, reaction);
  bridgeChannelToGeochat(identityId, {
    channelIndex: chat.channel,
    senderId: chat.sender_id,
    senderName: chat.sender_name,
    ...(reply ? { reply } : {}),
    ...(chat.packetId != null && chat.packetId !== 0 ? { packetId: chat.packetId } : {}),
    ...(myNodeNum > 0 && chat.sender_id !== myNodeNum ? { fromOther: true } : {}),
    text,
    timestampMs: effectiveMessageTimestampMs(chat.timestamp),
    ...(sender?.latitude != null && sender.longitude != null
      ? { latitude: sender.latitude, longitude: sender.longitude }
      : {}),
  });
}

/**
 * What a Meshtastic reply or reaction answers: the sender and text of the channel message its
 * reply id names, from the stored message or else the preview Chat filled in. None when the id
 * names a direct message.
 */
function meshtasticReplyContext(
  identityId: IdentityId,
  chat: ChatMessage,
  reaction: boolean,
): TakReplyContext | undefined {
  const replyId = chat.replyId;
  if (replyId == null || replyId === 0) return undefined;
  const matches = getIdentityChatMessages(identityId).filter(
    (m) => m.channel === chat.channel && meshtasticPacketIdsEqual(m.packetId, replyId),
  );
  const parent = matches.find((m) => m.to == null || isMeshtasticBroadcastNodeNum(m.to));
  // Packet ids travel in the clear, so anyone can name a direct message in a channel reply.
  // Its sender and text never go to the channel, and neither does a preview, which may hold them.
  if (!parent && matches.length > 0) return undefined;
  const to = parent?.sender_name.trim() || chat.replyPreviewSender?.trim();
  if (!to) return undefined;
  const quote = parent?.payload || chat.replyPreviewText?.trim();
  return { reaction, to, ...(quote ? { quote } : {}) };
}
