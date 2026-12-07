import { describe, expect, it } from 'vitest';

import { normalizeOptionalMqttConnectionId, resolveMqttConnectTarget } from './mqttConnectionId';

const SPEC = { defaultId: 'primary', defaultRole: 'primary', maxLength: 8 } as const;

describe('normalizeOptionalMqttConnectionId', () => {
  it.each([undefined, null, '', '   '])('treats %j as not supplied', (value) => {
    expect(normalizeOptionalMqttConnectionId(value, 'mqtt:disconnect', 8)).toBeNull();
  });

  it('trims and returns the id', () => {
    expect(normalizeOptionalMqttConnectionId('  feed-1 ', 'mqtt:disconnect', 8)).toBe('feed-1');
  });

  it('rejects non-strings and over-long ids with the channel in the message', () => {
    expect(() => normalizeOptionalMqttConnectionId(5, 'mqtt:disconnect', 8)).toThrow(
      'mqtt:disconnect: connectionId must be a string',
    );
    expect(() => normalizeOptionalMqttConnectionId('123456789', 'mqtt:disconnect', 8)).toThrow(
      'mqtt:disconnect: connectionId too long',
    );
  });
});

describe('resolveMqttConnectTarget', () => {
  it('defaults to the default connection and role', () => {
    expect(resolveMqttConnectTarget(undefined, undefined, SPEC)).toEqual({
      connectionId: 'primary',
      role: 'primary',
    });
  });

  it('accepts a feed with a non-default id', () => {
    expect(resolveMqttConnectTarget('feed-1', 'feed', SPEC)).toEqual({
      connectionId: 'feed-1',
      role: 'feed',
    });
  });

  it('rejects a feed targeting the default slot', () => {
    expect(() => resolveMqttConnectTarget('primary', 'feed', SPEC)).toThrow(
      "mqtt:connect: role 'feed' requires a non-primary connectionId",
    );
    expect(() => resolveMqttConnectTarget(undefined, 'feed', SPEC)).toThrow(
      "role 'feed' requires a non-primary connectionId",
    );
  });

  it('rejects the default role targeting a feed id', () => {
    expect(() => resolveMqttConnectTarget('feed-1', undefined, SPEC)).toThrow(
      "mqtt:connect: role 'primary' requires the primary connectionId",
    );
  });

  it('uses the chat wording for the MeshCore default', () => {
    expect(() =>
      resolveMqttConnectTarget('feed-1', 'chat', {
        defaultId: 'chat',
        defaultRole: 'chat',
        maxLength: 8,
      }),
    ).toThrow("role 'chat' requires the chat connectionId");
  });
});
