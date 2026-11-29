// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getDevice, useDeviceStore } from '@/renderer/stores/deviceStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';

vi.mock('@/renderer/lib/drivers/ConnectionDriver', () => ({
  connectionDriver: {
    disconnect: vi.fn().mockResolvedValue(undefined),
  },
}));

import { connectionDriver } from '@/renderer/lib/drivers/ConnectionDriver';
import { meshcoreProtocol } from '@/renderer/lib/protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '@/renderer/lib/protocols/MeshtasticProtocol';

import {
  clearChannelUiForIdentity,
  disconnectRfAndClearChannelsForMeshProfileSwitch,
} from './meshProfileSwitchTeardown';

describe('meshProfileSwitchTeardown', () => {
  beforeEach(() => {
    useDeviceStore.setState({ devices: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    vi.mocked(connectionDriver.disconnect).mockClear();
  });

  it('clears Meshtastic and MeshCore channel UI for an identity', () => {
    useDeviceStore.setState({
      devices: {
        'meshcore:a': {
          ...getDevice('meshcore:a'),
          channels: [{ index: 0, name: 'Public' }],
          channelConfigs: [
            {
              index: 0,
              name: 'Public',
              role: 0,
              psk: new Uint8Array(16),
              uplinkEnabled: true,
              downlinkEnabled: true,
              positionPrecision: 0,
            },
          ],
          meshcoreChannels: [{ index: 0, name: 'Public', key: new Uint8Array(16) }],
        },
      },
    });
    clearChannelUiForIdentity('meshcore:a');
    expect(useDeviceStore.getState().devices['meshcore:a'].channels).toEqual([]);
    expect(useDeviceStore.getState().devices['meshcore:a'].channelConfigs).toEqual([]);
    expect(useDeviceStore.getState().devices['meshcore:a'].meshcoreChannels).toEqual([]);
  });

  it('disconnects MT/MC RF and clears channels so prior-profile slots do not leak', async () => {
    useIdentityStore.setState({
      identities: {
        'meshtastic:a': {
          id: 'meshtastic:a',
          protocol: meshtasticProtocol,
          signature: 'meshtastic:1',
          transports: [],
          createdAt: 1,
          lastSeenAt: 1,
        },
        'meshcore:a': {
          id: 'meshcore:a',
          protocol: meshcoreProtocol,
          signature: 'meshcore:pk:' + 'a'.repeat(64),
          transports: [],
          createdAt: 1,
          lastSeenAt: 1,
        },
      },
      activeIdentityId: 'meshcore:a',
    });
    useDeviceStore.setState({
      devices: {
        'meshtastic:a': {
          ...getDevice('meshtastic:a'),
          channels: [{ index: 0, name: 'Boulder' }],
          channelConfigs: [
            {
              index: 0,
              name: 'Boulder',
              role: 0,
              psk: new Uint8Array(16),
              uplinkEnabled: true,
              downlinkEnabled: true,
              positionPrecision: 0,
            },
          ],
        },
        'meshcore:a': {
          ...getDevice('meshcore:a'),
          meshcoreChannels: [{ index: 1, name: 'health', key: new Uint8Array(16) }],
        },
      },
    });
    await disconnectRfAndClearChannelsForMeshProfileSwitch();
    expect(connectionDriver.disconnect).toHaveBeenCalledWith('meshtastic:a');
    expect(connectionDriver.disconnect).toHaveBeenCalledWith('meshcore:a');
    expect(useDeviceStore.getState().devices['meshtastic:a'].channels).toEqual([]);
    expect(useDeviceStore.getState().devices['meshcore:a'].meshcoreChannels).toEqual([]);
  });
});
