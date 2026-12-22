import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';

import {
  attachMqttClientErrorSink,
  endMqttClientGracefully,
  forceEndMqttClient,
} from './mqtt-client-teardown';

describe('mqtt-client-teardown', () => {
  it('attachMqttClientErrorSink absorbs late error events', () => {
    const client = new EventEmitter() as EventEmitter & { end: ReturnType<typeof vi.fn> };
    client.end = vi.fn();
    attachMqttClientErrorSink(client as never);
    expect(() => {
      client.emit('error', new Error('connack timeout'));
    }).not.toThrow();
  });

  it('forceEndMqttClient ends client and absorbs post-end errors', () => {
    const client = new EventEmitter() as EventEmitter & { end: ReturnType<typeof vi.fn> };
    client.end = vi.fn();
    forceEndMqttClient(client as never);
    expect(client.end).toHaveBeenCalledWith(true);
    expect(() => {
      client.emit('error', new Error('connack timeout'));
    }).not.toThrow();
  });

  it('endMqttClientGracefully waits for the broker to take the goodbye', async () => {
    const stream = { destroy: vi.fn() };
    const client = Object.assign(new EventEmitter(), { end: vi.fn(), stream });
    let settled = false;
    const ended = endMqttClientGracefully(client as never).then(() => {
      settled = true;
    });
    expect(client.end.mock.calls[0][0]).toBe(false);
    await Promise.resolve();
    expect(settled).toBe(false);

    (client.end.mock.calls[0].at(-1) as () => void)();
    await ended;
    expect(settled).toBe(true);
    expect(stream.destroy).not.toHaveBeenCalled();
  });

  it('endMqttClientGracefully drops the socket when the broker does not answer', async () => {
    vi.useFakeTimers();
    try {
      const stream = { destroy: vi.fn() };
      const client = Object.assign(new EventEmitter(), { end: vi.fn(), stream });
      const ended = endMqttClientGracefully(client as never);
      await vi.advanceTimersByTimeAsync(1_000);
      await ended;
      expect(stream.destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
