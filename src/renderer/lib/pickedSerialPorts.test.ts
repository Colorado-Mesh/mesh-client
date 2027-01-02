// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  forgetAmbiguousSerialPortSignature,
  loadPickedSerialPortSignature,
  notePickedPortId,
  PICKED_SERIAL_PORTS_KEY,
  PICKED_SERIAL_PORTS_MAX,
  removePickedSerialPort,
  savePickedSerialPort,
} from './pickedSerialPorts';
import {
  LAST_SERIAL_PORT_SIGNATURE_KEY,
  persistSerialPortIdentity,
  saveLastSerialPortSignature,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

const portOf = (model: number) =>
  ({ getInfo: () => ({ usbVendorId: 1, usbProductId: model }) }) as unknown as SerialPort;

function pick(portId: string, model: number, protocol: MeshProtocol = 'meshcore'): void {
  notePickedPortId(portId);
  savePickedSerialPort(protocol, portOf(model));
}

const savedModel = (portId?: string | null, protocol: MeshProtocol = 'meshcore') =>
  loadPickedSerialPortSignature(protocol, portId)?.usbProductId;

describe('pickedSerialPorts', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('knows the radio of each id, also when another one was opened last', () => {
    pick('a', 1);
    pick('b', 2);
    persistSerialPortIdentity(portOf(3));

    expect([savedModel('a'), savedModel('b')]).toEqual([1, 2]);
  });

  it('means the radio that was opened last for an id of an older version, or none', () => {
    expect(savedModel('a')).toBeUndefined();
    persistSerialPortIdentity(portOf(3));
    pick('b', 2);

    expect([savedModel('a'), savedModel(null)]).toEqual([3, 3]);
  });

  it('takes the newest radio of an id', () => {
    pick('a', 1);
    pick('b', 2);
    pick('a', 3);

    expect(savedModel('a')).toBe(3);
    expect(JSON.parse(localStorage.getItem(PICKED_SERIAL_PORTS_KEY)!)).toHaveLength(2);
  });

  it('does not save a port that the panel has not picked', () => {
    pick('a', 1);
    const saved = localStorage.getItem(PICKED_SERIAL_PORTS_KEY);
    savePickedSerialPort('meshcore', portOf(2));

    expect(localStorage.getItem(PICKED_SERIAL_PORTS_KEY)).toBe(saved);
  });

  it('keeps the ids that were picked last', () => {
    for (let i = 0; i <= PICKED_SERIAL_PORTS_MAX; i++) pick(`id ${i}`, i);

    expect(JSON.parse(localStorage.getItem(PICKED_SERIAL_PORTS_KEY)!)).toHaveLength(
      PICKED_SERIAL_PORTS_MAX,
    );
    expect(savedModel('id 1')).toBe(1);
    expect(savedModel('id 0')).toBeUndefined();
  });

  it('forgets a removed id of one protocol only', () => {
    pick('a', 1);
    pick('b', 2);
    pick('a', 1, 'meshtastic');
    removePickedSerialPort('meshcore', 'a');

    expect([savedModel('a'), savedModel('b')]).toEqual([undefined, 2]);
    expect(savedModel('a', 'meshtastic')).toBe(1);
  });

  describe('when the app gives up on the radio of a protocol', () => {
    const ownKey = (protocol: MeshProtocol) => `${LAST_SERIAL_PORT_SIGNATURE_KEY}:${protocol}`;

    beforeEach(() => {
      pick('old', 1);
      pick('a', 1);
      pick('b', 2);
      pick('c', 1, 'meshtastic');
    });

    it('forgets that radio if it can also be the one of another protocol', () => {
      saveLastSerialPortSignature(portOf(1), 'meshcore');
      saveLastSerialPortSignature(portOf(1), 'meshcom');
      forgetAmbiguousSerialPortSignature('meshcore');

      expect(localStorage.getItem(ownKey('meshcore'))).toBeNull();
      expect([savedModel('old'), savedModel('a'), savedModel('b')]).toEqual([
        undefined,
        undefined,
        2,
      ]);
    });

    it('keeps what is saved for the other protocols', () => {
      saveLastSerialPortSignature(portOf(1), 'meshcore');
      saveLastSerialPortSignature(portOf(1), 'meshtastic');
      forgetAmbiguousSerialPortSignature('meshcore');

      expect(localStorage.getItem(ownKey('meshtastic'))).not.toBeNull();
      expect(savedModel('c', 'meshtastic')).toBe(1);
    });

    it('keeps a radio that no other protocol has', () => {
      saveLastSerialPortSignature(portOf(1), 'meshcore');
      saveLastSerialPortSignature(portOf(3), 'meshcom');
      forgetAmbiguousSerialPortSignature('meshcore');

      expect(localStorage.getItem(ownKey('meshcore'))).not.toBeNull();
      expect([savedModel('a'), savedModel('b')]).toEqual([1, 2]);
    });

    it('forgets a radio that has never answered the protocol too', () => {
      saveLastSerialPortSignature(portOf(1), 'meshcom');
      forgetAmbiguousSerialPortSignature('meshcore');

      expect([savedModel('a'), savedModel('b')]).toEqual([undefined, 2]);
    });
  });

  it.each([
    '{',
    'null',
    '5',
    '{"protocol":"meshcore","portId":"a"}',
    '[null]',
    '[{"protocol":"meshcore","portId":"a"}]',
    '[{"protocol":"meshcore","signature":{"usbProductId":1}}]',
    '[{"portId":"a","signature":{"usbProductId":1}}]',
    '[{"protocol":"meshcore","portId":"a","signature":null}]',
    '[{"protocol":"meshcore","portId":"a","signature":"x"}]',
    '[{"protocol":"meshcore","portId":"a","signature":{"usbProductId":1,"serialNumber":5}}]',
  ])('ignores the damaged value %s, and saves over it', (damaged) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    persistSerialPortIdentity(portOf(3));
    localStorage.setItem(PICKED_SERIAL_PORTS_KEY, damaged);

    expect([savedModel('a'), savedModel()]).toEqual([3, 3]);
    pick('b', 2);
    expect([savedModel('a'), savedModel('b')]).toEqual([3, 2]);
  });

  it('does not break a connect when nothing can be saved', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    expect(() => {
      pick('a', 1);
    }).not.toThrow();
  });
});
