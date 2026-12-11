import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  INBOUND_ACK_BATCH_MAX,
  INBOUND_ACK_QUEUE_MAX,
  pendingReticulumInboundAckCountForTest,
  queueReticulumInboundAck,
  resetReticulumInboundAckForTest,
} from './reticulumInboundAck';

const ACK_PATH = '/api/v1/lxmf/inbound-ack';
const proxyPost = vi.fn();

function hash(n: number): string {
  return n.toString(16).padStart(64, '0');
}

function sentBatches(): string[][] {
  return proxyPost.mock.calls.map((call) => {
    const [path, body] = call as [string, { message_hashes: string[] }];
    expect(path).toBe(ACK_PATH);
    return body.message_hashes;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  resetReticulumInboundAckForTest();
  proxyPost.mockReset();
  proxyPost.mockResolvedValue({ ok: true, accepted: 1 });
  vi.stubGlobal('window', { electronAPI: { reticulum: { proxyPost } } });
});

afterEach(() => {
  resetReticulumInboundAckForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reticulumInboundAck', () => {
  it('sends the hashes of handled messages in one batch after a short wait', async () => {
    queueReticulumInboundAck(hash(1));
    queueReticulumInboundAck(hash(2).toUpperCase());
    expect(proxyPost).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentBatches()).toEqual([[hash(1), hash(2)]]);
    expect(pendingReticulumInboundAckCountForTest()).toBe(0);
  });

  it('sends a hash once even when it is queued twice', async () => {
    queueReticulumInboundAck(hash(3));
    queueReticulumInboundAck(hash(3));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentBatches()).toEqual([[hash(3)]]);
  });

  it('ignores a value that is not a message hash', async () => {
    queueReticulumInboundAck('not-a-hash');
    queueReticulumInboundAck(hash(4).slice(2));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(proxyPost).not.toHaveBeenCalled();
  });

  it('keeps the hashes when the request fails and sends them again later', async () => {
    proxyPost.mockRejectedValueOnce(new Error('Reticulum proxy rate limited'));
    queueReticulumInboundAck(hash(5));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(proxyPost).toHaveBeenCalledTimes(1);
    expect(pendingReticulumInboundAckCountForTest()).toBe(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(sentBatches()).toEqual([[hash(5)], [hash(5)]]);
    expect(pendingReticulumInboundAckCountForTest()).toBe(0);
  });

  it('keeps the hashes while the sidecar stack is not live', async () => {
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_STACK_NOT_LIVE' });
    queueReticulumInboundAck(hash(6));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pendingReticulumInboundAckCountForTest()).toBe(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(sentBatches()).toEqual([[hash(6)], [hash(6)]]);
    expect(pendingReticulumInboundAckCountForTest()).toBe(0);
  });

  it('drops a batch the sidecar refuses as malformed instead of retrying it forever', async () => {
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'INVALID_MESSAGE_HASH' });
    queueReticulumInboundAck(hash(7));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(proxyPost).toHaveBeenCalledTimes(1);
    expect(pendingReticulumInboundAckCountForTest()).toBe(0);
  });

  it('splits a large queue into batches the sidecar accepts', async () => {
    for (let n = 0; n < INBOUND_ACK_BATCH_MAX + 10; n += 1) queueReticulumInboundAck(hash(n));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sentBatches().map((batch) => batch.length)).toEqual([INBOUND_ACK_BATCH_MAX, 10]);
  });

  it('caps the hashes it holds, dropping the oldest', () => {
    proxyPost.mockReturnValue(new Promise(() => {}));
    for (let n = 0; n < INBOUND_ACK_QUEUE_MAX + 5; n += 1) queueReticulumInboundAck(hash(n));
    expect(pendingReticulumInboundAckCountForTest()).toBe(INBOUND_ACK_QUEUE_MAX);
  });
});
