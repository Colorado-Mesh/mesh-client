import { afterEach, describe, expect, it, vi } from 'vitest';

import { deviceSigningWsPathForHost } from '@/shared/meshcoreMqttBrokers';

import { DEVICE_SIGNING_MESHCORE_PRESETS } from './meshcoreMqttPresets';
import {
  isMeshcoreObserverEnabled,
  MESHCORE_OBSERVER_CHANGED_EVENT,
  MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
  MESHCORE_OBSERVER_STORAGE_KEY,
} from './meshcoreObserverFlags';
import {
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  meshcoreObserverMqttSettings,
  meshcoreObserverReady,
  saveMeshcoreObserverSettings,
} from './meshcoreObserverSettings';
import { setMeshProfileState } from './meshProfiles/meshProfileStore';

const OFF = { enabled: false, topicPrefix: '', analyzers: [] };

describe('meshcoreObserverSettings', () => {
  afterEach(() => {
    localStorage.removeItem(MESHCORE_OBSERVER_STORAGE_KEY);
    localStorage.removeItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY);
    setMeshProfileState({ activeProfileId: null });
    vi.restoreAllMocks();
  });

  it('is off with nothing chosen until the user turns it on', () => {
    expect(loadMeshcoreObserverSettings()).toEqual(OFF);
    expect(isMeshcoreObserverEnabled()).toBe(false);
  });

  it.each([
    ['broken JSON', '{"enabled":true'],
    ['not an object', '"on"'],
    ['enabled that is not a boolean', '{"enabled":"true","topicPrefix":"meshcore/DEN"}'],
  ])('reads %s as off', (_name, raw) => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(MESHCORE_OBSERVER_STORAGE_KEY, raw);
    expect(loadMeshcoreObserverSettings().enabled).toBe(false);
    expect(isMeshcoreObserverEnabled()).toBe(false);
  });

  it('round-trips a choice and tells listeners', () => {
    const heard = vi.fn();
    window.addEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, heard);
    const chosen = {
      enabled: true,
      topicPrefix: 'meshcore/DEN',
      analyzers: ['letsmesh-us' as const, 'meshmapper' as const],
    };
    saveMeshcoreObserverSettings(chosen);
    window.removeEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, heard);

    expect(loadMeshcoreObserverSettings()).toEqual(chosen);
    expect(isMeshcoreObserverEnabled()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('drops unknown and repeated analyzers, a bad area, and anything past the limit', () => {
    const allIds = MESHCORE_OBSERVER_ANALYZERS.map((a) => a.id);
    localStorage.setItem(
      MESHCORE_OBSERVER_STORAGE_KEY,
      JSON.stringify({
        enabled: true,
        topicPrefix: 'meshcore/#',
        analyzers: ['waev', 'waev', 'gone', ...allIds],
      }),
    );
    expect(loadMeshcoreObserverSettings()).toEqual({
      enabled: true,
      topicPrefix: '',
      analyzers: ['waev', ...allIds.filter((id) => id !== 'waev')],
    });
  });

  it('keeps analyzers past the old 3-analyzer cap in a rollback-safe sidecar record', () => {
    setMeshProfileState({ activeProfileId: 'home' });
    const analyzers = MESHCORE_OBSERVER_ANALYZERS.map(({ id }) => id);
    const chosen = { enabled: true, topicPrefix: 'meshcore/DEN', analyzers };
    expect(saveMeshcoreObserverSettings(chosen)).toBe(true);

    const legacy = JSON.parse(localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY)!) as {
      analyzers: string[];
      profileId: string;
      saveToken: string;
    };
    expect(legacy.analyzers).toEqual(analyzers.slice(0, 3));
    expect(legacy.profileId).toBe('home');
    const overflow = JSON.parse(localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY)!) as {
      profiles: Record<string, { baseAnalyzers: string[]; analyzers: string[]; saveToken: string }>;
    };
    expect(overflow.profiles.home.analyzers).toEqual(analyzers.slice(3));
    expect(overflow.profiles.home.saveToken).toBe(legacy.saveToken);
    expect(loadMeshcoreObserverSettings()).toEqual(chosen);
  });

  it('preserves non-conflicting legacy rewrites but does not reactivate after a changed selection', () => {
    setMeshProfileState({ activeProfileId: 'home' });
    const analyzers = MESHCORE_OBSERVER_ANALYZERS.map(({ id }) => id);
    const chosen = { enabled: true, topicPrefix: 'meshcore/DEN', analyzers };
    saveMeshcoreObserverSettings(chosen);
    const overflowBefore = localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY);

    // Older build: reorders the first-three base selection and drops profileId/token.
    localStorage.setItem(
      MESHCORE_OBSERVER_STORAGE_KEY,
      JSON.stringify({
        enabled: true,
        topicPrefix: 'meshcore/DEN',
        analyzers: analyzers.slice(0, 3).reverse(),
      }),
    );
    expect(loadMeshcoreObserverSettings().analyzers).toEqual([
      ...analyzers.slice(0, 3).reverse(),
      ...analyzers.slice(3),
    ]);

    // Older build dropdown deselects a visible analyzer -> conflicting rewrite; retain overflow
    // storage but do not reactivate it in the restored selection.
    localStorage.setItem(
      MESHCORE_OBSERVER_STORAGE_KEY,
      JSON.stringify({
        enabled: true,
        topicPrefix: 'meshcore/DEN',
        analyzers: [analyzers[1], analyzers[2]],
      }),
    );
    expect(loadMeshcoreObserverSettings().analyzers).toEqual([analyzers[1], analyzers[2]]);
    expect(localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY)).toBe(overflowBefore);
  });

  it('excludes overflow owned by another profile while keeping it available to its owner', () => {
    setMeshProfileState({ activeProfileId: 'home' });
    const analyzers = MESHCORE_OBSERVER_ANALYZERS.map(({ id }) => id);
    const home = { enabled: true, topicPrefix: 'meshcore/DEN', analyzers: analyzers.slice(0, 5) };
    saveMeshcoreObserverSettings(home);

    setMeshProfileState({ activeProfileId: 'travel' });
    expect(loadMeshcoreObserverSettings().analyzers).toEqual(analyzers.slice(0, 3));
    expect(loadMeshcoreObserverSettings('home').analyzers).toEqual(analyzers.slice(0, 5));

    setMeshProfileState({ activeProfileId: 'home' });
    expect(loadMeshcoreObserverSettings()).toEqual(home);
  });

  it('ignores overflow from an interrupted paired save when the token differs', () => {
    setMeshProfileState({ activeProfileId: 'home' });
    const analyzers = MESHCORE_OBSERVER_ANALYZERS.map(({ id }) => id);
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/DEN',
      analyzers: analyzers.slice(0, 5),
    });

    // Simulate a crash after the main write: same base selection, fresh token, stale overflow.
    const main = JSON.parse(localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY)!) as Record<
      string,
      unknown
    >;
    localStorage.setItem(
      MESHCORE_OBSERVER_STORAGE_KEY,
      JSON.stringify({ ...main, saveToken: 'newer-save' }),
    );
    expect(loadMeshcoreObserverSettings().analyzers).toEqual(analyzers.slice(0, 3));
  });

  it('rolls back both keys and reports failure when the overflow write fails', () => {
    setMeshProfileState({ activeProfileId: 'home' });
    const analyzers = MESHCORE_OBSERVER_ANALYZERS.map(({ id }) => id);
    const initial = {
      enabled: true,
      topicPrefix: 'meshcore/DEN',
      analyzers: analyzers.slice(0, 4),
    };
    saveMeshcoreObserverSettings(initial);
    const mainBefore = localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY);
    const overflowBefore = localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY);
    const heard = vi.fn();
    window.addEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, heard);
    const setItem = vi.spyOn(localStorage, 'setItem');
    const original = setItem.getMockImplementation();
    setItem.mockImplementation((key: string, value: string) => {
      if (key === MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY) throw new Error('quota');
      if (original) original.call(localStorage, key, value);
      else Storage.prototype.setItem.call(localStorage, key, value);
    });
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});

    expect(
      saveMeshcoreObserverSettings({
        enabled: true,
        topicPrefix: 'meshcore/DEN',
        analyzers: analyzers.slice(0, 6),
      }),
    ).toBe(false);
    window.removeEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, heard);

    expect(heard).not.toHaveBeenCalled();
    expect(localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY)).toBe(mainBefore);
    expect(localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY)).toBe(overflowBefore);
    expect(debug).toHaveBeenCalled();
  });

  it('is ready only with an area and at least one analyzer', () => {
    expect(meshcoreObserverReady({ ...OFF, topicPrefix: 'meshcore/DEN' })).toBe(false);
    expect(meshcoreObserverReady({ ...OFF, analyzers: ['waev'] })).toBe(false);
    expect(
      meshcoreObserverReady({ ...OFF, topicPrefix: 'meshcore/test', analyzers: ['waev'] }),
    ).toBe(true);
  });

  it('offers every preset that signs in with the radio key, and no other', () => {
    expect(new Set(MESHCORE_OBSERVER_ANALYZERS.map((a) => a.preset))).toEqual(
      new Set(DEVICE_SIGNING_MESHCORE_PRESETS),
    );
    expect(new Set(MESHCORE_OBSERVER_ANALYZERS.map((a) => a.id)).size).toBe(
      MESHCORE_OBSERVER_ANALYZERS.length,
    );
  });

  it.each(MESHCORE_OBSERVER_ANALYZERS.map((a) => [a.id, a] as const))(
    'connects %s over verified TLS to its own host',
    (_id, analyzer) => {
      expect(meshcoreObserverMqttSettings(analyzer, 'meshcore/DEN')).toMatchObject({
        server: analyzer.server,
        wsPath: deviceSigningWsPathForHost(analyzer.server),
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        tlsInsecure: false,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: false,
      });
    },
  );
});
