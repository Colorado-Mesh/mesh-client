import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHCORE_RADIO_ERR_NOT_FOUND, MeshcoreRadioRejectedError } from '../meshcoreRadioErr';
import {
  MESHCORE_SEND_PRIOR_IN_FLIGHT,
  meshcoreSendChannelTextMessageWithTimestamp,
  meshcoreSendTextMessageWithErrCode,
} from './meshcoreDmSend';

const RESPONSE_CODE_OK = 0;
const RESPONSE_CODE_ERR = 1;
const RESPONSE_CODE_SENT = 6;

type Listener = (...args: unknown[]) => void;

function listenerMap() {
  const listeners = new Map<number | string, Set<Listener>>();
  return {
    listeners,
    once(event: number | string, cb: Listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(cb);
      listeners.set(event, set);
    },
    off(event: number | string, cb: Listener) {
      listeners.get(event)?.delete(cb);
    },
    emit(event: number | string, payload?: unknown) {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(payload);
    },
  };
}

describe('meshcoreSendTextMessageWithErrCode', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('maps bare reject + Err event errCode to MeshcoreRadioRejectedError', async () => {
    const events = listenerMap();
    const conn = {
      ...events,
      sendCommandSendTxtMsg: vi.fn(() => {
        events.emit(RESPONSE_CODE_ERR, { errCode: 3 });
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- simulate bare reject()
        return Promise.reject();
      }),
    };

    await expect(
      meshcoreSendTextMessageWithErrCode(conn as never, new Uint8Array(32).fill(1), 'hello'),
    ).rejects.toMatchObject({
      name: 'MeshcoreRadioRejectedError',
      errCode: 3,
    });
    expect(3).not.toBe(MESHCORE_RADIO_ERR_NOT_FOUND);
    await expect(
      meshcoreSendTextMessageWithErrCode(conn as never, new Uint8Array(32).fill(1), 'hello'),
    ).rejects.toBeInstanceOf(MeshcoreRadioRejectedError);
  });

  it('rejects a second send while the first never settles', async () => {
    vi.useFakeTimers();
    try {
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const events = listenerMap();
      const conn = {
        ...events,
        sendCommandSendTxtMsg: vi.fn(async () => {
          await firstGate;
          events.emit(RESPONSE_CODE_SENT, { expectedAckCrc: 1 });
        }),
      };

      const first = meshcoreSendTextMessageWithErrCode(
        conn as never,
        new Uint8Array(32).fill(3),
        'a',
      );
      const second = meshcoreSendTextMessageWithErrCode(
        conn as never,
        new Uint8Array(32).fill(4),
        'b',
      );
      const secondRejected = expect(second).rejects.toThrow(MESHCORE_SEND_PRIOR_IN_FLIGHT);
      await vi.advanceTimersByTimeAsync(45_000);
      await secondRejected;
      const third = meshcoreSendTextMessageWithErrCode(
        conn as never,
        new Uint8Array(32).fill(5),
        'c',
      );
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(conn.sendCommandSendTxtMsg).toHaveBeenCalledTimes(1);
      releaseFirst();
      await vi.runAllTimersAsync();
      await expect(first).resolves.toEqual({ expectedAckCrc: 1 });
      await expect(third).resolves.toEqual({ expectedAckCrc: 1 });
      expect(conn.sendCommandSendTxtMsg).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns Sent payload on success and uses the supplied timestamp', async () => {
    const events = listenerMap();
    const conn = {
      ...events,
      sendCommandSendTxtMsg: vi.fn(() => {
        events.emit(RESPONSE_CODE_SENT, { expectedAckCrc: 42, estTimeout: 12_000 });
        return Promise.resolve();
      }),
    };
    const key = new Uint8Array(32).fill(2);
    await expect(
      meshcoreSendTextMessageWithErrCode(conn as never, key, 'hi', 1_700_000_123),
    ).resolves.toEqual({ expectedAckCrc: 42, estTimeout: 12_000 });
    expect(conn.sendCommandSendTxtMsg).toHaveBeenCalledWith(0, 0, 1_700_000_123, key, 'hi');
  });
});

describe('meshcoreSendChannelTextMessageWithTimestamp', () => {
  it('waits for Ok and passes the stored timestamp', async () => {
    const events = listenerMap();
    const conn = {
      ...events,
      sendCommandSendChannelTxtMsg: vi.fn(() => {
        events.emit(RESPONSE_CODE_OK);
        return Promise.resolve();
      }),
    };
    await expect(
      meshcoreSendChannelTextMessageWithTimestamp(conn as never, 2, 'hello', 1_700_000_456),
    ).resolves.toBeUndefined();
    expect(conn.sendCommandSendChannelTxtMsg).toHaveBeenCalledWith(0, 2, 1_700_000_456, 'hello');
  });

  it('rejects with the Err payload', async () => {
    const events = listenerMap();
    const conn = {
      ...events,
      sendCommandSendChannelTxtMsg: vi.fn(() => {
        events.emit(RESPONSE_CODE_ERR, { errCode: 5 });
        return Promise.resolve();
      }),
    };
    await expect(
      meshcoreSendChannelTextMessageWithTimestamp(conn as never, 0, 'hello', 1_700_000_789),
    ).rejects.toEqual({ errCode: 5 });
  });
});
