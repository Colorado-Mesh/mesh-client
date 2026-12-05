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
  const kind = bare[1].toLowerCase() === 'rej' ? 'rej' : 'ack';
  const ackNumber = bare[2];
  const seq = Number.parseInt(ackNumber, 10);
  if (!Number.isFinite(seq)) return null;
  return { kind, seq, ackNumber };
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
  const prefix = trimmed.slice(0, colon).trim();
  if (!prefix || prefix.length > 9) return null;
  const after = parseAckBody(trimmed.slice(colon + 1));
  if (!after) return null;
  return { ...after, attributionCall: prefix.toUpperCase() };
}

/** True when inbound chat payload is a MeshCom ACK/REJ (hide as a chat bubble). */
export function isMeshcomAckChatPayload(text: string): boolean {
  return parseMeshcomAckPayload(text) != null;
}
