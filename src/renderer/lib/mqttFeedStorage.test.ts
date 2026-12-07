import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canEnableMqttFeed,
  createMqttFeedSaveQueue,
  isStoredMqttFeedBase,
  loadMqttFeedPasswords,
  MQTT_FEED_NAME_MAX_LENGTH,
  mqttFeedOverrideWarning,
  normalizeMqttFeedName,
  patchMqttFeedInList,
  removeMqttFeedFromList,
  saveMqttFeedsAtomically,
  toStoredMqttFeed,
} from './mqttFeedStorage';
import * as secureSecretStorage from './secureSecretStorage';
import type { MQTTSettings } from './types';

const SETTINGS: MQTTSettings = {
  server: 'Broker.Example.com',
  port: 1883,
  username: 'u',
  password: 'pw',
  topicPrefix: 'msh/US/',
  autoLaunch: false,
  maxRetries: 3,
};

function feed(id: string, overrides: Partial<{ enabled: boolean; settings: MQTTSettings }> = {}) {
  return { id, name: `Feed ${id}`, enabled: false, settings: SETTINGS, ...overrides };
}

const KEYS = { metadataKey: 'test:feeds', secretKey: 'mqtt:meshtastic:feeds' } as const;

describe('isStoredMqttFeedBase', () => {
  const base = {
    id: 'f1',
    name: 'n',
    preset: 'custom',
    enabled: true,
    settings: { server: 's', port: 1883, topicPrefix: 'msh/' },
  };
  const opts = { knownPresets: new Set(['custom']) };

  it('accepts a well-formed row', () => {
    expect(isStoredMqttFeedBase(base, opts)).toBe(true);
  });

  it.each([
    ['empty id', { ...base, id: '' }],
    ['over-long id', { ...base, id: 'x'.repeat(65) }],
    ['unknown preset', { ...base, preset: 'nope' }],
    ['non-boolean enabled', { ...base, enabled: 'yes' }],
    ['fractional port', { ...base, settings: { ...base.settings, port: 1883.5 } }],
    ['missing topicPrefix', { ...base, settings: { server: 's', port: 1 } }],
    ['non-string username', { ...base, settings: { ...base.settings, username: 5 } }],
  ])('rejects %s', (_label, row) => {
    expect(isStoredMqttFeedBase(row, opts)).toBe(false);
  });

  it('honours a custom id length cap', () => {
    expect(isStoredMqttFeedBase({ ...base, id: 'abcd' }, { ...opts, idMaxLength: 3 })).toBe(false);
  });
});

describe('toStoredMqttFeed', () => {
  it('strips credentials from the stored copy without mutating the feed', () => {
    const original = feed('f1', {
      settings: { ...SETTINGS, channelPsks: ['LongFast=AQ=='] },
    });
    const stored = toStoredMqttFeed(original);
    expect(stored.settings).not.toHaveProperty('password');
    expect(stored.settings).not.toHaveProperty('channelPsks');
    expect(original.settings.password).toBe('pw');
  });
});

describe('list helpers', () => {
  it('normalizes and caps names', () => {
    expect(normalizeMqttFeedName('  hi  ')).toBe('hi');
    expect(normalizeMqttFeedName('x'.repeat(100))).toHaveLength(MQTT_FEED_NAME_MAX_LENGTH);
  });

  it('patches only the target feed and keeps trailing spaces while typing', () => {
    const list = [feed('a'), feed('b')];
    const next = patchMqttFeedInList(list, 'b', { name: 'typing ' });
    expect(next[0]).toBe(list[0]);
    expect(next[1]?.name).toBe('typing ');
  });

  it('caps a patched name', () => {
    const next = patchMqttFeedInList([feed('a')], 'a', { name: 'x'.repeat(200) });
    expect(next[0]?.name).toHaveLength(MQTT_FEED_NAME_MAX_LENGTH);
  });

  it('removes by id', () => {
    expect(removeMqttFeedFromList([feed('a'), feed('b')], 'a').map((f) => f.id)).toEqual(['b']);
  });

  it('counts enabled feeds against the cap', () => {
    const list = [feed('a', { enabled: true }), feed('b', { enabled: true }), feed('c')];
    expect(canEnableMqttFeed(list, 3)).toBe(true);
    expect(canEnableMqttFeed(list, 2)).toBe(false);
  });

  it('warns only for another enabled feed on the same server and port (case-insensitive)', () => {
    const other = feed('a', { enabled: true });
    const candidate = feed('b', {
      enabled: true,
      settings: { ...SETTINGS, server: ' broker.example.COM ' },
    });
    expect(mqttFeedOverrideWarning([other], candidate)).toBe(true);
    expect(mqttFeedOverrideWarning([other], { ...candidate, enabled: false })).toBe(false);
    expect(mqttFeedOverrideWarning([other], { ...candidate, id: 'a' })).toBe(false);
    expect(
      mqttFeedOverrideWarning([other], {
        ...candidate,
        settings: { ...candidate.settings, port: 8883 },
      }),
    ).toBe(false);
  });
});

describe('loadMqttFeedPasswords', () => {
  it('returns an empty map for a missing secret', () => {
    vi.spyOn(secureSecretStorage, 'getCachedSecureSecret').mockReturnValue(null);
    expect(loadMqttFeedPasswords(KEYS.secretKey, 'test')).toEqual({});
  });
});

describe('createMqttFeedSaveQueue', () => {
  it('runs saves in order even when an earlier one is slow, and survives a failure', async () => {
    const queue = createMqttFeedSaveQueue();
    const order: string[] = [];
    let releaseFirst: () => void = () => {};
    const first = queue.enqueue(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = () => {
            order.push('first');
            resolve();
          };
        }),
    );
    const second = queue.enqueue(() => {
      order.push('second');
      return Promise.reject(new Error('boom'));
    });
    const third = queue.enqueue(() => {
      order.push('third');
      return Promise.resolve();
    });
    // The queue starts a save one microtask after enqueue; wait for the first to be running.
    await Promise.resolve();
    await Promise.resolve();
    releaseFirst();
    await first;
    await expect(second).rejects.toThrow('boom');
    await third;
    await queue.flush();
    expect(order).toEqual(['first', 'second', 'third']);
  });
});

describe('saveMqttFeedsAtomically', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('writes credentials then metadata', async () => {
    const setSecret = vi
      .spyOn(secureSecretStorage, 'setSecureSecret')
      .mockResolvedValue({ persistent: true });
    vi.spyOn(secureSecretStorage, 'getCachedSecureSecret').mockReturnValue(null);
    await saveMqttFeedsAtomically({
      ...KEYS,
      feeds: [feed('f1')],
      metadata: { version: 1 },
      onRollbackFailed: vi.fn(),
    });
    expect(setSecret).toHaveBeenCalledWith(KEYS.secretKey, '{"f1":{"password":"pw"}}');
    expect(localStorage.getItem(KEYS.metadataKey)).toBe('{"version":1}');
  });

  it('removes the secret when the list is empty', async () => {
    const remove = vi.spyOn(secureSecretStorage, 'removeSecureSecret').mockResolvedValue(undefined);
    vi.spyOn(secureSecretStorage, 'getCachedSecureSecret').mockReturnValue(null);
    await saveMqttFeedsAtomically({
      ...KEYS,
      feeds: [],
      metadata: { version: 1 },
      onRollbackFailed: vi.fn(),
    });
    expect(remove).toHaveBeenCalledWith(KEYS.secretKey);
  });

  it('restores previous secrets and metadata when the metadata write fails', async () => {
    localStorage.setItem(KEYS.metadataKey, '{"old":true}');
    vi.spyOn(secureSecretStorage, 'getCachedSecureSecret').mockReturnValue('{"old":"secret"}');
    const setSecret = vi
      .spyOn(secureSecretStorage, 'setSecureSecret')
      .mockResolvedValue({ persistent: true });
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota');
    });
    await expect(
      saveMqttFeedsAtomically({
        ...KEYS,
        feeds: [feed('f1')],
        metadata: { version: 2 },
        onRollbackFailed: vi.fn(),
      }),
    ).rejects.toThrow('quota');
    expect(setSecret).toHaveBeenLastCalledWith(KEYS.secretKey, '{"old":"secret"}');
    expect(localStorage.getItem(KEYS.metadataKey)).toBe('{"old":true}');
  });

  it('reports a failed rollback and still rejects with the original error', async () => {
    vi.spyOn(secureSecretStorage, 'getCachedSecureSecret').mockReturnValue('{"old":"secret"}');
    vi.spyOn(secureSecretStorage, 'setSecureSecret')
      .mockRejectedValueOnce(new Error('keychain locked'))
      .mockRejectedValueOnce(new Error('still locked'));
    const onRollbackFailed = vi.fn();
    await expect(
      saveMqttFeedsAtomically({
        ...KEYS,
        feeds: [feed('f1')],
        metadata: {},
        onRollbackFailed,
      }),
    ).rejects.toThrow('keychain locked');
    expect(onRollbackFailed).toHaveBeenCalledTimes(1);
  });
});
