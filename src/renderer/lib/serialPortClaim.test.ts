import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SerialPortSignatureModule from './serialPortSignature';

vi.mock('./protocolRfAutoConnectGate', () => ({
  cancelProtocolRfAutoConnect: vi.fn(),
  abortProtocolRfAutoConnectSession: vi.fn(async () => {}),
  isProtocolSerialRfAutoConnectInFlight: vi.fn(() => false),
  isProtocolRfAutoConnectCancelled: vi.fn(() => false),
  getProtocolSerialRfAutoConnectEpoch: vi.fn(() => 0),
}));

vi.mock('./serialPortSignature', async (importOriginal) => ({
  ...(await importOriginal<typeof SerialPortSignatureModule>()),
  SERIAL_PORT_TAKEN_ERROR: 'taken',
  getPortSignature: vi.fn((port: SerialPort) => port.getInfo()),
  loadLastSerialPortSignature: vi.fn(() => null),
  signaturesEqual: vi.fn(
    (
      a: { usbVendorId?: number; usbProductId?: number; bluetoothServiceClassId?: string } | null,
      b: { usbVendorId?: number; usbProductId?: number; bluetoothServiceClassId?: string },
    ) => {
      if (!a) return false;
      return (
        a.usbVendorId === b.usbVendorId &&
        a.usbProductId === b.usbProductId &&
        (a.bluetoothServiceClassId ?? null) === (b.bluetoothServiceClassId ?? null)
      );
    },
  ),
}));

import {
  cancelProtocolRfAutoConnect,
  getProtocolSerialRfAutoConnectEpoch,
  isProtocolRfAutoConnectCancelled,
  isProtocolSerialRfAutoConnectInFlight,
} from './protocolRfAutoConnectGate';
import {
  registerMeshcomSerialDisconnectTarget,
  registerMeshcoreSerialDisconnectTarget,
  registerMeshtasticSerialDisconnectTarget,
} from './serialDisconnectRouter';
import {
  bindSerialClaimAttemptEpoch,
  cancelAllLoraRfAutoConnect,
  forgetLostSerialPort,
  getLastClaimedSerialPort,
  getSerialOpenHold,
  listAnyInAppSerialHolders,
  listInAppSerialHolders,
  noteConnectFailed,
  noteSerialPortUser,
  publishSerialOpenHold,
  releaseConflictingSerialSessions,
  releasePublishedSerialOpenHold,
  resetSerialClaimStateForTests,
  snapshotLoraSerialConnected,
  startSerialPortUse,
  withExclusiveSerialPortClaim,
} from './serialPortClaim';
import {
  areDifferentDevices,
  loadLastSerialPortSignature,
  notePluggedInPorts,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

function makePort(info: {
  usbVendorId?: number;
  usbProductId?: number;
  bluetoothServiceClassId?: string;
}): SerialPort {
  return {
    readable: null,
    writable: null,
    open: vi.fn(),
    close: vi.fn(),
    forget: vi.fn(),
    getInfo: () => info,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as SerialPort;
}

describe('serialPortClaim', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSerialClaimStateForTests();
    registerMeshtasticSerialDisconnectTarget(null);
    registerMeshcoreSerialDisconnectTarget(null);
    registerMeshcomSerialDisconnectTarget(null);
    vi.mocked(loadLastSerialPortSignature).mockReturnValue(null);
  });

  afterEach(() => {
    resetSerialClaimStateForTests();
    registerMeshtasticSerialDisconnectTarget(null);
    registerMeshcoreSerialDisconnectTarget(null);
    registerMeshcomSerialDisconnectTarget(null);
  });

  it('snapshotLoraSerialConnected reports each registered LoRa hold', () => {
    expect(snapshotLoraSerialConnected()).toEqual({
      meshtastic: false,
      meshcore: false,
      meshcom: false,
    });
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      onDisconnected: vi.fn(),
    });
    registerMeshcomSerialDisconnectTarget({
      isSerialConnected: () => false,
      onDisconnected: vi.fn(),
    });
    expect(snapshotLoraSerialConnected()).toEqual({
      meshtastic: true,
      meshcore: false,
      meshcom: false,
    });
  });

  it('listInAppSerialHolders skips the claiming protocol and unmatched ports', () => {
    const shared = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    const other = makePort({ usbVendorId: 0x1234, usbProductId: 0x5678 });
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      getOpenSerialPort: () => shared,
      onDisconnected: vi.fn(),
    });
    registerMeshcomSerialDisconnectTarget({
      isSerialConnected: () => true,
      getOpenSerialPort: () => other,
      onDisconnected: vi.fn(),
    });

    expect(listInAppSerialHolders('meshcore', null)).toEqual([]);
    expect(listInAppSerialHolders('meshcore', shared)).toEqual(['meshtastic']);
    expect(listInAppSerialHolders('meshtastic', shared)).toEqual([]);
  });

  it('listAnyInAppSerialHolders lists any serial hold without needing a claim port', () => {
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      onDisconnected: vi.fn(),
    });
    expect(listAnyInAppSerialHolders('meshcore')).toEqual(['meshtastic']);
    expect(listAnyInAppSerialHolders('meshtastic')).toEqual([]);
  });

  it('serializes concurrent releaseConflictingSerialSessions claims', async () => {
    const shared = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    let meshtasticHolding = true;
    const releaseHold = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      meshtasticHolding = false;
    });
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => meshtasticHolding,
      getOpenSerialPort: () => shared,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    const first = releaseConflictingSerialSessions('meshcore', shared);
    const second = releaseConflictingSerialSessions('meshcom', shared);
    await Promise.all([first, second]);

    // First claim yields Meshtastic; second runs after and finds no holder.
    expect(releaseHold).toHaveBeenCalledTimes(1);
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshtastic');
  });

  it('releaseConflictingSerialSessions logs isSerialConnected before yield', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const shared = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      getOpenSerialPort: () => shared,
      onDisconnected: vi.fn(),
      releaseHold: vi.fn().mockResolvedValue(undefined),
    });

    await releaseConflictingSerialSessions('meshcore', shared);

    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining(
        '[serialPortClaim] open for meshcore; isSerialConnected={"meshtastic":true,"meshcore":false,"meshcom":false}',
      ),
    );
    debug.mockRestore();
  });

  it('releaseConflictingSerialSessions releases a same-port holder and cancels its auto-connect', async () => {
    const shared = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      getOpenSerialPort: () => shared,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', shared);

    expect(releaseHold).toHaveBeenCalledTimes(1);
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshtastic');
  });

  it('releaseConflictingSerialSessions yields on matching USB signature without live port handle', async () => {
    const claim = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    vi.mocked(loadLastSerialPortSignature).mockReturnValue({
      usbVendorId: 0x303a,
      usbProductId: 0x1001,
    });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', claim);

    expect(releaseHold).toHaveBeenCalledTimes(1);
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshtastic');
  });

  it('MeshCom claim does not yield another protocol on shared USB signature alone', async () => {
    const claim = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    vi.mocked(loadLastSerialPortSignature).mockReturnValue({
      usbVendorId: 0x303a,
      usbProductId: 0x1001,
    });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcom', claim);

    // MeshCom must not releaseHold on signature alone; still cancels a connected peer that
    // conflicts via shared last-USB signature (no live handle).
    expect(releaseHold).not.toHaveBeenCalled();
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshtastic');
    expect(cancelProtocolRfAutoConnect).not.toHaveBeenCalledWith('meshcore');
  });

  it('releaseConflictingSerialSessions leaves a different USB device alone', async () => {
    const held = makePort({ usbVendorId: 0x1111, usbProductId: 0x2222 });
    const claim = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      getOpenSerialPort: () => held,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', claim);

    // Different USB device — do not cancel unrelated peer auto-connect (e.g. BLE on another radio).
    expect(releaseHold).not.toHaveBeenCalled();
    expect(cancelProtocolRfAutoConnect).not.toHaveBeenCalled();
  });

  describe('two radios of the same model', () => {
    const makeRadio = (connected: boolean) =>
      Object.assign(makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 }), { connected });

    it.each([
      { held: true, claimed: true, yields: false },
      { held: false, claimed: true, yields: true },
      { held: true, claimed: false, yields: true },
    ])(
      'yields: $yields when plugged in is the port in use: $held, the claimed one: $claimed',
      async ({ held, claimed, yields }) => {
        const inUse = makeRadio(held);
        const releaseHold = vi.fn().mockResolvedValue(undefined);
        registerMeshtasticSerialDisconnectTarget({
          isSerialConnected: () => true,
          getOpenSerialPort: () => inUse,
          onDisconnected: vi.fn(),
          releaseHold,
        });

        await releaseConflictingSerialSessions('meshcore', makeRadio(claimed));

        expect(releaseHold).toHaveBeenCalledTimes(yields ? 1 : 0);
      },
    );

    it.each(['meshtastic', 'meshcore'] as const)(
      'the new port of the one that was unplugged last is only for %s, which used it',
      async (protocol) => {
        const first = makeRadio(true);
        const second = makeRadio(true);
        noteSerialPortUser('meshtastic', first);
        noteSerialPortUser('meshcore', second);
        notePluggedInPorts([first, second]);
        for (const register of [
          registerMeshtasticSerialDisconnectTarget,
          registerMeshcoreSerialDisconnectTarget,
        ]) {
          register({
            isSerialConnected: () => false,
            onDisconnected: vi.fn(),
            keepsLastPort: () => true,
          });
        }
        const [stays, leaves] = protocol === 'meshtastic' ? [first, second] : [second, first];
        Object.assign(leaves, { connected: false });
        notePluggedInPorts([stays]);
        Object.assign(stays, { connected: false });
        const again = makeRadio(true);
        const reopen = (claiming: MeshProtocol) =>
          withExclusiveSerialPortClaim(claiming, again, () => Promise.resolve('opened'), {
            reopen: true,
          });

        const other = protocol === 'meshtastic' ? 'meshcore' : 'meshtastic';
        await expect(reopen(other)).rejects.toThrow('the radio of another protocol');
        await expect(reopen(protocol)).resolves.toBe('opened');

        noteSerialPortUser(protocol, again);
        expect(areDifferentDevices(again, leaves)).toBe(true);
      },
    );

    it.each([
      { isWanted: true, result: 'the radio of another protocol' },
      { isWanted: false, result: 'opened' },
    ])(
      'the new port of the one unplugged last, opened for the first one: $result when the other protocol still waits: $isWanted',
      async ({ isWanted, result }) => {
        const own = makeRadio(true);
        const other = makeRadio(true);
        noteSerialPortUser('meshtastic', own);
        noteSerialPortUser('meshcore', other);
        notePluggedInPorts([own, other]);
        registerMeshcoreSerialDisconnectTarget({
          isSerialConnected: () => false,
          onDisconnected: vi.fn(),
          keepsLastPort: () => isWanted,
        });
        Object.assign(own, { connected: false });
        notePluggedInPorts([other]);
        Object.assign(other, { connected: false });

        const reopened = withExclusiveSerialPortClaim(
          'meshtastic',
          makeRadio(true),
          () => Promise.resolve('opened'),
          { reopen: true },
        ).catch((e: unknown) => String(e));

        expect(await reopened).toContain(result);
      },
    );

    it('a protocol opens the one radio that two used, when the user has disconnected the other', async () => {
      const before = makeRadio(true);
      noteSerialPortUser('meshtastic', before);
      notePluggedInPorts([before]);
      Object.assign(before, { connected: false });
      const after = makeRadio(true);
      noteSerialPortUser('meshcore', after);
      notePluggedInPorts([after]);
      Object.assign(after, { connected: false });

      await expect(
        withExclusiveSerialPortClaim(
          'meshtastic',
          makeRadio(true),
          () => Promise.resolve('opened'),
          { reopen: true },
        ),
      ).resolves.toBe('opened');
    });

    it('each protocol opens its own again', async () => {
      const first = makeRadio(true);
      const second = makeRadio(true);
      noteSerialPortUser('meshtastic', first);
      noteSerialPortUser('meshcore', second);
      registerMeshcoreSerialDisconnectTarget({
        isSerialConnected: () => false,
        onDisconnected: vi.fn(),
        keepsLastPort: () => true,
      });
      const reopen = (port: SerialPort) =>
        withExclusiveSerialPortClaim('meshtastic', port, () => Promise.resolve('opened'), {
          reopen: true,
        });

      await expect(reopen(first)).resolves.toBe('opened');
      await expect(reopen(second)).rejects.toThrow('taken');
    });
  });

  it('releaseConflictingSerialSessions skips the claiming protocol itself', async () => {
    const port = makePort({ usbVendorId: 1, usbProductId: 2 });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshcoreSerialDisconnectTarget({
      isSerialConnected: () => true,
      getOpenSerialPort: () => port,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', port);

    expect(releaseHold).not.toHaveBeenCalled();
  });

  it('releaseConflictingSerialSessions skips disconnected protocols', async () => {
    const port = makePort({ usbVendorId: 1, usbProductId: 2 });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => false,
      getOpenSerialPort: () => port,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', port);

    expect(releaseHold).not.toHaveBeenCalled();
  });

  it('cancelAllLoraRfAutoConnect cancels meshtastic, meshcore, and meshcom', () => {
    cancelAllLoraRfAutoConnect();
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshtastic');
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshcore');
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshcom');
  });

  it('does not cancel an in-flight auto-connect that has not opened a port', async () => {
    vi.mocked(isProtocolSerialRfAutoConnectInFlight).mockReturnValue(true);
    const port = makePort({ usbVendorId: 1, usbProductId: 2 });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => false,
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', port);

    expect(releaseHold).not.toHaveBeenCalled();
    expect(cancelProtocolRfAutoConnect).not.toHaveBeenCalled();
  });

  it('yields a published port hold before the runtime session is registered', async () => {
    const port = makePort({ usbVendorId: 1, usbProductId: 2 });
    const cancel = vi.fn().mockResolvedValue(undefined);
    (port as { readable: ReadableStream | null }).readable = {
      cancel,
    } as unknown as ReadableStream;
    publishSerialOpenHold('meshtastic', port);
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => getSerialOpenHold('meshtastic') != null,
      getOpenSerialPort: () => getSerialOpenHold('meshtastic'),
      onDisconnected: vi.fn(),
      releaseHold,
    });

    await releaseConflictingSerialSessions('meshcore', port);

    expect(releaseHold).toHaveBeenCalledTimes(1);
    expect(cancelProtocolRfAutoConnect).toHaveBeenCalledWith('meshtastic');
  });

  it('withExclusiveSerialPortClaim aborts when the bound attempt epoch no longer matches', async () => {
    vi.mocked(isProtocolSerialRfAutoConnectInFlight).mockReturnValue(false);
    vi.mocked(isProtocolRfAutoConnectCancelled).mockReturnValue(false);
    vi.mocked(getProtocolSerialRfAutoConnectEpoch).mockReturnValue(2);
    bindSerialClaimAttemptEpoch('meshcore', 1);
    const port = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    let openCalled = false;

    await expect(
      withExclusiveSerialPortClaim('meshcore', port, () => {
        openCalled = true;
        return Promise.resolve('opened');
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(openCalled).toBe(false);
  });

  it('withExclusiveSerialPortClaim publishes the opened port before returning', async () => {
    const port = makePort({ usbVendorId: 1, usbProductId: 2 });
    await withExclusiveSerialPortClaim('meshtastic', port, () => Promise.resolve('ok'));
    expect(getSerialOpenHold('meshtastic')).toBe(port);
  });

  it('withExclusiveSerialPortClaim aborts superseded serial auto-connect before open', async () => {
    vi.mocked(isProtocolSerialRfAutoConnectInFlight).mockReturnValue(true);
    vi.mocked(getProtocolSerialRfAutoConnectEpoch).mockReturnValue(1);
    vi.mocked(isProtocolRfAutoConnectCancelled).mockReturnValue(true);
    const port = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    let openCalled = false;

    await expect(
      withExclusiveSerialPortClaim('meshcore', port, () => {
        openCalled = true;
        return Promise.resolve('opened');
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(openCalled).toBe(false);
  });

  it('MeshCore claim releases Meshtastic before open would see a locked port (bundle regression)', async () => {
    // Reproduces developer-bundle timeline: Meshtastic auto-open holds COM2 streams;
    // MeshCore select then open must yield Meshtastic first or Chromium throws already-open.
    const shared = makePort({ usbVendorId: 12346, usbProductId: 4097 });
    let meshtasticStillHolding = true;
    const releaseHold = vi.fn(() => {
      meshtasticStillHolding = false;
      return Promise.resolve();
    });
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => meshtasticStillHolding,
      getOpenSerialPort: () => (meshtasticStillHolding ? shared : null),
      onDisconnected: vi.fn(),
      releaseHold,
    });

    const open = vi.fn(() => {
      if (meshtasticStillHolding) {
        return Promise.reject(
          new Error("Failed to execute 'open' on 'SerialPort': The port is already open."),
        );
      }
      return Promise.resolve();
    });

    await expect(open()).rejects.toThrow(/already open/);

    await releaseConflictingSerialSessions('meshcore', shared);
    expect(releaseHold).toHaveBeenCalledTimes(1);
    expect(meshtasticStillHolding).toBe(false);
    await expect(open()).resolves.toBeUndefined();
  });

  describe('a port that another protocol has used since', () => {
    const port = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    const samePortAgain = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    const otherDevice = makePort({ usbVendorId: 0x10c4, usbProductId: 0xea60 });
    const open = vi.fn(() => Promise.resolve('opened'));
    const reopen = (claimed = port) =>
      withExclusiveSerialPortClaim('meshtastic', claimed, open, { reopen: true });
    /** MeshCore has no link. */
    function meshcoreWithoutLink(keepsLastPort: boolean) {
      const releaseHold = vi.fn(() => Promise.resolve());
      registerMeshcoreSerialDisconnectTarget({
        isSerialConnected: () => false,
        onDisconnected: vi.fn(),
        releaseHold,
        keepsLastPort: () => keepsLastPort,
      });
      return releaseHold;
    }

    beforeEach(() => {
      open.mockClear();
      vi.mocked(isProtocolSerialRfAutoConnectInFlight).mockReturnValue(false);
      noteSerialPortUser('meshtastic', port);
      noteSerialPortUser('meshcore', port);
    });

    it.each([
      { which: 'the same port', claimed: port },
      { which: 'a new port object of the device', claimed: samePortAgain },
    ])('is not opened again: $which', async ({ claimed }) => {
      const releaseHold = meshcoreWithoutLink(true);

      await expect(reopen(claimed)).rejects.toThrow('taken');
      expect(open).not.toHaveBeenCalled();
      expect(releaseHold).not.toHaveBeenCalled();
    });

    it('is opened again when the user has disconnected the other one', async () => {
      meshcoreWithoutLink(false);

      await expect(reopen()).resolves.toBe('opened');
    });

    it('goes back to the one that used it before the one that the user has disconnected', async () => {
      meshcoreWithoutLink(false);
      registerMeshtasticSerialDisconnectTarget({
        isSerialConnected: () => false,
        onDisconnected: vi.fn(),
        keepsLastPort: () => true,
      });

      await expect(
        withExclusiveSerialPortClaim('meshcom', port, open, { reopen: true }),
      ).rejects.toThrow('taken');
      await expect(reopen()).resolves.toBe('opened');
    });

    it.each(['connect', 'reconnect'])(
      'is not for a %s that the radio answers after the user has started the next one',
      async (kind) => {
        noteSerialPortUser('meshtastic', port);
        meshcoreWithoutLink(true);
        const older = startSerialPortUse('meshcore', { reopen: kind === 'reconnect' });
        startSerialPortUse('meshcore');
        older.hasAnswered(port);

        await expect(reopen()).resolves.toBe('opened');
      },
    );

    it('is opened again by the one that used it last', async () => {
      meshcoreWithoutLink(true);
      noteSerialPortUser('meshtastic', port);

      await expect(reopen()).resolves.toBe('opened');
    });

    it('does not keep another USB device from being opened again', async () => {
      meshcoreWithoutLink(true);

      await expect(reopen(otherDevice)).resolves.toBe('opened');
    });

    it('is taken by a connect that is not a reconnect', async () => {
      meshcoreWithoutLink(true);

      await expect(withExclusiveSerialPortClaim('meshtastic', port, open)).resolves.toBe('opened');
    });

    it('is opened again when the app itself has opened it for the other one', async () => {
      noteSerialPortUser('meshtastic', port);
      meshcoreWithoutLink(true);
      publishSerialOpenHold('meshcore', port, { reopen: true });

      await expect(reopen()).resolves.toBe('opened');
      expect(getSerialOpenHold('meshcore')).toBeNull();
    });

    it('does not wait for a connect of the other one to another USB device', async () => {
      noteSerialPortUser('meshtastic', port);
      meshcoreWithoutLink(true);
      publishSerialOpenHold('meshcore', otherDevice);

      await expect(reopen()).resolves.toBe('opened');
    });

    it('can be opened again by a connect that the radio has not answered yet', async () => {
      meshcoreWithoutLink(true);
      publishSerialOpenHold('meshtastic', port);
      await releasePublishedSerialOpenHold('meshtastic');
      // Another radio answers another protocol.
      noteSerialPortUser('meshcom', otherDevice);
      const fails = () => Promise.reject(new Error('The radio is busy'));

      // The app's own reconnect, after the computer has slept.
      await expect(
        withExclusiveSerialPortClaim('meshtastic', port, fails, { reopen: true }),
      ).rejects.toThrow('The radio is busy');
      await expect(reopen()).resolves.toBe('opened');

      // The radio answers it, or the other one.
      noteSerialPortUser('meshcore', port);
      await expect(reopen()).rejects.toThrow('taken');
    });

    it('is left to the next connect of the other one when another device answers the one before', async () => {
      noteSerialPortUser('meshtastic', port);
      meshcoreWithoutLink(true);
      const older = startSerialPortUse('meshcore');
      startSerialPortUse('meshcore');
      publishSerialOpenHold('meshcore', port);
      older.hasAnswered(otherDevice);

      await expect(reopen()).rejects.toThrow('Another protocol is connecting');
    });

    it('is left to the other one until the port of a connect that the user replaced is closed', async () => {
      noteSerialPortUser('meshtastic', port);
      meshcoreWithoutLink(true);
      const older = startSerialPortUse('meshcore');
      startSerialPortUse('meshcore');
      publishSerialOpenHold('meshcore', port);
      older.hasOpened();

      await expect(reopen()).rejects.toThrow('Another protocol is connecting');
      await releasePublishedSerialOpenHold('meshcore');
      await expect(reopen()).resolves.toBe('opened');
    });

    it('is left to a connect of the other one that had to open it again', async () => {
      noteSerialPortUser('meshtastic', port);
      meshcoreWithoutLink(true);
      publishSerialOpenHold('meshcore', port);
      await withExclusiveSerialPortClaim('meshcore', port, open, { reopen: true });

      await expect(reopen()).rejects.toThrow('Another protocol is connecting');
    });

    it('does not wait for an earlier connect of the other one', async () => {
      noteSerialPortUser('meshtastic', port);
      meshcoreWithoutLink(true);
      publishSerialOpenHold('meshcore', port);
      await releasePublishedSerialOpenHold('meshcore');

      await expect(reopen()).resolves.toBe('opened');
    });

    it('is left to a connect of the other one that the radio can still answer', async () => {
      vi.useFakeTimers();
      try {
        noteSerialPortUser('meshtastic', port);
        meshcoreWithoutLink(true);
        publishSerialOpenHold('meshcore', port);

        await vi.advanceTimersByTimeAsync(29_000);
        // Not for good, as with one that the radio has answered.
        await expect(reopen()).rejects.toThrow('Another protocol is connecting');
        expect(getSerialOpenHold('meshcore')).toBe(port);

        await vi.advanceTimersByTimeAsync(1_000);
        await expect(reopen()).resolves.toBe('opened');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('the second try of an automatic connect', () => {
    const port = makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 });
    const otherDevice = makePort({ usbVendorId: 0x10c4, usbProductId: 0xea60 });
    const noAnswer = async () => {
      await withExclusiveSerialPortClaim('meshcore', port, () => Promise.resolve());
      await releasePublishedSerialOpenHold('meshcore');
    };
    const notOpened = async () => {
      const open = () => Promise.reject(new Error('Failed to open serial port.'));
      await expect(withExclusiveSerialPortClaim('meshcore', port, open)).rejects.toThrow('open');
    };
    const answeredOnce = async () => {
      await withExclusiveSerialPortClaim('meshcore', port, () => Promise.resolve());
      noteSerialPortUser('meshcore', port);
      await releasePublishedSerialOpenHold('meshcore');
    };
    const openedFor = (held: SerialPort) => () => {
      publishSerialOpenHold('meshtastic', held, { reopen: true });
    };
    const answered = () => {
      publishSerialOpenHold('meshtastic', port);
      noteSerialPortUser('meshtastic', port);
    };

    const picked = () => {
      publishSerialOpenHold('meshtastic', port);
    };
    const tryAgain = () => {
      startSerialPortUse('meshcore', { retry: true });
      return withExclusiveSerialPortClaim('meshcore', port, () => Promise.resolve('opened'), {
        retry: true,
      });
    };

    beforeEach(() => {
      vi.mocked(isProtocolSerialRfAutoConnectInFlight).mockReturnValue(false);
    });

    it.each([
      { first: 'no answer', fails: noAnswer, since: 'nothing', run: () => {}, may: true },
      { first: 'no answer', fails: noAnswer, since: 'opened', run: openedFor(port), may: false },
      { first: 'no answer', fails: noAnswer, since: 'answered', run: answered, may: false },
      {
        first: 'no answer',
        fails: noAnswer,
        since: 'another device',
        run: openedFor(otherDevice),
        may: true,
      },
      { first: 'not opened', fails: notOpened, since: 'opened', run: openedFor(port), may: true },
      { first: 'not opened', fails: notOpened, since: 'picked', run: picked, may: false },
      {
        first: 'not opened',
        fails: notOpened,
        since: 'opened at app start',
        run: () => {
          picked();
          vi.mocked(isProtocolSerialRfAutoConnectInFlight).mockImplementation(
            (protocol) => protocol === 'meshtastic',
          );
        },
        may: true,
      },
      { first: 'answered', fails: answeredOnce, since: 'opened', run: openedFor(port), may: true },
      { first: 'not opened', fails: notOpened, since: 'answered', run: answered, may: false },
      {
        first: 'not opened, no answer to an earlier connect',
        fails: async () => {
          await noAnswer();
          // The driver does this at the start of each connect.
          startSerialPortUse('meshcore');
          await notOpened();
        },
        since: 'opened',
        run: openedFor(port),
        may: true,
      },
    ])('first: $first, the other one since: $since -> $may', async ({ fails, run, may }) => {
      await fails();
      run();

      if (may) await expect(tryAgain()).resolves.toBe('opened');
      else await expect(tryAgain()).rejects.toThrow('taken');
    });

    it('waits until another protocol has opened the port', async () => {
      await noAnswer();
      let opened!: () => void;
      const opening = withExclusiveSerialPortClaim(
        'meshtastic',
        port,
        () => new Promise<void>((resolve) => (opened = resolve)),
      );
      await vi.waitFor(() => {
        expect(opened).toBeDefined();
      });
      const again = tryAgain();
      opened();
      await opening;

      await expect(again).rejects.toThrow('taken');
    });
  });

  it('the USB port that works is kept when an older connect over TCP gets its answer late', () => {
    const port = Object.assign(makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 }), {
      connected: true,
    });
    const overTcp = startSerialPortUse('meshcore');
    startSerialPortUse('meshcore').hasAnswered(port);

    overTcp.hasAnswered(null);

    noteConnectFailed('meshcore');
    expect(getLastClaimedSerialPort('meshcore')).toBe(port);
  });

  describe('the permission for a port that a protocol no longer looks for', () => {
    const lost = () => {
      const forget = vi.fn(() => Promise.resolve());
      const port = Object.assign(makePort({ usbVendorId: 0x303a, usbProductId: 0x1001 }), {
        forget,
      });
      return { port, forget };
    };

    it('is given up', async () => {
      const { port, forget } = lost();
      noteSerialPortUser('meshtastic', port);
      publishSerialOpenHold('meshtastic', port);

      await forgetLostSerialPort('meshtastic', port);

      expect(forget).toHaveBeenCalledOnce();
    });

    it('is kept while another protocol has the port open', async () => {
      const { port, forget } = lost();
      publishSerialOpenHold('meshcore', port);

      await forgetLostSerialPort('meshtastic', port);

      expect(forget).not.toHaveBeenCalled();
    });

    it('is kept while another protocol waits for it', async () => {
      const { port, forget } = lost();
      noteSerialPortUser('meshcore', port);
      registerMeshcoreSerialDisconnectTarget({
        isSerialConnected: () => false,
        onDisconnected: vi.fn(),
        keepsLastPort: () => true,
      });

      await forgetLostSerialPort('meshtastic', port);

      expect(forget).not.toHaveBeenCalled();
    });
  });
});
