import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { addIdentity, useIdentityStore } from '../stores/identityStore';
import { useLocalApiBridge } from './useLocalApiBridge';

describe('useLocalApiBridge focus report', () => {
  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    vi.mocked(window.electronAPI.localApi.reportFocus).mockClear();
  });

  it('reports the focused identity and its protocol to main', () => {
    addIdentity({
      id: 'id-mc-local-api',
      protocol: meshcoreProtocol,
      signature: 'meshcore:local-api',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    renderHook(() => {
      useLocalApiBridge('id-mc-local-api');
    });
    expect(window.electronAPI.localApi.reportFocus).toHaveBeenLastCalledWith({
      identityId: 'id-mc-local-api',
      protocol: 'meshcore',
    });
  });

  it('reports no focus when there is no identity record yet', () => {
    renderHook(() => {
      useLocalApiBridge('id-not-registered');
    });
    expect(window.electronAPI.localApi.reportFocus).toHaveBeenLastCalledWith(null);
  });
});
