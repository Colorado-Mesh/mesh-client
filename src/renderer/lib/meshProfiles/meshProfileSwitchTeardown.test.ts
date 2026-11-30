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
import { registerMeshcoreSession } from '@/renderer/lib/sessions/meshcoreSession';
import { registerMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';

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

  it('latches explicit disconnect on both runtimes before the RF teardown', async () => {
    const order: string[] = [];
    const fakeSession = (name: string) =>
      ({
        latchExplicitDisconnect: vi.fn(() => {
          order.push(`${name}:latch`);
          return true;
        }),
        finalizeDriverDisconnect: vi.fn(async (opts?: { disconnectDriver?: boolean }) => {
          await Promise.resolve();
          order.push(`${name}:finalize:${String(opts?.disconnectDriver)}`);
        }),
      }) as unknown;
    registerMeshtasticSession(fakeSession('mt') as Parameters<typeof registerMeshtasticSession>[0]);
    registerMeshcoreSession(fakeSession('mc') as Parameters<typeof registerMeshcoreSession>[0]);
    vi.mocked(connectionDriver.disconnect).mockImplementation(async (id: string) => {
      await Promise.resolve();
      order.push(`driver:${id}`);
    });
    useIdentityStore.setState({
      identities: {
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
    try {
      await disconnectRfAndClearChannelsForMeshProfileSwitch();
    } finally {
      registerMeshtasticSession(null);
      registerMeshcoreSession(null);
    }
    // A user-style disconnect: the loss handlers see the latch and do not reconnect.
    expect(order.indexOf('mt:latch')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('mc:latch')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('mt:latch')).toBeLessThan(order.indexOf('mt:finalize:true'));
    expect(order.indexOf('mc:latch')).toBeLessThan(order.indexOf('mc:finalize:true'));
    expect(order.indexOf('mc:finalize:true')).toBeLessThan(order.indexOf('driver:meshcore:a'));
  });
});
