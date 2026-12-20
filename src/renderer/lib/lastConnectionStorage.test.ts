import { beforeEach, describe, expect, it, vi } from 'vitest';

import { peekLastSerialClaimPort } from './serialPortClaim';

vi.mock('./serialPortClaim', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...(actual as object), peekLastSerialClaimPort: vi.fn(() => null) };
});

import {
  buildMeshcomConnectionParamsFromLastConnection,
  buildMeshcoreConnectionParamsFromLastConnection,
  buildMeshtasticConnectionParamsFromLastConnection,
  isMeshcomMeshtasticOnlyTcpLastConnection,
  type LastConnection,
  loadLastBleDeviceId,
  loadLastConnection,
  rehydrateMeshcomConnectionParamsFromStorage,
  rehydrateMeshcoreConnectionParamsFromStorage,
  rehydrateMeshtasticConnectionParamsFromStorage,
  resolveLastBlePeripheralId,
  resolveLastHttpAddress,
  resolveLastSerialPortId,
  resolveMeshcomKissReconnectAddress,
} from './lastConnectionStorage';

describe('lastConnectionStorage reconnect rehydrate', () => {
  beforeEach(() => {
    vi.mocked(peekLastSerialClaimPort).mockReturnValue(null);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    });
  });

  it('builds MeshCore BLE params from last connection', () => {
    const last: LastConnection = { type: 'ble', bleDeviceId: 'eccf2847e1fd3f5f0811064db1639a3d' };
    expect(buildMeshcoreConnectionParamsFromLastConnection(last)).toEqual({
      rfType: 'ble',
      blePeripheralId: 'eccf2847e1fd3f5f0811064db1639a3d',
      serialPort: null,
    });
  });

  it('builds MeshCore serial and TCP params from last connection', () => {
    expect(
      buildMeshcoreConnectionParamsFromLastConnection({
        type: 'serial',
        serialPortId: 'usb-port-1',
      }),
    ).toEqual({
      rfType: 'serial',
      serialPortId: 'usb-port-1',
      serialPort: null,
    });
    expect(
      buildMeshcoreConnectionParamsFromLastConnection({
        type: 'http',
        httpAddress: '192.168.1.50:4403',
      }),
    ).toEqual({
      rfType: 'tcp',
      httpAddress: '192.168.1.50:4403',
      serialPort: null,
    });
  });

  it('rehydrates MeshCore params from localStorage after in-memory ref loss', () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'ble', bleDeviceId: 'eccf2847e1fd3f5f0811064db1639a3d' }),
    );
    expect(rehydrateMeshcoreConnectionParamsFromStorage()).toEqual({
      rfType: 'ble',
      blePeripheralId: 'eccf2847e1fd3f5f0811064db1639a3d',
      serialPort: null,
    });
  });

  it('builds Meshtastic BLE params from last connection', () => {
    const last: LastConnection = { type: 'ble', bleDeviceId: '7b2a14115e0c24275b50f7c2ee8f6f9e' };
    expect(buildMeshtasticConnectionParamsFromLastConnection(last)).toEqual({
      type: 'ble',
      blePeripheralId: '7b2a14115e0c24275b50f7c2ee8f6f9e',
      serialPort: null,
    });
  });

  it('builds Meshtastic serial and HTTP params from last connection', () => {
    expect(
      buildMeshtasticConnectionParamsFromLastConnection({
        type: 'serial',
        serialPortId: 'com3',
      }),
    ).toEqual({
      type: 'serial',
      lastSerialPortId: 'com3',
      serialPort: null,
    });
    expect(
      buildMeshtasticConnectionParamsFromLastConnection({
        type: 'http',
        httpAddress: 'meshtastic.local',
      }),
    ).toEqual({
      type: 'http',
      httpAddress: 'meshtastic.local',
      serialPort: null,
    });
  });

  it('builds Meshtastic TCP params from last connection', () => {
    expect(
      buildMeshtasticConnectionParamsFromLastConnection({
        type: 'tcp',
        httpAddress: '192.168.200.4:4403',
      }),
    ).toEqual({
      type: 'tcp',
      httpAddress: '192.168.200.4:4403',
      serialPort: null,
    });
  });

  it('returns null for Meshtastic TCP with no stored address', () => {
    expect(buildMeshtasticConnectionParamsFromLastConnection({ type: 'tcp' })).toBeNull();
  });

  it('returns null for MeshCore given a tcp-typed last connection (Meshtastic-only type)', () => {
    expect(
      buildMeshcoreConnectionParamsFromLastConnection({
        type: 'tcp',
        httpAddress: '192.168.200.4:4403',
      }),
    ).toBeNull();
  });

  it('rehydrates Meshtastic params from localStorage', () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'ble', bleDeviceId: '7b2a14115e0c24275b50f7c2ee8f6f9e' }),
    );
    expect(rehydrateMeshtasticConnectionParamsFromStorage()).toEqual({
      type: 'ble',
      blePeripheralId: '7b2a14115e0c24275b50f7c2ee8f6f9e',
      serialPort: null,
    });
  });

  it('builds and rehydrates MeshCom BLE/serial/KISS params from last connection', () => {
    expect(
      buildMeshcomConnectionParamsFromLastConnection({
        type: 'ble',
        bleDeviceId: 'aabbccddeeff00112233445566778899',
      }),
    ).toEqual({
      rfType: 'ble',
      blePeripheralId: 'aabbccddeeff00112233445566778899',
    });
    expect(
      buildMeshcomConnectionParamsFromLastConnection({
        type: 'serial',
        serialPortId: 'cu.usbserial-meshcom',
      }),
    ).toEqual({
      rfType: 'serial',
      serialPortId: 'cu.usbserial-meshcom',
    });
    expect(
      buildMeshcomConnectionParamsFromLastConnection({
        type: 'http',
        httpAddress: '192.168.1.20:8001',
      }),
    ).toEqual({
      rfType: 'http',
      httpAddress: '192.168.1.20:8001',
    });
    localStorage.setItem(
      'mesh-client:lastConnection:meshcom',
      JSON.stringify({ type: 'ble', bleDeviceId: 'aabbccddeeff00112233445566778899' }),
    );
    expect(rehydrateMeshcomConnectionParamsFromStorage()).toEqual({
      rfType: 'ble',
      blePeripheralId: 'aabbccddeeff00112233445566778899',
    });
  });

  it('returns null for malformed last-connection JSON', () => {
    localStorage.setItem('mesh-client:lastConnection:meshcore', '{not-json');
    expect(loadLastConnection('meshcore')).toBeNull();
    expect(rehydrateMeshcoreConnectionParamsFromStorage()).toBeNull();
  });

  it('falls back to lastBleDevice when bleDeviceId is absent from last connection', () => {
    localStorage.setItem('mesh-client:lastConnection:meshtastic', JSON.stringify({ type: 'ble' }));
    localStorage.setItem('mesh-client:lastBleDevice:meshtastic', 'fallback-ble-id');
    expect(resolveLastBlePeripheralId('meshtastic')).toBe('fallback-ble-id');
    expect(loadLastBleDeviceId('meshtastic')).toBe('fallback-ble-id');
    expect(rehydrateMeshtasticConnectionParamsFromStorage()).toEqual({
      type: 'ble',
      blePeripheralId: 'fallback-ble-id',
      serialPort: null,
    });
  });

  it('resolves HTTP and serial helpers from stored last connection', () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'http', httpAddress: '10.0.0.5:4403' }),
    );
    expect(resolveLastHttpAddress('meshcore')).toBe('10.0.0.5:4403');
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'serial', serialPortId: 'ttyUSB0' }),
    );
    expect(resolveLastSerialPortId('meshtastic')).toBe('ttyUSB0');
  });

  it('resolveLastSerialPortId returns null when storage reads fail', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });
    expect(resolveLastSerialPortId('meshtastic')).toBeNull();
  });

  it('resolveLastSerialPortId uses the meshcom serial claim port when MRU lacks serialPortId', () => {
    vi.mocked(peekLastSerialClaimPort).mockReturnValue({
      portId: 'meshcom-claimed-port',
    } as unknown as SerialPort);
    expect(resolveLastSerialPortId('meshcom')).toBe('meshcom-claimed-port');
  });

  it('does not let MeshCom inherit the shared last-serial key from MeshCore/Meshtastic', () => {
    localStorage.setItem('mesh-client:lastSerialPort', 'meshcore-usb-port');
    localStorage.setItem('mesh-client:lastConnection:meshcom', JSON.stringify({ type: 'serial' }));
    expect(resolveLastSerialPortId('meshcom')).toBeNull();
    localStorage.setItem(
      'mesh-client:lastConnection:meshcom',
      JSON.stringify({ type: 'serial', serialPortId: 'meshcom-usb-port' }),
    );
    expect(resolveLastSerialPortId('meshcom')).toBe('meshcom-usb-port');
  });

  it('resolveLastHttpAddress accepts netconsole for MeshCom NET Console reconnect', () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcom',
      JSON.stringify({ type: 'netconsole', httpAddress: '192.168.1.20:2323' }),
    );
    expect(resolveLastHttpAddress('meshcom')).toBe('192.168.1.20:2323');
  });

  it('resolveLastHttpAddress accepts tcp type and ignores ble leftovers', () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'tcp', httpAddress: '192.168.4.1:5000' }),
    );
    expect(resolveLastHttpAddress('meshcore')).toBe('192.168.4.1:5000');

    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'ble', bleDeviceId: 'aa:bb', httpAddress: '10.0.0.9:5000' }),
    );
    expect(resolveLastHttpAddress('meshcore')).toBeUndefined();
  });

  it('classifies MeshCom Meshtastic-only tcp bleed vs usable KISS mistyped as tcp', () => {
    expect(
      isMeshcomMeshtasticOnlyTcpLastConnection({
        type: 'tcp',
        httpAddress: 'meshtastic.local:4403',
      }),
    ).toBe(true);
    expect(
      isMeshcomMeshtasticOnlyTcpLastConnection({
        type: 'tcp',
        httpAddress: '10.0.0.5:4403',
      }),
    ).toBe(true);
    expect(isMeshcomMeshtasticOnlyTcpLastConnection({ type: 'tcp' })).toBe(true);
    expect(
      isMeshcomMeshtasticOnlyTcpLastConnection({
        type: 'tcp',
        httpAddress: '192.168.1.50:8001',
      }),
    ).toBe(false);
    expect(
      resolveMeshcomKissReconnectAddress({
        type: 'tcp',
        httpAddress: '192.168.1.50:8001',
      }),
    ).toBe('192.168.1.50:8001');
    expect(
      resolveMeshcomKissReconnectAddress({
        type: 'tcp',
        httpAddress: 'meshtastic.local:4403',
      }),
    ).toBeNull();
    expect(
      resolveMeshcomKissReconnectAddress({
        type: 'http',
        httpAddress: '127.0.0.1:8001',
      }),
    ).toBe('127.0.0.1:8001');
  });
});
