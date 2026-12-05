import { afterEach, describe, expect, it } from 'vitest';

import {
  acknowledgeDeviceAttention,
  anyDeviceAttentionVisible,
  deviceAttentionVisible,
  isDeviceAttentionAcknowledgedForTests,
  resetDeviceAttentionAckForTests,
  visibleDeviceAttentionByProtocol,
} from './deviceAttentionAck';

describe('deviceAttentionAck', () => {
  afterEach(() => {
    resetDeviceAttentionAckForTests();
  });

  it('shows ZapOff when raw attention is true and not acknowledged', () => {
    expect(deviceAttentionVisible('meshcom', false)).toBe(false);
    expect(deviceAttentionVisible('meshcom', true)).toBe(true);
    expect(isDeviceAttentionAcknowledgedForTests('meshcom')).toBe(false);
  });

  it('clears ZapOff for one protocol after Device visit while loss remains', () => {
    expect(deviceAttentionVisible('meshcom', true)).toBe(true);
    expect(deviceAttentionVisible('meshtastic', true)).toBe(true);
    acknowledgeDeviceAttention('meshcom');
    expect(isDeviceAttentionAcknowledgedForTests('meshcom')).toBe(true);
    expect(deviceAttentionVisible('meshcom', true)).toBe(false);
    expect(deviceAttentionVisible('meshtastic', true)).toBe(true);
  });

  it('re-arms when attention clears then returns', () => {
    expect(deviceAttentionVisible('meshcom', true)).toBe(true);
    acknowledgeDeviceAttention('meshcom');
    expect(deviceAttentionVisible('meshcom', true)).toBe(false);
    expect(deviceAttentionVisible('meshcom', false)).toBe(false);
    expect(isDeviceAttentionAcknowledgedForTests('meshcom')).toBe(false);
    expect(deviceAttentionVisible('meshcom', true)).toBe(true);
  });

  it('aggregates any visible attention for tray', () => {
    const visible = visibleDeviceAttentionByProtocol({
      meshtastic: false,
      meshcore: false,
      reticulum: false,
      meshcom: true,
    });
    expect(visible.meshcom).toBe(true);
    expect(anyDeviceAttentionVisible(visible)).toBe(true);
    acknowledgeDeviceAttention('meshcom');
    const afterAck = visibleDeviceAttentionByProtocol({
      meshtastic: false,
      meshcore: false,
      reticulum: false,
      meshcom: true,
    });
    expect(anyDeviceAttentionVisible(afterAck)).toBe(false);
  });
});
