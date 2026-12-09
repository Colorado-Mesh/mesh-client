import { MC_RESP_ERR, MC_RESP_NO_MORE_MESSAGES } from './meshcoreWireCodes';

/** meshcore.js ResponseCodes that are valid replies to CMD_SYNC_NEXT_MESSAGE (0x0A). */
const MC_RESP_CONTACT_MSG_RECV = 0x07;
const MC_RESP_CHANNEL_MSG_RECV = 0x08;
const MC_RESP_CONTACT_MSG_RECV_V3 = 0x10;
const MC_RESP_CHANNEL_MSG_RECV_V3 = 0x11;
const MC_RESP_CHANNEL_DATA_RECV = 0x1b;

/** Drop inbound frames that exactly match a recent outbound companion command (TX echo). */
const TX_ECHO_TTL_MS = 500;
const MAX_RECENT_TX = 16;

/**
 * Serial and GATT may reflect SyncNextMessage (0x0A) before the queued frame.
 * Hold that byte briefly: a following longer frame means it was the echo;
 * a quiet hold means it was NoMoreMessages.
 */
export const SYNC_NEXT_MESSAGE_ECHO_HOLD_MS = 150;

function framesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isLoneNoMoreMessages(frame: Uint8Array): boolean {
  return frame.length === 1 && frame[0] === MC_RESP_NO_MORE_MESSAGES;
}

/** True when `frame` is a companion reply to `CMD_SYNC_NEXT_MESSAGE` (not an async RF push). */
function isSyncNextMessageReply(frame: Uint8Array): boolean {
  if (frame.length === 0) return false;
  const code = frame[0];
  return (
    code === MC_RESP_ERR ||
    code === MC_RESP_CONTACT_MSG_RECV ||
    code === MC_RESP_CHANNEL_MSG_RECV ||
    code === MC_RESP_CONTACT_MSG_RECV_V3 ||
    code === MC_RESP_CHANNEL_MSG_RECV_V3 ||
    code === MC_RESP_CHANNEL_DATA_RECV
  );
}

/**
 * Some transports echo the last companion command back on the RX path:
 * - BLE NUS stacks reflect the last RX write on TX notify
 * - USB serial firmware/adapters may return outgoing frames (e.g. CMD DeviceQuery = 22)
 *
 * meshcore.js treats inbound byte[0] as response/push codes. A reflected
 * SyncNextMessage is the same byte as NoMoreMessages, so it is held instead of
 * delivered immediately. TCP does not use this filter.
 */
export class MeshcoreCompanionTxEchoFilter {
  private recent: { frame: Uint8Array; at: number }[] = [];
  private pendingSyncNext = false;
  private heldSyncEcho: Uint8Array | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private deliverHeld: ((frame: Uint8Array) => void) | null = null;

  /** Called by the patch so an expired hold can still reach meshcore.js. */
  setHoldDelivery(deliver: (frame: Uint8Array) => void): void {
    this.deliverHeld = deliver;
  }

  noteOutbound(frame: Uint8Array): void {
    const now = Date.now();
    this.prune(now);
    this.recent.push({ frame: frame.slice(), at: now });
    if (this.recent.length > MAX_RECENT_TX) {
      this.recent.shift();
    }
    if (isLoneNoMoreMessages(frame)) this.pendingSyncNext = true;
  }

  isEcho(inbound: Uint8Array): boolean {
    // SyncNextMessage and NoMoreMessages are both [0x0a]. The hold path owns that byte.
    if (isLoneNoMoreMessages(inbound)) return false;
    const now = Date.now();
    this.prune(now);
    return this.recent.some(({ frame }) => framesEqual(frame, inbound));
  }

  /**
   * Decide what to do with one inbound companion frame.
   * `hold` means the caller must not deliver yet; the filter delivers later.
   */
  ingest(inbound: Uint8Array): 'drop' | 'hold' | 'deliver' {
    if (this.heldSyncEcho) {
      if (this.isEcho(inbound)) return 'drop';
      if (isLoneNoMoreMessages(inbound)) {
        // The held 0x0A was the TX echo; this second 0x0A is the real NoMoreMessages.
        this.clearHold();
        this.pendingSyncNext = false;
        return 'deliver';
      }
      if (isSyncNextMessageReply(inbound)) {
        // The held 0x0A matched the in-flight SyncNextMessage; this is the real queued frame.
        this.clearHold();
        return 'deliver';
      }
      // Unrelated frame (e.g. PUSH_LOG_RX_DATA 0x88, PUSH_ADVERT 0x80, RESP_OK 0x00, RESP_STATS)
      // arrived during the 150ms hold window: deliver it without dropping the held 0x0A so a real
      // RESP_NO_MORE_MESSAGES still flushes on timer expiry (or is suppressed if a real message
      // reply arrives right after).
      return 'deliver';
    }

    if (this.pendingSyncNext && isLoneNoMoreMessages(inbound)) {
      this.heldSyncEcho = inbound.slice();
      this.holdTimer = setTimeout(() => {
        const held = this.heldSyncEcho;
        this.heldSyncEcho = null;
        this.holdTimer = null;
        this.pendingSyncNext = false;
        if (held) this.deliverHeld?.(held);
      }, SYNC_NEXT_MESSAGE_ECHO_HOLD_MS);
      return 'hold';
    }

    if (this.isEcho(inbound)) return 'drop';
    return 'deliver';
  }

  /** Clear pending timers and echo history on transport close. */
  reset(): void {
    this.clearHold();
    this.pendingSyncNext = false;
    this.recent = [];
  }

  private clearHold(): void {
    if (this.holdTimer != null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    this.heldSyncEcho = null;
  }

  private prune(now: number): void {
    this.recent = this.recent.filter((e) => now - e.at <= TX_ECHO_TTL_MS);
  }
}

export interface MeshcoreEchoFilterableConnection {
  sendToRadioFrame(data: Uint8Array): Promise<void>;
  onFrameReceived(frame: Uint8Array): void;
}

/** Wrap send/onFrameReceived so echoed outbound companion payloads are dropped before meshcore.js. */
export function patchMeshcoreCompanionTxEchoFilter(conn: {
  sendToRadioFrame?: (data: Uint8Array) => Promise<void>;
  onFrameReceived?: (frame: Uint8Array) => void;
  close?: (...args: unknown[]) => unknown;
}): MeshcoreCompanionTxEchoFilter {
  const filter = new MeshcoreCompanionTxEchoFilter();
  const { sendToRadioFrame, onFrameReceived } = conn;
  if (typeof sendToRadioFrame !== 'function' || typeof onFrameReceived !== 'function') {
    return filter;
  }

  const origSend = sendToRadioFrame.bind(conn);
  const origOnFrame = onFrameReceived.bind(conn);
  filter.setHoldDelivery(origOnFrame);

  conn.sendToRadioFrame = async (data: Uint8Array) => {
    filter.noteOutbound(data);
    await origSend(data);
  };

  conn.onFrameReceived = (frame: Uint8Array) => {
    if (filter.ingest(frame) !== 'deliver') return;
    origOnFrame(frame);
  };

  if (typeof conn.close === 'function') {
    const origClose = conn.close.bind(conn);
    conn.close = (...args: unknown[]) => {
      filter.reset();
      return origClose(...args);
    };
  }

  return filter;
}
