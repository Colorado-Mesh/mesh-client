import { describe, expect, it } from 'vitest';

import {
  MAX_MESHTASTIC_MQTT_ENABLED_FEEDS,
  MAX_MESHTASTIC_MQTT_FEEDS,
  MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH,
  MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID,
  normalizeOptionalMeshtasticConnectionId,
  resolveMeshtasticConnectTarget,
} from './meshtasticMqttConnections';

describe('meshtasticMqttConnections', () => {
  it('keeps the enabled cap within the saved cap', () => {
    expect(MAX_MESHTASTIC_MQTT_ENABLED_FEEDS).toBeLessThanOrEqual(MAX_MESHTASTIC_MQTT_FEEDS);
  });

  it('normalizes optional ids', () => {
    expect(normalizeOptionalMeshtasticConnectionId(undefined, 'x')).toBeNull();
    expect(normalizeOptionalMeshtasticConnectionId(null, 'x')).toBeNull();
    expect(normalizeOptionalMeshtasticConnectionId('   ', 'x')).toBeNull();
    expect(normalizeOptionalMeshtasticConnectionId(' feed-1 ', 'x')).toBe('feed-1');
    expect(() => normalizeOptionalMeshtasticConnectionId(5, 'x')).toThrow(/must be a string/);
    expect(() =>
      normalizeOptionalMeshtasticConnectionId(
        'a'.repeat(MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH + 1),
        'x',
      ),
    ).toThrow(/too long/);
  });

  it('defaults to the primary connection when nothing is supplied', () => {
    expect(resolveMeshtasticConnectTarget(undefined, undefined)).toEqual({
      connectionId: MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID,
      role: 'primary',
    });
  });

  it('accepts a feed with a non-primary id', () => {
    expect(resolveMeshtasticConnectTarget('feed-a', 'feed')).toEqual({
      connectionId: 'feed-a',
      role: 'feed',
    });
  });

  it('rejects mismatched role/id pairs', () => {
    expect(() => resolveMeshtasticConnectTarget(undefined, 'feed')).toThrow(/non-primary/);
    expect(() =>
      resolveMeshtasticConnectTarget(MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID, 'feed'),
    ).toThrow(/non-primary/);
    expect(() => resolveMeshtasticConnectTarget('feed-a', undefined)).toThrow(/primary/);
  });
});
