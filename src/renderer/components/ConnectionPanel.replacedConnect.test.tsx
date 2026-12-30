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

import type { GattBleDevice } from '@/shared/electron-api.types';

import { connectionHistoryStorageKey, type SavedConnection } from '../lib/connectionHistoryStorage';
import type { ConnectionType, DeviceState } from '../lib/types';
import { type ConsoleWarnMock, mockConsoleWarn } from '../lib/vitestConsoleMock';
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
  let connects: { type: ConnectionType; fail: (message: string) => Promise<void> }[];
  let view: RenderResult;
  let discovered: ((device: GattBleDevice) => void) | undefined;
  let scanEnds: (() => Promise<void>) | undefined;
  let warn: ConsoleWarnMock;

  beforeEach(() => {
    connects = [];
    discovered = undefined;
    scanEnds = undefined;
    warn = mockConsoleWarn();
  });

  afterEach(() => {
    warn.restore();
    localStorage.clear();
    vi.mocked(window.electronAPI.getPlatform).mockReset().mockReturnValue('darwin');
  });

  function startConnect(type: ConnectionType): Promise<void> {
    return new Promise((_resolve, reject) => {
      connects.push({
        type,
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

  function panel(protocol: PanelProtocol, status: DeviceState['status']) {
    const props: ComponentProps<typeof ConnectionPanel> = {
      state: { ...disconnectedState, status },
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
  ): void {
    view = render(panel(protocol, status));
  }

  /** The user looks at another protocol, or the status of the one shown changes. */
  function show(protocol: PanelProtocol, status: DeviceState['status'] = 'disconnected'): void {
    view.rerender(panel(protocol, status));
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
      discovered = cb;
      return () => {};
    });
  }

  async function scanStarted(): Promise<void> {
    await waitFor(() => {
      expect(scanEnds).toBeDefined();
    });
  }

  async function pickBluetoothRadio(name = 'Radio A'): Promise<void> {
    const nth = connects.length + 1;
    connectByHand('Bluetooth');
    await act(async () => {
      discovered?.({ deviceId: `id of ${name}`, deviceName: name, rssi: -60 });
      await Promise.resolve();
    });
    fireEvent.click(await screen.findByRole('button', { name: (text) => text.startsWith(name) }));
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
        (['connected', 'reconnecting'] as const).map((status) => ({ ...where, type, status })),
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
      ...(['meshtastic', 'meshcore', 'meshcom'] as const).map((protocol) => ({
        protocol,
        name: 'Bluetooth',
        start: () => pickBluetoothRadio(),
      })),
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

    it('Cancel there does not hide the error here', async () => {
      await startBoth(started[0]);
      cancel();

      await connects[0].fail('radio A is gone');
      expect(alerts()).toEqual([]);
      show(started[0].protocol);

      expect(alerts()).toEqual([expect.stringContaining('radio A is gone')]);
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
  });
});
