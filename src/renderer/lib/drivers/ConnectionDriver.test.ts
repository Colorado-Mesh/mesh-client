import type { Connection } from '@liamcottle/meshcore.js';
import type { MeshDevice } from '@meshtastic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESH_PROFILE_DEFAULT_ID,
  meshProfileMtMcIdentityIds,
} from '@/shared/meshProfileIdentityIds';
import { OFFLINE_MESHCOM_IDENTITY_ID } from '@/shared/offlineProtocolIdentityIds';

import { useConnectionStore } from '../../stores/connectionStore';
import { addIdentity, getIdentity, useIdentityStore } from '../../stores/identityStore';
import {
  resetMeshcomOperatorCallsignForTests,
  saveMeshcomOperatorCallsign,
} from '../meshcom/meshcomOperatorCallsign';
import { ensureMeshProfileIdentitiesForProfile } from '../meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../meshProfiles/meshProfileStore';
import { ensureOfflineProtocolIdentities } from '../offlineProtocolIdentities';
import { ensureMeshcomProtocolLoaded } from '../protocols/meshcomProtocolLoader';
import { meshcoreProtocol } from '../protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import type { Protocol } from '../protocols/Protocol';
import { fakeUsbPort } from '../serialClaimTestHelpers';
import {
  registerMeshcomSerialDisconnectTarget,
  registerMeshtasticSerialDisconnectTarget,
} from '../serialDisconnectRouter';
import {
  getSerialOpenHold,
  publishSerialOpenHold,
  resetSerialClaimStateForTests,
  withExclusiveSerialPortClaim,
} from '../serialPortClaim';
import { isSerialPortTakenError } from '../serialPortSignature';
import type { TransportParams } from '../types';
import { connectionDriver } from './ConnectionDriver';

describe('ConnectionDriver', () => {
  beforeEach(() => {
    // Legacy transport-key / offline reuse unless a test enables mesh profiles.
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const id of Object.keys(useIdentityStore.getState().identities)) {
      await connectionDriver.removeIdentity(id).catch(() => {});
    }
    useConnectionStore.setState({ connections: {} });
  });

  it('registerExternalTransport exposes handle to getHandle', () => {
    const identityId = `test-${Date.now()}`;
    addIdentity({
      id: identityId,
      protocol: meshtasticProtocol,
      signature: 'meshtastic:test:external',
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    const fakeHandle = { kind: 'test-device' };
    const detach = connectionDriver.registerExternalTransport(
      identityId,
      meshtasticProtocol,
      fakeHandle,
      'ble',
      { type: 'ble', peripheralId: 'aa:bb' },
      () => {},
    );
    expect(connectionDriver.getHandle(identityId)).toBe(fakeHandle);
    detach();
    expect(connectionDriver.getHandle(identityId)).toBeNull();
  });

  it('remapMeshtasticNodeSignature resolves identity by transport key after node discovery', () => {
    const identityId = `meshtastic-remap-${Date.now()}`;
    const params: TransportParams = { type: 'ble', peripheralId: `peripheral-${Date.now()}` };
    const provisionalKey = meshtasticProtocol.identitySignature(params);

    addIdentity({
      id: identityId,
      protocol: meshtasticProtocol,
      signature: provisionalKey,
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    connectionDriver.registerTransportKeys(identityId, provisionalKey);

    connectionDriver.remapMeshtasticNodeSignature(identityId, params, 9001);

    expect(getIdentity(identityId)?.signature).toBe('meshtastic:node:9001');
    expect(connectionDriver.lookupIdentityId(provisionalKey)).toBe(identityId);
    expect(connectionDriver.lookupIdentityId('meshtastic:node:9001')).toBe(identityId);
  });

  it('sets the stored MeshCom operator callsign before subscribe replays queued DMs', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size;
      },
    });
    const { meshcomProtocol } = await import('../protocols/MeshComProtocol');
    ensureOfflineProtocolIdentities();
    saveMeshcomOperatorCallsign(OFFLINE_MESHCOM_IDENTITY_ID, 'N0CALL-1');
    const handle = { operatorCallsign: '' };
    vi.spyOn(meshcomProtocol, 'createDevice').mockResolvedValue(handle);
    vi.spyOn(meshcomProtocol, 'destroyDevice').mockResolvedValue(undefined);
    let callsignAtSubscribe = '';
    vi.spyOn(meshcomProtocol, 'subscribe').mockImplementation((device) => {
      callsignAtSubscribe = (device as { operatorCallsign: string }).operatorCallsign;
      return () => {};
    });

    const { identityId } = await connectionDriver.connect('meshcom', {
      type: 'tcp',
      host: '127.0.0.1',
    });

    expect(identityId).toBe(OFFLINE_MESHCOM_IDENTITY_ID);
    expect(callsignAtSubscribe).toBe('N0CALL-1');
    await connectionDriver.disconnect(identityId);
    resetMeshcomOperatorCallsignForTests();
    vi.unstubAllGlobals();
  });

  it('connect discovers self, registers transport keys, and disconnect cleans up', async () => {
    const peripheralId = `connect-${Date.now()}`;
    const params: TransportParams = { type: 'ble', peripheralId };
    const fakeHandle = { kind: 'mock-mesh-device' } as unknown as MeshDevice;

    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue(fakeHandle);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const { identityId } = await connectionDriver.connect('meshtastic', params);
    expect(getIdentity(identityId)?.signature).toBe(`meshtastic:ble:${peripheralId}`);
    expect(connectionDriver.getHandle(identityId)).toBe(fakeHandle);
    expect(connectionDriver.lookupIdentityId(`meshtastic:ble:${peripheralId}`)).toBe(identityId);

    await connectionDriver.disconnect(identityId);
    expect(connectionDriver.getHandle(identityId)).toBeNull();
    expect(useConnectionStore.getState().connections[identityId].status).toBe('disconnected');
  });

  it('destroys the handle and removes a provisional identity when post-discover setup fails', async () => {
    const host = `setup-fail-${Date.now()}`;
    const params: TransportParams = { type: 'tcp', host };
    const fakeHandle = { kind: 'mock-meshcore-tcp' } as unknown as Connection;
    const provisionalKey = meshcoreProtocol.identitySignature(params);
    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValue(fakeHandle);
    vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({
      publicKey: new Uint8Array(32).fill(5),
    });
    const destroySpy = vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);
    vi.spyOn(meshcoreProtocol, 'subscribe').mockImplementation(() => {
      throw new Error('subscribe failed');
    });

    await expect(connectionDriver.connect('meshcore', params)).rejects.toThrow('subscribe failed');
    expect(destroySpy).toHaveBeenCalledWith(fakeHandle);
    expect(connectionDriver.lookupIdentityId(provisionalKey)).toBeNull();
  });

  it('binds RF reconnect to the active mesh profile history identity (A→B)', async () => {
    const peripheralId = `profile-rf-${Date.now()}`;
    const params: TransportParams = { type: 'ble', peripheralId };
    const fakeHandle = { kind: 'mock-mesh-device' } as unknown as MeshDevice;
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue(fakeHandle);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const homeIds = meshProfileMtMcIdentityIds(MESH_PROFILE_DEFAULT_ID);
    const travelIds = meshProfileMtMcIdentityIds('travel-uuid-1');
    setMeshProfileState({
      profiles: [
        { id: MESH_PROFILE_DEFAULT_ID, name: 'Home', createdAt: 1 },
        { id: 'travel-uuid-1', name: 'Travel', createdAt: 2 },
      ],
      activeProfileId: MESH_PROFILE_DEFAULT_ID,
      loaded: true,
    });
    ensureMeshProfileIdentitiesForProfile(MESH_PROFILE_DEFAULT_ID);
    ensureMeshProfileIdentitiesForProfile('travel-uuid-1');

    const homeConnect = await connectionDriver.connect('meshtastic', params);
    expect(homeConnect.identityId).toBe(homeIds.meshtastic);
    await connectionDriver.disconnect(homeConnect.identityId);

    setMeshProfileState({ activeProfileId: 'travel-uuid-1' });
    const travelConnect = await connectionDriver.connect('meshtastic', params);
    expect(travelConnect.identityId).toBe(travelIds.meshtastic);
    expect(travelConnect.identityId).not.toBe(homeIds.meshtastic);
    // Home must not keep the live transport signature after B claims it.
    expect(getIdentity(homeIds.meshtastic)?.signature).not.toBe(`meshtastic:ble:${peripheralId}`);
    expect(getIdentity(travelIds.meshtastic)?.signature).toBe(`meshtastic:ble:${peripheralId}`);
    await connectionDriver.disconnect(travelConnect.identityId);
  });

  it('disconnectTransport releases only the opened slot', async () => {
    const keepHandle = { kind: 'keep' } as unknown as MeshDevice;
    const dropHandle = { kind: 'drop' } as unknown as MeshDevice;
    vi.spyOn(meshtasticProtocol, 'createDevice')
      .mockResolvedValueOnce(keepHandle)
      .mockResolvedValueOnce(dropHandle);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const first = await connectionDriver.connect('meshtastic', {
      type: 'ble',
      peripheralId: `keep-${Date.now()}`,
    });
    // Force a second slot onto the same identity (superseded-open shape).
    connectionDriver.registerTransportKeys(first.identityId, `meshtastic:ble:drop-${Date.now()}`);
    const second = await connectionDriver.connect('meshtastic', {
      type: 'ble',
      peripheralId: `drop-${Date.now()}`,
    });
    expect(second.identityId).toBe(first.identityId);
    expect(second.transportId).not.toBe(first.transportId);

    await connectionDriver.disconnectTransport(second.transportId);
    expect(connectionDriver.getSlot(second.transportId)).toBeUndefined();
    expect(connectionDriver.getSlot(first.transportId)?.handle).toBe(keepHandle);
    expect(connectionDriver.getHandle(first.identityId)).toBe(keepHandle);

    await connectionDriver.disconnect(first.identityId);
  });

  it('connect with skipDiscoverSelf skips protocol.discoverSelf', async () => {
    const host = `openhop-skip-${Date.now()}`;
    const params: TransportParams = { type: 'tcp', host };
    const fakeHandle = { kind: 'mock-meshcore-tcp' } as unknown as Connection;

    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValue(fakeHandle);
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);
    const discoverSelf = vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({
      publicKey: new Uint8Array(32).fill(9),
    });

    const { identityId } = await connectionDriver.connect('meshcore', params, {
      skipDiscoverSelf: true,
    });
    expect(discoverSelf).not.toHaveBeenCalled();
    expect(connectionDriver.getHandle(identityId)).toBe(fakeHandle);

    await connectionDriver.disconnect(identityId);
  });

  it('counts a reply-only MeshCore frame (no domain event) as inbound activity', async () => {
    const params: TransportParams = { type: 'tcp', host: `rx-activity-${Date.now()}` };
    const handlers = new Map<string, (data: unknown) => void>();
    const bus = {
      on: (event: string, fn: (data: unknown) => void) => handlers.set(event, fn),
      off: (event: string) => handlers.delete(event),
    } as unknown as Connection;
    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValue(bus);
    vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const { identityId } = await connectionDriver.connect('meshcore', params, {
      skipDiscoverSelf: true,
    });
    const before = connectionDriver.getLastDataAtForIdentity(identityId) ?? 0;
    vi.spyOn(Date, 'now').mockReturnValue(before + 60_000);

    // A self-info style reply: decodeRx yields no domain event for it.
    handlers.get('rx')?.(new Uint8Array([0x05, 0x01, 0x02]));

    expect(connectionDriver.getLastDataAtForIdentity(identityId)).toBe(before + 60_000);
    await connectionDriver.disconnect(identityId);
  });

  it('noteInboundActivity moves lastDataAt for an externally registered transport', () => {
    const identityId = `external-activity-${Date.now()}`;
    addIdentity({
      id: identityId,
      protocol: meshcoreProtocol,
      signature: `meshcore:test:${identityId}`,
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    const handle = { kind: 'external-meshcore' };
    const detach = connectionDriver.registerExternalTransport(
      identityId,
      meshcoreProtocol,
      handle,
      'tcp',
      { type: 'tcp', host: 'h' },
      () => {},
    );
    const before = connectionDriver.getLastDataAtForIdentity(identityId) ?? 0;
    vi.spyOn(Date, 'now').mockReturnValue(before + 5_000);
    connectionDriver.noteInboundActivity(handle);
    connectionDriver.noteInboundActivity({ kind: 'unknown' });
    expect(connectionDriver.getLastDataAtForIdentity(identityId)).toBe(before + 5_000);
    detach();
  });

  it('connect maps a tcp transport to a tcp connectionType, not null', async () => {
    const host = `tcp-host-${Date.now()}`;
    const params: TransportParams = { type: 'tcp', host };
    const fakeHandle = { kind: 'mock-tcp-device' } as unknown as MeshDevice;

    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue(fakeHandle);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const { identityId } = await connectionDriver.connect('meshtastic', params);
    expect(useConnectionStore.getState().connections[identityId].connectionType).toBe('tcp');

    await connectionDriver.disconnect(identityId);
  });

  it('connect reuses identity when transport key was remapped to node signature', async () => {
    const peripheralId = `reuse-${Date.now()}`;
    const params: TransportParams = { type: 'ble', peripheralId };
    const existingId = `existing-${Date.now()}`;
    addIdentity({
      id: existingId,
      protocol: meshtasticProtocol,
      signature: 'meshtastic:node:777',
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    connectionDriver.registerTransportKeys(
      existingId,
      `meshtastic:ble:${peripheralId}`,
      'meshtastic:node:777',
    );

    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({} as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const { identityId } = await connectionDriver.connect('meshtastic', params);
    expect(identityId).toBe(existingId);
    expect(connectionDriver.lookupIdentityId(`meshtastic:ble:${peripheralId}`)).toBe(existingId);
    await connectionDriver.disconnect(identityId);
  });

  it('bounds the signature alias table but keeps aliases of connected identities', async () => {
    const peripheralId = `alias-bound-${Date.now()}`;
    const params: TransportParams = { type: 'ble', peripheralId };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({} as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const { identityId: connectedId } = await connectionDriver.connect('meshtastic', params);
    const connectedKey = `meshtastic:ble:${peripheralId}`;

    const staleId = `stale-${Date.now()}`;
    addIdentity({
      id: staleId,
      protocol: meshtasticProtocol,
      signature: 'meshtastic:node:stale-signature',
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    for (let i = 0; i < 600; i++) {
      connectionDriver.registerTransportKeys(staleId, `meshtastic:ble:stale-${i}`);
    }

    expect(connectionDriver.lookupIdentityId(connectedKey)).toBe(connectedId);
    expect(connectionDriver.lookupIdentityId('meshtastic:ble:stale-0')).toBeNull();
    expect(connectionDriver.lookupIdentityId('meshtastic:ble:stale-599')).toBe(staleId);

    await connectionDriver.disconnect(connectedId);
  });

  it('removeIdentity clears transport keys and identity record', async () => {
    const peripheralId = `remove-${Date.now()}`;
    const transportKey = `meshtastic:ble:${peripheralId}`;
    const identityId = `remove-id-${Date.now()}`;
    addIdentity({
      id: identityId,
      protocol: meshtasticProtocol,
      signature: transportKey,
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    connectionDriver.registerTransportKeys(identityId, transportKey);

    await connectionDriver.removeIdentity(identityId);

    expect(connectionDriver.lookupIdentityId(transportKey)).toBeNull();
    expect(getIdentity(identityId)).toBeNull();
    expect(useConnectionStore.getState().connections[identityId]).toBeUndefined();
  });

  it('retireOpenTransport releases a stale slot under the gate when a sibling lives', async () => {
    const params: TransportParams = { type: 'ble', peripheralId: `retire-sibling-${Date.now()}` };
    const first = { kind: 'first-device' } as unknown as MeshDevice;
    const second = { kind: 'second-device' } as unknown as MeshDevice;
    vi.spyOn(meshtasticProtocol, 'createDevice')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const firstOpen = await connectionDriver.connect('meshtastic', params);
    const secondOpen = await connectionDriver.connect('meshtastic', params);
    expect(firstOpen.identityId).toBe(secondOpen.identityId);

    await expect(
      connectionDriver.retireOpenTransport(firstOpen.transportId, { sharedSession: true }),
    ).resolves.toEqual({ liveSibling: true });

    expect(destroy).not.toHaveBeenCalled();
    expect(connectionDriver.getSlot(firstOpen.transportId)).toBeUndefined();
    expect(connectionDriver.getHandle(firstOpen.identityId)).toBe(second);
  });

  it('getHandle passes over a link that waits to be retired', async () => {
    const register = (identityId: string, handle: object, host: string): string => {
      if (!getIdentity(identityId)) {
        addIdentity({
          id: identityId,
          protocol: meshtasticProtocol,
          signature: `meshtastic:test:${identityId}`,
          transports: [],
          createdAt: Date.now(),
          lastSeenAt: Date.now(),
        });
      }
      connectionDriver.registerExternalTransport(
        identityId,
        meshtasticProtocol,
        handle,
        'http',
        { type: 'http', host },
        () => {},
      );
      return connectionDriver.findTransportIdForHandle(handle)!;
    };
    let endBusy = (): void => {};
    const destroy = vi
      .spyOn(meshtasticProtocol, 'destroyDevice')
      .mockImplementationOnce(() => new Promise((resolve) => (endBusy = resolve)))
      .mockResolvedValue(undefined);
    const identityId = `retiring-${Date.now()}`;
    const older = { kind: 'older' };
    const newer = { kind: 'newer' };
    const olderId = register(identityId, older, '10.0.0.2');

    // Another radio is closing, so the older link has to wait for its turn.
    const closing = connectionDriver.disconnectTransport(
      register(`busy-${Date.now()}`, { kind: 'busy' }, '10.0.0.1'),
    );
    const retired = connectionDriver.retireOpenTransport(olderId, { sharedSession: false });
    try {
      await vi.waitFor(() => {
        expect(destroy).toHaveBeenCalledOnce();
      });
      expect(connectionDriver.getHandle(identityId)).toBe(older);

      register(identityId, newer, '10.0.0.3');
      expect(connectionDriver.getSlot(olderId)).toBeDefined();
      expect(connectionDriver.getHandle(identityId)).toBe(newer);
    } finally {
      endBusy();
      await Promise.all([closing, retired]);
    }
    expect(connectionDriver.getSlot(olderId)).toBeUndefined();
    expect(connectionDriver.getHandle(identityId)).toBe(newer);
  });

  it('retireOpenTransport keeps a different identity on a shared session', async () => {
    const firstParams: TransportParams = {
      type: 'ble',
      peripheralId: `shared-a-${Date.now()}`,
    };
    const secondParams: TransportParams = {
      type: 'ble',
      peripheralId: `shared-b-${Date.now()}`,
    };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'shared-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const first = await connectionDriver.connect('meshtastic', firstParams);
    const second = await connectionDriver.connect('meshtastic', secondParams);
    expect(first.identityId).not.toBe(second.identityId);

    await expect(
      connectionDriver.retireOpenTransport(first.transportId, { sharedSession: true }),
    ).resolves.toEqual({ liveSibling: true });

    expect(destroy).not.toHaveBeenCalled();
    expect(connectionDriver.getHandle(second.identityId)).not.toBeNull();
  });

  it('retireOpenTransport destroys a lone slot and reports no sibling', async () => {
    const params: TransportParams = { type: 'serial', portSignature: `retire-alone-${Date.now()}` };
    const handle = { kind: 'alone-device' } as unknown as MeshDevice;
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue(handle);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const opened = await connectionDriver.connect('meshtastic', params);
    await expect(
      connectionDriver.retireOpenTransport(opened.transportId, { sharedSession: false }),
    ).resolves.toEqual({ liveSibling: false });

    expect(destroy).toHaveBeenCalledWith(handle);
    expect(connectionDriver.getSlot(opened.transportId)).toBeUndefined();
    expect(connectionDriver.getHandle(opened.identityId)).toBeNull();
    expect(useConnectionStore.getState().connections[opened.identityId].status).toBe(
      'disconnected',
    );
  });

  it('retireOpenTransport keeps a serial open only for a same-port sibling', async () => {
    const portSignature = `shared-port-${Date.now()}`;
    const params: TransportParams = { type: 'serial', portSignature };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'serial-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const first = await connectionDriver.connect('meshtastic', params);
    await connectionDriver.connect('meshtastic', params);
    await expect(
      connectionDriver.retireOpenTransport(first.transportId, { sharedSession: false }),
    ).resolves.toEqual({ liveSibling: true });

    expect(destroy).not.toHaveBeenCalled();
    expect(connectionDriver.getSlot(first.transportId)).toBeUndefined();
  });

  it('retireOpenTransport closes a serial open when the sibling is on another port', async () => {
    const firstParams: TransportParams = { type: 'serial', portSignature: `port-a-${Date.now()}` };
    const secondParams: TransportParams = { type: 'serial', portSignature: `port-b-${Date.now()}` };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'serial-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const first = await connectionDriver.connect('meshtastic', firstParams);
    await connectionDriver.connect('meshtastic', secondParams);
    await expect(
      connectionDriver.retireOpenTransport(first.transportId, { sharedSession: false }),
    ).resolves.toEqual({ liveSibling: false });

    expect(destroy).toHaveBeenCalled();
  });

  it('retireOpenTransport closes a serial open whose only possible sibling is ending too', async () => {
    const params: TransportParams = { type: 'serial', portSignature: `port-${Date.now()}` };
    const port = (name: string) => ({ name }) as unknown as SerialPort;
    // The second link was closed already, and no longer knows its port.
    const handles = [{ port: port('b') }, { port: null }, { port: port('a') }];
    const create = vi.spyOn(meshtasticProtocol, 'createDevice');
    for (const handle of handles) create.mockResolvedValueOnce(handle as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);
    const first = await connectionDriver.connect('meshtastic', params);
    const second = await connectionDriver.connect('meshtastic', params);
    await connectionDriver.connect('meshtastic', params);

    const serialPortOf = (handle: unknown) => (handle as (typeof handles)[number]).port;
    await Promise.all(
      [first, second].map(({ transportId }) =>
        connectionDriver.retireOpenTransport(transportId, { serialPortOf }),
      ),
    );

    expect(destroy).toHaveBeenCalledWith(handles[0]);
    expect(destroy).not.toHaveBeenCalledWith(handles[2]);
  });

  describe('retireOpenTransport with sessionOf', () => {
    const sessionOf = (type: string) => (type === 'http' ? 'tcp' : type);

    /** Opens links in order and retires the nth. True when that closed it. */
    async function retireClosesLink(kinds: TransportParams['type'][], nth: number) {
      const run = Date.now();
      vi.spyOn(meshtasticProtocol, 'createDevice').mockImplementation(() =>
        Promise.resolve({} as unknown as MeshDevice),
      );
      vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
      const destroy = vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);
      const ids: string[] = [];
      for (const type of kinds) {
        const params = {
          type,
          host: `h-${run}`,
          peripheralId: `p-${run}`,
          portSignature: `s-${run}`,
        } as TransportParams;
        ids.push((await connectionDriver.connect('meshtastic', params)).transportId);
      }
      const retired = ids[nth];
      const { liveSibling } = await connectionDriver.retireOpenTransport(retired, { sessionOf });
      expect(connectionDriver.getSlot(retired)).toBeUndefined();
      expect(liveSibling).toBe(destroy.mock.calls.length === 0);
      return destroy.mock.calls.length > 0;
    }

    it.each([
      { kinds: ['tcp', 'tcp'], nth: 0, closes: false, why: 'a newer link took the session' },
      { kinds: ['http', 'tcp'], nth: 0, closes: false, why: 'http and tcp share a session' },
      { kinds: ['tcp', 'tcp'], nth: 1, closes: true, why: 'an older link lost the session' },
      { kinds: ['tcp', 'ble'], nth: 0, closes: true, why: 'the newer link has its own session' },
      { kinds: ['tcp', 'ble', 'http'], nth: 0, closes: false, why: 'the newest one took it' },
      { kinds: ['serial', 'serial'], nth: 0, closes: false, why: 'a newer link took the port' },
      { kinds: ['serial', 'serial'], nth: 1, closes: true, why: 'an older link lost the port' },
    ] as const)('$kinds, retiring $nth: closes=$closes, $why', async ({ kinds, nth, closes }) => {
      expect(await retireClosesLink([...kinds], nth)).toBe(closes);
    });
  });

  describe('a serial claim inside a connect', () => {
    const serialPortOf = (handle: unknown) => (handle as { port: SerialPort | null }).port;
    const params: TransportParams = { type: 'serial', portSignature: 'replaced-links' };
    let closed: unknown[];

    beforeEach(() => {
      closed = [];
      vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
      vi.spyOn(meshtasticProtocol, 'destroyDevice').mockImplementation((handle) => {
        closed.push(handle);
        return Promise.resolve();
      });
    });

    async function openLink(port: SerialPort | null, linkParams = params, onOpen = () => {}) {
      const handle = { port };
      vi.spyOn(meshtasticProtocol, 'createDevice').mockImplementationOnce(() => {
        onOpen();
        return Promise.resolve(handle as unknown as MeshDevice);
      });
      return { handle, ...(await connectionDriver.connect('meshtastic', linkParams)) };
    }

    /** A connect that claims `port`, and is in the driver before `whileItWaits` runs. */
    async function claimInConnect(port: SerialPort, whileItWaits: () => void): Promise<unknown[]> {
      let closedForClaim: unknown[] = [];
      vi.spyOn(meshtasticProtocol, 'createDevice').mockImplementationOnce(async () => {
        whileItWaits();
        await withExclusiveSerialPortClaim('meshtastic', port, () => {
          closedForClaim = [...closed];
          return Promise.resolve();
        });
        return { port } as unknown as MeshDevice;
      });
      await connectionDriver.connect('meshtastic', params);
      return closedForClaim;
    }

    it.each(['on its port', 'on an unknown port'])(
      'closes a replaced link %s first, and only once',
      async (where) => {
        const port = fakeUsbPort();
        const older = await openLink(where === 'on its port' ? port : null);
        let retired: Promise<unknown> | undefined;

        const closedForClaim = await claimInConnect(port, () => {
          retired = connectionDriver.retireOpenTransport(older.transportId, { serialPortOf });
        });

        expect(closedForClaim).toEqual([older.handle]);
        await expect(retired).resolves.toEqual({ liveSibling: false });
        expect(closed).toEqual([older.handle]);
        // The claimed port is the newer link's now.
        expect(getSerialOpenHold('meshtastic')).toBe(port);
      },
    );

    it('closes a link of a failed connect first', async () => {
      const older = await openLink(null);

      const closedForClaim = await claimInConnect(fakeUsbPort(), () => {
        void connectionDriver.disconnectTransport(older.transportId);
      });

      expect(closedForClaim).toEqual([older.handle]);
    });

    it('leaves a replaced link on another port for later', async () => {
      const older = await openLink(fakeUsbPort());
      let retired: Promise<unknown> | undefined;

      const closedForClaim = await claimInConnect(fakeUsbPort(), () => {
        retired = connectionDriver.retireOpenTransport(older.transportId, { serialPortOf });
      });

      expect(closedForClaim).toEqual([]);
      await retired;
      expect(closed).toEqual([older.handle]);
    });

    it('leaves a link of a failed connect on another port for later', async () => {
      const otherPort = fakeUsbPort();
      const older = await openLink(otherPort, params, () => {
        publishSerialOpenHold('meshtastic', otherPort);
      });
      let disconnected: Promise<unknown> | undefined;

      const closedForClaim = await claimInConnect(fakeUsbPort(), () => {
        disconnected = connectionDriver.disconnectTransport(older.transportId);
      });

      expect(closedForClaim).toEqual([]);
      await disconnected;
      expect(closed).toEqual([older.handle]);
    });

    it('goes on when a replaced link cannot be closed', async () => {
      const older = await openLink(null);
      vi.spyOn(meshtasticProtocol, 'destroyDevice').mockImplementationOnce(() => {
        throw new Error('close failed');
      });
      let retired: Promise<unknown> | undefined;
      const port = fakeUsbPort();

      await claimInConnect(port, () => {
        retired = connectionDriver.retireOpenTransport(older.transportId, { serialPortOf });
        retired.catch(() => {});
      });

      expect(getSerialOpenHold('meshtastic')).toBe(port);
      await expect(retired).rejects.toThrow('close failed');
    });

    it('does not show the radio as disconnected while it closes the replaced link', async () => {
      const older = await openLink(null);
      const shown = () => useConnectionStore.getState().connections[older.identityId].status;
      const seen: unknown[] = [];
      const stop = useConnectionStore.subscribe(() => seen.push(shown()));

      await claimInConnect(fakeUsbPort(), () => {
        void connectionDriver.retireOpenTransport(older.transportId, { serialPortOf });
      });
      stop();

      expect(closed).toEqual([older.handle]);
      expect(seen).not.toContain('disconnected');
    });

    it('leaves a replaced network link for later', async () => {
      const older = await openLink(null, { type: 'tcp', host: '10.0.0.7' });
      let retired: Promise<unknown> | undefined;

      const closedForClaim = await claimInConnect(fakeUsbPort(), () => {
        retired = connectionDriver.disconnectTransport(older.transportId);
      });

      expect(closedForClaim).toEqual([]);
      await retired;
      expect(closed).toEqual([older.handle]);
    });

    it('gives up the port of a link that dropped while it waited', async () => {
      const port = fakeUsbPort();
      const older = await openLink(port);
      publishSerialOpenHold('meshtastic', port);
      await openLink(null, { type: 'tcp', host: '10.0.0.7' });

      const retired = connectionDriver.retireOpenTransport(older.transportId, { serialPortOf });
      older.handle.port = null;
      await retired;

      expect(getSerialOpenHold('meshtastic')).toBeNull();
    });

    it('leaves a link alone that is in use', async () => {
      const inUse = await openLink(null);

      await claimInConnect(fakeUsbPort(), () => {});

      expect(connectionDriver.getSlot(inUse.transportId)).toBeDefined();
      expect(closed).toEqual([]);
    });
  });

  describe('who uses a USB port after a connect', () => {
    // The libraries report the first one also without the radio.
    const status = { type: 'device_status' };
    const answer = { type: 'node_info' };

    beforeEach(() => {
      resetSerialClaimStateForTests();
      for (const register of [
        registerMeshtasticSerialDisconnectTarget,
        registerMeshcomSerialDisconnectTarget,
      ]) {
        register({
          isSerialConnected: () => false,
          onDisconnected: () => {},
          keepsLastPort: () => true,
        });
      }
    });

    afterEach(() => {
      registerMeshtasticSerialDisconnectTarget(null);
      registerMeshcomSerialDisconnectTarget(null);
    });

    it.each([
      { protocol: 'meshtastic', reopen: false, event: null, isUser: false },
      { protocol: 'meshtastic', reopen: false, event: status, isUser: false },
      { protocol: 'meshtastic', reopen: false, event: answer, isUser: true },
      { protocol: 'meshtastic', reopen: true, event: null, isUser: false },
      { protocol: 'meshtastic', reopen: true, event: answer, isUser: true },
      { protocol: 'meshcom', reopen: false, event: null, isUser: true },
      { protocol: 'meshcom', reopen: true, event: null, isUser: false },
      { protocol: 'meshcom', reopen: true, event: answer, isUser: true },
    ] as const)(
      '$protocol (reopen: $reopen, event: $event.type) -> $isUser',
      async ({ protocol, reopen, event, isUser }) => {
        const port = fakeUsbPort();
        const impl: Protocol =
          protocol === 'meshtastic' ? meshtasticProtocol : await ensureMeshcomProtocolLoaded();
        vi.spyOn(impl, 'createDevice').mockImplementation(() => {
          publishSerialOpenHold(protocol, port, { reopen });
          return Promise.resolve({ kind: 'serial-device' } as never);
        });
        let emit!: (event: never) => void;
        vi.spyOn(impl, 'subscribe').mockImplementation((_handle, onEvent) => {
          emit = onEvent;
          return () => {};
        });
        vi.spyOn(impl, 'destroyDevice').mockResolvedValue(undefined);
        await connectionDriver.connect(protocol, { type: 'serial', reopen });

        if (event) emit(event as never);

        const claim = withExclusiveSerialPortClaim('meshcore', port, () => Promise.resolve(), {
          reopen: true,
        });
        const refusal = await claim.then(
          () => null,
          (e: unknown) => e,
        );
        expect(isSerialPortTakenError(refusal)).toBe(isUser);
      },
    );
  });

  it('retireOpenTransport keeps the slot untouched when it was already retired', async () => {
    await expect(
      connectionDriver.retireOpenTransport(`t-missing-${Date.now()}`, { sharedSession: true }),
    ).resolves.toEqual({ liveSibling: false });
  });

  it('retireOpenTransport does not treat another protocol serial slot as a same-port sibling', async () => {
    const params: TransportParams = { type: 'serial', portSignature: `other-${Date.now()}` };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'serial-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);
    await connectionDriver.connect('meshtastic', params);

    await expect(
      connectionDriver.retireOpenTransport(`t-gone-${Date.now()}`, { sharedSession: false }),
    ).resolves.toEqual({ liveSibling: true });
  });

  it('disconnect releases a published serial hold when no RF slot of that protocol remains', async () => {
    const params: TransportParams = { type: 'serial', portSignature: `disc-hold-${Date.now()}` };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'serial-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const { identityId } = await connectionDriver.connect('meshtastic', params);
    publishSerialOpenHold('meshtastic', { close: vi.fn() } as unknown as SerialPort);
    expect(getSerialOpenHold('meshtastic')).not.toBeNull();

    await connectionDriver.disconnect(identityId);

    expect(getSerialOpenHold('meshtastic')).toBeNull();
  });

  it('disconnectTransport releases a published serial hold when no RF slot survives', async () => {
    const params: TransportParams = { type: 'serial', portSignature: `hold-${Date.now()}` };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'serial-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const opened = await connectionDriver.connect('meshtastic', params);
    publishSerialOpenHold('meshtastic', { close: vi.fn() } as unknown as SerialPort);
    expect(getSerialOpenHold('meshtastic')).not.toBeNull();

    await connectionDriver.disconnectTransport(opened.transportId);

    expect(getSerialOpenHold('meshtastic')).toBeNull();
  });

  it('disconnectTransport keeps a published serial hold while another RF slot is live', async () => {
    const params: TransportParams = { type: 'serial', portSignature: `hold-live-${Date.now()}` };
    vi.spyOn(meshtasticProtocol, 'createDevice').mockResolvedValue({
      kind: 'serial-device',
    } as unknown as MeshDevice);
    vi.spyOn(meshtasticProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshtasticProtocol, 'destroyDevice').mockResolvedValue(undefined);

    const first = await connectionDriver.connect('meshtastic', params);
    const second = await connectionDriver.connect('meshtastic', params);
    const port = { close: vi.fn() } as unknown as SerialPort;
    publishSerialOpenHold('meshtastic', port);

    await connectionDriver.disconnectTransport(first.transportId);

    expect(getSerialOpenHold('meshtastic')).toBe(port);

    await connectionDriver.disconnectTransport(second.transportId);
    expect(getSerialOpenHold('meshtastic')).toBeNull();
  });
});
