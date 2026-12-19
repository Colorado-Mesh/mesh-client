import { describe, expect, it } from 'vitest';

import {
  isMeshtasticMqttOnlyChannelDump,
  shouldPersistMeshtasticLastChannelLayout,
} from './meshtasticLastChannelLayoutPersist';

describe('isMeshtasticMqttOnlyChannelDump', () => {
  it('requires MQTT connected, RF down, and active MQTT-only configs', () => {
    expect(
      isMeshtasticMqttOnlyChannelDump({
        rfDevicePresent: false,
        mqttConnected: true,
        configCount: 1,
      }),
    ).toBe(true);
    expect(
      isMeshtasticMqttOnlyChannelDump({
        rfDevicePresent: false,
        mqttConnected: false,
        configCount: 1,
      }),
    ).toBe(false);
    expect(
      isMeshtasticMqttOnlyChannelDump({
        rfDevicePresent: true,
        mqttConnected: true,
        configCount: 1,
      }),
    ).toBe(false);
  });
});

describe('shouldPersistMeshtasticLastChannelLayout', () => {
  it('saves a completed empty RF table', () => {
    expect(
      shouldPersistMeshtasticLastChannelLayout({
        pillsLength: 0,
        keyCount: 0,
        rfDumpReady: true,
        mqttOnlyDump: false,
      }),
    ).toBe(true);
  });

  it('refuses leftover MQTT-only configs after RF teardown when MQTT is down', () => {
    expect(
      shouldPersistMeshtasticLastChannelLayout({
        pillsLength: 1,
        keyCount: 1,
        rfDumpReady: false,
        mqttOnlyDump: false,
      }),
    ).toBe(false);
  });
});
