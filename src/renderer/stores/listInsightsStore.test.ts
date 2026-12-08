import { beforeEach, describe, expect, it, vi } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

const mergeAppSetting = vi.fn();
const getAppSettingsRaw = vi.fn((): string | null => null);

vi.mock('../lib/appSettingsStorage', () => ({
  getAppSettingsRaw: () => getAppSettingsRaw(),
  mergeAppSetting: (...args: unknown[]) => mergeAppSetting(...args),
}));

describe('listInsightsStore', () => {
  beforeEach(() => {
    vi.resetModules();
    mergeAppSetting.mockClear();
    getAppSettingsRaw.mockReturnValue(null);
  });

  it('defaults to a visible rail and empty collapsed map', async () => {
    const { useListInsightsStore } = await import('./listInsightsStore');
    const state = useListInsightsStore.getState();
    expect(state.railVisible).toBe(true);
    expect(state.collapsedSections).toEqual({});
  });

  it('persists rail visibility and section collapse app-wide', async () => {
    const { useListInsightsStore } = await import('./listInsightsStore');
    useListInsightsStore.getState().setRailVisible(true);
    useListInsightsStore.getState().setSectionCollapsed('fleet.status', true);
    expect(useListInsightsStore.getState().railVisible).toBe(true);
    expect(useListInsightsStore.getState().isSectionCollapsed('fleet.status')).toBe(true);
    expect(mergeAppSetting).toHaveBeenCalled();
    const last = mergeAppSetting.mock.calls.at(-1)?.[1] as {
      railVisible: boolean;
      collapsedSections: Record<string, boolean>;
      defaultsVersion: number;
    };
    expect(last.railVisible).toBe(true);
    expect(last.collapsedSections['fleet.status']).toBe(true);
    expect(last.defaultsVersion).toBe(3);
  });

  it('migrates pre-v3 hidden-rail prefs back to visible once', async () => {
    getAppSettingsRaw.mockReturnValue(
      JSON.stringify({
        listInsights: {
          railVisible: false,
          collapsedSections: { 'fleet.status': true },
          defaultsVersion: 2,
        },
      }),
    );
    const { useListInsightsStore } = await import('./listInsightsStore');
    expect(useListInsightsStore.getState().railVisible).toBe(true);
    expect(useListInsightsStore.getState().isSectionCollapsed('fleet.status')).toBe(true);
    expect(mergeAppSetting).toHaveBeenCalled();
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'shares collapsed section state for protocol %s (section id is protocol-agnostic)',
    async () => {
      const { useListInsightsStore } = await import('./listInsightsStore');
      useListInsightsStore.getState().setSectionCollapsed('fleet.battery', true);
      expect(useListInsightsStore.getState().isSectionCollapsed('fleet.battery')).toBe(true);
    },
  );

  it('falls back when stored JSON is malformed', async () => {
    getAppSettingsRaw.mockReturnValue(JSON.stringify({ listInsights: 'nope' }));
    const { useListInsightsStore } = await import('./listInsightsStore');
    expect(useListInsightsStore.getState().railVisible).toBe(true);
  });
});
