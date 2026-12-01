// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const order: string[] = [];

vi.mock('../mqttAutoLaunch', () => ({
  shouldAutoLaunchMeshcoreMqttAtStartup: () => true,
  tryAutoLaunchMqtt: vi.fn(async (prot: string) => {
    await Promise.resolve();
    order.push(`mqtt:${prot}`);
  }),
}));

vi.mock('../meshtasticMqttLiveIngest', () => ({
  shouldAutoLaunchMeshtasticMqtt: () => true,
}));

vi.mock('../storedMeshProtocol', () => ({
  getStoredMeshProtocol: () => 'meshtastic',
}));

vi.mock('../hydrateIdentityStoresFromDb', () => ({
  hydrateIdentityStoresFromDb: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./meshProfileSwitchTeardown', () => ({
  disconnectRfAndClearChannelsForMeshProfileSwitch: vi.fn().mockResolvedValue(undefined),
  notifyMeshProfileHistoryIdentity: vi.fn(() => {
    order.push('rebind');
  }),
}));

import { tryAutoLaunchMqtt } from '../mqttAutoLaunch';
import { setMeshProfileState } from './meshProfileStore';
import { autoLaunchMqttAtStartup } from './startupMqttAutoLaunch';
import { bootstrapMeshProfiles } from './switchMeshProfile';

describe('autoLaunchMqttAtStartup', () => {
  beforeEach(() => {
    order.length = 0;
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  it('starts MQTT only after launch has bound the runtimes to the active travel profile', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        meshProfiles: {
          list: vi.fn().mockResolvedValue([
            { id: 'home', name: 'Home', notes: '', archived: false, createdAt: 1 },
            { id: 'travel', name: 'Travel', notes: '', archived: false, createdAt: 1 },
          ]),
        },
        appSettings: {
          getAll: vi.fn().mockResolvedValue({ 'meshProfiles.activeId': 'travel' }),
        },
      },
    });
    // App starts both on mount; the launch must not race ahead of the profile rebind.
    const launch = autoLaunchMqttAtStartup(() => false);
    const bootstrap = bootstrapMeshProfiles();
    await Promise.all([launch, bootstrap]);
    await vi.waitFor(() => {
      expect(vi.mocked(tryAutoLaunchMqtt)).toHaveBeenCalled();
      expect(order).toContain('mqtt:meshtastic');
    });
    expect(order[0]).toBe('rebind');
  });

  it('starts nothing when the effect was cleaned up before the bootstrap finished', async () => {
    vi.mocked(tryAutoLaunchMqtt).mockClear();
    await autoLaunchMqttAtStartup(() => true);
    expect(tryAutoLaunchMqtt).not.toHaveBeenCalled();
  });
});
