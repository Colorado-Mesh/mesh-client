import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  flushMqttNodeUpdateCoalesce,
  forwardMqttNodeUpdateCoalesced,
  isMqttLastHeardOnlyCoalescable,
  MQTT_NODE_UPDATE_COALESCE_MS,
  resetMqttNodeUpdateCoalesceForTests,
} from './mqttNodeUpdateCoalesce';

describe('isMqttLastHeardOnlyCoalescable', () => {
  it('allows minimal last_heard patches', () => {
    expect(
      isMqttLastHeardOnlyCoalescable({
        node_id: 1,
        last_heard: 100,
        from_mqtt: true,
        hops_away: 2,
      }),
    ).toBe(true);
  });

  it('rejects portnum and position payloads', () => {
    expect(
      isMqttLastHeardOnlyCoalescable({
        node_id: 1,
        last_heard: 100,
        from_mqtt: true,
        portnum: 3,
      }),
    ).toBe(false);
    expect(
      isMqttLastHeardOnlyCoalescable({
        node_id: 1,
        last_heard: 100,
        from_mqtt: true,
        latitude: 1,
      }),
    ).toBe(false);
  });
});

describe('forwardMqttNodeUpdateCoalesced', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMqttNodeUpdateCoalesceForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetMqttNodeUpdateCoalesceForTests();
  });

  it('coalesces last_heard-only updates per node and flushes on timer', () => {
    const sent: Record<string, unknown>[] = [];
    const onEach = (u: Record<string, unknown>) => sent.push(u);

    forwardMqttNodeUpdateCoalesced({ node_id: 1, last_heard: 100, from_mqtt: true }, onEach);
    forwardMqttNodeUpdateCoalesced({ node_id: 1, last_heard: 200, from_mqtt: true }, onEach);
    forwardMqttNodeUpdateCoalesced({ node_id: 2, last_heard: 50, from_mqtt: true }, onEach);
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(MQTT_NODE_UPDATE_COALESCE_MS);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ node_id: 1, last_heard: 200 });
    expect(sent[1]).toMatchObject({ node_id: 2, last_heard: 50 });
  });

  it('flushes pending then forwards long_name updates immediately', () => {
    const sent: Record<string, unknown>[] = [];
    const onEach = (u: Record<string, unknown>) => sent.push(u);

    forwardMqttNodeUpdateCoalesced({ node_id: 1, last_heard: 100, from_mqtt: true }, onEach);
    forwardMqttNodeUpdateCoalesced(
      { node_id: 3, last_heard: 100, from_mqtt: true, long_name: 'Alice' },
      onEach,
    );

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ node_id: 1, last_heard: 100 });
    expect(sent[1]).toMatchObject({ node_id: 3, long_name: 'Alice' });

    vi.advanceTimersByTime(MQTT_NODE_UPDATE_COALESCE_MS);
    expect(sent).toHaveLength(2);
  });

  it('flushes pending then forwards rich updates immediately', () => {
    const sent: Record<string, unknown>[] = [];
    const onEach = (u: Record<string, unknown>) => sent.push(u);

    forwardMqttNodeUpdateCoalesced({ node_id: 1, last_heard: 100, from_mqtt: true }, onEach);
    forwardMqttNodeUpdateCoalesced(
      { node_id: 2, last_heard: 100, from_mqtt: true, battery: 90 },
      onEach,
    );

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ node_id: 1, last_heard: 100 });
    expect(sent[1]).toMatchObject({ node_id: 2, battery: 90 });

    vi.advanceTimersByTime(MQTT_NODE_UPDATE_COALESCE_MS);
    expect(sent).toHaveLength(2);
  });

  it('flushMqttNodeUpdateCoalesce drains without waiting for timer', () => {
    const sent: Record<string, unknown>[] = [];
    forwardMqttNodeUpdateCoalesced({ node_id: 9, last_heard: 1, from_mqtt: true }, (u) =>
      sent.push(u),
    );
    flushMqttNodeUpdateCoalesce((u) => sent.push(u));
    expect(sent).toEqual([{ node_id: 9, last_heard: 1, from_mqtt: true }]);
  });
});
