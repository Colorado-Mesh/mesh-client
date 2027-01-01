// @vitest-environment jsdom
import type { Connection, WebSerialConnection } from '@liamcottle/meshcore.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';
import {
  MESH_PROFILE_DEFAULT_ID,
  meshProfileMtMcIdentityIds,
} from '@/shared/meshProfileIdentityIds';

/** Connections that use the WebSocket session. Every other TCP one uses the raw socket. */
const webSockets = vi.hoisted(() => new Set<unknown>());

vi.mock('../protocols/meshcore/MeshCoreTransport', async (importOriginal) => ({
  ...(await importOriginal<typeof MeshCoreTransportModule>()),
  isMeshcoreWebSocketConnection: (conn: unknown) => webSockets.has(conn),
  retireMeshcoreConnectionInbound: vi.fn(),
}));

import { connectionDriver } from '../drivers/ConnectionDriver';
import { ensureMeshProfileIdentitiesForProfile } from '../meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../meshProfiles/meshProfileStore';
import type * as MeshCoreTransportModule from '../protocols/meshcore/MeshCoreTransport';
import { retireMeshcoreConnectionInbound } from '../protocols/meshcore/MeshCoreTransport';
import { meshcoreProtocol } from '../protocols/MeshCoreProtocol';
import {
  getSerialOpenHold,
  publishSerialOpenHold,
  releasePublishedSerialOpenHold,
} from '../serialPortClaim';
import { meshcoreUsbConnection, UsbRadio } from '../usbRadioTestHelpers';
import { releaseMeshcoreOpen } from './meshcoreSupersededOpen';

type LinkKind = 'tcp' | 'ws' | 'ble' | 'serial';

describe('releaseMeshcoreOpen', () => {
  const identityId = meshProfileMtMcIdentityIds(MESH_PROFILE_DEFAULT_ID).meshcore;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.mocked(retireMeshcoreConnectionInbound).mockClear();
    webSockets.clear();
    window.electronAPI = createElectronAPIMock();
    await releasePublishedSerialOpenHold('meshcore');
    // With a mesh profile loaded, all radios get the profile's one MeshCore identity.
    setMeshProfileState({
      profiles: [{ id: MESH_PROFILE_DEFAULT_ID, name: 'Home', createdAt: 1 }],
      activeProfileId: MESH_PROFILE_DEFAULT_ID,
      loaded: true,
    });
    ensureMeshProfileIdentitiesForProfile(MESH_PROFILE_DEFAULT_ID);
    vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({
      publicKey: new Uint8Array(32).fill(7),
    });
  });

  afterEach(async () => {
    await connectionDriver.disconnect(identityId);
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  /** A connection of meshcore.js to an open USB radio. */
  async function usbConnection(radio: UsbRadio) {
    if (radio.state === 'closed') await radio.open();
    return meshcoreUsbConnection(radio);
  }

  async function open(kind: LinkKind, usb?: WebSerialConnection) {
    const conn = usb ?? { close: () => Promise.resolve() };
    vi.spyOn(conn, 'close');
    if (kind === 'ws') webSockets.add(conn);
    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValueOnce(conn as unknown as Connection);
    const type = kind === 'ws' ? 'tcp' : kind;
    const ids = await connectionDriver.connect(
      'meshcore',
      type === 'tcp' ? { type, host: '10.0.0.7' } : { type },
    );
    expect(ids.identityId).toBe(identityId);
    return { ...ids, conn };
  }

  const kinds = ['tcp', 'ws', 'ble'] as const;
  const pairs = kinds.flatMap((own) =>
    [...kinds, 'serial' as const].map((newer) => ({ own, newer })),
  );

  it.each(pairs.filter(({ own, newer }) => own === newer))(
    'leaves the $own session to a newer $newer link',
    async ({ own, newer }) => {
      const older = await open(own);
      const wanted = await open(newer);

      await releaseMeshcoreOpen(older);

      expect(older.conn.close).not.toHaveBeenCalled();
      expect(retireMeshcoreConnectionInbound).toHaveBeenCalledWith(older.conn);
      expect(connectionDriver.getSlot(older.transportId)).toBeUndefined();
      expect(connectionDriver.getHandle(identityId)).toBe(wanted.conn);
    },
  );

  it.each(pairs.filter(({ own, newer }) => own !== newer))(
    'closes its own $own session when the newer link is $newer',
    async ({ own, newer }) => {
      const older = await open(own);
      const wanted = await open(newer);

      await releaseMeshcoreOpen(older);

      expect(older.conn.close).toHaveBeenCalledTimes(1);
      expect(wanted.conn.close).not.toHaveBeenCalled();
      expect(connectionDriver.getSlot(older.transportId)).toBeUndefined();
      expect(connectionDriver.getHandle(identityId)).toBe(wanted.conn);
    },
  );

  it.each(kinds)('closes its own %s session when only an older link is left', async (kind) => {
    const dead = await open(kind);
    const own = await open(kind);

    await releaseMeshcoreOpen(own);

    expect(own.conn.close).toHaveBeenCalledTimes(1);
    expect(dead.conn.close).not.toHaveBeenCalled();
  });

  it('leaves every close to the driver, which opens the next link only after it', async () => {
    const own = await open('tcp');

    await releaseMeshcoreOpen(own);

    expect(own.conn.close).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.meshcore.tcp.disconnect).not.toHaveBeenCalled();
    expect(window.electronAPI.meshcore.ws.disconnect).not.toHaveBeenCalled();
  });

  it('closes its own port when the newer link uses another one', async () => {
    const [ownRadio, newerRadio] = [new UsbRadio('own', 1), new UsbRadio('newer', 2)];
    const own = await open('serial', await usbConnection(ownRadio));
    const newer = await open('serial', await usbConnection(newerRadio));
    publishSerialOpenHold('meshcore', newerRadio.asPort());

    await releaseMeshcoreOpen(own);

    expect({ own: ownRadio.state, newer: newerRadio.state }).toEqual({
      own: 'closed',
      newer: 'open',
    });
    expect(connectionDriver.getSlot(own.transportId)).toBeUndefined();
    expect(connectionDriver.getHandle(identityId)).toBe(newer.conn);
    expect(getSerialOpenHold('meshcore')).toBe(newerRadio);
  });

  it('leaves the port open when the newer link uses the same one', async () => {
    const radio = new UsbRadio('radio', 1);
    const conn = await usbConnection(radio);
    const own = await open('serial', conn);
    await conn.close();
    const newer = await open('serial', await usbConnection(radio));
    publishSerialOpenHold('meshcore', radio.asPort());

    await releaseMeshcoreOpen(own);

    expect(radio.state).toBe('open');
    expect(connectionDriver.getSlot(own.transportId)).toBeUndefined();
    expect(connectionDriver.getHandle(identityId)).toBe(newer.conn);
    expect(getSerialOpenHold('meshcore')).toBe(radio);
  });

  it('gives up its serial port for other protocols', async () => {
    const radio = new UsbRadio('radio', 1);
    const own = await open('serial', await usbConnection(radio));
    publishSerialOpenHold('meshcore', radio.asPort());
    await open('tcp');

    await releaseMeshcoreOpen(own);

    expect(radio.state).toBe('closed');
    expect(getSerialOpenHold('meshcore')).toBeNull();
  });
});
