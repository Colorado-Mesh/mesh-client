import { sha256 } from '@noble/hashes/sha2.js';

import {
  type MeshcoreOpenReactionWire,
  parseMeshcoreOpenReactionWire,
} from './meshcoreOpenReaction';
import type { ChatMessage } from './types';

/**
 * Payload a peer hashed for a reaction: the wire text, not the display-normalized payload.
 * Received rows keep the raw line in `meshcoreDedupeKey`; strip only the sender prefix.
 * Sent rows store the sanitized payload there, so it is already the transmitted body.
 */
function meshcoreReactionHashPayload(
  message: Pick<
    ChatMessage,
    'payload' | 'sender_name' | 'meshcoreDedupeKey' | 'meshcoreWireText' | 'channel'
  >,
): string {
  if (message.meshcoreWireText != null) return message.meshcoreWireText;
  const wire = message.meshcoreDedupeKey;
  if (wire == null) return message.payload;
  // DM dedupe keys are the complete body; only received channel lines carry a sender envelope.
  if (message.channel === -1) return wire;
  const prefix = `${message.sender_name}: `;
  return wire.startsWith(prefix) ? wire.slice(prefix.length) : wire;
}

/** MeshCore One reaction wire (see wadamesh ReactionCodec and Avi0n/MeshCoreOne docs). */
const MESHCORE_ONE_HASH_CHARS = 8;
const CROCKFORD = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'a',
  'b',
  'c',
  'd',
  'e',
  'f',
  'g',
  'h',
  'j',
  'k',
  'm',
  'n',
  'p',
  'q',
  'r',
  's',
  't',
  'v',
  'w',
  'x',
  'y',
  'z',
].join('');
const UTF8 = new TextEncoder();

/** Crockford Base32 of the first 5 SHA-256 bytes (40 bits -> 8 chars, lowercase). */
export function meshcoreOneHash(timestampSeconds: number, text: string): string {
  const body = UTF8.encode(text);
  const time = new Uint8Array(4);
  new DataView(time.buffer).setUint32(0, timestampSeconds >>> 0, true);
  const digest = sha256(new Uint8Array([...body, ...time]));
  let value = 0n;
  for (let i = 0; i < 5; i += 1) value = (value << 8n) | BigInt(digest[i] ?? 0);
  let out = '';
  for (let shift = 35n; shift >= 0n; shift -= 5n) {
    out += CROCKFORD[Number((value >> shift) & 0x1fn)] ?? '0';
  }
  return out;
}

/** Fold the aliases Crockford decoding allows (O->0, I/L->1; U invalid). */
function foldCrockford(value: string): string | null {
  let out = '';
  for (const raw of value) {
    const c = raw.toLowerCase();
    if (c === 'u') return null;
    if (c === 'o') out += '0';
    else if (c === 'i' || c === 'l') out += '1';
    else if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z')) out += c;
    else return null;
  }
  return out;
}

/**
 * True when `text` is a single user-perceived emoji (ZWJ, VS16, skin tones, keycap, flags).
 * Rejects prose that merely ends with eight hash characters.
 */
export function looksLikeEmoji(text: string): boolean {
  if (!text) return false;
  let first = true;
  let firstHigh = false;
  let hasMark = false;
  let afterZwj = false;
  let riOpen = false;
  let bases = 0;
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;
    if (first) {
      firstHigh = cp >= 0x2000;
      first = false;
    }
    if (cp === 0xfe0f || cp === 0x20e3) hasMark = true;
    if (cp === 0x200d) {
      afterZwj = true;
      continue;
    }
    if (
      (cp >= 0xfe00 && cp <= 0xfe0f) ||
      cp === 0x20e3 ||
      (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
      (cp >= 0xe0020 && cp <= 0xe007f)
    ) {
      continue;
    }
    if (afterZwj) {
      afterZwj = false;
      continue;
    }
    if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
      if (riOpen) {
        riOpen = false;
        continue;
      }
      riOpen = true;
      bases += 1;
      continue;
    }
    riOpen = false;
    if (
      cp < 0x2000 &&
      !(cp === 0x23 || cp === 0x2a || (cp >= 0x30 && cp <= 0x39) || cp === 0xa9 || cp === 0xae)
    ) {
      return false;
    }
    bases += 1;
  }
  return bases === 1 && (firstHigh || hasMark);
}

export type MeshcoreReactionFormat = 'mco-v3' | 'mco-v1' | 'mc1';

export interface ParsedMeshcoreReaction {
  format: MeshcoreReactionFormat;
  /** Target hash for `mco-v3` (4 hex) / `mc1` (8 Crockford); undefined for `mco-v1`. */
  hash?: string;
  emoji: string;
  /** MeshCore One channel form: the sender whose message is being reacted to. */
  targetSender?: string;
}

// fallow-ignore-next-line added-suppression -- bounded regex, not a ReDoS shape
// eslint-disable-next-line security/detect-unsafe-regex -- every repetition is length-bounded
const MCO_V1_RE = /^r:\d{1,15}_\d{1,10}(?:_\d{1,10})?:([\s\S]{1,64})$/u;

function parseMc1Line(text: string): { line: string; hash: string } | null {
  const match = /^([\s\S]{1,512})\n([0-9a-z]{8})$/u.exec(text);
  if (!match) return null;
  const rawHash = match[2];
  const line = match[1];
  if (!rawHash || !line) return null;
  const folded = foldCrockford(rawHash);
  const hash = folded ?? '';
  if (hash.length !== MESHCORE_ONE_HASH_CHARS) return null;
  return { line, hash };
}

function parseMc1Channel(text: string): ParsedMeshcoreReaction | null {
  const split = parseMc1Line(text);
  if (!split) return null;
  const line = split.line;
  // Current order: @[sender]emoji (the sender runs to the last ']' that leaves an emoji).
  if (line.startsWith('@[')) {
    for (let index = line.length; index > 2; index -= 1) {
      if (line[index - 1] !== ']') continue;
      const sender = line.slice(2, index - 1);
      const emoji = line.slice(index);
      if (sender && looksLikeEmoji(emoji)) {
        return { format: 'mc1', hash: split.hash, emoji, targetSender: sender };
      }
      break;
    }
  }
  // Legacy order: emoji@[sender] at the end of the line.
  if (line.endsWith(']')) {
    const at = line.indexOf('@[');
    if (at > 0) {
      const emoji = line.slice(0, at);
      const sender = line.slice(at + 2, -1);
      if (sender && looksLikeEmoji(emoji)) {
        return { format: 'mc1', hash: split.hash, emoji, targetSender: sender };
      }
    }
  }
  return null;
}

function parseMc1Dm(text: string): ParsedMeshcoreReaction | null {
  const split = parseMc1Line(text);
  if (!split) return null;
  if (!looksLikeEmoji(split.line)) return null;
  return { format: 'mc1', hash: split.hash, emoji: split.line };
}

/** Parse any known MeshCore reaction wire shape. `channel` selects the MeshCore One form. */
export function parseMeshcoreReactionPayload(
  text: string,
  opts: { channel: boolean },
): ParsedMeshcoreReaction | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const open: MeshcoreOpenReactionWire | null = parseMeshcoreOpenReactionWire(trimmed);
  if (open) {
    return { format: 'mco-v3', hash: open.targetHash, emoji: open.emoji };
  }
  const v1 = MCO_V1_RE.exec(trimmed);
  const v1Emoji = v1?.[1];
  if (v1Emoji && looksLikeEmoji(v1Emoji)) return { format: 'mco-v1', emoji: v1Emoji };
  return opts.channel ? parseMc1Channel(trimmed) : parseMc1Dm(trimmed);
}

/** MeshCore One target matching: hash covers text + timestamp; channels also require sender. */
export function meshcoreOneReactionMatches(
  reaction: ParsedMeshcoreReaction,
  message: Pick<
    ChatMessage,
    'timestamp' | 'payload' | 'sender_name' | 'channel' | 'meshcoreDedupeKey' | 'meshcoreWireText'
  >,
  isDm: boolean,
): boolean {
  if (reaction.format !== 'mc1' || !reaction.hash) return false;
  if (!isDm) {
    if ((reaction.targetSender ?? '') !== message.sender_name) return false;
  }
  const timestampSeconds = Math.floor(message.timestamp / 1000);
  return meshcoreOneHash(timestampSeconds, meshcoreReactionHashPayload(message)) === reaction.hash;
}

/** Resolve the parent of an MC1 reaction in the current thread (newest match wins). */
export function findMeshcoreOneReactionParent(
  messages: readonly ChatMessage[],
  reaction: ParsedMeshcoreReaction,
  opts: { channel: number; beforeTimestamp: number; isDm: boolean },
): ChatMessage | undefined {
  if (reaction.format !== 'mc1') return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.timestamp > opts.beforeTimestamp) continue;
    if (opts.isDm) {
      if (message.channel !== -1) continue;
    } else if (message.channel !== opts.channel || message.to != null) {
      continue;
    }
    if (message.emoji != null && message.replyId != null) continue;
    if (meshcoreOneReactionMatches(reaction, message, opts.isDm)) return message;
  }
  return undefined;
}

/** Build the MeshCore One outbound wire for a target message. */
export function buildMeshcoreOneReactionWire(
  target: Pick<
    ChatMessage,
    'timestamp' | 'payload' | 'sender_name' | 'channel' | 'meshcoreDedupeKey' | 'meshcoreWireText'
  >,
  emoji: string,
  opts: { isDm: boolean },
): string {
  const timestampSeconds = Math.floor(target.timestamp / 1000);
  const hash = meshcoreOneHash(timestampSeconds, meshcoreReactionHashPayload(target));
  if (opts.isDm) return `${emoji}\n${hash}`;
  return `@[${target.sender_name || 'Unknown'}]${emoji}\n${hash}`;
}
