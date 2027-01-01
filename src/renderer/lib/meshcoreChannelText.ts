import { sanitizeMeshcoreOutgoingText } from '@/shared/utf8Text';

import { compareChatReceiveOrder } from './chatReceiveOrder';
import { normalizeMeshcoreGifOutboundWire } from './meshcoreGifWire';
import { orderMeshcoreDmsWithinSecond } from './meshcoreMessageOrder';
import {
  findMeshcoreOneReactionParent,
  type ParsedMeshcoreReaction,
  parseMeshcoreReactionPayload,
} from './meshcoreOneReaction';
import { buildMeshcoreOpenReactionIncomingMessage } from './meshcoreOpenReaction';
import { meshcoreMessageMatchesReplyKey } from './meshcoreReplyKey';
import {
  meshcoreChatStubNodeIdFromDisplayName,
  sanitizeMeshcoreChatWireText,
} from './meshcoreUtils';
import { isReactionPickerEmojiGlyph, normalizeReactionEmoji } from './reactions';
import { truncateReplyPreviewText } from './replyPreview';

export { meshcoreMessageMatchesReplyKey };
import type { ChatMessage, MeshNode } from './types';

export interface MeshcoreNormalizedText {
  senderName?: string;
  payload: string;
  /** Name inside `@[...]` when that prefix was present on the payload (after `Sender: `). */
  bracketTargetName?: string;
  /** mesh-client wire extension: explicit parent key after `#` inside brackets (`@[Name#123456]`). */
  wireReplyKey?: number;
  /** True when payload began with `@[…]` even if the name inside brackets was empty (`@[]`). */
  hadBracketReplyPrefix?: boolean;
}

/** Leading reply/tapback marker; name inside brackets may be empty on the wire (`@[] body`). */
const BRACKET_PREFIX = /^@\[([^\]]*)\]\s*(.*)$/su;
/** Optional mesh-client parent key suffix inside brackets: `@[Display Name#1780235760]`. */
/** Inbound keys may be firmware seconds or ms-scale; outbound text replies are keyless. */
const BRACKET_REPLY_KEY_SUFFIX = /#(\d{10,})$/;
const UNSAFE_WIRE_NAME = /\]|#\d{10,}$/u;

/** Normalize a MeshCore reply target, returning empty for names the bracket wire cannot encode. */
export function sanitizeMeshcoreWireName(name: string): string {
  // Strip C0 controls before whitespace/unsafe checks so a control character cannot change the
  // result (and so the prefix passes v1.19 text validation).
  const normalized = sanitizeMeshcoreOutgoingText(name).replace(/\s+/g, ' ').trim();
  return UNSAFE_WIRE_NAME.test(normalized) ? '' : normalized;
}

/** Build `@[Name#replyKey]` prefix (keyed wire; used by some inbound clients, not mesh-client outbound). */
export function formatMeshcoreWireReplyPrefix(displayName: string, replyKey: number): string {
  const clean = sanitizeMeshcoreWireName(displayName);
  const name = clean.length > 0 ? clean : 'Unknown';
  const key = Math.trunc(replyKey);
  if (!Number.isFinite(key) || key <= 0) return `@[${name}]`;
  return `@[${name}#${key}]`;
}

/** Keyless tapback prefix: `@[Display Name]` (official companion tapback wire). */
export function formatMeshcoreWireTapbackPrefix(displayName: string): string {
  const clean = sanitizeMeshcoreWireName(displayName);
  return `@[${clean.length > 0 ? clean : 'Unknown'}]`;
}

/** Outbound tapback wire: keyless `@[Display Name] emoji` (official companion shape). */
export function buildMeshcoreOutboundTapbackWire(displayName: string, glyph: string): string {
  return `${formatMeshcoreWireTapbackPrefix(displayName)} ${glyph}`;
}

/**
 * Classify a resolved reply as a tapback when the body is a single emoji (companion tapback wire).
 * Clears quote preview fields so ChatPanel renders a reaction badge, not a reply bubble.
 */
export function meshcorePromoteEmojiOnlyReplyToTapback(msg: ChatMessage): ChatMessage {
  if (msg.emoji != null) return msg;
  if (msg.replyId == null) return msg;
  if (!meshcorePayloadIsTapbackEmojiOnly(msg.payload)) return msg;
  const emoji = normalizeReactionEmoji(undefined, msg.payload.trim());
  if (emoji == null) return msg;
  return {
    ...msg,
    emoji,
    replyPreviewText: undefined,
    replyPreviewSender: undefined,
  };
}

function parseMeshcoreBracketTarget(rawTarget: string): {
  targetName?: string;
  wireReplyKey?: number;
} {
  const trimmed = rawTarget.trim();
  if (!trimmed) return {};
  const keyMatch = BRACKET_REPLY_KEY_SUFFIX.exec(trimmed);
  if (!keyMatch) return { targetName: trimmed };
  const targetName = trimmed.slice(0, keyMatch.index).trim();
  const wireReplyKey = Number(keyMatch[1]);
  return {
    ...(targetName.length > 0 ? { targetName } : {}),
    ...(Number.isFinite(wireReplyKey) && wireReplyKey > 0 ? { wireReplyKey } : {}),
  };
}

/**
 * Parse a leading `@[Name] rest` segment (name may be empty — firmware sometimes sends `@[] body`).
 */
export function parseMeshcoreBracketPrefix(rawText: string): {
  hadBracketPrefix: boolean;
  targetName?: string;
  wireReplyKey?: number;
  body: string;
} {
  const t = rawText.trim();
  if (!t) return { hadBracketPrefix: false, body: '' };
  const m = BRACKET_PREFIX.exec(t);
  if (!m) return { hadBracketPrefix: false, body: t };
  const { targetName, wireReplyKey } = parseMeshcoreBracketTarget(m[1]);
  return {
    hadBracketPrefix: true,
    ...(targetName ? { targetName } : {}),
    ...(wireReplyKey != null ? { wireReplyKey } : {}),
    body: m[2].trim(),
  };
}

/**
 * Parse a full DM body (or any line) for a leading `@[Name] rest` segment.
 */
export function parseMeshcorePlainBracketLine(rawText: string): MeshcoreNormalizedText {
  const parsed = parseMeshcoreBracketPrefix(rawText);
  if (!parsed.hadBracketPrefix) return { payload: parsed.body };
  return {
    hadBracketReplyPrefix: true,
    payload: parsed.body,
    ...(parsed.targetName ? { bracketTargetName: parsed.targetName } : {}),
    ...(parsed.wireReplyKey != null ? { wireReplyKey: parsed.wireReplyKey } : {}),
  };
}

/**
 * Parse MeshCore channel line `DisplayName: payload` and strip `@[Target] ` prefix when present.
 */
export interface MeshcoreChannelSenderResolution {
  senderId: number;
  displayName: string;
  payload: string;
}

/**
 * Resolve channel message sender id + display label from wire text, RF hints, and contacts.
 * Does not assign the shared "Unknown" stub id — unidentified speakers keep senderId 0.
 */
export function resolveMeshcoreChannelMessageSender(opts: {
  rawText: string;
  fromNodeId?: number;
  recordSenderName?: string | null;
  rfFromNodeId?: number | null;
  rfAdvertName?: string | null;
  nodes?: Map<number, MeshNode>;
}): MeshcoreChannelSenderResolution {
  const normalized = normalizeMeshcoreIncomingText(opts.rawText);
  const from = opts.fromNodeId ?? 0;
  let senderId = opts.rfFromNodeId ?? (from !== 0 ? from : 0);
  const candidates = [
    opts.recordSenderName?.trim(),
    normalized.senderName?.trim(),
    opts.rfAdvertName?.trim(),
  ];
  let displayName = candidates.find((name) => Boolean(name) && name !== 'Unknown');
  if (senderId !== 0 && !displayName) {
    const node = opts.nodes?.get(senderId);
    displayName = node?.long_name.trim() || node?.short_name.trim() || undefined;
    if (!displayName) {
      displayName = `Node-${senderId.toString(16).toUpperCase()}`;
    }
  }
  if (senderId === 0 && displayName) {
    senderId = meshcoreChatStubNodeIdFromDisplayName(displayName);
  }
  return {
    senderId,
    displayName: displayName || 'Unknown',
    payload: normalized.payload.length > 0 ? normalized.payload : opts.rawText.trim(),
  };
}

export function normalizeMeshcoreIncomingText(rawText: string): MeshcoreNormalizedText {
  const text = rawText.trim();
  if (!text) return { payload: '' };
  const colonIdx = text.indexOf(':');
  if (colonIdx <= 0 || text[colonIdx + 1] !== ' ') return { payload: text };
  const senderCandidate = text.slice(0, colonIdx).trim();
  let payload = text.slice(colonIdx + 1).trim();
  if (!senderCandidate || !payload) return { payload: text };
  const bracket = parseMeshcoreBracketPrefix(payload);
  if (bracket.hadBracketPrefix) {
    payload = bracket.body;
    return {
      senderName: senderCandidate,
      payload,
      hadBracketReplyPrefix: true,
      ...(bracket.targetName ? { bracketTargetName: bracket.targetName } : {}),
      ...(bracket.wireReplyKey != null ? { wireReplyKey: bracket.wireReplyKey } : {}),
    };
  }
  return { senderName: senderCandidate, payload };
}

/** Use the same stored-message display fields in chat and history-backed summaries. */
export function meshcoreDbMessageDisplay(r: {
  sender_id?: number | null;
  sender_name?: string | null;
  payload: string;
}): Pick<ChatMessage, 'sender_id' | 'sender_name' | 'payload'> {
  let displayPayload = r.payload;
  const normalized = normalizeMeshcoreIncomingText(r.payload);
  let displayName = r.sender_name && r.sender_name !== 'Unknown' ? r.sender_name : 'Unknown';
  if (normalized.senderName) {
    const storedName = r.sender_name?.trim();
    if (!storedName || storedName === 'Unknown') {
      displayPayload = normalized.payload;
      displayName = normalized.senderName;
    } else if (normalized.senderName === storedName) {
      displayPayload = normalized.payload;
    }
  } else if (shouldLegacyNormalizeMeshcoreDbPayload(r.sender_name, r.payload)) {
    displayPayload = normalized.payload;
    displayName = normalized.senderName ?? displayName;
  }
  let senderId = r.sender_id ?? 0;
  if (senderId === 0 && displayName && displayName !== 'Unknown') {
    senderId = meshcoreChatStubNodeIdFromDisplayName(displayName);
  }
  return { sender_id: senderId, sender_name: displayName, payload: displayPayload };
}

/**
 * Legacy DB rows may store the full RF line `DisplayName: body` with no usable sender_name.
 * Only then run wire-style normalize; otherwise persisted payload is already display text
 * (re-applying normalize breaks any body containing `:` e.g. `Re: …`, `12:30 …`).
 */
function shouldLegacyNormalizeMeshcoreDbPayload(
  senderName: string | null | undefined,
  payload: string,
): boolean {
  if (senderName && senderName !== 'Unknown') return false;
  const t = payload.trim();
  const ci = t.indexOf(':');
  if (ci <= 0 || t[ci + 1] !== ' ' || ci >= t.length - 1) return false;
  const left = t.slice(0, ci).trim();
  const right = t.slice(ci + 1).trim();
  if (left.length < 6 || right.length < 1) return false;
  if (left.includes('\n')) return false;
  return true;
}

/** True when `payload` is a single grapheme cluster and normalizes as a reaction emoji. */
export function meshcorePayloadIsTapbackEmojiOnly(payload: string): boolean {
  const t = payload.trim();
  if (!t || /\s/.test(t)) return false;
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const segments = [...seg.segment(t)];
    if (segments.length !== 1) return false;
  } else if (t.length > 8) {
    return false;
  }
  if (!isReactionPickerEmojiGlyph(t)) return false;
  return normalizeReactionEmoji(undefined, t) !== undefined;
}

export interface MeshcoreParentResolveOpts {
  channel: number;
  targetName: string;
  beforeTimestamp: number;
  /** DM thread: both sides must match `to` (undefined = broadcast channel). */
  to: number | undefined;
}

/** Alphanumeric tokens for callsign matching (emoji/punctuation stripped). */
function meshcoreDisplayNameTokens(name: string): string[] {
  const stripped = name.replace(/\p{Extended_Pictographic}/gu, ' ');
  const tokens: string[] = [];
  for (const part of stripped.toLowerCase().split(/\s+/)) {
    const t = part.replace(/[^a-z0-9]/gi, '');
    if (t.length >= 3) tokens.push(t);
  }
  return tokens;
}

/** Compare bracket `@[Name]` targets to stored `sender_name` (trim, case, callsign tokens). */
function meshcoreDisplayNameTokensMatch(target: string, senderName: string): boolean {
  const tTokens = meshcoreDisplayNameTokens(target);
  const nTokens = meshcoreDisplayNameTokens(senderName);
  if (tTokens.length === 0 || nTokens.length === 0) return false;
  for (const tt of tTokens) {
    for (const nt of nTokens) {
      if (tt === nt || nt.startsWith(tt) || tt.startsWith(nt)) return true;
    }
  }
  return false;
}

export function meshcoreBracketDisplayNamesMatch(target: string, senderName: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const t = norm(target);
  const n = norm(senderName);
  if (!t || !n) return false;
  if (t === n) return true;
  if (t.length >= 4 && (n.includes(t) || t.includes(n))) return true;
  return meshcoreDisplayNameTokensMatch(target, senderName);
}

function meshcoreBracketUnresolvedReplyFields(
  target: string,
  body: string,
  fallbackPayload: string,
): Pick<ChatMessage, 'payload' | 'replyPreviewSender'> {
  const trimmed = body.trim();
  return {
    payload: trimmed.length > 0 ? trimmed : fallbackPayload,
    replyPreviewSender: target,
  };
}

/** Rebuild wire text for {@link repairMeshcoreDisplayMessages} without duplicating `Sender: `. */
export function meshcoreChannelRepairRawText(msg: ChatMessage): string {
  const p = msg.payload.trim();
  const senderName = msg.sender_name.trim();
  const prefix = /^([^:\n]{1,80}):\s/u.exec(p)?.[1]?.trim();
  // A payload that already carries `Sender: body` is reusable when the stored sender is missing
  // (recovers legacy rows), or matches. Bracket reply bodies are not sender prefixes.
  const usableWirePrefix = Boolean(prefix) && !prefix?.startsWith('@[');
  if (prefix && usableWirePrefix && (senderName.length === 0 || prefix === senderName)) return p;
  return `${senderName || 'Unknown'}: ${p}`;
}

export interface MeshcoreDisplayRepairOpts {
  /** This radio's node number. Its own replies keep the parent picked in the composer. */
  selfNodeId?: number | null;
}

/**
 * Sort + repair MeshCore chat rows for UI hydration / historical backfill (not live ingest).
 * Rows go in the order this app received them, not by the sender's clock (`chatReceiveOrder.ts`).
 * The repair looks each reply's parent up among the rows before it, so it runs in the senders'
 * order: a parent that reached this app after its reply still comes first there.
 */
export function meshcoreChatMessagesForDisplay(
  messages: readonly ChatMessage[],
  opts: MeshcoreDisplayRepairOpts = {},
): ChatMessage[] {
  const bySenderTime = [...messages].sort(
    (a, b) => a.timestamp - b.timestamp || compareMeshcoreDisplayTie(a, b),
  );
  const repaired = repairMeshcoreDisplayMessages(orderMeshcoreDmsWithinSecond(bySenderTime), opts);
  return orderMeshcoreDmsWithinSecond(
    repaired.sort((a, b) => compareChatReceiveOrder(a, b, compareMeshcoreDisplayTie)),
  );
}

function compareMeshcoreDisplayTie(a: ChatMessage, b: ChatMessage): number {
  return (a.packetId ?? 0) - (b.packetId ?? 0) || a.sender_id - b.sender_id;
}

/** The radio gives whole seconds, MQTT and this app milliseconds. */
function isSentInSecondOf(m: ChatMessage, timestamp: number): boolean {
  return Math.floor(m.timestamp / 1000) === Math.floor(timestamp / 1000);
}

function latestMeshcoreMessageBefore(
  messages: readonly ChatMessage[],
  beforeTimestamp: number,
  targetName: string,
  matchesThread: (m: ChatMessage) => boolean,
): ChatMessage | undefined {
  let best: ChatMessage | undefined;
  for (const m of messages) {
    if (!matchesThread(m)) continue;
    if (m.emoji != null && m.replyId != null) continue;
    // Equal timestamps are allowed: channel/DM decoders round sender seconds to ms, so a parent
    // and its reply often share a second. Callers pass only rows received before this one.
    if (m.timestamp > beforeTimestamp) continue;
    if (!meshcoreBracketDisplayNamesMatch(targetName, m.sender_name)) continue;
    if (!best || m.timestamp > best.timestamp) best = m;
  }
  return best;
}

/**
 * Latest message in the same thread whose `sender_name` matches `targetName` and is strictly older than `beforeTimestamp`.
 */
export function resolveMeshcoreBracketParentKey(
  messages: readonly ChatMessage[],
  opts: MeshcoreParentResolveOpts,
): number | undefined {
  const best = latestMeshcoreMessageBefore(
    messages,
    opts.beforeTimestamp,
    opts.targetName,
    (m) => m.channel === opts.channel && m.to === opts.to,
  );
  return best ? (best.packetId ?? best.timestamp) : undefined;
}

/**
 * Resolve `replyId` for `@[DisplayName]` in a DM thread (channel -1). Thread = messages between
 * `peerNodeId` and `myNodeId` (either direction).
 */
export function resolveMeshcoreBracketParentKeyDm(
  messages: readonly ChatMessage[],
  opts: {
    peerNodeId: number;
    myNodeId: number;
    targetName: string;
    beforeTimestamp: number;
  },
): number | undefined {
  const best = latestMeshcoreMessageBefore(
    messages,
    opts.beforeTimestamp,
    opts.targetName,
    (m) =>
      m.channel === -1 &&
      ((m.sender_id === opts.peerNodeId && m.to === opts.myNodeId) ||
        (m.sender_id === opts.myNodeId && m.to === opts.peerNodeId)),
  );
  return best ? (best.packetId ?? best.timestamp) : undefined;
}

export interface MeshcoreReplyLookupOptions {
  beforeTimestamp?: number;
  channel?: number;
  to?: number;
  replyPreviewSender?: string;
  excludeSenderId?: number;
}

function meshcoreThreadMatchesForReply(
  msg: ChatMessage,
  opts?: MeshcoreReplyLookupOptions,
): boolean {
  if (opts?.channel != null && msg.channel !== opts.channel) return false;
  if (opts?.to != null) {
    return msg.to === opts.to || msg.sender_id === opts.to;
  }
  if (opts?.channel != null && opts.channel >= 0 && msg.to != null) return false;
  return true;
}

/** Canonical parent key for replyId storage and quote jump (`packetId` preferred). */
function meshcoreCanonicalReplyKey(msg: ChatMessage): number {
  return msg.packetId ?? msg.timestamp;
}

/** Resolve quoted parent for MeshCore (`packetId` or `timestamp` keys) with thread/chronology guards. */
export function findMeshcoreParentMessageForReply(
  messages: readonly ChatMessage[],
  replyKey: number,
  opts?: MeshcoreReplyLookupOptions,
): ChatMessage | undefined {
  let matches = messages.filter(
    (m) => meshcoreMessageMatchesReplyKey(m, replyKey) && !(m.emoji != null && m.replyId != null),
  );
  if (opts?.channel != null || opts?.to != null) {
    const threaded = matches.filter((m) => meshcoreThreadMatchesForReply(m, opts));
    if (threaded.length > 0) matches = threaded;
  }
  if (opts?.beforeTimestamp != null) {
    const before = matches.filter((m) => m.timestamp <= opts.beforeTimestamp!);
    // With the radio's whole second, a reply can look older than the parent that it names.
    matches =
      before.length > 0
        ? before
        : matches.filter((m) => isSentInSecondOf(m, opts.beforeTimestamp!));
  }
  if (opts?.excludeSenderId != null && matches.length > 1) {
    const without = matches.filter((m) => m.sender_id !== opts.excludeSenderId);
    if (without.length > 0) matches = without;
  }
  if (opts?.replyPreviewSender && matches.length > 1) {
    const bySender = matches.filter((m) =>
      meshcoreBracketDisplayNamesMatch(opts.replyPreviewSender!, m.sender_name),
    );
    if (bySender.length > 0) matches = bySender;
  }
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  return matches.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b), matches[0]);
}

/**
 * Find the DM thread message referenced by `replyKey` (`packetId` or `timestamp`) when sending
 * a reply. Excludes reaction rows (`emoji` + `replyId` both set).
 */
export function findMeshcoreDmReplyParent(
  messages: readonly ChatMessage[],
  opts: {
    peerNodeId: number;
    myNodeId: number;
    replyKey: number;
  },
): ChatMessage | undefined {
  return messages.find((m) => {
    const inDmThread =
      (m.sender_id === opts.peerNodeId && m.to === opts.myNodeId) ||
      (m.sender_id === opts.myNodeId && m.to === opts.peerNodeId);
    return (
      inDmThread &&
      meshcoreMessageMatchesReplyKey(m, opts.replyKey) &&
      !(m.emoji != null && m.replyId != null)
    );
  });
}

export interface BuildMeshcoreOutboundSendTextOpts {
  text: string;
  replyTo?: string;
  channelIndex: number;
  destination?: number;
  myNodeNum: number;
  messages: readonly ChatMessage[];
  /** When true (MeshCore Open compat), use keyed `@[Name#key]` prefix instead of keyless. */
  useKeyedReplies?: boolean;
}

/**
 * Build on-wire MeshCore send text for channel/DM replies. Default: keyless `@[Name] body`
 * (official companion shape). With `useKeyedReplies`, uses `@[Name#replyKey] body`.
 * Returns plain `text` when there is no reply parent or the parent cannot be resolved.
 */
export function buildMeshcoreOutboundSendText(opts: BuildMeshcoreOutboundSendTextOpts): string {
  const body = opts.text;
  if (!body.trim()) return body;
  const replyKey =
    opts.replyTo != null && opts.replyTo !== '' ? Number.parseInt(opts.replyTo, 10) : Number.NaN;
  if (!Number.isFinite(replyKey) || replyKey <= 0) return body;

  let parent: ChatMessage | undefined;
  if (opts.destination != null) {
    parent = findMeshcoreDmReplyParent(opts.messages, {
      peerNodeId: opts.destination,
      myNodeId: opts.myNodeNum,
      replyKey,
    });
  } else {
    parent = opts.messages.find(
      (m) =>
        !m.to &&
        m.channel === opts.channelIndex &&
        meshcoreMessageMatchesReplyKey(m, replyKey) &&
        !(m.emoji != null && m.replyId != null),
    );
  }

  if (!parent) return body;
  const prefix = opts.useKeyedReplies
    ? formatMeshcoreWireReplyPrefix(parent.sender_name, replyKey)
    : formatMeshcoreWireTapbackPrefix(parent.sender_name);
  return `${prefix} ${body}`;
}

export interface ResolveMeshcoreOutboundWireTextOpts extends BuildMeshcoreOutboundSendTextOpts {
  openWireCompat?: boolean;
}

/** Resolve full MeshCore outbound wire text (GIF wire or reply-prefixed text). */
export function resolveMeshcoreOutboundWireText(opts: ResolveMeshcoreOutboundWireTextOpts): {
  wireText: string;
  displayPayload: string;
} {
  // v1.19 firmware rejects invalid UTF-8 and C0 controls; both wire and stored copy use the
  // sanitized body so a redraw does not show text the radio never sent.
  const body = sanitizeMeshcoreOutgoingText(opts.text);
  const openCompat = opts.openWireCompat ?? false;
  if (openCompat) {
    const gifWire = normalizeMeshcoreGifOutboundWire(body);
    if (gifWire != null) {
      return { wireText: gifWire, displayPayload: gifWire };
    }
  }
  // Sanitize the complete frame: the reply prefix carries the parent's sender name, which can
  // also contain control characters that v1.19 firmware would reject.
  const wireText = sanitizeMeshcoreOutgoingText(
    buildMeshcoreOutboundSendText({
      ...opts,
      text: body,
      useKeyedReplies: openCompat,
    }),
  );
  return { wireText, displayPayload: body };
}

export interface BuildMeshcoreChannelIncomingOpts {
  rawText: string;
  senderId: number;
  displayName: string;
  channel: number;
  timestamp: number;
  receivedVia: ChatMessage['receivedVia'];
  /** RF path hops from correlated raw packet when known */
  rxHops?: number;
  /** MeshCore on-air path hash width (1/2/3 bytes) when known */
  rxPathHashSizeBytes?: 1 | 2 | 3;
}

/**
 * Build a channel `ChatMessage` from raw RF/MQTT text: tap-backs, text replies (`@[Parent] body`),
 * or plain payloads. Uses `messages` only to resolve `replyId` for bracketed lines.
 */
type MeshcoreIncomingBase = Pick<
  ChatMessage,
  | 'sender_id'
  | 'sender_name'
  | 'channel'
  | 'timestamp'
  | 'status'
  | 'receivedVia'
  | 'rxHops'
  | 'rxPathHashSizeBytes'
> & { meshcoreDedupeKey: string };

function meshcoreIncomingRxFields(opts: {
  rxHops?: number | null;
  rxPathHashSizeBytes?: 1 | 2 | 3 | null;
}): Pick<ChatMessage, 'rxHops' | 'rxPathHashSizeBytes'> {
  return {
    ...(opts.rxHops != null && Number.isFinite(opts.rxHops) ? { rxHops: opts.rxHops } : {}),
    ...(opts.rxPathHashSizeBytes === 1 ||
    opts.rxPathHashSizeBytes === 2 ||
    opts.rxPathHashSizeBytes === 3
      ? { rxPathHashSizeBytes: opts.rxPathHashSizeBytes }
      : {}),
  };
}

function finalizeMeshcoreBracketReply(
  base: MeshcoreIncomingBase | MeshcoreDmIncomingBase,
  target: string,
  parentKey: number | undefined,
  parent: ChatMessage | undefined,
  payload: string,
  fallbackPayload: string,
): ChatMessage {
  const previewFields = parent
    ? {
        replyPreviewText: truncateReplyPreviewText(parent.payload),
        replyPreviewSender: parent.sender_name,
      }
    : undefined;
  if (parentKey != null && payload.length > 0) {
    return meshcorePromoteEmojiOnlyReplyToTapback({
      ...base,
      payload,
      replyId: parentKey,
      ...previewFields,
    });
  }
  return { ...base, ...meshcoreBracketUnresolvedReplyFields(target, payload, fallbackPayload) };
}

function buildMeshcoreBracketReplyMessage(
  messages: readonly ChatMessage[],
  base: MeshcoreIncomingBase,
  normalized: ReturnType<typeof normalizeMeshcoreIncomingText>,
  beforeTimestamp: number,
  channel: number,
  fallbackPayload: string,
): ChatMessage {
  const target = normalized.bracketTargetName ?? '';
  let parentKey: number | undefined;
  let parent: ChatMessage | undefined;

  if (normalized.wireReplyKey != null) {
    parent = findMeshcoreParentMessageForReply(messages, normalized.wireReplyKey, {
      beforeTimestamp,
      channel,
      replyPreviewSender: target,
    });
    if (parent) parentKey = meshcoreCanonicalReplyKey(parent);
  }

  if (parentKey == null && normalized.wireReplyKey == null) {
    parentKey = resolveMeshcoreBracketParentKey(messages, {
      channel,
      targetName: target,
      beforeTimestamp,
      to: undefined,
    });
    if (parentKey != null) {
      parent = findMeshcoreParentMessageForReply(messages, parentKey, {
        beforeTimestamp,
        channel,
        replyPreviewSender: target,
      });
      if (parent) parentKey = meshcoreCanonicalReplyKey(parent);
    }
  }

  return finalizeMeshcoreBracketReply(
    base,
    target,
    parentKey,
    parent,
    normalized.payload.trim(),
    fallbackPayload,
  );
}

function buildParsedReactionIncomingMessage(
  messages: readonly ChatMessage[],
  base: Pick<
    ChatMessage,
    'sender_id' | 'sender_name' | 'channel' | 'timestamp' | 'status' | 'receivedVia' | 'to'
  > & { meshcoreDedupeKey: string },
  reaction: ParsedMeshcoreReaction,
  opts: { channel: number; beforeTimestamp: number; isDm: boolean },
): ChatMessage {
  const candidateMessages =
    opts.isDm && base.to != null
      ? messages.filter(
          (m) =>
            m.channel === -1 &&
            ((m.sender_id === base.sender_id && m.to === base.to) ||
              (m.sender_id === base.to && m.to === base.sender_id)),
        )
      : messages;
  if (reaction.format === 'mco-v3' && reaction.hash) {
    return buildMeshcoreOpenReactionIncomingMessage(
      candidateMessages,
      base,
      { targetHash: reaction.hash, emoji: reaction.emoji },
      opts,
    );
  }
  const emojiScalar = normalizeReactionEmoji(undefined, reaction.emoji);
  const parent =
    reaction.format === 'mc1'
      ? findMeshcoreOneReactionParent(candidateMessages, reaction, opts)
      : undefined;
  const replyId = parent ? (parent.packetId ?? parent.timestamp) : undefined;
  return {
    ...base,
    payload: reaction.emoji,
    ...(emojiScalar != null ? { emoji: emojiScalar } : {}),
    ...(replyId != null ? { replyId } : {}),
    ...(parent
      ? {
          replyPreviewText: truncateReplyPreviewText(parent.payload),
          replyPreviewSender: parent.sender_name,
        }
      : {}),
  };
}

export function buildMeshcoreChannelIncomingMessage(
  messages: readonly ChatMessage[],
  opts: BuildMeshcoreChannelIncomingOpts,
): ChatMessage {
  const rawText = sanitizeMeshcoreChatWireText(opts.rawText);
  const normalized = normalizeMeshcoreIncomingText(rawText);
  const colonIdx = rawText.indexOf(':');
  const fallbackPayload = colonIdx > 0 ? rawText.slice(colonIdx + 1).trim() : rawText.trim();

  const rxFields = meshcoreIncomingRxFields(opts);

  const base: MeshcoreIncomingBase = {
    sender_id: opts.senderId,
    sender_name: opts.displayName,
    channel: opts.channel,
    timestamp: opts.timestamp,
    status: 'acked',
    receivedVia: opts.receivedVia,
    meshcoreDedupeKey: rawText,
    ...rxFields,
  };

  const reaction =
    parseMeshcoreReactionPayload(fallbackPayload.trim(), { channel: true }) ??
    parseMeshcoreReactionPayload(normalized.payload.trim(), { channel: true });
  if (reaction) {
    return buildParsedReactionIncomingMessage(messages, base, reaction, {
      channel: opts.channel,
      beforeTimestamp: opts.timestamp,
      isDm: false,
    });
  }

  const target = normalized.bracketTargetName;
  if (normalized.hadBracketReplyPrefix && !target) {
    const body = normalized.payload.trim();
    return {
      ...base,
      payload: body.length > 0 ? body : fallbackPayload,
    };
  }
  if (target) {
    return buildMeshcoreBracketReplyMessage(
      messages,
      base,
      normalized,
      opts.timestamp,
      opts.channel,
      fallbackPayload,
    );
  }

  return {
    ...base,
    payload: normalized.payload.length > 0 ? normalized.payload : fallbackPayload,
  };
}

/**
 * Re-parse stored/live rows that still carry `@[Name]` in payload without `replyId` (e.g. parent
 * was missing at first ingest). Runs in timestamp order so parent resolution can use prior rows.
 */
/** When the wire sends `@[] body`, infer parent as the latest prior message from another sender in-thread. */
function inferMeshcoreEmptyBracketReplyParent(
  prior: readonly ChatMessage[],
  msg: ChatMessage,
): ChatMessage | undefined {
  let best: ChatMessage | undefined;
  for (const m of prior) {
    if (m.channel !== msg.channel) continue;
    if (m.to !== msg.to) continue;
    if (m.timestamp >= msg.timestamp) continue;
    if (m.sender_id === msg.sender_id) continue;
    if (m.emoji != null && m.replyId != null) continue;
    if (!best || m.timestamp > best.timestamp) best = m;
  }
  return best;
}

function mergeRepairedMeshcoreMessage(existing: ChatMessage, rebuilt: ChatMessage): ChatMessage {
  return {
    ...rebuilt,
    id: existing.id,
    packetId: existing.packetId ?? rebuilt.packetId,
    receivedVia: existing.receivedVia ?? rebuilt.receivedVia,
    isHistory: existing.isHistory ?? rebuilt.isHistory,
    meshcoreDedupeKey: existing.meshcoreDedupeKey ?? rebuilt.meshcoreDedupeKey,
    status: existing.status ?? rebuilt.status,
    // The rebuild keeps when the row arrived here (`chatReceiveOrder.ts`); a row saved before
    // receipt times were kept stays without one.
    ...(existing.receivedAt != null ? { receivedAt: existing.receivedAt } : {}),
  };
}

function meshcoreThreadMatchesMessage(msg: ChatMessage, priorMsg: ChatMessage): boolean {
  if (priorMsg.channel !== msg.channel) return false;
  return priorMsg.to === msg.to;
}

function normalizePayloadMatchText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

const GENERIC_MESHCORE_REPLY_BODIES = new Set([
  'thanks',
  'thank you',
  'agreed',
  'yes',
  'no',
  'ok',
  'okay',
  '+1',
  'yep',
  'nope',
  'sure',
  'cool',
  'nice',
  'lol',
  'haha',
  'sounds good',
  'got it',
]);

/**
 * True when a reply body substantively references `parentPayload` so a persisted parent survives
 * hydration even when its explicit wire-key provenance is unavailable. Generic short replies and
 * tapbacks return false so a stale keyed parent can upgrade.
 */
export function meshcoreReplyBodyReferencesParent(body: string, parentPayload: string): boolean {
  const bodyNorm = normalizePayloadMatchText(body);
  const parentNorm = normalizePayloadMatchText(parentPayload);
  if (!bodyNorm || !parentNorm) return false;
  if (meshcorePayloadIsTapbackEmojiOnly(bodyNorm)) return false;
  if (bodyNorm.length <= 20 && GENERIC_MESHCORE_REPLY_BODIES.has(bodyNorm)) return false;

  if (bodyNorm === parentNorm) return true;

  if (meshcorePayloadShorterContained(bodyNorm, parentNorm)) return true;
  const shared = meshcoreSharedTokenCount(body, parentPayload);
  return shared >= 2 || (shared >= 1 && bodyNorm.length >= 12);
}

function meshcorePayloadShorterContained(bodyNorm: string, parentNorm: string): boolean {
  const shorter = bodyNorm.length <= parentNorm.length ? bodyNorm : parentNorm;
  const longer = bodyNorm.length <= parentNorm.length ? parentNorm : bodyNorm;
  if (shorter.length >= 8 && longer.includes(shorter)) return true;
  return shorter.length >= 4 && shorter.length / longer.length >= 0.4 && longer.includes(shorter);
}

function meshcoreSharedTokenCount(body: string, parentPayload: string): number {
  const parentTokens = new Set(
    meshcoreDisplayNameTokens(parentPayload).filter((t) => t.length >= 4),
  );
  if (parentTokens.size === 0) return 0;
  let shared = 0;
  for (const t of meshcoreDisplayNameTokens(body)) {
    if (t.length >= 4 && parentTokens.has(t)) shared++;
  }
  return shared;
}

function resolveMeshcoreLatestBracketParentKey(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  targetName: string,
): number | undefined {
  if (msg.channel >= 0) {
    return resolveMeshcoreBracketParentKey(prior, {
      channel: msg.channel,
      targetName,
      beforeTimestamp: msg.timestamp,
      to: msg.to,
    });
  }
  if (msg.channel === -1 && msg.to != null) {
    return (
      resolveMeshcoreBracketParentKeyDm(prior, {
        peerNodeId: msg.sender_id,
        myNodeId: msg.to,
        targetName,
        beforeTimestamp: msg.timestamp,
      }) ??
      resolveMeshcoreBracketParentKeyDm(prior, {
        peerNodeId: msg.to,
        myNodeId: msg.sender_id,
        targetName,
        beforeTimestamp: msg.timestamp,
      })
    );
  }
  return undefined;
}

function tryUpgradeMeshcoreReplyToLatestSameSender(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  targetName: string,
  lookupOpts: MeshcoreReplyLookupOptions,
  currentParent: ChatMessage | undefined,
): { replyId: number; parent: ChatMessage } | null {
  const resolvedKey = resolveMeshcoreLatestBracketParentKey(msg, prior, targetName);
  if (resolvedKey == null) return null;
  const resolvedParent = findMeshcoreParentMessageForReply(prior, resolvedKey, lookupOpts);
  if (!resolvedParent) return null;
  if (!currentParent) {
    return { replyId: resolvedKey, parent: resolvedParent };
  }
  if (resolvedParent.timestamp <= currentParent.timestamp) return null;
  if (meshcoreReplyBodyReferencesParent(msg.payload, currentParent.payload)) {
    return null;
  }
  return { replyId: resolvedKey, parent: resolvedParent };
}

/** Bounded reply letter token (e.g. `reply to b`) — alphanumeric only, no RegExp injection. */
function parseMeshcoreReplyLetterRef(payload: string): string | undefined {
  const lower = payload.trim().toLowerCase();
  const prefixes = ['reply to message ', 'reply to ', 'to '];
  for (const prefix of prefixes) {
    if (!lower.startsWith(prefix)) continue;
    const rest = lower.slice(prefix.length).replace(/\.$/u, '');
    if (/^[a-z0-9]{1,4}$/u.test(rest)) return rest;
  }
  return undefined;
}

function parentPayloadMatchesLetterRef(parentPayload: string, token: string): boolean {
  const hay = parentPayload.toLowerCase();
  if (hay.includes(`message ${token}`)) return true;
  const dashIdx = hay.indexOf(`${token} `);
  if (dashIdx >= 0) {
    const after = hay.slice(dashIdx + token.length).trimStart();
    if (after.startsWith('-') || after.startsWith('–') || after.startsWith('.')) return true;
  }
  const tightDash = hay.indexOf(`${token}-`);
  if (tightDash >= 0) return true;
  const tightDot = hay.indexOf(`${token}.`);
  if (tightDot >= 0) return true;
  return false;
}

/** Bounded numeric reply hint (e.g. `reply to 7`) — digits only. */
function parseMeshcoreReplyNumericRef(payload: string): string | undefined {
  const lower = payload.trim().toLowerCase();
  for (const prefix of ['reply to message ', 'reply to ']) {
    if (!lower.startsWith(prefix)) continue;
    const rest = lower.slice(prefix.length).replace(/\.$/u, '');
    if (/^\d{1,3}$/u.test(rest)) return rest;
  }
  return undefined;
}

function parentPayloadMatchesNumericRef(parentPayload: string, num: string): boolean {
  const hay = parentPayload.toLowerCase();
  return (
    hay.includes(`was ${num}`) ||
    hay.includes(`message ${num}`) ||
    hay.includes(`${num}-`) ||
    hay.includes(`${num} `) ||
    hay.includes(`${num}.`)
  );
}

function parseMeshcoreReplyQuotedNeedle(payload: string): string | undefined {
  const trimmed = payload.trim();
  if (!trimmed.toLowerCase().startsWith('reply to ')) return undefined;
  const rest = trimmed.slice('reply to'.length).trimStart();
  if (rest.length < 10) return undefined;
  const open = rest[0];
  if (open === '"' || open === '“') {
    const close = open === '"' ? '"' : '”';
    const end = rest.indexOf(close, 1);
    if (end > 9) return normalizePayloadMatchText(rest.slice(1, end));
  }
  if (rest.startsWith("'") && rest.length >= 10) {
    const end = rest.indexOf("'", 1);
    if (end > 8) return normalizePayloadMatchText(rest.slice(1, end));
  }
  return undefined;
}

/** Match incoming reply body text to a prior parent (e.g. `reply to "parent text…"`). */
function findBestMeshcoreParentCandidate(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  targetName: string,
  matchesPayload: (payload: string) => boolean,
): ChatMessage | undefined {
  let best: ChatMessage | undefined;
  for (const candidate of prior) {
    if (!meshcoreThreadMatchesMessage(msg, candidate)) continue;
    if (candidate.timestamp >= msg.timestamp) continue;
    if (!meshcoreBracketDisplayNamesMatch(targetName, candidate.sender_name)) continue;
    if (candidate.emoji != null && candidate.replyId != null) continue;
    if (!matchesPayload(candidate.payload)) continue;
    if (!best || candidate.timestamp > best.timestamp) best = candidate;
  }
  return best;
}

function meshcoreQuotedNeedleMatches(payload: string, quotedNeedle: string): boolean {
  const hay = normalizePayloadMatchText(payload);
  return hay === quotedNeedle || hay.startsWith(quotedNeedle) || quotedNeedle.startsWith(hay);
}

function meshcoreFindParentFromReplyPayloadHint(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  targetName: string,
): ChatMessage | undefined {
  const payload = msg.payload.trim();

  const letterToken = parseMeshcoreReplyLetterRef(payload);
  if (letterToken) {
    const best = findBestMeshcoreParentCandidate(msg, prior, targetName, (candidate) =>
      parentPayloadMatchesLetterRef(candidate, letterToken),
    );
    if (best) return best;
  }

  if (payload.length < 6) return undefined;

  const quotedNeedle = parseMeshcoreReplyQuotedNeedle(payload);
  if (quotedNeedle) {
    const best = findBestMeshcoreParentCandidate(msg, prior, targetName, (candidate) =>
      meshcoreQuotedNeedleMatches(candidate, quotedNeedle),
    );
    if (best) return best;
  }

  const numRef = parseMeshcoreReplyNumericRef(payload);
  if (numRef) {
    const best = findBestMeshcoreParentCandidate(msg, prior, targetName, (candidate) =>
      parentPayloadMatchesNumericRef(candidate, numRef),
    );
    if (best) return best;
  }

  return undefined;
}

/** Historical / hydrated-row repair only (see {@link parseMeshcoreChannelIncomingFromThread}). */
function applyMeshcoreReplyParentRefresh(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
): ChatMessage {
  return refreshMeshcoreReplyParent(msg, prior);
}

/** An earlier copy of the incoming message. Without this check it is the author's latest message. */
function isCopyOfMeshcoreChannelMessage(
  row: ChatMessage,
  incoming: BuildMeshcoreChannelIncomingOpts,
): boolean {
  if (row.channel !== incoming.channel || !isSentInSecondOf(row, incoming.timestamp)) return false;
  const wireText = sanitizeMeshcoreChatWireText(incoming.rawText);
  if (row.meshcoreDedupeKey != null) return row.meshcoreDedupeKey === wireText;
  // A row from the database does not have the wire text.
  const { payload, bracketTargetName } = normalizeMeshcoreIncomingText(wireText);
  return (
    bracketTargetName != null &&
    row.replyPreviewSender === bracketTargetName &&
    row.sender_name === incoming.displayName &&
    row.payload === payload
  );
}

/**
 * Canonical **live** channel ingest: parse raw wire text once against a sorted store thread,
 * resolve reply parent, return the row to persist. Callers must pass store-backed `prior`
 * ({@link meshcoreSortedStorePrior} from `meshcoreStoreDedup.ts`).
 */
export function parseMeshcoreChannelIncomingFromThread(
  prior: readonly ChatMessage[],
  opts: BuildMeshcoreChannelIncomingOpts,
): ChatMessage {
  const copies = prior.filter((row) => isCopyOfMeshcoreChannelMessage(row, opts));
  const others = prior.filter((row) => !copies.includes(row));
  const built = buildMeshcoreChannelIncomingMessage(others, opts);
  const parsed = applyMeshcoreReplyParentRefresh(built, others);
  // Copies with different parents would show as two messages. A repeated radio copy has the raw
  // text and no parent here, because PacketRouter has just stored it over the first one.
  const copy = copies.find((row) => row.payload === parsed.payload);
  if (!copy) return parsed;
  return {
    ...parsed,
    emoji: copy.emoji,
    replyId: copy.replyId,
    replyPreviewText: copy.replyPreviewText,
    replyPreviewSender: copy.replyPreviewSender,
  };
}

/** Canonical **live** DM ingest (same contract as {@link parseMeshcoreChannelIncomingFromThread}). */
export function parseMeshcoreDmIncomingFromThread(
  prior: readonly ChatMessage[],
  opts: BuildMeshcoreDmIncomingOpts,
): ChatMessage {
  const built = buildMeshcoreDmIncomingMessage(prior, opts);
  return applyMeshcoreReplyParentRefresh(built, prior);
}

function meshcoreReplyTargetName(msg: ChatMessage): string | undefined {
  if (msg.replyPreviewSender?.trim()) return msg.replyPreviewSender.trim();
  const parsed = parseMeshcorePlainBracketLine(msg.payload.trim());
  return parsed.bracketTargetName?.trim() || undefined;
}

function meshcoreWireHadExplicitReplyKey(msg: ChatMessage): boolean {
  const raw = msg.meshcoreDedupeKey ?? '';
  return /#\d{4,}\]/u.test(raw);
}

/** True when the reply target is a different name than the sender (not a reply to oneself). */
function meshcoreIsIncomingBracketReply(msg: ChatMessage, targetName: string | undefined): boolean {
  if (!targetName?.trim()) return false;
  return !meshcoreBracketDisplayNamesMatch(targetName, msg.sender_name);
}

/**
 * True for a row this radio sent. `radioNodeId` covers rows loaded before the radio reports its
 * node number.
 */
function meshcoreIsOwnSentMessage(
  msg: ChatMessage,
  selfNodeId: number | null | undefined,
): boolean {
  if (msg.sender_id <= 0) return false;
  if (selfNodeId != null && selfNodeId > 0 && msg.sender_id === selfNodeId) return true;
  return msg.radioNodeId != null && msg.sender_id === msg.radioNodeId;
}

/**
 * Fill / lightly repair reply previews.
 * - Own outbound rows: keep explicit composer `replyId` (never "latest from sender").
 * - Incoming `@[Name]` without `#key`: re-resolve latest target message once the full thread is loaded.
 * - Incoming keyed rows: keep a corroborated parent, but refresh stale seconds/ms keys for generic replies.
 */
interface MeshcoreReplyResolution {
  replyId: number | undefined;
  parent: ChatMessage | undefined;
}

function upgradeMeshcoreReplyParent(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  targetName: string,
  lookupOpts: MeshcoreReplyLookupOptions,
  parent: ChatMessage | undefined,
): MeshcoreReplyResolution | undefined {
  const upgraded = tryUpgradeMeshcoreReplyToLatestSameSender(
    msg,
    prior,
    targetName,
    lookupOpts,
    parent,
  );
  if (!upgraded) return undefined;
  return { replyId: upgraded.replyId, parent: upgraded.parent };
}

function applyMeshcoreReplyPreview(
  msg: ChatMessage,
  replyId: number,
  parent: ChatMessage | undefined,
): ChatMessage {
  if (!parent) {
    if (msg.replyPreviewText || msg.replyPreviewSender) {
      return { ...msg, replyId, replyPreviewText: undefined, replyPreviewSender: undefined };
    }
    return replyId !== msg.replyId ? { ...msg, replyId } : msg;
  }
  const preview = truncateReplyPreviewText(parent.payload);
  const sender = parent.sender_name;
  if (
    replyId === msg.replyId &&
    msg.replyPreviewText === preview &&
    msg.replyPreviewSender === sender
  ) {
    return msg;
  }
  return { ...msg, replyId, replyPreviewText: preview, replyPreviewSender: sender };
}

function resolveMeshcoreIncomingBracketParent(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  targetName: string,
  lookupOpts: MeshcoreReplyLookupOptions,
  current: MeshcoreReplyResolution,
  explicitWireKey: boolean,
): MeshcoreReplyResolution {
  const hintParent = meshcoreFindParentFromReplyPayloadHint(msg, prior, targetName);
  if (hintParent) {
    return { replyId: meshcoreCanonicalReplyKey(hintParent), parent: hintParent };
  }
  if (explicitWireKey && !current.parent) return current;
  return upgradeMeshcoreReplyParent(msg, prior, targetName, lookupOpts, current.parent) ?? current;
}

function refreshMeshcoreReplyParent(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
  selfNodeId?: number | null,
): ChatMessage {
  if (msg.emoji != null && msg.replyId != null) return msg;
  if (msg.replyId == null && !msg.replyPreviewSender) return msg;

  const lookupOpts: MeshcoreReplyLookupOptions = {
    beforeTimestamp: msg.timestamp,
    channel: msg.channel,
    to: msg.to,
    replyPreviewSender: msg.replyPreviewSender,
    excludeSenderId: msg.sender_id,
  };

  let replyId = msg.replyId;
  let parent =
    replyId != null ? findMeshcoreParentMessageForReply(prior, replyId, lookupOpts) : undefined;

  const targetName = meshcoreReplyTargetName(msg);
  // The composer recorded which message an own reply answers. An own row with only a name (an
  // echo heard before its parent) has nothing better than the name, so it resolves like any other.
  const keepPickedParent = msg.replyId != null && meshcoreIsOwnSentMessage(msg, selfNodeId);
  const incomingBracket = !keepPickedParent && meshcoreIsIncomingBracketReply(msg, targetName);
  const explicitWireKey = meshcoreWireHadExplicitReplyKey(msg);

  if (incomingBracket && targetName) {
    const resolved = resolveMeshcoreIncomingBracketParent(
      msg,
      prior,
      targetName,
      lookupOpts,
      { replyId, parent },
      explicitWireKey,
    );
    if (resolved.replyId != null) replyId = resolved.replyId;
    parent = resolved.parent;
  } else if (!keepPickedParent && !parent && targetName && !explicitWireKey) {
    const upgraded = upgradeMeshcoreReplyParent(msg, prior, targetName, lookupOpts, parent);
    if (upgraded) ({ replyId, parent } = upgraded);
  }

  if (replyId == null) return msg;
  return applyMeshcoreReplyPreview(msg, replyId, parent);
}

function repairMeshcoreReplyPreviewFromParent(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
): ChatMessage {
  if (msg.replyId == null || msg.replyPreviewSender || msg.replyPreviewText) return msg;
  const parent = findMeshcoreParentMessageForReply(prior, msg.replyId, {
    beforeTimestamp: msg.timestamp,
    channel: msg.channel,
    to: msg.to,
    excludeSenderId: msg.sender_id,
  });
  if (!parent) return msg;
  return {
    ...msg,
    replyPreviewText: truncateReplyPreviewText(parent.payload),
    replyPreviewSender: parent.sender_name,
  };
}

function repairMeshcoreEmptyBracketMessage(
  msg: ChatMessage,
  parsed: ReturnType<typeof parseMeshcorePlainBracketLine>,
  prior: readonly ChatMessage[],
): ChatMessage {
  const body =
    parsed.payload.length > 0 ? parsed.payload : msg.payload.replace(/^@\[\s*\]\s*/u, '').trim();
  const inferred = inferMeshcoreEmptyBracketReplyParent(prior, msg);
  if (!inferred) return { ...msg, payload: body };
  return {
    ...msg,
    payload: body,
    replyId: inferred.packetId ?? inferred.timestamp,
    replyPreviewText: truncateReplyPreviewText(inferred.payload),
    replyPreviewSender: inferred.sender_name,
  };
}

function rebuildMeshcoreBracketThreadMessage(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
): ChatMessage {
  if (msg.channel === -1 && msg.to != null) {
    return mergeRepairedMeshcoreMessage(
      msg,
      buildMeshcoreDmIncomingMessage(prior, {
        rawText: msg.payload,
        senderId: msg.sender_id,
        displayName: msg.sender_name,
        timestamp: msg.timestamp,
        receivedVia: msg.receivedVia,
        peerNodeId: msg.sender_id,
        myNodeId: msg.to,
        to: msg.to,
        rxHops: msg.rxHops,
        rxPathHashSizeBytes: msg.rxPathHashSizeBytes,
      }),
    );
  }
  if (msg.channel < 0) return msg;
  return mergeRepairedMeshcoreMessage(
    msg,
    buildMeshcoreChannelIncomingMessage(prior, {
      rawText: meshcoreChannelRepairRawText(msg),
      senderId: msg.sender_id,
      displayName: msg.sender_name,
      channel: msg.channel,
      timestamp: msg.timestamp,
      receivedVia: msg.receivedVia,
      rxHops: msg.rxHops,
      rxPathHashSizeBytes: msg.rxPathHashSizeBytes,
    }),
  );
}

function repairMeshcoreBracketMessage(
  msg: ChatMessage,
  prior: readonly ChatMessage[],
): ChatMessage {
  const parsed = parseMeshcorePlainBracketLine(msg.payload.trim());
  if (parsed.hadBracketReplyPrefix && !parsed.bracketTargetName) {
    return repairMeshcoreEmptyBracketMessage(msg, parsed, prior);
  }
  if (parsed.bracketTargetName) return rebuildMeshcoreBracketThreadMessage(msg, prior);
  return msg;
}

/** With the radio's whole second, a reply can sort before the parent that it names. */
function findParentLaterInSecond(
  messages: readonly ChatMessage[],
  index: number,
): ChatMessage | undefined {
  const { replyId, timestamp } = messages[index];
  if (replyId == null) return undefined;
  for (let i = index + 1; i < messages.length; i++) {
    if (!isSentInSecondOf(messages[i], timestamp)) return undefined;
    if (meshcoreMessageMatchesReplyKey(messages[i], replyId)) return messages[i];
  }
  return undefined;
}

function repairMeshcoreDisplayMessages(
  messages: readonly ChatMessage[],
  opts: MeshcoreDisplayRepairOpts = {},
): ChatMessage[] {
  const prior: ChatMessage[] = [];
  const out: ChatMessage[] = [];
  for (const [index, msg] of messages.entries()) {
    if (msg.emoji != null && msg.replyId != null) {
      prior.push(msg);
      out.push(msg);
      continue;
    }
    const laterParent = findParentLaterInSecond(messages, index);
    const known = laterParent ? [...prior, laterParent] : prior;
    let next = repairMeshcoreReplyPreviewFromParent(msg, known);
    next = repairMeshcoreBracketMessage(next, known);
    next = refreshMeshcoreReplyParent(next, known, opts.selfNodeId);
    next = meshcorePromoteEmojiOnlyReplyToTapback(next);
    prior.push(next);
    out.push(next);
  }
  return out;
}

export interface BuildMeshcoreDmIncomingOpts {
  rawText: string;
  senderId: number;
  displayName: string;
  timestamp: number;
  receivedVia: ChatMessage['receivedVia'];
  /** RF path hops from correlated raw packet when known */
  rxHops?: number;
  /** MeshCore on-air path hash width (1/2/3 bytes) when known */
  rxPathHashSizeBytes?: 1 | 2 | 3;
  /** The other party in this DM (remote contact when receiving their message). */
  peerNodeId: number;
  myNodeId: number;
  to: number | undefined;
}

/**
 * Build a DM `ChatMessage` from raw text: tapbacks `@[Name] emoji`, text replies `@[Name] body`,
 * or plain payload (no leading bracket line).
 */
type MeshcoreDmIncomingBase = Pick<
  ChatMessage,
  | 'sender_id'
  | 'sender_name'
  | 'channel'
  | 'timestamp'
  | 'status'
  | 'receivedVia'
  | 'to'
  | 'rxHops'
  | 'rxPathHashSizeBytes'
> & { meshcoreDedupeKey: string };

function buildMeshcoreDmBracketReplyMessage(
  messages: readonly ChatMessage[],
  base: MeshcoreDmIncomingBase,
  parsed: ReturnType<typeof parseMeshcorePlainBracketLine>,
  opts: BuildMeshcoreDmIncomingOpts,
  rawText: string,
): ChatMessage {
  const target = parsed.bracketTargetName ?? '';
  let parentKey: number | undefined;
  let parent: ChatMessage | undefined;

  if (parsed.wireReplyKey != null) {
    parent = findMeshcoreDmReplyParent(messages, {
      peerNodeId: opts.peerNodeId,
      myNodeId: opts.myNodeId,
      replyKey: parsed.wireReplyKey,
    });
    if (parent) parentKey = meshcoreCanonicalReplyKey(parent);
  }

  if (parentKey == null && parsed.wireReplyKey == null) {
    parentKey = resolveMeshcoreBracketParentKeyDm(messages, {
      peerNodeId: opts.peerNodeId,
      myNodeId: opts.myNodeId,
      targetName: target,
      beforeTimestamp: opts.timestamp,
    });
    if (parentKey != null) {
      parent = findMeshcoreDmReplyParent(messages, {
        peerNodeId: opts.peerNodeId,
        myNodeId: opts.myNodeId,
        replyKey: parentKey,
      });
      if (parent) parentKey = meshcoreCanonicalReplyKey(parent);
    }
  }

  return finalizeMeshcoreBracketReply(
    base,
    target,
    parentKey,
    parent,
    parsed.payload.trim(),
    rawText,
  );
}

export function buildMeshcoreDmIncomingMessage(
  messages: readonly ChatMessage[],
  opts: BuildMeshcoreDmIncomingOpts,
): ChatMessage {
  const rawText = sanitizeMeshcoreChatWireText(opts.rawText);
  const parsed = parseMeshcorePlainBracketLine(rawText);
  const rxFields = meshcoreIncomingRxFields(opts);

  const base: MeshcoreDmIncomingBase = {
    sender_id: opts.senderId,
    sender_name: opts.displayName,
    channel: -1,
    timestamp: opts.timestamp,
    status: 'acked',
    receivedVia: opts.receivedVia,
    to: opts.to,
    meshcoreDedupeKey: rawText,
    ...rxFields,
  };

  const reaction =
    parseMeshcoreReactionPayload(parsed.payload.trim(), { channel: false }) ??
    parseMeshcoreReactionPayload(rawText.trim(), { channel: false });
  if (reaction) {
    return buildParsedReactionIncomingMessage(messages, base, reaction, {
      channel: -1,
      beforeTimestamp: opts.timestamp,
      isDm: true,
    });
  }

  if (parsed.hadBracketReplyPrefix && !parsed.bracketTargetName) {
    const body = parsed.payload.trim();
    return { ...base, payload: body.length > 0 ? body : rawText };
  }
  if (parsed.bracketTargetName) {
    return buildMeshcoreDmBracketReplyMessage(messages, base, parsed, opts, rawText);
  }

  return { ...base, payload: rawText };
}

/**
 * Room BBS txtTypes (SendTxtMsg). Chat channel/DM text uses the bracket/reply helpers above;
 * room posts use PLAIN outbound + SignedPlain inbound — see module comment in
 * `meshcoreRoomMessageRouting.ts`. Keep new room wire features in sync with chat only when
 * firmware and official clients share the same format.
 */
/** meshcore.js `TxtTypes.Plain` — outbound room BBS posts (companion SendTxtMsg). */
export const MESHCORE_TXT_TYPE_PLAIN = 0;

/** meshcore.js `TxtTypes.CliData` — remote CLI command/response wire text. */
export const MESHCORE_TXT_TYPE_CLI_DATA = 1;

/** meshcore.js `TxtTypes.SignedPlain` — room server pushed posts to logged-in clients. */
export const MESHCORE_TXT_TYPE_SIGNED_PLAIN = 2;

/**
 * Companion v1.18 `TXT_TYPE_CLI_COMMAND`: remote CLI command sent to another companion. The target
 * runs it only when its contact entry for the sender has flag 0x10; otherwise it forwards the text
 * to its app as an inbound type-3 message. Replies come back as {@link MESHCORE_TXT_TYPE_CLI_DATA}.
 */
export const MESHCORE_TXT_TYPE_CLI_COMMAND = 3;

export function parseMeshcoreRoomPostPayload(
  text: string,
  pubKeyPrefixToNodeId: Map<string, number>,
): { authorId: number; payload: string } {
  if (text.length <= 4) {
    return { authorId: 0, payload: text };
  }
  const prefix = Array.from(text.slice(0, 4))
    .map((c) => (c.charCodeAt(0) & 0xff).toString(16).padStart(2, '0'))
    .join('');
  const authorId = pubKeyPrefixToNodeId.get(prefix) ?? 0;
  return { authorId, payload: text.slice(4) };
}

/** Build SignedPlain room post wire text (4-byte author pubkey prefix + body). */
export function formatMeshcoreRoomPostWireText(authorPubKey: Uint8Array, text: string): string {
  if (authorPubKey.length < 4) {
    throw new Error('Room post requires at least 4 bytes of author public key');
  }
  const prefix = String.fromCharCode(
    authorPubKey[0] & 0xff,
    authorPubKey[1] & 0xff,
    authorPubKey[2] & 0xff,
    authorPubKey[3] & 0xff,
  );
  return prefix + text;
}

export interface BuildMeshcoreRoomIncomingOpts {
  rawText: string;
  roomServerId: number;
  authorId: number;
  authorName: string;
  timestamp: number;
  receivedVia: ChatMessage['receivedVia'];
  rxHops?: number;
  rxPathHashSizeBytes?: 1 | 2 | 3;
}

/** Build a room BBS row after author-prefix strip. Payload is stored verbatim (no bracket reply parse). */
export function buildMeshcoreRoomIncomingMessage(opts: BuildMeshcoreRoomIncomingOpts): ChatMessage {
  const rawText = sanitizeMeshcoreChatWireText(opts.rawText);
  const rxFields: Pick<ChatMessage, 'rxHops' | 'rxPathHashSizeBytes'> = {
    ...(opts.rxHops != null && Number.isFinite(opts.rxHops) ? { rxHops: opts.rxHops } : {}),
    ...(opts.rxPathHashSizeBytes === 1 ||
    opts.rxPathHashSizeBytes === 2 ||
    opts.rxPathHashSizeBytes === 3
      ? { rxPathHashSizeBytes: opts.rxPathHashSizeBytes }
      : {}),
  };
  return {
    sender_id: opts.authorId,
    sender_name: opts.authorName,
    payload: rawText,
    channel: -2,
    timestamp: opts.timestamp,
    status: 'acked',
    receivedVia: opts.receivedVia,
    roomServerId: opts.roomServerId,
    to: opts.roomServerId,
    meshcoreDedupeKey: rawText,
    ...rxFields,
  };
}
