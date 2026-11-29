// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../hydrateIdentityStoresFromDb', () => ({
  hydrateIdentityStoresFromDb: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../meshcoreRoomSession', () => ({
  meshcoreCancelAllRoomLogins: vi.fn(),
}));

vi.mock('./ensureMeshProfileIdentities', () => ({
  ensureMeshProfileIdentitiesForProfile: vi.fn(),
}));

vi.mock('./meshProfileMqtt', () => ({
  prepareMqttForMeshProfileSwitch: vi.fn().mockResolvedValue(undefined),
  launchMqttAfterMeshProfileSwitch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./meshProfileSwitchTeardown', () => ({
  disconnectRfAndClearChannelsForMeshProfileSwitch: vi.fn().mockResolvedValue(undefined),
  notifyMeshProfileHistoryIdentity: vi.fn(),
}));

import { hydrateIdentityStoresFromDb } from '../hydrateIdentityStoresFromDb';
import {
  launchMqttAfterMeshProfileSwitch,
  prepareMqttForMeshProfileSwitch,
} from './meshProfileMqtt';
import { setMeshProfileState } from './meshProfileStore';
import {
  disconnectRfAndClearChannelsForMeshProfileSwitch,
  notifyMeshProfileHistoryIdentity,
} from './meshProfileSwitchTeardown';
import { switchMeshProfile } from './switchMeshProfile';

describe('switchMeshProfile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMeshProfileState({
      profiles: [
        { id: 'home', name: 'Home', notes: '', archived: false, createdAt: 1 },
        { id: 'travel', name: 'Travel', notes: '', archived: false, createdAt: 1 },
      ],
      activeProfileId: 'home',
      loaded: true,
    });
    vi.mocked(window.electronAPI.meshProfiles.setActive).mockClear();
    vi.mocked(window.electronAPI.meshProfiles.setActive).mockResolvedValue(undefined);
  });

  it('no-ops when the store already has nextId active', async () => {
    await switchMeshProfile('home');
    expect(prepareMqttForMeshProfileSwitch).not.toHaveBeenCalled();
    expect(window.electronAPI.meshProfiles.setActive).not.toHaveBeenCalled();
  });

  it('rebinds MQTT from an explicit fromProfileId after archive already activated next', async () => {
    // Main archive wrote travel as active; reload mirrored that into the store.
    setMeshProfileState({ activeProfileId: 'travel' });
    await switchMeshProfile('travel', { fromProfileId: 'home' });
    expect(prepareMqttForMeshProfileSwitch).toHaveBeenCalledWith('home', 'travel');
    expect(disconnectRfAndClearChannelsForMeshProfileSwitch).toHaveBeenCalled();
    expect(window.electronAPI.meshProfiles.setActive).toHaveBeenCalledWith('travel');
    expect(hydrateIdentityStoresFromDb).toHaveBeenCalled();
    expect(notifyMeshProfileHistoryIdentity).toHaveBeenCalledWith({
      meshtastic: expect.any(String),
      meshcore: expect.any(String),
    });
    expect(launchMqttAfterMeshProfileSwitch).toHaveBeenCalled();
    // Identity notify must happen before MQTT reconnect.
    const notifyOrder = vi.mocked(notifyMeshProfileHistoryIdentity).mock.invocationCallOrder[0];
    const launchOrder = vi.mocked(launchMqttAfterMeshProfileSwitch).mock.invocationCallOrder[0];
    expect(notifyOrder).toBeLessThan(launchOrder);
  });
});
