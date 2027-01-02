import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  areDifferentDevices,
  forgetAmbiguousSerialPortSignature,
  getPortSignature,
  isAmbiguousSerialPortMatchError,
  isSerialNoMatchError,
  LAST_SERIAL_PORT_SIGNATURE_KEY,
  loadLastSerialPortSignature,
  persistSerialPortIdentity,
  saveLastSerialPortSignature,
  selectGrantedSerialPort,
  SERIAL_MULTIPLE_MATCH_ERROR,
  SERIAL_NO_MATCH_ERROR,
  signaturesEqual,
} from './serialPortSignature';

function mockPort(opts: {
  portId?: string;
  usbVendorId?: number;
  usbProductId?: number;
  serialNumber?: string;
  bluetoothServiceClassId?: string;
}): SerialPort {
  return {
    getInfo: () => ({
      usbVendorId: opts.usbVendorId,
      usbProductId: opts.usbProductId,
      serialNumber: opts.serialNumber,
      bluetoothServiceClassId: opts.bluetoothServiceClassId,
    }),
    portId: opts.portId,
  } as SerialPort & { portId?: string };
}

describe('serialPortSignature', () => {
  afterEach(() => {
    localStorage.removeItem(LAST_SERIAL_PORT_SIGNATURE_KEY);
    vi.restoreAllMocks();
  });

  it('selectGrantedSerialPort matches by portId when present', () => {
    const a = mockPort({ portId: 'id-a', usbVendorId: 1, usbProductId: 2 });
    const b = mockPort({ portId: 'id-b', usbVendorId: 9, usbProductId: 9 });
    expect(selectGrantedSerialPort([a, b], 'id-b')).toBe(b);
  });

  it('selectGrantedSerialPort matches by saved signature when portId missing', () => {
    localStorage.setItem(
      LAST_SERIAL_PORT_SIGNATURE_KEY,
      JSON.stringify({ usbVendorId: 4292, usbProductId: 60000 }),
    );
    const wrong = mockPort({ usbVendorId: 1086, usbProductId: 39481 });
    const right = mockPort({ usbVendorId: 4292, usbProductId: 60000 });
    expect(selectGrantedSerialPort([wrong, right], 'stale-id-that-does-not-exist')).toBe(right);
  });

  it('selectGrantedSerialPort throws when nothing matches and logs fingerprints', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    localStorage.setItem(
      LAST_SERIAL_PORT_SIGNATURE_KEY,
      JSON.stringify({ usbVendorId: 1, usbProductId: 1 }),
    );
    const ports = [mockPort({ portId: 'p1', usbVendorId: 2, usbProductId: 2 })];
    expect(() => selectGrantedSerialPort(ports, null)).toThrow(SERIAL_NO_MATCH_ERROR);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('"reason":"no-match"'));
  });

  it('selectGrantedSerialPort throws when multiple ports match the saved signature', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    localStorage.setItem(
      LAST_SERIAL_PORT_SIGNATURE_KEY,
      JSON.stringify({ usbVendorId: 4292, usbProductId: 60016 }),
    );
    const standard = mockPort({
      portId: 'com12',
      usbVendorId: 4292,
      usbProductId: 60016,
      serialNumber: 'shared',
    });
    const enhanced = mockPort({
      portId: 'com13',
      usbVendorId: 4292,
      usbProductId: 60016,
      serialNumber: 'shared',
    });
    expect(() => selectGrantedSerialPort([standard, enhanced], 'stale-id')).toThrow(
      SERIAL_MULTIPLE_MATCH_ERROR,
    );
    expect(isAmbiguousSerialPortMatchError(new Error(SERIAL_MULTIPLE_MATCH_ERROR))).toBe(true);
    expect(isSerialNoMatchError(new Error(SERIAL_NO_MATCH_ERROR))).toBe(true);
    expect(isSerialNoMatchError(new Error(SERIAL_MULTIPLE_MATCH_ERROR))).toBe(false);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('"reason":"ambiguous"'));
  });

  it('isSerialNoMatchError detects the no-match message', () => {
    expect(isSerialNoMatchError(new Error(SERIAL_NO_MATCH_ERROR))).toBe(true);
    expect(isSerialNoMatchError(SERIAL_NO_MATCH_ERROR)).toBe(true);
    expect(isSerialNoMatchError(new Error('other'))).toBe(false);
  });

  it('selectGrantedSerialPort disambiguates by serialNumber when both sides expose it', () => {
    localStorage.setItem(
      LAST_SERIAL_PORT_SIGNATURE_KEY,
      JSON.stringify({
        usbVendorId: 4292,
        usbProductId: 60016,
        serialNumber: 'right-sn',
      }),
    );
    const wrong = mockPort({
      usbVendorId: 4292,
      usbProductId: 60016,
      serialNumber: 'wrong-sn',
    });
    const right = mockPort({
      usbVendorId: 4292,
      usbProductId: 60016,
      serialNumber: 'right-sn',
    });
    expect(selectGrantedSerialPort([wrong, right], null)).toBe(right);
  });

  describe('the radio saved for one protocol', () => {
    const own = mockPort({ usbVendorId: 1, usbProductId: 1 });
    const lastOfAll = mockPort({ usbVendorId: 2, usbProductId: 2 });

    beforeEach(() => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      persistSerialPortIdentity(lastOfAll);
    });

    afterEach(() => {
      localStorage.clear();
    });

    it('counts for that protocol instead of the one that any protocol opened last', () => {
      saveLastSerialPortSignature(own, 'meshcore');
      const ports = [lastOfAll, own];
      const saved = loadLastSerialPortSignature('meshcore');
      expect(selectGrantedSerialPort(ports, null, null, saved)).toBe(own);
      expect(selectGrantedSerialPort(ports, null)).toBe(lastOfAll);
    });

    it('is not replaced by the one of another protocol while it is unplugged', () => {
      saveLastSerialPortSignature(own, 'meshcore');
      const saved = loadLastSerialPortSignature('meshcore');
      expect(() => selectGrantedSerialPort([lastOfAll], null, null, saved)).toThrow(
        SERIAL_NO_MATCH_ERROR,
      );
    });

    it('is the one of an older version, which saved one for all protocols', () => {
      const saved = loadLastSerialPortSignature('meshcore');
      expect(selectGrantedSerialPort([own, lastOfAll], null, null, saved)).toBe(lastOfAll);
    });

    it('is forgotten on giving up only if it can also be the one of another protocol', () => {
      const isSaved = (protocol: string) =>
        localStorage.getItem(`${LAST_SERIAL_PORT_SIGNATURE_KEY}:${protocol}`) !== null;
      saveLastSerialPortSignature(lastOfAll, 'meshcore');
      saveLastSerialPortSignature(own, 'meshcom');
      forgetAmbiguousSerialPortSignature('meshcore');
      expect(isSaved('meshcore')).toBe(true);

      saveLastSerialPortSignature(own, 'meshcore');
      forgetAmbiguousSerialPortSignature('meshcore');
      expect([isSaved('meshcore'), isSaved('meshcom')]).toEqual([false, true]);
    });
  });

  describe('selectGrantedSerialPort for a caller that had a port', () => {
    const usb = { usbVendorId: 4292, usbProductId: 60000 };
    // Saved by another protocol, which opened its own radio since.
    const other = mockPort({ portId: 'other', usbVendorId: 1, usbProductId: 2 });

    beforeEach(() => {
      localStorage.setItem(
        LAST_SERIAL_PORT_SIGNATURE_KEY,
        JSON.stringify({ usbVendorId: 1, usbProductId: 2 }),
      );
      vi.spyOn(console, 'debug').mockImplementation(() => {});
    });

    it('takes that port, also when another one has the same USB signature', () => {
      const own = mockPort(usb);
      expect(selectGrantedSerialPort([other, mockPort(usb), own], 'other', own)).toBe(own);
    });

    it('finds the device by its own id after it got a new port', () => {
      const own = mockPort({ portId: 'own', ...usb });
      const again = mockPort({ portId: 'own', ...usb });
      const twin = mockPort({ portId: 'twin', ...usb });
      expect(selectGrantedSerialPort([other, twin, again], 'other', own)).toBe(again);
    });

    it('finds the device by its own USB signature after it got a new port', () => {
      const own = mockPort(usb);
      const again = mockPort(usb);
      expect(selectGrantedSerialPort([other, again], 'other', own)).toBe(again);
    });

    it('does not take the radio of the other protocol when its own one is away', () => {
      const own = mockPort(usb);
      expect(() => selectGrantedSerialPort([other], 'other', own)).toThrow(SERIAL_NO_MATCH_ERROR);
    });
  });

  describe('areDifferentDevices', () => {
    const makePort = (connected?: boolean) => Object.assign(mockPort({}), { connected });

    it('is not known of a port and the one that it may have got after it was plugged in again', () => {
      const old = makePort(false);
      expect(areDifferentDevices(old, makePort(true))).toBe(false);
      expect(areDifferentDevices(makePort(true), old)).toBe(false);
      expect(areDifferentDevices(makePort(), makePort())).toBe(false);
    });

    it('stays true of two that were plugged in at the same time', () => {
      const a = makePort(true);
      const b = makePort(true);
      expect(areDifferentDevices(a, b)).toBe(true);
      a.connected = false;
      expect(areDifferentDevices(a, b)).toBe(true);
      expect(areDifferentDevices(b, a)).toBe(true);
    });

    it('is known of all ports that the app has seen in one list', () => {
      const ports = [makePort(true), makePort(true), makePort(true)];
      expect(() => selectGrantedSerialPort(ports)).toThrow();
      for (const port of ports) port.connected = false;
      expect(areDifferentDevices(ports[0], ports[2])).toBe(true);
      expect(areDifferentDevices(ports[2], ports[1])).toBe(true);
    });

    it('is not true of a port and itself', () => {
      const port = makePort(true);
      expect(areDifferentDevices(port, port)).toBe(false);
    });
  });

  it('getPortSignature includes serialNumber when present', () => {
    const port = mockPort({
      usbVendorId: 1,
      usbProductId: 2,
      serialNumber: ' ABC ',
    });
    expect(getPortSignature(port)).toEqual({
      usbVendorId: 1,
      usbProductId: 2,
      bluetoothServiceClassId: undefined,
      serialNumber: 'ABC',
    });
  });

  it('signaturesEqual compares bluetoothServiceClassId', () => {
    expect(
      signaturesEqual({ bluetoothServiceClassId: 'abc' }, { bluetoothServiceClassId: 'abc' }),
    ).toBe(true);
    expect(
      signaturesEqual({ bluetoothServiceClassId: 'abc' }, { bluetoothServiceClassId: 'xyz' }),
    ).toBe(false);
  });

  it('signaturesEqual ignores missing serialNumber on one side', () => {
    expect(
      signaturesEqual(
        { usbVendorId: 1, usbProductId: 2, serialNumber: 'only-a' },
        { usbVendorId: 1, usbProductId: 2 },
      ),
    ).toBe(true);
  });

  it('signaturesEqual rejects differing serialNumbers when both present', () => {
    expect(
      signaturesEqual(
        { usbVendorId: 1, usbProductId: 2, serialNumber: 'a' },
        { usbVendorId: 1, usbProductId: 2, serialNumber: 'b' },
      ),
    ).toBe(false);
  });
});
