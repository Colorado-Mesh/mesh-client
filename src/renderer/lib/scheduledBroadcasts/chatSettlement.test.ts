import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addMessage,
  type MessageStatus,
  renameMessageId,
  updateMessageMqttStatus,
  updateMessageStatus,
  useMessageStore,
} from '../../stores/messageStore';
import { waitForChatSettlement } from './chatSettlement';

const ID = 'identity-1';

function seed(
  id: string,
  status: MessageStatus | null = 'sending',
  mqttStatus?: MessageStatus,
): void {
  addMessage(ID, {
    id,
    from: 1,
    to: 0xffffffff,
    payload: 'hi',
    channelIndex: 0,
    timestamp: 1,
    ...(status != null ? { status } : {}),
    ...(mqttStatus !== undefined ? { mqttStatus } : {}),
  });
}

describe('waitForChatSettlement', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useMessageStore.setState({ messages: {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    useMessageStore.setState({ messages: {} });
  });

  it('resolves true when the row is already acked', async () => {
    seed('m1', 'acked');
    await expect(waitForChatSettlement(ID, 'm1', 1000)).resolves.toBe(true);
  });

  it('resolves false when the row is already failed', async () => {
    seed('m1', 'failed');
    await expect(waitForChatSettlement(ID, 'm1', 1000)).resolves.toBe(false);
  });

  it('resolves true when the row later becomes acked', async () => {
    seed('m1');
    const p = waitForChatSettlement(ID, 'm1', 1000);
    updateMessageStatus(ID, 'm1', 'acked');
    await expect(p).resolves.toBe(true);
  });

  it('resolves false when the row later fails', async () => {
    seed('m1');
    const p = waitForChatSettlement(ID, 'm1', 1000);
    updateMessageStatus(ID, 'm1', 'failed', 'boom');
    await expect(p).resolves.toBe(false);
  });

  it('follows provisional id re-keys before the ack', async () => {
    seed('provisional');
    const p = waitForChatSettlement(ID, 'provisional', 1000);
    renameMessageId(ID, 'provisional', '42');
    updateMessageStatus(ID, '42', 'acked');
    await expect(p).resolves.toBe(true);
  });

  it('resolves false on timeout while still sending', async () => {
    seed('m1');
    const p = waitForChatSettlement(ID, 'm1', 500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe(false);
  });

  it('stops listening after settling', async () => {
    seed('m1');
    const p = waitForChatSettlement(ID, 'm1', 500);
    updateMessageStatus(ID, 'm1', 'acked');
    await p;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves true immediately for MQTT-only acked rows without device status (CHAT-22)', async () => {
    seed('m-mqtt-1', null, 'sending');
    const p = waitForChatSettlement(ID, 'm-mqtt-1', 20_000);
    updateMessageMqttStatus(ID, 'm-mqtt-1', 'acked');
    await expect(p).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves false immediately for blocked rows without hanging until timeout (CHAT-22)', async () => {
    seed('m-blocked-1', 'blocked');
    await expect(waitForChatSettlement(ID, 'm-blocked-1', 20_000)).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves false immediately when MQTT-only publish fails (CHAT-22)', async () => {
    seed('m-mqtt-fail', null, 'sending');
    const p = waitForChatSettlement(ID, 'm-mqtt-fail', 20_000);
    updateMessageMqttStatus(ID, 'm-mqtt-fail', 'failed');
    await expect(p).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for MQTT settlement when RF fails while hybrid MQTT is still sending (CHAT-22)', async () => {
    seed('m-hybrid', 'sending', 'sending');
    const p = waitForChatSettlement(ID, 'm-hybrid', 20_000);
    updateMessageStatus(ID, 'm-hybrid', 'failed');
    // Still pending while MQTT is sending; then MQTT acks.
    updateMessageMqttStatus(ID, 'm-hybrid', 'acked');
    await expect(p).resolves.toBe(true);
  });
});
