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

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import { addIdentity, getIdentity, useIdentityStore } from '../../stores/identityStore';
import { hydrateIdentityStoresFromDb } from '../hydrateIdentityStoresFromDb';
import {
  ensureOfflineProtocolIdentities,
  getOfflineIdentityIdForProtocol,
} from '../offlineProtocolIdentities';
import {
  launchMqttAfterMeshProfileSwitch,
  prepareMqttForMeshProfileSwitch,
} from './meshProfileMqtt';
import { setMeshProfileState } from './meshProfileStore';
import {
  disconnectRfAndClearChannelsForMeshProfileSwitch,
  notifyMeshProfileHistoryIdentity,
} from './meshProfileSwitchTeardown';
import {
  bootstrapMeshProfiles,
  switchMeshProfile,
  whenMeshProfilesBootstrapped,
} from './switchMeshProfile';

describe('switchMeshProfile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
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

  it('runs a later switch only after the in-flight one, including an explicit archive from id', async () => {
    let releaseFirst!: () => void;
    vi.mocked(prepareMqttForMeshProfileSwitch).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        }),
    );
    const first = switchMeshProfile('travel');
    await Promise.resolve();
    const archived = switchMeshProfile('home', { fromProfileId: 'travel' });
    expect(prepareMqttForMeshProfileSwitch).toHaveBeenCalledTimes(1);
    expect(prepareMqttForMeshProfileSwitch).toHaveBeenCalledWith('home', 'travel');
    releaseFirst();
    await first;
    await archived;
    expect(prepareMqttForMeshProfileSwitch).toHaveBeenNthCalledWith(2, 'travel', 'home');
    expect(window.electronAPI.meshProfiles.setActive).toHaveBeenLastCalledWith('home');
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

  it.each(['meshtastic', 'meshcore'] as const)(
    'shows the new profile after a radio made the %s identity of the old one active',
    async (protocol) => {
      const idOf = (profileId: string) => meshProfileMtMcIdentityIds(profileId)[protocol];
      ensureOfflineProtocolIdentities();
      addIdentity({ ...getIdentity(idOf('home'))!, id: idOf('travel') });
      useIdentityStore.setState({ activeIdentityId: idOf('home') });

      await switchMeshProfile('travel');
      expect(useIdentityStore.getState().activeIdentityId).toBe(idOf('travel'));

      await switchMeshProfile('home');
      expect(useIdentityStore.getState().activeIdentityId).toBe(idOf('home'));
    },
  );

  it('leaves the active identity of a protocol without mesh profiles', async () => {
    const meshcomId = getOfflineIdentityIdForProtocol('meshcom');
    ensureOfflineProtocolIdentities();
    useIdentityStore.setState({ activeIdentityId: meshcomId });

    await switchMeshProfile('travel');

    expect(useIdentityStore.getState().activeIdentityId).toBe(meshcomId);
  });
});

describe('bootstrapMeshProfiles', () => {
  const profiles = [
    { id: 'home', name: 'Home', notes: '', archived: false, createdAt: 1 },
    { id: 'travel', name: 'Travel', notes: '', archived: false, createdAt: 1 },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
    vi.mocked(window.electronAPI.meshProfiles.list).mockResolvedValue(profiles);
  });

  it('rebinds runtime history identities to an active travel profile at launch', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({
      'meshProfiles.activeId': 'travel',
    });
    await bootstrapMeshProfiles();
    const travel = meshProfileMtMcIdentityIds('travel');
    expect(hydrateIdentityStoresFromDb).toHaveBeenCalledWith(
      'meshcore',
      travel.meshcore,
      expect.objectContaining({ messages: true, nodes: true }),
    );
    expect(notifyMeshProfileHistoryIdentity).toHaveBeenCalledWith(travel);
    // Stores hold the profile's history before the runtimes point ingest at it.
    const hydrateOrder = vi.mocked(hydrateIdentityStoresFromDb).mock.invocationCallOrder.at(-1);
    const notifyOrder = vi.mocked(notifyMeshProfileHistoryIdentity).mock.invocationCallOrder[0];
    expect(hydrateOrder).toBeLessThan(notifyOrder);
    await expect(whenMeshProfilesBootstrapped()).resolves.toBeUndefined();
  });

  it('hydrates Meshtastic and MeshCore travel stores concurrently at launch', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({
      'meshProfiles.activeId': 'travel',
    });
    let releaseMt!: () => void;
    const mtGate = new Promise<void>((resolve) => {
      releaseMt = resolve;
    });
    vi.mocked(hydrateIdentityStoresFromDb).mockImplementation((protocol) => {
      if (protocol === 'meshtastic') return mtGate;
      return Promise.resolve();
    });

    const bootPromise = bootstrapMeshProfiles();
    await vi.waitFor(() => {
      expect(hydrateIdentityStoresFromDb).toHaveBeenCalledTimes(2);
    });
    expect(notifyMeshProfileHistoryIdentity).not.toHaveBeenCalled();

    releaseMt();
    await bootPromise;
    expect(notifyMeshProfileHistoryIdentity).toHaveBeenCalledTimes(1);
  });

  it('leaves Home on the offline identities the runtimes already use', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({
      'meshProfiles.activeId': 'home',
    });
    await bootstrapMeshProfiles();
    expect(notifyMeshProfileHistoryIdentity).not.toHaveBeenCalled();
    await expect(whenMeshProfilesBootstrapped()).resolves.toBeUndefined();
  });
});
