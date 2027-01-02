import {
  act,
  fireEvent,
  render,
  type RenderResult,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GattBleDevice, GattBlePairStateResult } from '@/shared/electron-api.types';

import { connectionHistoryStorageKey, type SavedConnection } from '../lib/connectionHistoryStorage';
import { useTroubleshooterActionsStore } from '../lib/connectionTroubleshooterActions';
import {
  type LastConnection,
  loadLastBleDeviceId,
  loadLastConnection,
  saveLastConnection,
} from '../lib/lastConnectionStorage';
import type { ConnectionType, DeviceState } from '../lib/types';
import { type ConsoleWarnMock, mockConsoleWarn } from '../lib/vitestConsoleMock';
import {
  resetWindowsBleReconnectSkipState,
  windowsBleAutoReconnectSkip,
} from '../lib/windowsBlePairing';
import ConnectionPanel from './ConnectionPanel';

type PanelProtocol = 'meshtastic' | 'meshcore' | 'meshcom';

const disconnectedState: DeviceState = {
  status: 'disconnected',
  myNodeNum: 0,
  reconnectAttempt: 0,
  connectionType: null,
};

/** Every connect the shared panel starts by hand, by the name of its option. */
const MANUAL = [
  { protocol: 'meshtastic', option: 'WiFi/HTTP' },
  { protocol: 'meshtastic', option: 'WiFi/TCP (fast)' },
  { protocol: 'meshtastic', option: 'USB Serial' },
  { protocol: 'meshcore', option: 'TCP/IP' },
  { protocol: 'meshcore', option: 'USB Serial' },
  { protocol: 'meshcom', option: 'KISS/TCP' },
  { protocol: 'meshcom', option: 'EXTUDP' },
  { protocol: 'meshcom', option: 'NET Console' },
  { protocol: 'meshcom', option: 'USB Serial' },
] as const;

/** Every saved device the panel reconnects without a Bluetooth scan. */
const SAVED = [
  { protocol: 'meshtastic', type: 'http' },
  { protocol: 'meshtastic', type: 'tcp' },
  { protocol: 'meshtastic', type: 'serial' },
  { protocol: 'meshcore', type: 'http' },
  { protocol: 'meshcore', type: 'serial' },
  { protocol: 'meshcom', type: 'http' },
  // An older saved KISS row. The panel reconnects it as `http`.
  { protocol: 'meshcom', type: 'tcp' },
  { protocol: 'meshcom', type: 'udp' },
  { protocol: 'meshcom', type: 'netconsole' },
  { protocol: 'meshcom', type: 'serial' },
] as const;

const BLUETOOTH = (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) =>
  (['linux', 'darwin', 'win32'] as const).map((platform) => ({ protocol, platform })),
);

/** Another protocol that shares the panel, for each one. */
const OTHER = { meshtastic: 'meshcore', meshcore: 'meshcom', meshcom: 'meshtastic' } as const;

/** A connect can fail long after the user cancelled it and picked another radio. */
describe('ConnectionPanel when a cancelled connect fails late', () => {
  /** The connects the panel started, in order. */
  let connects: {
    type: ConnectionType;
    fail: (message: string) => Promise<void>;
    end: () => Promise<void>;
  }[];
  let view: RenderResult;
  /** The panel listens for found radios, and so does the search for a saved one. */
  let discovered: Set<(device: GattBleDevice) => void>;
  let scanEnds: (() => Promise<void>) | undefined;
  let warn: ConsoleWarnMock;

  beforeEach(() => {
    connects = [];
    discovered = new Set();
    scanEnds = undefined;
    warn = mockConsoleWarn();
  });

  afterEach(() => {
    warn.restore();
    localStorage.clear();
    resetWindowsBleReconnectSkipState();
    vi.mocked(window.electronAPI.gattSubmitPairPin).mockReset();
    vi.mocked(window.electronAPI.getPlatform).mockReset().mockReturnValue('darwin');
  });

  function startConnect(type: ConnectionType): Promise<void> {
    return new Promise((resolve, reject) => {
      connects.push({
        type,
        end: () =>
          act(async () => {
            resolve();
            await Promise.resolve();
          }),
        fail: (message) =>
          act(async () => {
            reject(new Error(message));
            await Promise.resolve();
          }),
      });
    });
  }

  function saveDevice(protocol: PanelProtocol, type: ConnectionType, name: string, n: number) {
    const key = connectionHistoryStorageKey(protocol);
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]') as SavedConnection[];
    saved.push({
      id: name,
      type,
      deviceName: name,
      lastUsedAt: n,
      ...(type === 'serial'
        ? { serialPortId: `port-${n}` }
        : type === 'ble'
          ? { bleDeviceId: `aa:bb:cc:dd:ee:0${n}`, bleDeviceName: name }
          : { httpAddress: `10.0.0.${n}` }),
    });
    localStorage.setItem(key, JSON.stringify(saved));
  }

  function panel(
    protocol: PanelProtocol | 'reticulum',
    status: DeviceState['status'],
    connectionType: DeviceState['connectionType'] = null,
  ) {
    const props: ComponentProps<typeof ConnectionPanel> = {
      state: { ...disconnectedState, status, connectionType },
      onConnect: startConnect,
      onAutoConnect: startConnect,
      onDisconnect: () => Promise.resolve(),
      mqttStatus: 'disconnected',
      protocol,
    };
    return <ConnectionPanel {...props} />;
  }

  function renderPanel(
    protocol: PanelProtocol,
    status: DeviceState['status'] = 'disconnected',
    connectionType?: DeviceState['connectionType'],
  ): void {
    view = render(panel(protocol, status, connectionType));
  }

  /** The user looks at another protocol, or the status of the one shown changes. */
  function show(
    protocol: PanelProtocol | 'reticulum',
    status: DeviceState['status'] = 'disconnected',
    connectionType?: DeviceState['connectionType'],
  ): void {
    view.rerender(panel(protocol, status, connectionType));
  }

  function radioCard(): HTMLElement {
    return screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
  }

  function connectByHand(option: string): void {
    fireEvent.click(within(radioCard()).getByRole('radio', { name: option }));
    const address = within(radioCard()).queryAllByRole('textbox').at(0);
    if (address) fireEvent.change(address, { target: { value: '10.0.0.7' } });
    fireEvent.click(within(radioCard()).getByRole('button', { name: 'Connect' }));
  }

  function reconnect(name: string): void {
    const label = `Reconnect to ${name}`;
    fireEvent.click(screen.getByRole('button', { name: (text) => text.startsWith(label) }));
  }

  function alerts(): (string | null)[] {
    return screen
      .queryAllByRole('alert')
      .map((alert) => alert.textContent)
      .filter((text) => !text.startsWith('Pick an airport')); // from MeshCore's MQTT settings
  }

  function cancel(): void {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  }

  /** Every radio is paired, and a scan ends when the test says so (`scanEnds`). */
  function mockBluetooth(platform: NodeJS.Platform): void {
    const api = window.electronAPI;
    vi.mocked(api.getPlatform).mockReturnValue(platform);
    vi.mocked(api.gattPairState).mockResolvedValue({ ok: true, paired: true });
    vi.mocked(api.gattPair).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(api.gattUnpair).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(api.startGattScanning).mockImplementation(
      () =>
        new Promise((resolve) => {
          scanEnds = () =>
            act(async () => {
              resolve({ ok: true });
              await new Promise((r) => setTimeout(r, 0));
            });
        }),
    );
    vi.mocked(api.onGattDeviceDiscovered).mockImplementation((cb) => {
      discovered.add(cb);
      return () => discovered.delete(cb);
    });
  }

  async function scanStarted(): Promise<void> {
    await waitFor(() => {
      expect(scanEnds).toBeDefined();
    });
  }

  function find(name: string, deviceId = `id of ${name}`): Promise<void> {
    return act(async () => {
      for (const cb of [...discovered]) {
        cb({ deviceId, deviceName: name, rssi: -60 });
      }
      await Promise.resolve();
    });
  }

  async function chooseBluetoothRadio(name: string): Promise<void> {
    connectByHand('Bluetooth');
    await find(name);
    fireEvent.click(await screen.findByRole('button', { name: (text) => text.startsWith(name) }));
  }

  async function pickBluetoothRadio(name = 'Radio A'): Promise<void> {
    const nth = connects.length + 1;
    await chooseBluetoothRadio(name);
    await waitFor(() => {
      expect(connects).toHaveLength(nth);
    });
  }

  /** The view of a connect in progress. */
  function progress() {
    const heading = screen.getByRole('heading', { name: /^(Auto-c|C)onnecting…$/ });
    return { alerts: alerts(), text: heading.parentElement?.textContent };
  }

  /** Radio A was cancelled and radio B is being opened. A's failure changes nothing. */
  async function expectOnlyNewerConnectShown(): Promise<void> {
    expect(connects).toHaveLength(2);
    const [cancelled, newer] = connects;
    const before = progress();

    await cancelled.fail('radio A is gone');

    expect(progress()).toEqual(before);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    await newer.fail('radio B is gone');

    expect(alerts()).toContainEqual(expect.stringContaining('radio B is gone'));
    expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  }

  it.each(MANUAL)(
    'a $protocol $option connect leaves the newer one alone',
    async ({ protocol, option }) => {
      saveDevice(protocol, 'http', 'Radio B', 8);
      renderPanel(protocol);
      connectByHand(option);
      cancel();
      reconnect('Radio B');

      await expectOnlyNewerConnectShown();
    },
  );

  it.each(SAVED)(
    'a $protocol reconnect over $type leaves the newer one alone',
    async ({ protocol, type }) => {
      saveDevice(protocol, type, 'Radio A', 7);
      saveDevice(protocol, 'http', 'Radio B', 8);
      renderPanel(protocol);
      reconnect('Radio A');
      cancel();
      reconnect('Radio B');

      await expectOnlyNewerConnectShown();
    },
  );

  it.each(BLUETOOTH)(
    'a $protocol Bluetooth connect leaves the newer one alone on $platform',
    async ({ protocol, platform }) => {
      mockBluetooth(platform);
      saveDevice(protocol, 'http', 'Radio B', 8);
      renderPanel(protocol);
      await pickBluetoothRadio();
      cancel();
      reconnect('Radio B');

      await expectOnlyNewerConnectShown();
    },
  );

  /** The app ignores a connect while it still switches the protocol. */
  describe('when a connect ends without opening a radio', () => {
    async function expectClosedView(): Promise<void> {
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
      await connects[0].end();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeEnabled();
      expect(alerts()).toEqual([]);
    }

    it.each(MANUAL)('the $protocol $option view closes', async ({ protocol, option }) => {
      renderPanel(protocol);
      connectByHand(option);

      await expectClosedView();
    });

    it.each(SAVED)('the $protocol view of a saved $type radio closes', async (saved) => {
      saveDevice(saved.protocol, saved.type, 'Radio A', 7);
      renderPanel(saved.protocol);
      reconnect('Radio A');

      await expectClosedView();
      reconnect('Radio A');
      expect(connects).toHaveLength(2);
    });

    it.each(BLUETOOTH)('the $protocol Bluetooth view closes on $platform', async (radio) => {
      mockBluetooth(radio.platform);
      renderPanel(radio.protocol);
      await pickBluetoothRadio();

      await expectClosedView();
    });

    it('the view of a newer connect stays', async () => {
      saveDevice('meshtastic', 'http', 'Radio B', 8);
      renderPanel('meshtastic');
      connectByHand('WiFi/HTTP');
      cancel();
      reconnect('Radio B');
      const before = progress();

      await connects[0].end();

      expect(progress()).toEqual(before);
    });

    it('the view of another protocol stays', async () => {
      renderPanel('meshcom');
      connectByHand('KISS/TCP');
      show('meshcore');
      connectByHand('TCP/IP');
      const before = progress();

      await connects[0].end();

      expect(progress()).toEqual(before);
    });
  });

  it('the view stays when a connect has opened the radio and still loads from it', async () => {
    renderPanel('meshtastic');
    connectByHand('WiFi/HTTP');
    show('meshtastic', 'connecting', 'http');
    const before = progress();

    await connects[0].end();

    expect(progress()).toEqual(before);
  });

  it('shows nothing when no newer connect was made', async () => {
    renderPanel('meshtastic');
    connectByHand('WiFi/HTTP');
    cancel();

    await connects[0].fail('radio A is gone');

    expect(alerts()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  describe('while a saved Bluetooth radio is still searched for', () => {
    const newer = BLUETOOTH.flatMap((where) =>
      (['serial', 'http'] as const).flatMap((type) =>
        (['connected', 'configured', 'reconnecting'] as const).map((status) => ({
          ...where,
          type,
          status,
        })),
      ),
    );

    // The saved devices stay in view here, so the user can switch without Cancel.
    it.each(newer)(
      'keeps a newer $type connect on $platform: $protocol, $status',
      async ({ protocol, platform, type, status }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio A', 7);
        saveDevice(protocol, type, 'Radio B', 8);
        renderPanel(protocol, status);
        reconnect('Radio A');
        await scanStarted();
        reconnect('Radio B');
        show(protocol, 'connecting');
        const before = progress();

        await scanEnds?.();

        expect(connects.map((connect) => connect.type)).toEqual([type]);
        expect(progress()).toEqual(before);
      },
    );
  });

  // The runtimes keep the type of the older link in some of these states, and clear it in others.
  const leftover = BLUETOOTH.flatMap((where) =>
    ([null, 'ble', 'serial'] as const).map((older) => ({ ...where, older })),
  );

  it.each(leftover)(
    'a saved $protocol radio still opens when the auto-reconnect gives up on $platform: $older',
    async ({ protocol, platform, older }) => {
      mockBluetooth(platform);
      saveDevice(protocol, 'ble', 'Radio B', 8);
      renderPanel(protocol, 'reconnecting', older);
      reconnect('Radio B');
      await scanStarted();

      show(protocol, 'disconnected', older);
      await find('Radio C');

      expect(progress().alerts).toEqual([]);

      await scanEnds?.();

      expect(connects.map((connect) => connect.type)).toEqual(['ble']);
    },
  );

  describe('after an older connect that ended', () => {
    it.each(leftover)(
      'a saved $protocol Bluetooth radio opens on $platform: $older',
      async ({ protocol, platform, older }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'disconnected', older);
        reconnect('Radio B');
        await scanStarted();
        await find('Radio C');

        expect(progress().alerts).toEqual([]);

        await scanEnds?.();

        expect(connects.map((connect) => connect.type)).toEqual(['ble']);
      },
    );

    it.each(leftover)(
      'a $protocol radio can be picked from the Bluetooth list on $platform: $older',
      async ({ protocol, platform, older }) => {
        mockBluetooth(platform);
        renderPanel(protocol, 'disconnected', older);
        connectByHand('Bluetooth');
        await scanStarted();
        await find('Radio B');
        await scanEnds?.();

        fireEvent.click(
          await screen.findByRole('button', { name: (text) => text.startsWith('Radio B') }),
        );

        await waitFor(() => {
          expect(connects.map((connect) => connect.type)).toEqual(['ble']);
        });
      },
    );
  });

  it.each(BLUETOOTH)(
    'the progress view closes when the saved $protocol radio itself fails on $platform',
    async ({ protocol, platform }) => {
      mockBluetooth(platform);
      saveDevice(protocol, 'ble', 'Radio B', 8);
      renderPanel(protocol);
      reconnect('Radio B');
      await scanStarted();
      await scanEnds?.();
      show(protocol, 'connecting');

      show(protocol, 'disconnected');
      await connects[0].fail('radio B is gone');

      expect(alerts()).toEqual([expect.stringContaining('radio B is gone')]);
      expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
    },
  );

  describe('when the first try of a saved Bluetooth radio fails and it is searched for again', () => {
    async function failFirstTry({ protocol, platform }: (typeof BLUETOOTH)[number]) {
      mockBluetooth(platform);
      saveDevice(protocol, 'ble', 'Radio B', 8);
      renderPanel(protocol);
      reconnect('Radio B');
      await scanStarted();
      await scanEnds?.();
      show(protocol, 'connecting');
      scanEnds = undefined;
      // The runtimes report the status before they pass the error on.
      show(protocol, 'disconnected');
      await connects[0].fail('connect_timeout: no answer');
      await scanStarted();
    }

    it.each(BLUETOOTH)('the $protocol radio is opened on $platform', async (radio) => {
      await failFirstTry(radio);
      expect(progress().alerts).toEqual([]);

      await find('Radio B', 'aa:bb:cc:dd:ee:08');

      expect(connects.map((connect) => connect.type)).toEqual(['ble', 'ble']);

      await connects[1].fail('radio B is gone');

      expect(alerts()).toEqual([expect.stringContaining('radio B is gone')]);
      expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
    });

    it.each(BLUETOOTH)('Cancel ends the $protocol search on $platform', async (radio) => {
      await failFirstTry(radio);
      cancel();

      await find('Radio B', 'aa:bb:cc:dd:ee:08');

      expect(connects).toHaveLength(1);
      expect(alerts()).toEqual([]);
    });
  });

  describe('while another radio is connected', () => {
    const up = BLUETOOTH.flatMap((where) =>
      (['connected', 'configured', 'stale'] as const).map((status) => ({ ...where, status })),
    );

    it.each(up)(
      'a saved $protocol Bluetooth radio opens on $platform: $status',
      async ({ protocol, platform, status }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, status, 'http');
        reconnect('Radio B');
        await scanStarted();

        await scanEnds?.();

        expect(connects.map((connect) => connect.type)).toEqual(['ble']);

        show(protocol, 'connecting');

        expect(progress().alerts).toEqual([]);
      },
    );

    it.each(up)(
      'Disconnect ends the search for a $protocol radio on $platform: $status',
      async ({ protocol, platform, status }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, status, 'http');
        reconnect('Radio B');
        await scanStarted();
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        show(protocol, 'disconnected');

        await scanEnds?.();

        expect(connects).toEqual([]);
        expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
      },
    );

    it.each(
      (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) =>
        (['ble', 'http'] as const).map((type) => ({ protocol, type })),
      ),
    )(
      'Disconnect keeps the error of a $protocol $type connect off the panel',
      async ({ protocol, type }) => {
        mockBluetooth('darwin');
        saveDevice(protocol, type, 'Radio B', 8);
        renderPanel(protocol, 'configured', 'http');
        reconnect('Radio B');
        if (type === 'ble') {
          await scanStarted();
          await scanEnds?.();
        }
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        show(protocol, 'disconnected');

        await connects[0].fail('radio B is gone');

        expect(alerts()).toEqual([]);
        expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
      },
    );

    it.each(BLUETOOTH)(
      'the auto-reconnect of the older $protocol radio does not end the search on $platform',
      async ({ protocol, platform }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'reconnecting', 'http');
        reconnect('Radio B');
        await scanStarted();

        show(protocol, 'configured', 'http');
        await scanEnds?.();

        expect(connects.map((connect) => connect.type)).toEqual(['ble']);

        show(protocol, 'connecting');

        expect(progress().alerts).toEqual([]);
      },
    );

    // Not on macOS: it pairs by itself.
    it.each(BLUETOOTH.filter(({ platform }) => platform !== 'darwin'))(
      'a $protocol radio that is not paired asks for its PIN on $platform',
      async ({ protocol, platform }) => {
        mockBluetooth(platform);
        const { gattPair, gattPairState } = window.electronAPI;
        vi.mocked(gattPairState).mockResolvedValue({ ok: true, paired: false });
        let paired: () => void = () => {};
        if (platform === 'linux') {
          vi.mocked(gattPair).mockReturnValue(
            new Promise((resolve) => {
              paired = () => {
                resolve({ ok: true });
              };
            }),
          );
        }
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'configured', 'http');
        reconnect('Radio B');

        fireEvent.change(await screen.findByPlaceholderText('PIN'), {
          target: { value: '123456' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
        paired();

        await waitFor(() => {
          expect(connects.map((connect) => connect.type)).toEqual(['ble']);
        });
        expect(vi.mocked(gattPair).mock.calls[0][0]).toBe('aa:bb:cc:dd:ee:08');
      },
    );

    it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
      'a %s radio that Windows blocks shows why',
      async (protocol) => {
        mockBluetooth('win32');
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({
          ok: false,
          code: 'connect_timeout',
          error: 'pair state timed out',
        });
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'configured', 'http');
        reconnect('Radio B');

        await waitFor(() => {
          expect(alerts()).toHaveLength(1);
        });
        expect(screen.getByRole('button', { name: /Re-pair/ })).toBeInTheDocument();
        expect(connects).toEqual([]);

        // The serial watchdog reports this when the older radio was only quiet for a while.
        show(protocol, 'stale', 'http');
        show(protocol, 'configured', 'http');

        expect(alerts()).toHaveLength(1);
      },
    );

    it.each(BLUETOOTH.filter(({ platform }) => platform !== 'darwin'))(
      'Disconnect ends the pairing of a $protocol radio on $platform',
      async ({ protocol, platform }) => {
        mockBluetooth(platform);
        const { gattPair, gattPairState, gattSubmitPairPin } = window.electronAPI;
        vi.mocked(gattSubmitPairPin).mockResolvedValue({ ok: true });
        vi.mocked(gattPairState).mockResolvedValue({ ok: true, paired: false });
        let paired: () => void = () => {};
        vi.mocked(gattPair).mockReturnValue(
          new Promise((resolve) => {
            paired = () => {
              vi.mocked(gattPairState).mockResolvedValue({ ok: true, paired: true });
              resolve({ ok: true });
            };
          }),
        );
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'configured', 'http');
        reconnect('Radio B');
        fireEvent.change(await screen.findByPlaceholderText('PIN'), {
          target: { value: '123456' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
        await waitFor(() => {
          expect(gattPair).toHaveBeenCalled();
        });

        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        show(protocol, 'disconnected');
        await act(async () => {
          paired();
          await new Promise((r) => setTimeout(r, 0));
        });

        expect(connects).toEqual([]);
        expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
        expect(alerts()).toEqual([]);
        expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
      },
    );

    it.each(
      (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) =>
        (['ble', 'http'] as const).map((older) => ({ protocol, older })),
      ),
    )(
      'a $protocol radio that Windows blocks still shows why when the older $older one is back',
      async ({ protocol, older }) => {
        mockBluetooth('win32');
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({
          ok: false,
          code: 'connect_timeout',
          error: 'pair state timed out',
        });
        saveLastConnection(protocol, { type: 'ble', bleDeviceId: 'aa:bb:cc:dd:ee:07' });
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'reconnecting', older);
        reconnect('Radio B');
        await waitFor(() => {
          expect(alerts()).toHaveLength(1);
        });

        show(protocol, 'configured', older);

        expect(alerts()).toHaveLength(1);
        expect(screen.getByRole('button', { name: /Re-pair/ })).toBeInTheDocument();
      },
    );

    it.each(['linux', 'win32'] as const)(
      'the error of a radio is gone once that radio has connected on %s',
      async (platform) => {
        mockBluetooth(platform);
        renderPanel('meshtastic');
        await pickBluetoothRadio('Radio A');
        await connects[0].fail('pairing_required: not paired');
        expect(alerts()).toHaveLength(1);

        show('meshtastic', 'configured', 'ble');

        expect(alerts()).toEqual([]);
      },
    );

    it('an older error is gone once a radio has connected', async () => {
      renderPanel('meshtastic');
      connectByHand('WiFi/HTTP');
      await connects[0].fail('radio A is gone');
      expect(alerts()).toHaveLength(1);

      show('meshtastic', 'configured', 'http');

      expect(alerts()).toEqual([]);
    });
  });

  describe('while a radio is still being paired on Linux', () => {
    /** Ends the pairing of radio A. It is bonded by then, also when a cancel made the call fail. */
    let pairingEnds: (reported: 'paired' | 'failed') => Promise<void>;

    async function startPairing(protocol: PanelProtocol): Promise<void> {
      mockBluetooth('linux');
      const api = window.electronAPI;
      vi.mocked(api.gattPairState).mockResolvedValue({ ok: true, paired: false });
      vi.mocked(api.gattPair).mockReturnValue(
        new Promise((resolve) => {
          pairingEnds = (reported) =>
            act(async () => {
              vi.mocked(api.gattPairState).mockResolvedValue({ ok: true, paired: true });
              resolve(
                reported === 'paired'
                  ? { ok: true }
                  : { ok: false, code: 'connect_timeout', error: 'pairing was cancelled' },
              );
              await new Promise((r) => setTimeout(r, 0));
            });
        }),
      );
      saveDevice(protocol, 'http', 'Radio B', 8);
      saveDevice(OTHER[protocol], 'http', 'Radio C', 9);
      renderPanel(protocol);
      await chooseBluetoothRadio('Radio A');
      await screen.findByPlaceholderText('PIN');
    }

    const ends = (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) =>
      (['paired', 'failed'] as const).map((reported) => ({ protocol, reported })),
    );

    it.each(ends)(
      'a newer $protocol connect is kept when the pairing is reported as $reported',
      async ({ protocol, reported }) => {
        await startPairing(protocol);
        reconnect('Radio B');
        const before = progress();

        await pairingEnds(reported);

        expect(connects.map((connect) => connect.type)).toEqual(['http']);
        expect(progress()).toEqual(before);
      },
    );

    it.each(ends)(
      'a connect on another protocol than $protocol is kept when the pairing is reported as $reported',
      async ({ protocol, reported }) => {
        await startPairing(protocol);
        show(OTHER[protocol]);
        reconnect('Radio C');
        const before = progress();

        await pairingEnds(reported);

        expect(connects.map((connect) => connect.type)).toEqual(['http']);
        expect(progress()).toEqual(before);
      },
    );

    it.each(ends)(
      'nothing is opened after Cancel when the $protocol pairing is reported as $reported',
      async ({ protocol, reported }) => {
        await startPairing(protocol);
        fireEvent.change(screen.getByPlaceholderText('PIN'), { target: { value: '123456' } });
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
        cancel();

        await pairingEnds(reported);

        expect(connects).toEqual([]);
        expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
      },
    );
  });

  describe('while an auto-reconnect still checks the pairing on Windows', () => {
    const RESULTS: Record<'blocked' | 'unpaired', GattBlePairStateResult> = {
      blocked: { ok: false, code: 'connect_timeout', error: 'windows pair-state timed out' },
      unpaired: { ok: true, paired: false },
    };
    const late = (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) =>
      (['blocked', 'unpaired'] as const).map((result) => ({ protocol, result })),
    );

    const savedRadio = 'aa:bb:cc:dd:ee:07';

    /** Radio A was in use before the link dropped. */
    function useSavedRadio(protocol: PanelProtocol): void {
      mockBluetooth('win32');
      saveDevice(protocol, 'ble', 'Radio A', 7);
      saveLastConnection(protocol, { type: 'ble', bleDeviceId: savedRadio });
    }

    /**
     * The runtime reconnects radio A by itself. Returns what ends the check that comes first.
     * `isReplaced`: the runtime can take a moment to notice a newer connect.
     */
    function startAutoReconnect(radio = savedRadio, isReplaced = () => false) {
      let checked: (result: GattBlePairStateResult) => void = () => {};
      vi.mocked(window.electronAPI.gattPairState).mockImplementation((id) =>
        id === radio
          ? new Promise((resolve) => {
              checked = resolve;
            })
          : Promise.resolve({ ok: true, paired: true }),
      );
      const ended = windowsBleAutoReconnectSkip(radio, isReplaced);
      return (result: 'blocked' | 'unpaired') =>
        act(async () => {
          checked(RESULTS[result]);
          await ended;
        });
    }

    const newer = late.flatMap((how) =>
      (['serial', 'http'] as const).map((type) => ({ ...how, type })),
    );

    it.each(newer)(
      'a newer $protocol $type connect is kept when radio A is $result',
      async ({ protocol, result, type }) => {
        mockBluetooth('win32');
        saveDevice(protocol, type, 'Radio B', 8);
        renderPanel(protocol);
        await pickBluetoothRadio('Radio A');
        show(protocol, 'configured');
        show(protocol, 'reconnecting');
        const checkEnds = startAutoReconnect('id of Radio A');
        reconnect('Radio B');
        show(protocol, 'connecting');
        const before = progress();

        await checkEnds(result);

        expect(progress()).toEqual(before);
        expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();

        await connects[1].fail('radio B is gone');

        expect(alerts()).toEqual([expect.stringContaining('radio B is gone')]);
        expect(screen.queryByRole('button', { name: /Re-pair/ })).not.toBeInTheDocument();
      },
    );

    it.each(late)(
      'the error of a newer $protocol connect stays when radio A is $result',
      async ({ protocol, result }) => {
        useSavedRadio(protocol);
        saveDevice(protocol, 'http', 'Radio B', 8);
        renderPanel(protocol, 'reconnecting');
        const checkEnds = startAutoReconnect(savedRadio, () => connects.length > 0);
        reconnect('Radio B');
        show(protocol, 'connecting');
        show(protocol, 'disconnected');
        await connects[0].fail('radio B is gone');

        await checkEnds(result);

        expect(alerts()).toEqual([expect.stringContaining('radio B is gone')]);
        expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Re-pair/ })).not.toBeInTheDocument();
      },
    );

    it.each(late)(
      'the PIN is for the newer $protocol radio when radio A is $result',
      async ({ protocol, result }) => {
        useSavedRadio(protocol);
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'reconnecting');
        const checkEnds = startAutoReconnect();
        const pairState = vi.mocked(window.electronAPI.gattPairState);
        pairState.mockResolvedValue({ ok: true, paired: false });
        await act(async () => {
          reconnect('Radio B');
          await new Promise((r) => setTimeout(r, 0));
        });

        await checkEnds(result);
        show(protocol, 'disconnected');

        fireEvent.change(screen.getByPlaceholderText('PIN'), { target: { value: '445566' } });
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
        const { gattPair } = window.electronAPI;
        await waitFor(() => {
          expect(gattPair).toHaveBeenCalled();
        });
        expect(vi.mocked(gattPair).mock.calls).toEqual([['aa:bb:cc:dd:ee:08', '445566']]);
      },
    );

    it('the button to pair again keeps its radio when radio A needs a PIN since', async () => {
      useSavedRadio('meshtastic');
      saveDevice('meshtastic', 'ble', 'Radio B', 8);
      renderPanel('meshtastic');
      reconnect('Radio B');
      await scanStarted();
      await scanEnds?.();
      await connects[0].fail('pairing_required: not paired');
      await startAutoReconnect()('unpaired');
      expect(screen.getByPlaceholderText('PIN')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Re-pair/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

      const { gattUnpair } = window.electronAPI;
      await waitFor(() => {
        expect(gattUnpair).toHaveBeenCalled();
      });
      expect(vi.mocked(gattUnpair).mock.calls).toEqual([['aa:bb:cc:dd:ee:08']]);
    });

    it.each(late)(
      'a newer $protocol Bluetooth connect still opens when radio A is $result',
      async ({ protocol, result }) => {
        useSavedRadio(protocol);
        saveDevice(protocol, 'ble', 'Radio B', 8);
        renderPanel(protocol, 'reconnecting');
        const checkEnds = startAutoReconnect();
        reconnect('Radio B');
        await scanStarted();

        await checkEnds(result);
        // The runtime gives up on radio A.
        show(protocol, 'disconnected');

        expect(progress().alerts).toEqual([]);
        expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();

        await scanEnds?.();

        expect(connects.map((connect) => connect.type)).toEqual(['ble']);
      },
    );

    it.each(late)(
      'the result is shown when the user leaves another connect to look at $protocol: $result',
      async ({ protocol, result }) => {
        useSavedRadio(protocol);
        saveDevice(OTHER[protocol], 'http', 'Radio C', 9);
        renderPanel(OTHER[protocol]);
        await startAutoReconnect()(result);
        reconnect('Radio C');

        show(protocol);

        if (result === 'blocked') expect(alerts()).toHaveLength(1);
        else expect(screen.getByPlaceholderText('PIN')).toBeInTheDocument();
      },
    );

    it.each(late)(
      'the result is shown when the $protocol radio is lost during its own setup and is $result',
      async ({ protocol, result }) => {
        mockBluetooth('win32');
        renderPanel(protocol);
        await pickBluetoothRadio('Radio A');
        show(protocol, 'reconnecting');
        const checkEnds = startAutoReconnect('id of Radio A');

        await checkEnds(result);
        show(protocol, 'disconnected');

        if (result === 'blocked') expect(alerts()).toHaveLength(1);
        else expect(screen.getByPlaceholderText('PIN')).toBeInTheDocument();
      },
    );
  });

  // Not on macOS: it pairs by itself, so there is no button.
  describe.each(['linux', 'win32'] as const)('the button to pair again on %s', (platform) => {
    const others = (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) =>
      (['ble', 'http'] as const).map((type) => ({ protocol, type })),
    );

    /** Radio A failed because it is not paired, so the button is offered for it. */
    async function offerForRadioA(): Promise<void> {
      const nth = connects.length;
      await pickBluetoothRadio('Radio A');
      await connects[nth].fail('pairing_required: not paired');
      expect(screen.getByRole('button', { name: /Re-pair/ })).toBeInTheDocument();
      scanEnds = undefined;
    }

    it('is gone once the user searches for another radio', async () => {
      mockBluetooth(platform);
      renderPanel('meshtastic');
      await offerForRadioA();

      connectByHand('Bluetooth');

      expect(progress().alerts).toEqual([]);
      expect(screen.queryByRole('button', { name: /Re-pair/ })).not.toBeInTheDocument();
    });

    it('stays with its protocol', async () => {
      mockBluetooth(platform);
      renderPanel('meshtastic');
      await offerForRadioA();

      show('meshcore');

      expect(screen.queryByRole('button', { name: /Re-pair/ })).not.toBeInTheDocument();

      show('meshtastic');

      expect(screen.getByRole('button', { name: /Re-pair/ })).toBeInTheDocument();
    });

    it('is for its own radio when one of another protocol failed since', async () => {
      mockBluetooth(platform);
      renderPanel('meshcore');
      await pickBluetoothRadio('Radio B');
      show('meshtastic');
      await offerForRadioA();
      show('meshcore');
      await connects[0].fail('pairing_required: not paired');
      show('meshtastic');

      fireEvent.click(screen.getByRole('button', { name: /Re-pair/ }));
      if (platform === 'linux') {
        const confirm = within(screen.getByRole('alertdialog'));
        fireEvent.click(confirm.getByRole('button', { name: /Re-pair/ }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      }

      const { gattUnpair } = window.electronAPI;
      await waitFor(() => {
        expect(gattUnpair).toHaveBeenCalled();
      });
      expect(vi.mocked(gattUnpair).mock.calls).toEqual([['id of Radio A']]);
    });

    it('is not used by the troubleshooter for a radio it did not check', async () => {
      mockBluetooth(platform);
      saveDevice('meshtastic', 'ble', 'Radio B', 8);
      saveLastConnection('meshtastic', { type: 'ble', bleDeviceId: 'id of Radio A' });
      renderPanel('meshtastic');
      reconnect('Radio B');
      await scanStarted();
      await scanEnds?.();
      await connects[0].fail('radio B is gone');

      // It checked Radio A, which has lost its pairing. The last radio is another one since.
      saveLastConnection('meshtastic', { type: 'ble', bleDeviceId: 'id of Radio C' });
      act(() => {
        const { byProtocol } = useTroubleshooterActionsStore.getState();
        void byProtocol.meshtastic?.repair_device?.('unpaired', 'id of Radio A');
      });
      if (platform === 'linux') {
        const confirm = within(screen.getByRole('alertdialog'));
        fireEvent.click(confirm.getByRole('button', { name: /Re-pair/ }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      }

      const { gattUnpair } = window.electronAPI;
      await waitFor(() => {
        expect(gattUnpair).toHaveBeenCalled();
      });
      expect(vi.mocked(gattUnpair).mock.calls).toEqual([['id of Radio A']]);
    });

    it('is not used by the troubleshooter for a radio of another protocol', async () => {
      mockBluetooth(platform);
      renderPanel('meshcore');
      await pickBluetoothRadio('Radio B');
      show('meshtastic');

      act(() => {
        void useTroubleshooterActionsStore.getState().byProtocol.meshtastic?.repair_device?.();
      });

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
      expect(alerts()).toHaveLength(1);
    });

    it.each(others)(
      'is gone once a $type connect to another $protocol radio starts',
      async ({ protocol, type }) => {
        mockBluetooth(platform);
        saveDevice(protocol, type, 'Radio B', 8);
        renderPanel(protocol);
        await offerForRadioA();

        reconnect('Radio B');
        if (type === 'ble') {
          await scanStarted();
          await scanEnds?.();
        }
        await waitFor(() => {
          expect(connects).toHaveLength(2);
        });

        expect(screen.queryByRole('button', { name: /Re-pair/ })).not.toBeInTheDocument();

        await connects[1].fail('radio B is gone');

        expect(alerts()).toEqual([expect.stringContaining('radio B is gone')]);
        expect(screen.queryByRole('button', { name: /Re-pair/ })).not.toBeInTheDocument();
      },
    );
  });

  it('the PIN prompt to pair again closes when the user switches protocol on Windows', async () => {
    mockBluetooth('win32');
    renderPanel('meshcore');
    await pickBluetoothRadio('Radio B');
    show('meshtastic');
    await pickBluetoothRadio('Radio A');
    await connects[1].fail('pairing_required: not paired');
    fireEvent.click(screen.getByRole('button', { name: /Re-pair/ }));
    expect(screen.getByPlaceholderText('PIN')).toBeInTheDocument();
    await connects[0].fail('pairing_required: not paired');

    show('meshcore');

    expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Re-pair/ })).toBeInTheDocument();
    expect(window.electronAPI.gattUnpair).not.toHaveBeenCalled();
  });

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'the PIN prompt of a %s radio closes when the user looks at Reticulum on Windows',
    async (protocol) => {
      mockBluetooth('win32');
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      saveDevice(protocol, 'ble', 'Radio A', 7);
      renderPanel(protocol);
      reconnect('Radio A');
      await screen.findByPlaceholderText('PIN');

      show('reticulum');
      show(protocol);

      // Its radio is forgotten on the way, so Submit could not pair any more.
      expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
      reconnect('Radio A');
      expect(await screen.findByPlaceholderText('PIN')).toBeInTheDocument();
    },
  );

  describe('when the user switched to another protocol', () => {
    interface Started {
      protocol: PanelProtocol;
      name: string;
      start: () => void | Promise<void>;
    }
    const started: Started[] = [
      ...MANUAL.map(({ protocol, option }) => ({
        protocol,
        name: option,
        start: () => {
          connectByHand(option);
        },
      })),
      ...SAVED.map(({ protocol, type }) => ({
        protocol,
        name: `saved ${type}`,
        start: () => {
          reconnect('Radio A');
        },
      })),
      ...(['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) => [
        { protocol, name: 'Bluetooth', start: () => pickBluetoothRadio() },
        {
          protocol,
          name: 'saved ble',
          start: async () => {
            reconnect('Radio A');
            await scanStarted();
            await scanEnds?.();
          },
        },
      ]),
    ];

    /** Radio A is being opened, then the user opens radio B on the other protocol. */
    async function startBoth({ protocol, name, start }: Started) {
      mockBluetooth('darwin');
      const other = OTHER[protocol];
      if (name.startsWith('saved ')) {
        saveDevice(protocol, name.slice('saved '.length) as ConnectionType, 'Radio A', 7);
      }
      saveDevice(other, 'http', 'Radio B', 8);
      renderPanel(protocol);
      await start();
      expect(connects).toHaveLength(1);
      show(other);
      reconnect('Radio B');
      expect(connects).toHaveLength(2);
    }

    it.each(started)('a $protocol $name connect that fails is shown on return', async (first) => {
      await startBoth(first);
      show(first.protocol);

      await connects[0].fail('radio A is gone');

      expect(alerts()).toContainEqual(expect.stringContaining('radio A is gone'));
    });

    it.each(started)(
      'a $protocol $name connect that fails meanwhile waits for the return',
      async (first) => {
        await startBoth(first);
        const before = progress();

        await connects[0].fail('radio A is gone');

        expect(progress()).toEqual(before);

        await connects[1].fail('radio B is gone');

        expect(alerts()).toEqual([expect.stringContaining('radio B is gone')]);

        show(first.protocol);

        expect(alerts()).toEqual([expect.stringContaining('radio A is gone')]);
        expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
      },
    );

    it.each(BLUETOOTH)(
      'the error of a saved $protocol Bluetooth radio is kept when a second search finds it on $platform',
      async ({ protocol, platform }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio A', 7);
        renderPanel(protocol);
        reconnect('Radio A');
        await scanStarted();
        await scanEnds?.();
        show(OTHER[protocol]);
        scanEnds = undefined;
        await connects[0].fail('connect_timeout: no answer');
        await scanStarted();

        await find('Radio A', 'aa:bb:cc:dd:ee:07');

        expect(connects).toHaveLength(1);
        expect(alerts()).toEqual([]);

        show(protocol);

        expect(alerts()).toHaveLength(1);
        expect(within(radioCard()).getByRole('button', { name: 'Connect' })).toBeInTheDocument();
      },
    );

    it.each(BLUETOOTH)(
      'the error of a saved $protocol Bluetooth radio is kept when a second search finds nothing on $platform',
      async ({ protocol, platform }) => {
        mockBluetooth(platform);
        saveDevice(protocol, 'ble', 'Radio A', 7);
        renderPanel(protocol);
        reconnect('Radio A');
        const endScan = () => scanEnds?.();
        await scanStarted();
        await endScan();
        show(OTHER[protocol]);
        scanEnds = undefined;
        await connects[0].fail('connect_timeout: no answer');
        await scanStarted();
        await endScan();
        await act(() => new Promise((resolve) => setTimeout(resolve, 5)));

        show(protocol);

        expect(connects).toHaveLength(1);
        expect(alerts()).toEqual([expect.stringContaining('Bluetooth connection timed out')]);
      },
    );

    it('Cancel there does not hide the error here', async () => {
      await startBoth(started[0]);
      cancel();

      await connects[0].fail('radio A is gone');
      expect(alerts()).toEqual([]);
      show(started[0].protocol);

      expect(alerts()).toEqual([expect.stringContaining('radio A is gone')]);
    });

    it('an error stays with its own protocol', async () => {
      renderPanel('meshtastic');
      connectByHand('WiFi/HTTP');
      await connects[0].fail('radio A is gone');

      show('meshcore');

      expect(alerts()).toEqual([]);
    });

    it('the error is shown once', async () => {
      await startBoth(started[0]);
      await connects[0].fail('radio A is gone');
      show(started[0].protocol);
      connectByHand('WiFi/HTTP');
      cancel();

      show(OTHER[started[0].protocol]);
      show(started[0].protocol);

      expect(alerts()).toEqual([]);
    });

    it('the error is dropped when the radio has connected since', async () => {
      await startBoth(started[0]);
      await connects[0].fail('radio A is gone');

      show(started[0].protocol, 'configured');
      show(started[0].protocol, 'disconnected');

      expect(alerts()).toEqual([]);
    });

    it.each(['linux', 'win32'] as const)(
      'pairing again on return is for the radio that failed on %s',
      async (platform) => {
        mockBluetooth(platform);
        renderPanel('meshtastic');
        await pickBluetoothRadio('Radio A');
        show('meshcore');
        await connects[0].fail('pairing_required: not paired');
        expect(alerts()).toEqual([]);
        await pickBluetoothRadio('Radio B');
        cancel();

        show('meshtastic');

        expect(alerts()).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: /Re-pair/ }));
        if (platform === 'linux') {
          const confirm = within(screen.getByRole('alertdialog'));
          fireEvent.click(confirm.getByRole('button', { name: /Re-pair/ }));
        } else {
          fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
        }
        const { gattPair, gattUnpair } = window.electronAPI;
        await waitFor(() => {
          expect(gattUnpair).toHaveBeenCalled();
          expect(gattPair).toHaveBeenCalled();
        });
        expect(vi.mocked(gattUnpair).mock.calls).toEqual([['id of Radio A']]);
        expect(vi.mocked(gattPair).mock.calls[0][0]).toBe('id of Radio A');
      },
    );

    it.each(['linux', 'win32'] as const)(
      'a pairing check that ends late leaves the other protocol alone on %s',
      async (platform) => {
        mockBluetooth(platform);
        let checked: () => void = () => {};
        vi.mocked(window.electronAPI.gattPairState).mockReturnValue(
          new Promise((resolve) => {
            checked = () => {
              resolve({ ok: true, paired: true });
            };
          }),
        );
        saveDevice('meshtastic', 'ble', 'Radio A', 7);
        saveDevice('meshcore', 'http', 'Radio B', 8);
        renderPanel('meshtastic');
        reconnect('Radio A');
        show('meshcore');
        reconnect('Radio B');
        const before = progress();

        await act(async () => {
          checked();
          await new Promise((r) => setTimeout(r, 0));
        });

        expect(connects.map((connect) => connect.type)).toEqual(['http']);
        expect(progress()).toEqual(before);
      },
    );

    it.each(
      (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
        (['ble', 'http'] as const).map((shown) => ({ platform, shown })),
      ),
    )(
      'a radio that is no MeshCore radio is forgotten on $platform while a $shown one is shown',
      async ({ platform, shown }) => {
        mockBluetooth(platform);
        const kept: LastConnection =
          shown === 'ble'
            ? { type: 'ble', bleDeviceId: 'id of Radio B' }
            : { type: 'http', httpAddress: '10.0.0.8' };
        saveLastConnection('meshtastic', kept);
        localStorage.setItem('mesh-client:lastBleDevice:meshtastic', 'id of Radio B');
        renderPanel('meshcore');
        await pickBluetoothRadio('Radio A');
        expect(loadLastConnection('meshcore')).toMatchObject({ bleDeviceId: 'id of Radio A' });
        expect(loadLastBleDeviceId('meshcore')).toBe('id of Radio A');
        show('meshtastic');

        await connects[0].fail('Failed to find required BLE characteristics');

        expect(loadLastConnection('meshcore')).toBeNull();
        expect(loadLastBleDeviceId('meshcore')).toBeNull();
        expect(loadLastConnection('meshtastic')).toEqual(kept);
        expect(loadLastBleDeviceId('meshtastic')).toBe('id of Radio B');
      },
    );
  });

  it.each(['by hand', 'from the list'])(
    'a USB radio that does not answer Meshtastic, opened %s, is no case for MeshCore firmware',
    async (how) => {
      saveDevice('meshtastic', 'serial', 'Radio A', 7);
      renderPanel('meshtastic');
      if (how === 'by hand') connectByHand('USB Serial');
      else reconnect('Radio A');

      await connects[0].fail('meshcore.errors.serialNoAnswer');

      expect(alerts()).toEqual(['The radio did not answer over USB.']);
    },
  );
});
