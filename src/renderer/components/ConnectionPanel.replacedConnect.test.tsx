import { act, fireEvent, render, screen, within } from '@testing-library/react';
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

/** Every saved device the shared panel can reconnect. */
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

/** A connect can fail long after the user cancelled it and picked another radio. */
describe('ConnectionPanel when a cancelled connect fails late', () => {
  /** The connects the panel started, in order. */
  let connects: { fail: (message: string) => Promise<void> }[];
  let warn: ConsoleWarnMock;

  beforeEach(() => {
    connects = [];
    warn = mockConsoleWarn();
  });

  afterEach(() => {
    warn.restore();
    localStorage.clear();
  });

  function startConnect(): Promise<void> {
    return new Promise((_resolve, reject) => {
      connects.push({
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
      ...(type === 'serial' ? { serialPortId: `port-${n}` } : { httpAddress: `10.0.0.${n}` }),
    });
    localStorage.setItem(key, JSON.stringify(saved));
  }

  function renderPanel(protocol: PanelProtocol): void {
    const props: ComponentProps<typeof ConnectionPanel> = {
      state: disconnectedState,
      onConnect: startConnect,
      onAutoConnect: startConnect,
      onDisconnect: () => Promise.resolve(),
      mqttStatus: 'disconnected',
      protocol,
    };
    render(<ConnectionPanel {...props} />);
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
    return screen.queryAllByRole('alert').map((alert) => alert.textContent);
  }

  function cancel(): void {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  }

  /** Radio A was cancelled and radio B is being opened. A's failure changes nothing. */
  async function expectOnlyNewerConnectShown(): Promise<void> {
    expect(connects).toHaveLength(2);
    const [cancelled, newer] = connects;
    const progress = () => screen.getByRole('heading', { name: 'Connecting…' }).parentElement;
    const before = { alerts: alerts(), progress: progress()?.textContent };

    await cancelled.fail('radio A is gone');

    expect({ alerts: alerts(), progress: progress()?.textContent }).toEqual(before);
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

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'a %s Bluetooth connect leaves the newer one alone',
    async (protocol) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('darwin');
      let discovered: ((device: GattBleDevice) => void) | undefined;
      vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
        discovered = cb;
        return () => {};
      });
      saveDevice(protocol, 'http', 'Radio B', 8);
      renderPanel(protocol);
      connectByHand('Bluetooth');
      await act(async () => {
        discovered?.({ deviceId: 'radio-a', deviceName: 'Radio A', rssi: -60 });
        await Promise.resolve();
      });
      fireEvent.click(await screen.findByRole('button', { name: /^Radio A/ }));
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
});
