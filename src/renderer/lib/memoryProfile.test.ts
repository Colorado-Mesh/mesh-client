// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from './appSettingsStorage';
import {
  CONSTRAINED_MEMORY_WORKING_SET_BYTES,
  getMemoryProfileOverride,
  memoryRelief,
  registerMemoryRelief,
  resetMemoryReliefStepsForTests,
  resolveMemoryProfile,
} from './memoryProfile';
import {
  clearNomadImageCache,
  nomadImageCacheSizeForTests,
  setNomadImageCache,
} from './nomad/nomadImageCache';
import {
  clearNomadPageCache,
  nomadPageCacheSizeForTests,
  setNomadPageCache,
} from './nomad/nomadPageCache';

describe('resolveMemoryProfile', () => {
  beforeEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  });

  it('honors app settings override', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ memoryProfileOverride: 'constrained' }),
    );
    expect(getMemoryProfileOverride()).toBe('constrained');
    expect(resolveMemoryProfile({ latestWorkingSetBytes: 0 })).toBe('constrained');
  });

  it('uses working-set bytes hint when no override', () => {
    expect(
      resolveMemoryProfile({
        latestWorkingSetBytes: CONSTRAINED_MEMORY_WORKING_SET_BYTES,
        deviceMemoryGb: 16,
      }),
    ).toBe('constrained');
    expect(
      resolveMemoryProfile({
        latestWorkingSetBytes: CONSTRAINED_MEMORY_WORKING_SET_BYTES - 1,
        deviceMemoryGb: 16,
      }),
    ).toBe('default');
  });

  it('falls back to deviceMemory soft hint when working set unknown', () => {
    expect(resolveMemoryProfile({ latestWorkingSetBytes: null, deviceMemoryGb: 4 })).toBe(
      'constrained',
    );
    expect(resolveMemoryProfile({ latestWorkingSetBytes: null, deviceMemoryGb: 8 })).toBe(
      'default',
    );
    expect(resolveMemoryProfile({ latestWorkingSetBytes: null, deviceMemoryGb: undefined })).toBe(
      'default',
    );
  });
});

describe('memoryRelief', () => {
  beforeEach(() => {
    clearNomadPageCache();
    clearNomadImageCache();
    vi.spyOn(window.electronAPI.weather, 'clearMemoryCache').mockResolvedValue({ ok: true });
    vi.spyOn(window.electronAPI.db, 'getNodes');
  });

  afterEach(() => {
    resetMemoryReliefStepsForTests();
    vi.restoreAllMocks();
  });

  it('clears Nomad caches and weather memory only', async () => {
    setNomadPageCache({ hash: 'abc1234567890', path: '/index.mu' }, { content: '<html></html>' });
    setNomadImageCache(
      { hash: 'abc1234567890', mediaPath: '/media/a.png' },
      { content_base64: 'data:image/png;base64,AA==' },
    );
    expect(nomadPageCacheSizeForTests()).toBe(1);
    expect(nomadImageCacheSizeForTests()).toBe(1);

    await memoryRelief();

    expect(nomadPageCacheSizeForTests()).toBe(0);
    expect(nomadImageCacheSizeForTests()).toBe(0);
    expect(window.electronAPI.weather.clearMemoryCache).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.getNodes).not.toHaveBeenCalled();
  });

  it('runs registered relief steps after built-ins', async () => {
    const custom = vi.fn();
    const unregister = registerMemoryRelief(custom);
    await memoryRelief();
    expect(custom).toHaveBeenCalledTimes(1);
    unregister();
  });
});
