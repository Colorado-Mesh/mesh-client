import { describe, expect, it, vi } from 'vitest';

import {
  MeshcoreCompanionTxEchoFilter,
  type MeshcoreEchoFilterableConnection,
  patchMeshcoreCompanionTxEchoFilter,
  SYNC_NEXT_MESSAGE_ECHO_HOLD_MS,
} from './meshcoreCompanionTxEchoFilter';
import { MC_RESP_NO_MORE_MESSAGES } from './meshcoreWireCodes';

describe('MeshcoreCompanionTxEchoFilter', () => {
  it('drops inbound frames that exactly match a recent outbound frame', () => {
    const filter = new MeshcoreCompanionTxEchoFilter();
    const cmd = new Uint8Array([25, 0, 0]);
    filter.noteOutbound(cmd);
    expect(filter.isEcho(cmd)).toBe(true);
    expect(filter.isEcho(new Uint8Array([0]))).toBe(false);
  });

  it('does not treat similar-length frames with different bytes as echo', () => {
    const filter = new MeshcoreCompanionTxEchoFilter();
    filter.noteOutbound(new Uint8Array([25, 0, 0]));
    expect(filter.isEcho(new Uint8Array([25, 0, 1]))).toBe(false);
  });

  it('preserves the no-more-messages reply that is identical to the sync command', () => {
    const filter = new MeshcoreCompanionTxEchoFilter();
    filter.noteOutbound(new Uint8Array([MC_RESP_NO_MORE_MESSAGES]));

    expect(filter.isEcho(new Uint8Array([MC_RESP_NO_MORE_MESSAGES]))).toBe(false);
  });

  it('expires echoed frames after the TTL', () => {
    vi.useFakeTimers();
    const filter = new MeshcoreCompanionTxEchoFilter();
    const cmd = new Uint8Array([25, 0, 0]);
    filter.noteOutbound(cmd);
    vi.advanceTimersByTime(501);
    expect(filter.isEcho(cmd)).toBe(false);
    vi.useRealTimers();
  });
});

describe('patchMeshcoreCompanionTxEchoFilter', () => {
  it('wraps sendToRadioFrame and onFrameReceived to drop echoed payloads', async () => {
    const onFrameReceived = vi.fn<(frame: Uint8Array) => void>();
    const conn: MeshcoreEchoFilterableConnection = {
      sendToRadioFrame: vi.fn(async () => {}),
      onFrameReceived,
    };
    patchMeshcoreCompanionTxEchoFilter(conn);

    const cmd = new Uint8Array([22, 1]);
    await conn.sendToRadioFrame(cmd);
    conn.onFrameReceived(cmd);
    expect(onFrameReceived).not.toHaveBeenCalled();

    conn.onFrameReceived(new Uint8Array([0]));
    expect(onFrameReceived).toHaveBeenCalledWith(new Uint8Array([0]));
  });

  it('holds a lone SyncNextMessage echo until a longer frame or the hold expires', () => {
    vi.useFakeTimers();
    const onFrameReceived = vi.fn<(frame: Uint8Array) => void>();
    const conn: MeshcoreEchoFilterableConnection = {
      sendToRadioFrame: vi.fn(async () => {}),
      onFrameReceived,
    };
    patchMeshcoreCompanionTxEchoFilter(conn);
    const sync = new Uint8Array([MC_RESP_NO_MORE_MESSAGES]);
    void conn.sendToRadioFrame(sync);

    conn.onFrameReceived(sync);
    expect(onFrameReceived).not.toHaveBeenCalled();

    const queued = new Uint8Array([7, 1, 2, 3]);
    conn.onFrameReceived(queued);
    expect(onFrameReceived).toHaveBeenCalledExactlyOnceWith(queued);

    vi.advanceTimersByTime(SYNC_NEXT_MESSAGE_ECHO_HOLD_MS);
    expect(onFrameReceived).toHaveBeenCalledTimes(1);

    conn.onFrameReceived(sync);
    expect(onFrameReceived).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SYNC_NEXT_MESSAGE_ECHO_HOLD_MS);
    expect(onFrameReceived).toHaveBeenLastCalledWith(sync);
    vi.useRealTimers();
  });

  it('drops a longer outbound echo and still delivers the queued frame', () => {
    vi.useFakeTimers();
    const onFrameReceived = vi.fn<(frame: Uint8Array) => void>();
    const conn: MeshcoreEchoFilterableConnection = {
      sendToRadioFrame: vi.fn(async () => {}),
      onFrameReceived,
    };
    patchMeshcoreCompanionTxEchoFilter(conn);
    const sync = new Uint8Array([MC_RESP_NO_MORE_MESSAGES]);
    void conn.sendToRadioFrame(sync);
    conn.onFrameReceived(sync);

    const echoed = new Uint8Array([22, 1, 2]);
    void conn.sendToRadioFrame(echoed);
    conn.onFrameReceived(echoed);
    expect(onFrameReceived).not.toHaveBeenCalled();

    const queued = new Uint8Array([7, 1, 2, 3]);
    conn.onFrameReceived(queued);
    expect(onFrameReceived).toHaveBeenCalledExactlyOnceWith(queued);
    vi.useRealTimers();
  });

  it('LORA-51: delivers both PUSH_LOG_RX_DATA (0x88) and held RESP_NO_MORE_MESSAGES (0x0A) when RF push arrives during hold', () => {
    vi.useFakeTimers();
    const onFrameReceived = vi.fn<(frame: Uint8Array) => void>();
    const conn: MeshcoreEchoFilterableConnection = {
      sendToRadioFrame: vi.fn(async () => {}),
      onFrameReceived,
    };
    patchMeshcoreCompanionTxEchoFilter(conn);
    const sync = new Uint8Array([MC_RESP_NO_MORE_MESSAGES]);
    void conn.sendToRadioFrame(sync);

    // Real RESP_NO_MORE_MESSAGES arrives and enters 150ms hold.
    conn.onFrameReceived(sync);
    expect(onFrameReceived).not.toHaveBeenCalled();

    // Unrelated RF push (PUSH_LOG_RX_DATA = 0x88) arrives at 50ms.
    vi.advanceTimersByTime(50);
    const rfPush = new Uint8Array([0x88, 0x10, 0xaa, 0xbb]);
    conn.onFrameReceived(rfPush);
    expect(onFrameReceived).toHaveBeenCalledExactlyOnceWith(rfPush);

    // Remaining hold expires -> held RESP_NO_MORE_MESSAGES MUST still be delivered.
    vi.advanceTimersByTime(SYNC_NEXT_MESSAGE_ECHO_HOLD_MS);
    expect(onFrameReceived).toHaveBeenCalledTimes(2);
    expect(onFrameReceived).toHaveBeenNthCalledWith(2, sync);
    vi.useRealTimers();
  });

  it('LORA-51: still suppresses echoed 0x0A if RF push precedes real ContactMsgRecvV3 (0x10)', () => {
    vi.useFakeTimers();
    const onFrameReceived = vi.fn<(frame: Uint8Array) => void>();
    const conn: MeshcoreEchoFilterableConnection = {
      sendToRadioFrame: vi.fn(async () => {}),
      onFrameReceived,
    };
    patchMeshcoreCompanionTxEchoFilter(conn);
    const sync = new Uint8Array([MC_RESP_NO_MORE_MESSAGES]);
    void conn.sendToRadioFrame(sync);
    conn.onFrameReceived(sync); // echoed TX

    const rfPush = new Uint8Array([0x88, 0x01, 0x02]);
    conn.onFrameReceived(rfPush);
    const msgV3 = new Uint8Array([0x10, 1, 2, 3, 4]);
    conn.onFrameReceived(msgV3);

    vi.advanceTimersByTime(SYNC_NEXT_MESSAGE_ECHO_HOLD_MS * 2);
    expect(onFrameReceived).toHaveBeenCalledTimes(2);
    expect(onFrameReceived).toHaveBeenNthCalledWith(1, rfPush);
    expect(onFrameReceived).toHaveBeenNthCalledWith(2, msgV3);
    vi.useRealTimers();
  });

  it('LORA-51: conn.close() clears any pending 0x0A hold timer', () => {
    vi.useFakeTimers();
    const onFrameReceived = vi.fn<(frame: Uint8Array) => void>();
    const close = vi.fn();
    const conn = {
      sendToRadioFrame: vi.fn<(frame: Uint8Array) => Promise<void>>(async () => {}),
      onFrameReceived,
      close,
    };
    patchMeshcoreCompanionTxEchoFilter(conn);
    const sync = new Uint8Array([MC_RESP_NO_MORE_MESSAGES]);
    void conn.sendToRadioFrame(sync);
    conn.onFrameReceived(sync);
    conn.close();
    vi.advanceTimersByTime(SYNC_NEXT_MESSAGE_ECHO_HOLD_MS * 2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(onFrameReceived).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
