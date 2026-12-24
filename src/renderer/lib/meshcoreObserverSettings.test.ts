import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEVICE_SIGNING_MESHCORE_PRESETS } from './meshcoreMqttPresets';
import {
  isMeshcoreObserverEnabled,
  MESHCORE_OBSERVER_CHANGED_EVENT,
  MESHCORE_OBSERVER_STORAGE_KEY,
} from './meshcoreObserverFlags';
import {
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  meshcoreObserverMqttSettings,
  meshcoreObserverReady,
  saveMeshcoreObserverSettings,
} from './meshcoreObserverSettings';

const OFF = { enabled: false, topicPrefix: '', analyzers: [] };

describe('meshcoreObserverSettings', () => {
  afterEach(() => {
    localStorage.removeItem(MESHCORE_OBSERVER_STORAGE_KEY);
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
