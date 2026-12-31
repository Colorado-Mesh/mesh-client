import type { MeshDevice } from '@meshtastic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';

import { connectionDriver } from '../drivers/ConnectionDriver';
import { setMeshProfileState } from '../meshProfiles/meshProfileStore';
import { ensureOfflineProtocolIdentities } from '../offlineProtocolIdentities';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import {
  getSerialOpenHold,
  publishSerialOpenHold,
  releasePublishedSerialOpenHold,
} from '../serialPortClaim';
import type { TransportParams } from '../types';
import {
  attachConfigureFailureAction,
  isMeshtasticAttachSupersededError,
  MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE,
  releaseMeshtasticOpen,
} from './meshtasticAttachSuperseded';

describe('isMeshtasticAttachSupersededError', () => {
  it('matches the attachRfSession supersession message', () => {
    expect(isMeshtasticAttachSupersededError(new Error(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE))).toBe(
      true,
    );
  });

  it('rejects unrelated connection failures', () => {
    expect(isMeshtasticAttachSupersededError(new Error('Connection failed'))).toBe(false);
    expect(
      isMeshtasticAttachSupersededError(new Error('Reconnect superseded during configure')),
    ).toBe(false);
  });
});

describe('attachConfigureFailureAction', () => {
  it('maps stale configure rejection to superseded and current to propagate', () => {
    expect(attachConfigureFailureAction(2, 1)).toBe('superseded');
    expect(attachConfigureFailureAction(1, 1)).toBe('propagate');
  });
});

describe('releaseMeshtasticOpen', () => {
  const destroyed: unknown[] = [];
  let identityIds: Set<string>;

  beforeEach(() => {
    destroyed.length = 0;
    identityIds = new Set();
    // With a mesh profile loaded, all radios get the profile's one Meshtastic identity.
    ensureOfflineProtocolIdentities();
    setMeshProfileState({ activeProfileId: MESH_PROFILE_DEFAULT_ID, loaded: true });
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockImplementation((device) => {
      destroyed.push(device);
      return Promise.resolve();
    });
  });

  afterEach(async () => {
    for (const id of identityIds) await connectionDriver.disconnect(id);
    await releasePublishedSerialOpenHold('meshtastic');
    setMeshProfileState({ activeProfileId: null, loaded: false });
    vi.restoreAllMocks();
  });

  async function open(params: TransportParams, transport: object = { retireInbound: vi.fn() }) {
    const device = { transport, complete: vi.fn() };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValueOnce(
      device as unknown as MeshDevice,
    );
    const { identityId, transportId } = await connectionDriver.connect('meshtastic', params);
    identityIds.add(identityId);
    return { device, transportId };
  }

  function serialPort(): SerialPort {
    return { close: vi.fn().mockResolvedValue(undefined) } as unknown as SerialPort;
  }

  const tcp = { type: 'tcp', host: '10.0.0.7' } as const;
  const http = { type: 'http', host: '10.0.0.7' } as const;
  const ble = { type: 'ble', peripheralId: 'aa:aa' } as const;

  it.each([tcp, http, ble])(
    'leaves the shared $type session to a newer open of that kind',
    async (params) => {
      const own = await open(params);
      const newer = await open(params);
      expect(identityIds.size).toBe(1);

      await releaseMeshtasticOpen(own.transportId);

      expect(destroyed).toEqual([]);
      expect(connectionDriver.getSlot(own.transportId)).toBeUndefined();
      expect(connectionDriver.getSlot(newer.transportId)?.handle).toBe(newer.device);
      // It stops reading, so it does not decode what the newer one receives.
      expect(own.device.complete).toHaveBeenCalledTimes(1);
      expect(
        (own.device.transport as { retireInbound: () => void }).retireInbound,
      ).toHaveBeenCalled();
      expect(newer.device.complete).not.toHaveBeenCalled();
    },
  );

  it.each([
    { own: tcp, newer: ble },
    { own: ble, newer: tcp },
    { own: http, newer: tcp },
    { own: tcp, newer: http },
  ])(
    'closes its $own.type session when the newer open is $newer.type',
    async ({ own: ownParams, newer: newerParams }) => {
      const own = await open(ownParams);
      const newer = await open(newerParams);

      await releaseMeshtasticOpen(own.transportId);

      expect(destroyed).toEqual([own.device]);
      expect(connectionDriver.getSlot(newer.transportId)?.handle).toBe(newer.device);
    },
  );

  it('closes its session when an abandoned link of another kind is still registered', async () => {
    const own = await open(http);
    const abandoned = await open(ble);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([own.device]);
    expect(connectionDriver.getSlot(abandoned.transportId)?.handle).toBe(abandoned.device);
  });

  it('closes its session when an older link of the same kind is still registered', async () => {
    const older = await open(tcp);
    const own = await open(tcp);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([own.device]);
    expect(connectionDriver.getSlot(older.transportId)?.handle).toBe(older.device);
  });

  it('closes its session when no newer link is open', async () => {
    const own = await open(tcp);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([own.device]);
    expect(connectionDriver.getSlot(own.transportId)).toBeUndefined();
  });

  it('does nothing for a link that is already released', async () => {
    const own = await open(tcp);
    await releaseMeshtasticOpen(own.transportId);
    const newer = await open(tcp);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([own.device]);
    expect(connectionDriver.getSlot(newer.transportId)?.handle).toBe(newer.device);
  });

  it('closes its own serial port when the newer open uses another one', async () => {
    const newerPort = serialPort();
    const own = await open({ type: 'serial' }, { port: serialPort() });
    const newer = await open({ type: 'serial' }, { port: newerPort });
    publishSerialOpenHold('meshtastic', newerPort);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([own.device]);
    expect(connectionDriver.getSlot(newer.transportId)?.handle).toBe(newer.device);
    expect(getSerialOpenHold('meshtastic')).toBe(newerPort);
  });

  it('leaves a serial port open that the newer open uses too', async () => {
    const port = serialPort();
    const cancel = vi.fn().mockResolvedValue(undefined);
    const own = await open({ type: 'serial' }, { port, fromDevice: { cancel } });
    const newer = await open({ type: 'serial' }, { port });
    publishSerialOpenHold('meshtastic', port);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([]);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(connectionDriver.getSlot(newer.transportId)?.handle).toBe(newer.device);
    expect(getSerialOpenHold('meshtastic')).toBe(port);
  });

  it('gives up its serial port when the newer open is not serial', async () => {
    const port = serialPort();
    const own = await open({ type: 'serial' }, { port });
    const newer = await open(tcp);
    publishSerialOpenHold('meshtastic', port);

    await releaseMeshtasticOpen(own.transportId);

    expect(destroyed).toEqual([own.device]);
    expect(connectionDriver.getSlot(newer.transportId)?.handle).toBe(newer.device);
    expect(getSerialOpenHold('meshtastic')).toBeNull();
  });
});
