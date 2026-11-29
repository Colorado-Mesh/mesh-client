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
  rebindMqttForMeshProfileSwitch: vi.fn().mockResolvedValue(undefined),
}));

import { hydrateIdentityStoresFromDb } from '../hydrateIdentityStoresFromDb';
import { rebindMqttForMeshProfileSwitch } from './meshProfileMqtt';
import { setMeshProfileState } from './meshProfileStore';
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
    expect(rebindMqttForMeshProfileSwitch).not.toHaveBeenCalled();
    expect(window.electronAPI.meshProfiles.setActive).not.toHaveBeenCalled();
  });

  it('rebinds MQTT from an explicit fromProfileId after archive already activated next', async () => {
    // Main archive wrote travel as active; reload mirrored that into the store.
    setMeshProfileState({ activeProfileId: 'travel' });
    await switchMeshProfile('travel', { fromProfileId: 'home' });
    expect(rebindMqttForMeshProfileSwitch).toHaveBeenCalledWith('home', 'travel');
    expect(window.electronAPI.meshProfiles.setActive).toHaveBeenCalledWith('travel');
    expect(hydrateIdentityStoresFromDb).toHaveBeenCalled();
  });
});
