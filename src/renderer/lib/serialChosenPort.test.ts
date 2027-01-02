// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  noteChosenPort,
  noteSavedPortAsChosen,
  resetChosenPortsForTests,
  saveOpenedSerialPort,
} from './serialChosenPort';
import { loadLastSerialPortSignature, persistSerialPortIdentity } from './serialPortSignature';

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
});
