// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  gaveUpOnChosen,
  noteChosenPort,
  noteSavedPortAsChosen,
  noteWake,
  resetChosenPortsForTests,
  saveOpenedSerialPort,
} from './serialChosenPort';
import {
  loadLastSerialPortSignature,
  persistSerialPortIdentity,
  saveLastSerialPortSignature,
} from './serialPortSignature';

function portOf(usbProductId: number): SerialPort {
  return { connected: true, getInfo: () => ({ usbVendorId: 0x303a, usbProductId }) } as SerialPort;
}

describe('the port that is saved for all protocols', () => {
  beforeEach(() => {
    localStorage.clear();
    resetChosenPortsForTests();
  });

  it('is the chosen one that the app has opened again on a new port', () => {
    noteChosenPort('meshtastic', { ...portOf(1), connected: false });
    saveOpenedSerialPort('meshcore', portOf(2));

    saveOpenedSerialPort('meshtastic', portOf(1), { reopen: true });

    expect(loadLastSerialPortSignature()?.usbProductId).toBe(1);
  });

  it('is the chosen one that the app has opened again when another one is of the same model', () => {
    const port = portOf(1);
    noteChosenPort('meshtastic', port);
    saveOpenedSerialPort('meshcore', portOf(1));
    saveOpenedSerialPort('meshcore', portOf(2));

    saveOpenedSerialPort('meshtastic', port, { reopen: true });

    expect(loadLastSerialPortSignature()?.usbProductId).toBe(1);
  });

  it('stays when its radio is unplugged at app start', () => {
    persistSerialPortIdentity(portOf(3));
    const ports = [portOf(1), portOf(2)];
    noteSavedPortAsChosen('meshtastic', ports);
    noteSavedPortAsChosen('meshcore', ports);

    saveOpenedSerialPort('meshtastic', ports[0], { reopen: true });

    expect(loadLastSerialPortSignature()?.usbProductId).toBe(3);
  });

  it('is the chosen one again only once after a wake when the app opens another one', () => {
    persistSerialPortIdentity(portOf(2));
    const ports = [portOf(1), portOf(2)];
    noteSavedPortAsChosen('meshtastic', ports);
    const saved = [];
    for (const isAfterWake of [false, true, false]) {
      saveOpenedSerialPort('meshcore', portOf(3));
      if (isAfterWake) noteWake('meshtastic');
      saveOpenedSerialPort('meshtastic', ports[0], { reopen: true });
      saved.push(loadLastSerialPortSignature()?.usbProductId);
    }

    expect(saved).toEqual([3, 2, 3]);
  });

  it('stays after a wake when another protocol has taken the chosen one since', () => {
    const port = portOf(1);
    noteChosenPort('meshtastic', port);
    saveOpenedSerialPort('meshcore', port);
    saveOpenedSerialPort('meshcore', portOf(2));
    noteWake('meshtastic');

    saveOpenedSerialPort('meshtastic', port, { reopen: true });

    expect(loadLastSerialPortSignature()?.usbProductId).toBe(2);
  });

  it('is given up with the chosen port, also if that has never answered the protocol', () => {
    saveLastSerialPortSignature(portOf(1), 'meshcore');
    const port = portOf(2);
    saveOpenedSerialPort('meshcore', port);

    expect(gaveUpOnChosen('meshcore', port)).toBe(true);
  });

  it('is given up when it is the one of a protocol that has no port since the app start', () => {
    saveLastSerialPortSignature(portOf(1), 'meshcore');
    const saved = [];
    for (const model of [1, 2]) {
      persistSerialPortIdentity(portOf(model));
      saved.push(gaveUpOnChosen('meshcore', null));
    }
    localStorage.clear();
    saved.push(gaveUpOnChosen('meshcore', null));

    expect(saved).toEqual([true, false, true]);
  });
});
