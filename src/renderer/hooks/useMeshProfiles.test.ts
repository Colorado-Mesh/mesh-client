import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshProfileRecord } from '@/shared/hobbyistGapsContracts';

import {
  isMeshcoreLocallyDeletedContact,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../lib/meshcoreLocallyDeletedContacts';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { useMeshProfiles } from './useMeshProfiles';

const DELETED = 0x11;

/** Cold start: wipe memory, keep storage. */
function restart(): void {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '');
  const saved = keys.map((key) => [key, localStorage.getItem(key) ?? '']);
  resetMeshcoreLocallyDeletedContactsForTests();
  for (const [key, value] of saved) localStorage.setItem(key, value);
}

function deletedOn(activeProfileId: string): boolean {
  setMeshProfileState({ activeProfileId });
  return isMeshcoreLocallyDeletedContact(DELETED);
}

describe('useMeshProfiles', () => {
  const { meshProfiles, appSettings } = window.electronAPI;
  let profiles: MeshProfileRecord[];

  beforeEach(() => {
    localStorage.clear();
    resetMeshcoreLocallyDeletedContactsForTests();
    profiles = [
      { id: 'home', name: 'Home', createdAt: 1 },
      { id: 'older', name: 'Older', createdAt: 2 },
    ];
    setMeshProfileState({ profiles, activeProfileId: 'home', loaded: true });
    vi.mocked(appSettings.getAll).mockResolvedValue({ 'meshProfiles.activeId': 'home' });
    vi.mocked(meshProfiles.list).mockImplementation(() => Promise.resolve([...profiles]));
    vi.mocked(meshProfiles.create).mockImplementation((name) => {
      const profile = { id: 'new', name, createdAt: 3 };
      profiles.push(profile);
      return Promise.resolve(profile);
    });
  });

  afterEach(() => {
    vi.mocked(appSettings.getAll).mockResolvedValue({});
    vi.mocked(meshProfiles.list).mockResolvedValue([]);
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
    resetMeshcoreLocallyDeletedContactsForTests();
  });

  it('starts a new profile without the contacts deleted before profiles had their own set', async () => {
    localStorage.setItem('mesh-client:meshcoreLocallyDeletedContacts', JSON.stringify([DELETED]));
    const { result, unmount } = renderHook(() => useMeshProfiles());

    await act(() => result.current.createProfile('New'));

    expect(result.current.profiles.map((p) => p.id)).toEqual(['home', 'older', 'new']);
    unmount();
    const deleted = () => ({
      home: deletedOn('home'),
      older: deletedOn('older'),
      new: deletedOn('new'),
    });
    expect(deleted()).toEqual({ home: true, older: true, new: false });
    restart();
    expect(deleted()).toEqual({ home: true, older: true, new: false });
  });
});
