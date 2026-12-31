/**
 * Two protocols on one USB port, through the real ConnectionDriver and serial claim.
 *
 * A connect runs createDevice inside the driver lifecycle lock, and createDevice takes the
 * cross-protocol serial claim. The claim asks the protocol that holds the port to release it;
 * each runtime's releaseHold ends in connectionDriver.disconnect (finalizeDriverDisconnect with
 * disconnectDriver), which needs that same lock. These tests stand in for the runtimes at
 * exactly that boundary: releaseHold calls connectionDriver.disconnect for the holder.
 */
import type { Connection } from '@liamcottle/meshcore.js';
import type { MeshDevice } from '@meshtastic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionStore } from '../../stores/connectionStore';
import { useIdentityStore } from '../../stores/identityStore';
import { meshcoreProtocol } from '../protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import { runSerialClaimPeerRelease } from '../serialClaimPeerRelease';
import {
  registerMeshcoreSerialDisconnectTarget,
  registerMeshtasticSerialDisconnectTarget,
} from '../serialDisconnectRouter';
import { withExclusiveSerialPortClaim } from '../serialPortClaim';
import type { IdentityId, MeshProtocol } from '../types';
import { connectionDriver } from './ConnectionDriver';

const SETTLE_MS = 2_000;

function fakeUsbPort(): SerialPort {
  return {
    readable: null,
    writable: null,
    close: vi.fn(async () => {}),
    getInfo: () => ({ usbVendorId: 0x2886, usbProductId: 0x1667 }),
  } as unknown as SerialPort;
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    promise.then(
      () => 'settled' as const,
      () => 'settled' as const,
    ),
    new Promise<'hung'>((resolve) => {
      timer = setTimeout(() => {
        resolve('hung');
      }, ms);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  return outcome === 'settled';
}

/**
 * Register `holder` as holding `port`; its releaseHold disconnects its driver identity.
 * @param disconnects how many disconnects of that identity run at once during the release
 *   (a second one stands in for a Disconnect click or link-loss handler racing the release).
 */
function registerHolder(
  holder: MeshProtocol,
  port: SerialPort,
  identityId: IdentityId,
  disconnects = 1,
): void {
  let held = true;
  const target = {
    isSerialConnected: () => held,
    getOpenSerialPort: () => (held ? port : null),
    onDisconnected: () => {},
    releaseHold: async () => {
      await Promise.all(
        Array.from({ length: disconnects }, () => connectionDriver.disconnect(identityId)),
      );
      held = false;
    },
  };
  if (holder === 'meshtastic') registerMeshtasticSerialDisconnectTarget(target);
  else registerMeshcoreSerialDisconnectTarget(target);
}

describe('ConnectionDriver with two protocols on one USB port', () => {
  afterEach(async () => {
    registerMeshtasticSerialDisconnectTarget(null);
    registerMeshcoreSerialDisconnectTarget(null);
    // Remove identities while destroyDevice is still spied, so cleanup never hits the fake handles.
    for (const id of Object.keys(useIdentityStore.getState().identities)) {
      await connectionDriver.removeIdentity(id).catch(() => {});
    }
    vi.restoreAllMocks();
    useConnectionStore.setState({ connections: {} });
  });

  it('connects MeshCore while a configuring Meshtastic session holds the same port', async () => {
    const port = fakeUsbPort();
    const meshtasticHandle = { kind: 'meshtastic-device' } as unknown as MeshDevice;
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue(meshtasticHandle);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const meshtasticDestroy = vi
      .spyOn(meshtasticProtocol, 'destroyDevice')
      .mockResolvedValue(undefined);
    const meshtastic = await connectionDriver.connect('meshtastic', {
      type: 'serial',
      portSignature: 'deadlock-mt',
    });
    registerHolder('meshtastic', port, meshtastic.identityId);

    const meshcoreHandle = { kind: 'meshcore-connection' } as unknown as Connection;
    vi.spyOn(meshcoreProtocol, 'createDevice').mockImplementation(() =>
      withExclusiveSerialPortClaim('meshcore', port, () => Promise.resolve(meshcoreHandle)),
    );
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const meshcoreConnect = connectionDriver.connect(
      'meshcore',
      { type: 'serial', portSignature: 'deadlock-mc' },
      { skipDiscoverSelf: true },
    );
    expect(await settlesWithin(meshcoreConnect, SETTLE_MS)).toBe(true);
    await expect(meshcoreConnect).resolves.toMatchObject({ identityId: expect.any(String) });
    expect(meshtasticDestroy).toHaveBeenCalledTimes(1);
    expect(meshtasticDestroy).toHaveBeenCalledWith(meshtasticHandle);
    expect(connectionDriver.getHandle(meshtastic.identityId)).toBeNull();
  });

  it('destroys the holder device once when two disconnects race during the release', async () => {
    const port = fakeUsbPort();
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({} as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const meshtasticDestroy = vi
      .spyOn(meshtasticProtocol, 'destroyDevice')
      .mockImplementation(async () => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 10);
        });
      });
    const meshtastic = await connectionDriver.connect('meshtastic', {
      type: 'serial',
      portSignature: 'race-mt',
    });
    registerHolder('meshtastic', port, meshtastic.identityId, 2);

    vi.spyOn(meshcoreProtocol, 'createDevice').mockImplementation(() =>
      withExclusiveSerialPortClaim('meshcore', port, () =>
        Promise.resolve({} as unknown as Connection),
      ),
    );
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const meshcoreConnect = connectionDriver.connect(
      'meshcore',
      { type: 'serial', portSignature: 'race-mc' },
      { skipDiscoverSelf: true },
    );
    expect(await settlesWithin(meshcoreConnect, SETTLE_MS)).toBe(true);
    expect(meshtasticDestroy).toHaveBeenCalledTimes(1);
  });

  it('runs the queued disconnects of the asked protocol before their turn, and only those', async () => {
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({} as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValue({} as unknown as Connection);
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    const meshtasticDestroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue();
    const meshcoreDestroy = vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue();
    const params = { type: 'serial', portSignature: 'queued' } as const;
    const meshtastic = await connectionDriver.connect('meshtastic', params);
    const meshcore = await connectionDriver.connect('meshcore', params, { skipDiscoverSelf: true });
    // Another connect has its turn.
    let endOther!: (device: MeshDevice) => void;
    vi.mocked(meshtasticProtocol.createDevice).mockReturnValueOnce(
      new Promise((resolve) => {
        endOther = resolve;
      }),
    );
    const other = connectionDriver.connect('meshtastic', { type: 'http', host: '10.0.0.9' });
    const queued = [
      connectionDriver.disconnect(meshtastic.identityId),
      connectionDriver.disconnect(meshcore.identityId),
    ];

    expect(await connectionDriver.runQueuedDisconnects('meshtastic')).toBe(true);
    expect(meshtasticDestroy).toHaveBeenCalledTimes(1);
    expect(meshcoreDestroy).not.toHaveBeenCalled();

    endOther({} as unknown as MeshDevice);
    await Promise.all([other, ...queued]);
    expect(meshcoreDestroy).toHaveBeenCalledTimes(1);
    expect(await connectionDriver.runQueuedDisconnects('meshtastic')).toBe(false);
  });

  it('makes a second disconnect during a release wait for the teardown already in flight', async () => {
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({} as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    let finishDestroy: (() => void) | undefined;
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDestroy = resolve;
        }),
    );
    const meshtastic = await connectionDriver.connect('meshtastic', {
      type: 'serial',
      portSignature: 'wait-mt',
    });
    const events: string[] = [];
    await runSerialClaimPeerRelease('meshtastic', async () => {
      const first = connectionDriver
        .disconnect(meshtastic.identityId)
        .then(() => events.push('first'));
      await vi.waitFor(() => {
        expect(destroy).toHaveBeenCalledTimes(1);
      });
      const second = connectionDriver
        .disconnect(meshtastic.identityId)
        .then(() => events.push('second'));
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
      });
      events.push('destroy-done');
      finishDestroy?.();
      await Promise.all([first, second]);
    });
    expect(events[0]).toBe('destroy-done');
    expect(events).toHaveLength(3);
    expect(destroy).toHaveBeenCalledTimes(1);

    // Once that teardown has ended, a later disconnect with no slots still marks the identity.
    useConnectionStore.setState((s) => ({
      connections: {
        ...s.connections,
        [meshtastic.identityId]: {
          ...s.connections[meshtastic.identityId],
          status: 'connecting',
        },
      },
    }));
    await connectionDriver.disconnect(meshtastic.identityId);
    expect(useConnectionStore.getState().connections[meshtastic.identityId].status).toBe(
      'disconnected',
    );
  });

  it('connects Meshtastic while a MeshCore session holds the same port', async () => {
    const port = fakeUsbPort();
    const meshcoreHandle = { kind: 'meshcore-connection' } as unknown as Connection;
    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValue(meshcoreHandle);
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    const meshcoreDestroy = vi
      .spyOn(meshcoreProtocol, 'destroyDevice')
      .mockResolvedValue(undefined);
    const meshcore = await connectionDriver.connect(
      'meshcore',
      { type: 'serial', portSignature: 'deadlock-mc2' },
      { skipDiscoverSelf: true },
    );
    registerHolder('meshcore', port, meshcore.identityId);

    const meshtasticHandle = { kind: 'meshtastic-device' } as unknown as MeshDevice;
    vi.spyOn(meshtasticProtocol, 'createDevice').mockImplementation(() =>
      withExclusiveSerialPortClaim('meshtastic', port, () => Promise.resolve(meshtasticHandle)),
    );
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const meshtasticConnect = connectionDriver.connect('meshtastic', {
      type: 'serial',
      portSignature: 'deadlock-mt2',
    });
    expect(await settlesWithin(meshtasticConnect, SETTLE_MS)).toBe(true);
    expect(meshcoreDestroy).toHaveBeenCalledTimes(1);
    expect(connectionDriver.getHandle(meshcore.identityId)).toBeNull();
  });

  it('still makes an ordinary disconnect wait for a connect that holds the lifecycle lock', async () => {
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({} as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const meshtasticDestroy = vi
      .spyOn(meshtasticProtocol, 'destroyDevice')
      .mockResolvedValue(undefined);
    const meshtastic = await connectionDriver.connect('meshtastic', {
      type: 'serial',
      portSignature: 'lock-order-mt',
    });

    vi.spyOn(meshcoreProtocol, 'createDevice').mockImplementation(async () => {
      await openGate;
      return {} as unknown as Connection;
    });
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);
    const meshcoreConnect = connectionDriver.connect(
      'meshcore',
      { type: 'serial', portSignature: 'lock-order-mc' },
      { skipDiscoverSelf: true },
    );
    await Promise.resolve();

    const disconnect = connectionDriver.disconnect(meshtastic.identityId);
    expect(await settlesWithin(disconnect, 200)).toBe(false);
    expect(meshtasticDestroy).not.toHaveBeenCalled();

    releaseOpen();
    await meshcoreConnect;
    expect(await settlesWithin(disconnect, SETTLE_MS)).toBe(true);
    expect(meshtasticDestroy).toHaveBeenCalledTimes(1);
  });
});
