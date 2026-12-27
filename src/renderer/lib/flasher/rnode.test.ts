import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RNode, RNODE_BT_PAIRING_TIMEOUT_MS, RNODE_COMMAND_TIMEOUT_MS } from './rnode';

function createMockSerialPort(): {
  port: SerialPort;
  pushFromDevice: (bytes: Uint8Array) => void;
  written: Uint8Array[];
} {
  const written: Uint8Array[] = [];
  let readableController: ReadableStreamDefaultController<Uint8Array> | null = null;
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      readableController = controller;
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      written.push(chunk);
    },
  });
  const port = {
    open: () => Promise.resolve(),
    close: () => {
      readableController?.close();
      return Promise.resolve();
    },
    get readable() {
      return readable;
    },
    get writable() {
      return writable;
    },
  } as unknown as SerialPort;
  return {
    port,
    written,
    pushFromDevice: (bytes) => {
      readableController?.enqueue(bytes);
    },
  };
}

describe('RNode command timeouts', () => {
  it('exports positive default KISS and BT pairing timeouts', () => {
    expect(RNODE_COMMAND_TIMEOUT_MS).toBeGreaterThan(5_000);
    expect(RNODE_BT_PAIRING_TIMEOUT_MS).toBeGreaterThan(RNODE_COMMAND_TIMEOUT_MS);
  });

  it('wires sendCommand timeout cleanup in source', async () => {
    const source = await import('./rnode?raw');
    expect(source.default).toContain('RNODE_COMMAND_TIMEOUT');
    expect(source.default).toContain('this.callbacks.delete(command)');
    expect(source.default).toContain('RNODE_BT_PAIRING_TIMEOUT_MS');
  });
});

describe('RNode WiFi payloads', () => {
  it('nullableStringPayload matches rnodeconf shapes', () => {
    expect(RNode.nullableStringPayload('')).toEqual([0]);
    expect(RNode.nullableStringPayload('RNode')).toEqual([...new TextEncoder().encode('RNode'), 0]);
  });

  it('ipv4Payload parses dotted quads', () => {
    expect(RNode.ipv4Payload('192.168.1.10')).toEqual([192, 168, 1, 10]);
    expect(() => RNode.ipv4Payload('bad')).toThrow('invalid IPv4 address');
  });
});

describe('RNode Bluetooth bond clear', () => {
  it('writes framed CMD_BT_UNPAIR 0x01 via clearBluetoothBonds', async () => {
    expect(RNode.CMD_BT_UNPAIR).toBe(0x70);
    const { port, written } = createMockSerialPort();
    const rnode = await RNode.fromSerialPort(port);
    await rnode.clearBluetoothBonds();
    const expected = RNode.createKissFrame([RNode.CMD_BT_UNPAIR, 0x01]);
    expect(
      written.some(
        (chunk) => chunk.length === expected.length && chunk.every((b, i) => b === expected[i]),
      ),
    ).toBe(true);
    await rnode.close();
  });
});

describe('RNode.startBluetoothPairing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the session open until CMD_BT_PIN arrives (not just the KISS write)', async () => {
    const { port, pushFromDevice, written } = createMockSerialPort();
    const rnode = await RNode.fromSerialPort(port);
    const onPin = vi.fn();

    const pairingPromise = rnode.startBluetoothPairing(onPin);

    // Allow the pairing KISS write to flush.
    await vi.advanceTimersByTimeAsync(0);
    expect(written.length).toBeGreaterThan(0);

    // PIN arrives later — promise must still be pending until then.
    let settled = false;
    void pairingPromise
      .then(() => {
        settled = true;
      })
      .catch(() => {
        // catch-no-log-ok: pairing may reject on timeout; test awaits pairingPromise below
      });
    await vi.advanceTimersByTimeAsync(50);
    expect(settled).toBe(false);
    expect(onPin).not.toHaveBeenCalled();

    const pin = 123456;
    const pinBytes = [
      RNode.CMD_BT_PIN,
      (pin >>> 24) & 0xff,
      (pin >>> 16) & 0xff,
      (pin >>> 8) & 0xff,
      pin & 0xff,
    ];
    pushFromDevice(RNode.createKissFrame(pinBytes));
    await vi.advanceTimersByTimeAsync(0);
    await pairingPromise;

    expect(settled).toBe(true);
    expect(onPin).toHaveBeenCalledWith(pin);
    await rnode.close();
  });

  it('rejects when the pairing timeout elapses before CMD_BT_PIN', async () => {
    const { port } = createMockSerialPort();
    const rnode = await RNode.fromSerialPort(port);
    const pairingPromise = rnode.startBluetoothPairing(() => {});
    // Attach rejection handler before advancing timers (avoids unhandled rejection).
    const expectation = expect(pairingPromise).rejects.toThrow('RNODE_COMMAND_TIMEOUT');
    await vi.advanceTimersByTimeAsync(RNODE_BT_PAIRING_TIMEOUT_MS);
    await expectation;
    await rnode.close();
  });
});

function lastPayload(written: Uint8Array[]): number[] | null {
  const frame = written[written.length - 1];
  if (frame.length < 2) return null;
  return RNode.decodeKissFrame(Array.from(frame.slice(1, -1)));
}

function responseFrame(command: number, payload: number[]): Uint8Array {
  return RNode.createKissFrame([command, ...payload]);
}

describe('RNode reads, writes, and KISS helpers', () => {
  it('reads firmware version, platform, hash, ROM, config, and display responses', async () => {
    const { port, pushFromDevice } = createMockSerialPort();
    const rnode = await RNode.fromSerialPort(port);

    const version = rnode.getFirmwareVersion();
    pushFromDevice(responseFrame(RNode.CMD_FW_VERSION, [1, 5]));
    await expect(version).resolves.toBe('1.5');
    const version2 = rnode.getFirmwareVersion();
    pushFromDevice(responseFrame(RNode.CMD_FW_VERSION, [1, 12]));
    await expect(version2).resolves.toBe('1.12');

    const platform = rnode.getPlatform();
    pushFromDevice(responseFrame(RNode.CMD_PLATFORM, [7]));
    await expect(platform).resolves.toBe(7);

    const hash = rnode.getFirmwareHash();
    pushFromDevice(responseFrame(RNode.CMD_HASHES, [2, 0xaa, 0xbb]));
    await expect(hash).resolves.toEqual([0xaa, 0xbb]);

    const rom = rnode.getRom();
    pushFromDevice(responseFrame(RNode.CMD_ROM_READ, [1, 2, 3]));
    await expect(rom).resolves.toEqual([1, 2, 3]);

    const config = rnode.readDeviceConfig();
    pushFromDevice(responseFrame(RNode.CMD_CFG_READ, [4, 5]));
    await expect(config).resolves.toEqual([4, 5]);

    const display = rnode.readDisplay();
    pushFromDevice(responseFrame(RNode.CMD_DISP_READ, [6]));
    await expect(display).resolves.toEqual([6]);
    await rnode.close();
  });

  it('detects supported devices and resolves false on a bad response or timeout', async () => {
    vi.useFakeTimers();
    try {
      const first = createMockSerialPort();
      const rnode = await RNode.fromSerialPort(first.port);
      const detected = rnode.detect(50);
      first.pushFromDevice(responseFrame(RNode.CMD_DETECT, [RNode.DETECT_RESP]));
      await expect(detected).resolves.toBe(true);

      const wrong = rnode.detect(50);
      first.pushFromDevice(responseFrame(RNode.CMD_DETECT, [0x00]));
      await expect(wrong).resolves.toBe(false);

      const timeout = rnode.detect(50);
      await vi.advanceTimersByTimeAsync(50);
      await expect(timeout).resolves.toBe(false);

      const failing = createMockSerialPort();
      failing.port.open = () => Promise.reject(new Error('open failed'));
      await expect(RNode.fromSerialPort(failing.port)).rejects.toThrow('open failed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes configuration, display, ROM, and Bluetooth command frames', async () => {
    vi.useFakeTimers();
    try {
      const { port, written } = createMockSerialPort();
      const rnode = await RNode.fromSerialPort(port);

      const checks: [() => Promise<unknown>, number[]][] = [
        [() => rnode.reset(), [RNode.CMD_RESET, RNode.CMD_RESET_BYTE]],
        [() => rnode.disableBluetooth(), [RNode.CMD_BT_CTRL, 0]],
        [() => rnode.enableBluetooth(), [RNode.CMD_BT_CTRL, 1]],
        [() => rnode.setWifiMode('off'), [RNode.CMD_WIFI_MODE, 0]],
        [() => rnode.setWifiMode('station'), [RNode.CMD_WIFI_MODE, 1]],
        [() => rnode.setWifiMode('ap'), [RNode.CMD_WIFI_MODE, 2]],
        [() => rnode.setWifiSsid(' mesh '), [RNode.CMD_WIFI_SSID, 109, 101, 115, 104, 0]],
        [() => rnode.setWifiPsk('pw'), [RNode.CMD_WIFI_PSK, 112, 119, 0]],
        [() => rnode.setWifiChannel(300), [RNode.CMD_WIFI_CHN, 44]],
        [() => rnode.setWifiIpDhcp(), [RNode.CMD_WIFI_IP, 0, 0, 0, 0]],
        [() => rnode.setWifiNetmaskDhcp(), [RNode.CMD_WIFI_NM, 255, 255, 255, 0]],
        [() => rnode.setWifiStaticIp('10.1.2.3'), [RNode.CMD_WIFI_IP, 10, 1, 2, 3]],
        [() => rnode.setWifiStaticNetmask('255.255.0.0'), [RNode.CMD_WIFI_NM, 255, 255, 0, 0]],
        [() => rnode.saveConfig(), [RNode.CMD_CONF_SAVE, 0]],
        [() => rnode.deleteConfig(), [RNode.CMD_CONF_DELETE, 0]],
        [() => rnode.setFirmwareHash([9, 8]), [RNode.CMD_FW_HASH, 9, 8]],
        [() => rnode.setDisplayRotation(300), [RNode.CMD_DISP_ROT, 44]],
        [() => rnode.startDisplayReconditioning(), [RNode.CMD_DISP_RCND, 1]],
      ];
      for (const [run, expected] of checks) {
        await run();
        expect(lastPayload(written)).toEqual(expected);
      }

      const writing = rnode.writeRom(1, 2);
      expect(lastPayload(written)).toEqual([RNode.CMD_ROM_WRITE, 1, 2]);
      await vi.advanceTimersByTimeAsync(85);
      await writing;

      const wipe = rnode.wipeRom();
      expect(lastPayload(written)).toEqual([RNode.CMD_UNLOCK_ROM, RNode.ROM_UNLOCK_BYTE]);
      await vi.advanceTimersByTimeAsync(30_000);
      await wipe;
    } finally {
      vi.useRealTimers();
    }
  });

  it('validates IPv4 payloads and KISS escaping helpers', () => {
    expect(RNode.ipv4Payload(' 192.168.0.1 ')).toEqual([192, 168, 0, 1]);
    expect(() => RNode.ipv4Payload('1.2.3.256')).toThrow('invalid IPv4 address');
    expect(() => RNode.ipv4Payload('1.2.3')).toThrow('invalid IPv4 address');
    expect(RNode.nullableStringPayload('  ')).toEqual([0]);

    expect(RNode.decodeKissFrame([1, RNode.KISS_FESC, RNode.KISS_TFEND, 2])).toEqual([1, 0xc0, 2]);
    expect(RNode.decodeKissFrame([1, RNode.KISS_FESC, RNode.KISS_TFESC])).toEqual([
      1,
      RNode.KISS_FESC,
    ]);
    expect(RNode.decodeKissFrame([RNode.KISS_FESC, 0x00])).toBeNull();
    expect(RNode.decodeKissFrame([RNode.KISS_FESC])).toBeNull();
    const frame = RNode.createKissFrame([RNode.KISS_FEND, RNode.KISS_FESC, 1]);
    expect(Array.from(frame)).toEqual([
      RNode.KISS_FEND,
      RNode.KISS_FESC,
      RNode.KISS_TFEND,
      RNode.KISS_FESC,
      RNode.KISS_TFESC,
      1,
      RNode.KISS_FEND,
    ]);
  });
});
