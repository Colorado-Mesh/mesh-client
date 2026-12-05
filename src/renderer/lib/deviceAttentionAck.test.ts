import { afterEach, describe, expect, it } from 'vitest';

import {
  acknowledgeDeviceAttention,
  deviceAttentionVisible,
  isDeviceAttentionAcknowledgedForTests,
  resetDeviceAttentionAckForTests,
} from './deviceAttentionAck';

describe('deviceAttentionAck', () => {
  afterEach(() => {
    resetDeviceAttentionAckForTests();
  });

  it('shows ZapOff when raw attention is true and not acknowledged', () => {
    expect(deviceAttentionVisible(false)).toBe(false);
    expect(deviceAttentionVisible(true)).toBe(true);
    expect(isDeviceAttentionAcknowledgedForTests()).toBe(false);
  });

  it('clears ZapOff after Device visit while underlying loss remains', () => {
    expect(deviceAttentionVisible(true)).toBe(true);
    acknowledgeDeviceAttention();
    expect(isDeviceAttentionAcknowledgedForTests()).toBe(true);
    expect(deviceAttentionVisible(true)).toBe(false);
  });

  it('re-arms when attention clears then returns', () => {
    expect(deviceAttentionVisible(true)).toBe(true);
    acknowledgeDeviceAttention();
    expect(deviceAttentionVisible(true)).toBe(false);
    // Episode ends — ack clears.
    expect(deviceAttentionVisible(false)).toBe(false);
    expect(isDeviceAttentionAcknowledgedForTests()).toBe(false);
    // New episode.
    expect(deviceAttentionVisible(true)).toBe(true);
  });
});
