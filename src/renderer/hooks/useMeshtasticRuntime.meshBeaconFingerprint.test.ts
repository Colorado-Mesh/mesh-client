import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  ensureOfflineProtocolIdentities,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../lib/offlineProtocolIdentities';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { setModuleConfigs, useDeviceStore } from '../stores/deviceStore';
import { resetMeshBeaconStoreForTests, useMeshBeaconStore } from '../stores/meshBeaconStore';

const SELF = 0x11223344;

describe('useMeshtasticRuntime own Mesh Beacon fingerprint', () => {
  beforeEach(() => {
    localStorage.clear();
    ensureOfflineProtocolIdentities();
    resetMeshBeaconStoreForTests();
    useDeviceStore.setState({ devices: {} });
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ meshtasticLastRfSelfNodeId: String(SELF) }),
    );
  });

  it('remembers the live MeshBeacon broadcast config for own-node text badges', async () => {
    setModuleConfigs(OFFLINE_MESHTASTIC_IDENTITY_ID, {
      meshBeacon: {
        flags: 2,
        broadcastMessage: 'coloradomesh.org',
        broadcastIntervalSecs: 3600,
      },
    });
    renderHook(() => useMeshtasticRuntime());
    await waitFor(() => {
      expect(useMeshBeaconStore.getState().fingerprints[SELF]).toMatchObject({
        nodeNum: SELF,
        message: 'coloradomesh.org',
        channelIndices: [0],
        intervalSecs: 3600,
      });
    });
  });
});
