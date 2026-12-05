/**
 * Detect MeshCom peer ACK/REJ text payloads across KISS, EXTUDP, serial, and BLE.
 * Firmware `SendAckMessage` formats `%-9.9s:ack%03i` (callsign pad + `:ackNNN`).
 */

export interface MeshcomAckPayload {
  kind: 'ack' | 'rej';
  /** Decimal sequence from `ackNN` / `rejNN` (usually 0–999). */
  seq: number;
  /** Digits as on the wire (preserves leading zeros for requestId parsing). */
  ackNumber: string;
  /** Callsign prefix when the body is `CALLPAD:ackNN` / `CALL:ackNN`. */
  attributionCall?: string;
}

const ACK_BODY_RE = /^(ack|rej)(\d{1,5})$/i;

function parseAckBody(body: string): Omit<MeshcomAckPayload, 'attributionCall'> | null {
  const bare = ACK_BODY_RE.exec(body);
  if (!bare) return null;
  const kindToken = bare.at(1);
  const ackNumber = bare.at(2);
  if (kindToken === undefined || ackNumber === undefined) return null;
  const kind = kindToken.toLowerCase() === 'rej' ? 'rej' : 'ack';
  const seq = Number.parseInt(ackNumber, 10);
  if (!Number.isFinite(seq)) return null;
  return { kind, seq, ackNumber };
}

function isAckAlnumChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 48 && c <= 57) || // 0-9
    (c >= 65 && c <= 90) || // A-Z
    (c >= 97 && c <= 122) // a-z
  );
}

/**
 * APRS-style callsign before `:ackNN`: 1–7 alnum, optional `-` + 1–2 digits.
 * No internal spaces/colons (firmware `%-9.9s` pad spaces are trimmed first).
 */
function isAckCallsignPrefix(prefix: string): boolean {
  if (!prefix || prefix.length > 9) return false;
  if (prefix.includes(' ') || prefix.includes(':')) return false;
  const dash = prefix.indexOf('-');
  if (dash < 0) {
    if (prefix.length < 1 || prefix.length > 7) return false;
    for (const ch of prefix) {
      if (!isAckAlnumChar(ch)) return false;
    }
    return true;
  }
  if (dash < 1 || dash > 7) return false;
  const base = prefix.slice(0, dash);
  const ssid = prefix.slice(dash + 1);
  if (ssid.length < 1 || ssid.length > 2) return false;
  if (ssid.includes('-')) return false;
  for (const ch of base) {
    if (!isAckAlnumChar(ch)) return false;
  }
  for (const ch of ssid) {
    const c = ch.charCodeAt(0);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/**
 * Parse a chat / APRS text body as a MeshCom ACK or REJ.
 * Returns null for ordinary message text.
 */
export function parseMeshcomAckPayload(text: string): MeshcomAckPayload | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const bare = parseAckBody(trimmed);
  if (bare) return bare;

  // Leading `:ackNN` / `:rejNN`.
  if (trimmed.startsWith(':')) {
    const afterColon = parseAckBody(trimmed.slice(1));
    if (afterColon) return afterColon;
  }

  // Firmware `%-9.9s:ack%03i` or trimmed `CALL:ackNN` (callsign before final `:ack`).
  const colon = trimmed.lastIndexOf(':');
  if (colon <= 0) return null;
  // Keep raw slice length ≤9 (firmware pad), then trim trailing pad spaces.
  const rawPrefix = trimmed.slice(0, colon);
  if (rawPrefix.length === 0 || rawPrefix.length > 9) return null;
  if (rawPrefix.includes(':')) return null;
  const prefix = rawPrefix.trim();
  if (!isAckCallsignPrefix(prefix)) return null;
  const after = parseAckBody(trimmed.slice(colon + 1));
  if (!after) return null;
  return { ...after, attributionCall: prefix.toUpperCase() };
}

/** True when inbound chat payload is a MeshCom ACK/REJ (hide as a chat bubble). */
export function isMeshcomAckChatPayload(text: string): boolean {
  return parseMeshcomAckPayload(text) != null;
}
