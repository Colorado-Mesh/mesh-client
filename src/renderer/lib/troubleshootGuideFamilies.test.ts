import { describe, expect, it } from 'vitest';

import { topicMatchesGuideFamily } from './troubleshootGuideFamilies';

describe('troubleshootGuideFamilies', () => {
  it('matches connection and message families', () => {
    expect(topicMatchesGuideFamily('ble_adapter_missing', 'connection')).toBe(true);
    expect(topicMatchesGuideFamily('log:transport-loss', 'connection')).toBe(true);
    expect(topicMatchesGuideFamily('chat_stuck_silent', 'messages')).toBe(true);
    expect(topicMatchesGuideFamily('mqtt_auth_failed', 'mqtt')).toBe(true);
    expect(topicMatchesGuideFamily('log:reticulum-sidecar', 'reticulum')).toBe(true);
    expect(topicMatchesGuideFamily('log:gps', 'maps')).toBe(true);
    expect(topicMatchesGuideFamily('log:updater', 'app')).toBe(true);
    expect(topicMatchesGuideFamily('chat_stuck_silent', 'connection')).toBe(false);
  });
});
