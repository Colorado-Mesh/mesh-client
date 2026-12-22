import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from '@/renderer/lib/appSettingsStorage';

import {
  getOwnNodeHistorySnapshot,
  hydrateLastRfSelfNodeIdFromAppSettings,
  loadOwnNodeNumsForPublicKey,
  loadPersistedLastRfSelfNodeId,
  meshtasticMqttOwnNodeIds,
  mqttOnlyIdentitySource,
  ownNodeNumsForPublicKey,
  parseOwnNodeNumsByPublicKeyRaw,
  persistLastRfSelfNodeId,
  recordOwnMeshtasticNodeNum,
  resolveMeshtasticOutboundFromNodeId,
  resolveMqttOnlyFromNodeId,
  shouldAdoptHydratedLastRfSelfNodeId,
  subscribeOwnNodeHistory,
} from './meshtasticMqttIdentity';

const KEY_A = 'aa'.repeat(32);
const KEY_B = 'bb'.repeat(32);

describe('resolveMqttOnlyFromNodeId', () => {
  it('prefers last RF node id when set', () => {
    expect(resolveMqttOnlyFromNodeId(0x88cb6530, 0x0b2f75f3)).toBe(0x88cb6530);
  });

  it('falls back to virtual id when no RF session', () => {
    expect(resolveMqttOnlyFromNodeId(0, 0x0b2f75f3)).toBe(0x0b2f75f3);
  });
});

describe('shouldAdoptHydratedLastRfSelfNodeId', () => {
  const base = { hydrated: REAL_ID, initial: 0, current: 0, liveNodeNum: 0, hasDevice: false };

  it('adopts the hydrated id when no live radio identity has been established', () => {
    expect(shouldAdoptHydratedLastRfSelfNodeId(base)).toBe(true);
  });

  it('rejects a late hydration that would overwrite a live radio identity', () => {
    expect(
      shouldAdoptHydratedLastRfSelfNodeId({ ...base, initial: VIRTUAL_ID, current: REAL_ID }),
    ).toBe(false);
    expect(
      shouldAdoptHydratedLastRfSelfNodeId({
        ...base,
        initial: VIRTUAL_ID,
        current: VIRTUAL_ID,
        liveNodeNum: REAL_ID,
      }),
    ).toBe(false);
    expect(shouldAdoptHydratedLastRfSelfNodeId({ ...base, hasDevice: true })).toBe(false);
    expect(shouldAdoptHydratedLastRfSelfNodeId({ ...base, hydrated: 0 })).toBe(false);
  });
});

describe('mqttOnlyIdentitySource', () => {
  it('reports lastRf when RF node id is known', () => {
    expect(mqttOnlyIdentitySource(0x123)).toBe('lastRf');
  });

  it('reports virtual when RF node id is zero', () => {
    expect(mqttOnlyIdentitySource(0)).toBe('virtual');
  });
});

const VIRTUAL_ID = 0x0b2f75f3;
const REAL_ID = 0x88cb6530;

describe('resolveMeshtasticOutboundFromNodeId', () => {
  it('uses MQTT-only resolver when no device', () => {
    expect(
      resolveMeshtasticOutboundFromNodeId({
        hasDevice: false,
        myNodeNum: VIRTUAL_ID,
        lastRfSelfNodeId: 0,
        virtualNodeId: VIRTUAL_ID,
      }),
    ).toBe(VIRTUAL_ID);
  });

  it('prefers last RF over virtual when MQTT-only', () => {
    expect(
      resolveMeshtasticOutboundFromNodeId({
        hasDevice: false,
        myNodeNum: REAL_ID,
        lastRfSelfNodeId: REAL_ID,
        virtualNodeId: VIRTUAL_ID,
      }),
    ).toBe(REAL_ID);
  });

  it('uses real myNodeNum when device connected and not virtual', () => {
    expect(
      resolveMeshtasticOutboundFromNodeId({
        hasDevice: true,
        myNodeNum: REAL_ID,
        lastRfSelfNodeId: REAL_ID,
        virtualNodeId: VIRTUAL_ID,
      }),
    ).toBe(REAL_ID);
  });

  it('does not publish virtual from during device connect race (myNodeNum still virtual)', () => {
    expect(
      resolveMeshtasticOutboundFromNodeId({
        hasDevice: true,
        myNodeNum: VIRTUAL_ID,
        lastRfSelfNodeId: 0,
        virtualNodeId: VIRTUAL_ID,
      }),
    ).toBe(0);
  });

  it('falls back to last RF when device connected but myNodeNum still virtual', () => {
    expect(
      resolveMeshtasticOutboundFromNodeId({
        hasDevice: true,
        myNodeNum: VIRTUAL_ID,
        lastRfSelfNodeId: REAL_ID,
        virtualNodeId: VIRTUAL_ID,
      }),
    ).toBe(REAL_ID);
  });
});

describe('meshtasticMqttOwnNodeIds', () => {
  it('includes virtual id only when last RF is unknown', () => {
    expect(meshtasticMqttOwnNodeIds(0x0b2f75f3, 0x0b2f75f3, 0)).toEqual([0x0b2f75f3]);
  });

  it('excludes stale virtual id when last RF identity is active', () => {
    expect(meshtasticMqttOwnNodeIds(0x88cb6530, 0x0b2f75f3, 0x88cb6530)).toEqual([0x88cb6530]);
  });

  it('deduplicates self and last RF when equal', () => {
    expect(meshtasticMqttOwnNodeIds(0x88cb6530, 0x0b2f75f3, 0x88cb6530)).toEqual([0x88cb6530]);
  });
});

describe('last RF persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(window.electronAPI.appSettings.set).mockClear();
  });

  it('loads persisted last RF node id from app settings', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshtasticLastRfSelfNodeId: '2295031088' }),
    );
    expect(loadPersistedLastRfSelfNodeId()).toBe(0x88cb6530);
  });

  it('persists last RF node id to app settings and SQLite IPC', () => {
    persistLastRfSelfNodeId(0x88cb6530);
    const saved = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      string
    >;
    expect(saved.meshtasticLastRfSelfNodeId).toBe('2295031088');
    expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith(
      'meshtasticLastRfSelfNodeId',
      '2295031088',
    );
  });

  it('hydrates last RF from SQLite app settings into localStorage', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      meshtasticLastRfSelfNodeId: '2295031088',
    });
    await expect(hydrateLastRfSelfNodeIdFromAppSettings()).resolves.toBe(0x88cb6530);
    const saved = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      string
    >;
    expect(saved.meshtasticLastRfSelfNodeId).toBe('2295031088');
  });

  it('does not hydrate invalid SQLite last RF values into localStorage', async () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshtasticLastRfSelfNodeId: '111' }),
    );
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      meshtasticLastRfSelfNodeId: 'not-a-node-id',
    });
    await expect(hydrateLastRfSelfNodeIdFromAppSettings()).resolves.toBe(0x6f);
    const saved = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      string
    >;
    expect(saved.meshtasticLastRfSelfNodeId).toBe('111');
  });

  it('keeps own node numbers per radio public key across a renumber', () => {
    recordOwnMeshtasticNodeNum(KEY_A, 0x11111111);
    recordOwnMeshtasticNodeNum(KEY_A, 0x11111111);
    recordOwnMeshtasticNodeNum(KEY_A, 0x22222222);
    expect(loadOwnNodeNumsForPublicKey(KEY_A.toUpperCase())).toEqual([0x22222222, 0x11111111]);
    expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith(
      'meshtasticOwnNodeNumsByPublicKey',
      JSON.stringify({ [KEY_A]: [0x22222222, 0x11111111] }),
    );
  });

  it('does not mix in numbers from a different radio', () => {
    recordOwnMeshtasticNodeNum(KEY_A, 0x11111111);
    recordOwnMeshtasticNodeNum(KEY_B, 0x33333333);
    persistLastRfSelfNodeId(0x11111111);
    persistLastRfSelfNodeId(0x33333333);
    expect(loadOwnNodeNumsForPublicKey(KEY_B)).toEqual([0x33333333]);
    expect(loadOwnNodeNumsForPublicKey(undefined)).toEqual([]);
  });

  it('ignores corrupt or zero-key history', () => {
    recordOwnMeshtasticNodeNum('0'.repeat(64), 0x11111111);
    expect(loadOwnNodeNumsForPublicKey('0'.repeat(64))).toEqual([]);
    expect(parseOwnNodeNumsByPublicKeyRaw('not json')).toEqual({});
    expect(
      parseOwnNodeNumsByPublicKeyRaw({ bad: [1], [KEY_A]: [0, 'x', 5, 5, 4294967295] }),
    ).toEqual({ [KEY_A]: [5] });
  });

  it('notifies subscribers and refreshes the snapshot on writes and SQLite hydration', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOwnNodeHistory(listener);
    recordOwnMeshtasticNodeNum(KEY_A, 0x11111111);
    const afterWrite = getOwnNodeHistorySnapshot();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(ownNodeNumsForPublicKey(afterWrite, KEY_A)).toEqual([0x11111111]);
    expect(getOwnNodeHistorySnapshot()).toBe(afterWrite);

    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      meshtasticOwnNodeNumsByPublicKey: JSON.stringify({ [KEY_B]: [0x33333333] }),
    });
    await hydrateLastRfSelfNodeIdFromAppSettings();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(ownNodeNumsForPublicKey(getOwnNodeHistorySnapshot(), KEY_B)).toEqual([0x33333333]);
    unsubscribe();
  });

  it('restores own-node history from SQLite when localStorage is empty', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      meshtasticOwnNodeNumsByPublicKey: JSON.stringify({ [KEY_A]: [0x22222222, 0x11111111] }),
    });
    expect(loadOwnNodeNumsForPublicKey(KEY_A)).toEqual([]);
    await hydrateLastRfSelfNodeIdFromAppSettings();
    expect(loadOwnNodeNumsForPublicKey(KEY_A)).toEqual([0x22222222, 0x11111111]);
  });
});

describe('meshtasticMqttOwnNodeIds with own-key history', () => {
  it('treats previous own node numbers as own', () => {
    expect(meshtasticMqttOwnNodeIds(0x33, 0x0b2f75f3, 0x33, [0x22, 0x11])).toEqual([
      0x33, 0x22, 0x11,
    ]);
  });
});
