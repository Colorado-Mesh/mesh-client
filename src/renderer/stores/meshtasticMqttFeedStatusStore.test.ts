import { beforeEach, describe, expect, it } from 'vitest';

import {
  isMeshtasticMqttFeedUplinkConnected,
  isMeshtasticMqttUplinkAvailable,
  useMeshtasticMqttFeedStatusStore,
} from './meshtasticMqttFeedStatusStore';

describe('meshtasticMqttFeedStatusStore', () => {
  beforeEach(() => {
    useMeshtasticMqttFeedStatusStore.getState().reset();
  });

  it('tracks status per feed and reports any connected uplink', () => {
    const { setStatus, clear } = useMeshtasticMqttFeedStatusStore.getState();
    expect(isMeshtasticMqttFeedUplinkConnected()).toBe(false);
    setStatus('a', 'connecting');
    expect(isMeshtasticMqttFeedUplinkConnected()).toBe(false);
    setStatus('b', 'connected');
    expect(isMeshtasticMqttFeedUplinkConnected()).toBe(true);
    clear('b');
    expect(isMeshtasticMqttFeedUplinkConnected()).toBe(false);
  });

  it('keeps the same state reference when status is unchanged', () => {
    const { setStatus } = useMeshtasticMqttFeedStatusStore.getState();
    setStatus('a', 'connected');
    const before = useMeshtasticMqttFeedStatusStore.getState().statuses;
    setStatus('a', 'connected');
    expect(useMeshtasticMqttFeedStatusStore.getState().statuses).toBe(before);
  });

  it('counts feeds as uplink only with a radio attached; the primary always counts', () => {
    const { setStatus } = useMeshtasticMqttFeedStatusStore.getState();
    expect(isMeshtasticMqttUplinkAvailable('connected', false)).toBe(true);
    expect(isMeshtasticMqttUplinkAvailable('disconnected', true)).toBe(false);
    setStatus('a', 'connected');
    expect(isMeshtasticMqttUplinkAvailable('disconnected', true)).toBe(true);
    expect(isMeshtasticMqttUplinkAvailable('disconnected', false)).toBe(false);
  });

  it('never counts a feed as an uplink for a directed (non-broadcast) destination', () => {
    const { setStatus } = useMeshtasticMqttFeedStatusStore.getState();
    setStatus('a', 'connected');
    expect(isMeshtasticMqttUplinkAvailable('disconnected', true, 0xffffffff)).toBe(true);
    expect(isMeshtasticMqttUplinkAvailable('disconnected', true, undefined)).toBe(true);
    expect(isMeshtasticMqttUplinkAvailable('disconnected', true, 0x1234abcd)).toBe(false);
    // The primary broker still carries directed sends.
    expect(isMeshtasticMqttUplinkAvailable('connected', true, 0x1234abcd)).toBe(true);
  });
});
