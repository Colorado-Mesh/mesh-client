import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GattBleDevice } from '@/shared/electron-api.types';

import type { DeviceState } from '../lib/types';
import {
  resetWindowsBleReconnectSkipState,
  windowsBleAutoReconnectSkip,
} from '../lib/windowsBlePairing';
import ConnectionPanel from './ConnectionPanel';

const disconnectedState: DeviceState = {
  status: 'disconnected',
  myNodeNum: 0,
  reconnectAttempt: 0,
  connectionType: null,
};
const device: GattBleDevice = {
  deviceId: 'aa:bb:cc:dd:ee:ff',
  deviceName: 'Test Radio',
  address: 'aa:bb:cc:dd:ee:ff',
};

describe('ConnectionPanel manual GATT selection', () => {
  let discovered: ((device: GattBleDevice) => void) | undefined;

  beforeEach(() => {
    localStorage.clear();
    discovered = undefined;
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      discovered = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.startGattScanning).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.stopGattScanning).mockClear();
    vi.mocked(window.electronAPI.gattPairState)
      .mockReset()
      .mockResolvedValue({ ok: false, code: 'unsupported', error: 'mock' });
    vi.mocked(window.electronAPI.gattPair).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.gattUnpair).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.gattSubmitPairPin).mockReset().mockResolvedValue({ ok: true });
  });

  /** Linux: `gattPair(id, '')` stays pending until the PIN arrives, as the BlueZ agent does. */
  const pairingWaitsForPin = (
    result: Awaited<ReturnType<typeof window.electronAPI.gattPair>> = { ok: true },
  ) => {
    let finish: () => void = () => {};
    vi.mocked(window.electronAPI.gattPair).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => {
            resolve(result);
          };
        }),
    );
    // Like the sidecar, only the attempt that started the pairing can answer it.
    vi.mocked(window.electronAPI.gattSubmitPairPin).mockImplementation((_id, _pin, attempt) => {
      if (attempt !== pairAttempt()) {
        return Promise.resolve({
          ok: false,
          code: 'session_not_found',
          error: 'no pairing is waiting for a PIN',
        });
      }
      finish();
      return Promise.resolve({ ok: true });
    });
  };

  /** Attempt id the panel gave a `gattPair` call (the latest one by default). */
  const pairAttempt = (call = -1) =>
    vi.mocked(window.electronAPI.gattPair).mock.calls.at(call)?.[2];

  afterEach(() => {
    localStorage.clear();
    resetWindowsBleReconnectSkipState();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
  });

  it.each([
    ['linux', 'meshtastic'],
    ['darwin', 'meshtastic'],
    ['win32', 'meshtastic'],
    ['linux', 'meshcore'],
    ['darwin', 'meshcore'],
    ['win32', 'meshcore'],
  ] as const)('scans and connects the selected %s %s device', async (platform, protocol) => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
    const onConnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionPanel
        state={disconnectedState}
        protocol={protocol}
        mqttStatus="disconnected"
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Connect' }));
    expect(window.electronAPI.startGattScanning).toHaveBeenCalledWith(protocol);
    expect(onConnect).not.toHaveBeenCalled();
    act(() => discovered?.(device));
    await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
    });
  });

  it.each([
    ['linux', false],
    ['darwin', false],
    ['win32', true],
  ] as const)(
    'shows the MeshCore pairing hint on %s (Windows expectations: %s)',
    async (platform, showsWindowsHint) => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol="meshcore"
          mqttStatus="disconnected"
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      act(() => discovered?.(device));
      expect(await screen.findByText(/Pair your MeshCore device/)).toBeInTheDocument();
      expect(screen.queryByText(/do not need to pair it in Windows Settings/) !== null).toBe(
        showsWindowsHint,
      );
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'ignores scan results arriving after Cancel on %s',
    async (platform) => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onConnect = vi.fn().mockResolvedValue(undefined);
      const onDisconnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol="meshtastic"
          mqttStatus="disconnected"
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={onDisconnect}
        />,
      );
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      act(() => discovered?.(device));
      expect(window.electronAPI.stopGattScanning).toHaveBeenCalledWith('meshtastic');
      expect(onDisconnect).toHaveBeenCalledOnce();
      expect(onConnect).not.toHaveBeenCalled();
      expect(screen.queryByText('Select Bluetooth Device')).not.toBeInTheDocument();
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'opens the BLE picker with an empty finished state when %s scan finds nothing',
    async (protocol) => {
      const user = userEvent.setup();
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol={protocol}
          mqttStatus="disconnected"
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      expect(window.electronAPI.startGattScanning).toHaveBeenCalledWith(protocol);
      expect(await screen.findByText('Select Bluetooth Device')).toBeInTheDocument();
      expect(
        screen.getByText(
          'No BLE devices found. Try Connect again, or check that the radio is powered and advertising.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Scanning for Mesh/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Scanning for Meshtastic/)).not.toBeInTheDocument();
    },
  );

  it('hides RNode adverts from the MeshCom picker and shows empty when only RNodes appear', async () => {
    const user = userEvent.setup();
    render(
      <ConnectionPanel
        state={disconnectedState}
        protocol="meshcom"
        mqttStatus="disconnected"
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Connect' }));
    act(() =>
      discovered?.({
        deviceId: '11:22:33:44:55:66',
        deviceName: 'RNode ABCD',
        address: '11:22:33:44:55:66',
      }),
    );
    expect(await screen.findByText('Select Bluetooth Device')).toBeInTheDocument();
    expect(screen.queryByText(/RNode ABCD/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'No BLE devices found. Try Connect again, or check that the radio is powered and advertising.',
      ),
    ).toBeInTheDocument();
  });

  it('surfaces scan_busy as a BLE error and clears Connecting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.mocked(window.electronAPI.startGattScanning).mockResolvedValue({
      ok: false,
      code: 'scan_busy',
      owner: 'reticulum',
    });
    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol="meshcom"
          mqttStatus="disconnected"
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      // startGattScanningWithRetry waits up to BLE_SCAN_BUSY_MAX_WAIT_MS (60s).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
      });
      await waitFor(() => {
        expect(screen.getByText(/Another Bluetooth scan is in progress/i)).toBeInTheDocument();
      });
      expect(screen.queryByText('Select Bluetooth Device')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it.each(['meshtastic', 'meshcore'] as const)(
    'pairs an unpaired Linux %s radio before opening GATT',
    async (protocol) => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      pairingWaitsForPin();
      const onConnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol={protocol}
          mqttStatus="disconnected"
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      act(() => discovered?.(device));
      await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
      const pin = await screen.findByPlaceholderText('PIN');
      // Pairing is already running, so a random-PIN radio is now showing its PIN.
      expect(window.electronAPI.gattPair).toHaveBeenCalledWith(device.deviceId, '', pairAttempt());
      expect(pairAttempt()).toEqual(expect.any(String));
      expect(pin).toHaveValue(protocol === 'meshtastic' ? '123456' : '');
      await user.clear(pin);
      await user.type(pin, '3456');
      expect(onConnect).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => {
        expect(window.electronAPI.gattSubmitPairPin).toHaveBeenCalledWith(
          device.deviceId,
          '3456',
          pairAttempt(),
        );
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
      });
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'connects a Linux %s radio that pairs without asking for a PIN',
    async (protocol) => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      const onConnect = vi.fn().mockResolvedValue(undefined);
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol={protocol}
          mqttStatus="disconnected"
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      act(() => discovered?.(device));
      await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
      });
      expect(window.electronAPI.gattSubmitPairPin).not.toHaveBeenCalled();
      expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
    },
  );

  describe('Windows in-app pairing', () => {
    const renderPanel = (protocol: 'meshtastic' | 'meshcore', onConnect = vi.fn()) => {
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol={protocol}
          mqttStatus="disconnected"
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      return onConnect;
    };
    const selectRadio = async (user: ReturnType<typeof userEvent.setup>) => {
      const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
      await user.click(within(radio).getByRole('button', { name: 'Connect' }));
      act(() => discovered?.(device));
      await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    };

    beforeEach(() => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    });

    it('connects straight away when Windows already holds a bond', async () => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await selectRadio(user);
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
      });
      expect(window.electronAPI.gattPairState).toHaveBeenCalledWith(device.deviceId);
      expect(window.electronAPI.gattPair).not.toHaveBeenCalled();
      expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
    });

    it.each([
      ['meshcore', ''],
      ['meshtastic', '123456'],
    ] as const)(
      'pairs an unpaired %s radio in-app before opening GATT',
      async (protocol, prefill) => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
        const onConnect = renderPanel(protocol, vi.fn().mockResolvedValue(undefined));
        await selectRadio(user);
        const pin = await screen.findByPlaceholderText('PIN');
        expect(pin).toHaveValue(prefill);
        expect(onConnect).not.toHaveBeenCalled();
        await user.clear(pin);
        await user.type(pin, '654321');
        await user.click(screen.getByRole('button', { name: 'Submit' }));
        await waitFor(() => {
          expect(window.electronAPI.gattPair).toHaveBeenCalledWith(device.deviceId, '654321');
          expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
        });
        expect(window.electronAPI.gattUnpair).not.toHaveBeenCalled();
      },
    );

    it('keeps the PIN prompt open when Windows rejects the PIN', async () => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      vi.mocked(window.electronAPI.gattPair)
        .mockResolvedValueOnce({
          ok: false,
          code: 'authentication_failed',
          error: 'Windows rejected the pairing PIN (status=AuthenticationFailure)',
        })
        .mockResolvedValueOnce({ ok: true });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await selectRadio(user);
      await user.type(await screen.findByPlaceholderText('PIN'), '000000');
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText(/Windows rejected that PIN/)).toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
      const pin = screen.getByPlaceholderText('PIN');
      await user.clear(pin);
      await user.type(pin, '123456');
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
      });
    });

    it('offers Remove & Re-pair after a pairing_required connect failure', async () => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
      const onConnect = renderPanel(
        'meshcore',
        vi
          .fn()
          .mockRejectedValueOnce(new Error('pairing_required: subscribe: Access is denied.'))
          .mockResolvedValue(undefined),
      );
      await selectRadio(user);
      await user.click(await screen.findByRole('button', { name: 'Remove & Re-pair Device' }));
      await user.type(await screen.findByPlaceholderText('PIN'), '112233');
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => {
        expect(window.electronAPI.gattUnpair).toHaveBeenCalledWith(device.deviceId);
        expect(window.electronAPI.gattPair).toHaveBeenCalledWith(device.deviceId, '112233');
        expect(onConnect).toHaveBeenCalledTimes(2);
      });
      expect(vi.mocked(window.electronAPI.gattUnpair).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(window.electronAPI.gattPair).mock.invocationCallOrder[0],
      );
    });

    it('offers Remove & Re-pair when the Bluetooth stack is wedged', async () => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
      renderPanel(
        'meshcore',
        vi
          .fn()
          .mockRejectedValue(
            new Error('connect_timeout: connect timed out: Bluetooth stack unresponsive'),
          ),
      );
      await selectRadio(user);
      expect(
        await screen.findByRole('button', { name: 'Remove & Re-pair Device' }),
      ).toBeInTheDocument();
    });

    it('rejects a PIN shorter than 4 digits before calling Windows pairing', async () => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await selectRadio(user);
      await user.type(await screen.findByPlaceholderText('PIN'), '123');
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText(/PIN must be/)).toBeInTheDocument();
      expect(window.electronAPI.gattPair).not.toHaveBeenCalled();
      expect(onConnect).not.toHaveBeenCalled();
    });

    it('Reconnect stops when cancelled while the pair state is still loading', async () => {
      const user = userEvent.setup();
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
      );
      let resolvePairState: (value: { ok: true; paired: boolean }) => void = () => {};
      vi.mocked(window.electronAPI.gattPairState).mockReturnValue(
        new Promise((resolve) => {
          resolvePairState = resolve;
        }),
      );
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
      await user.click(await screen.findByRole('button', { name: 'Cancel' }));
      resolvePairState({ ok: true, paired: false });
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
      expect(window.electronAPI.startGattScanning).not.toHaveBeenCalled();
    });

    it.each(['unmount', 'protocol switch'] as const)(
      'Reconnect does not connect when the pair state resolves after %s',
      async (teardown) => {
        const user = userEvent.setup();
        localStorage.setItem(
          'mesh-client:lastConnection:meshcore',
          JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
        );
        let resolvePairState: (value: { ok: true; paired: boolean }) => void = () => {};
        vi.mocked(window.electronAPI.gattPairState).mockReturnValue(
          new Promise((resolve) => {
            resolvePairState = resolve;
          }),
        );
        const onConnect = vi.fn().mockResolvedValue(undefined);
        const props = {
          state: disconnectedState,
          mqttStatus: 'disconnected' as const,
          onConnect,
          onAutoConnect: vi.fn().mockResolvedValue(undefined),
          onDisconnect: vi.fn().mockResolvedValue(undefined),
        };
        const view = render(<ConnectionPanel {...props} protocol="meshcore" />);
        await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
        await waitFor(() => {
          expect(window.electronAPI.gattPairState).toHaveBeenCalled();
        });
        if (teardown === 'unmount') view.unmount();
        else {
          view.rerender(<ConnectionPanel {...props} protocol="meshtastic" />);
          await waitFor(() => {
            expect(screen.queryByText('Auto-connecting…')).not.toBeInTheDocument();
            expect(screen.queryByText('Checking Bluetooth pairing…')).not.toBeInTheDocument();
          });
        }
        resolvePairState({ ok: true, paired: true });
        await new Promise((r) => setTimeout(r, 0));
        expect(onConnect).not.toHaveBeenCalled();
        expect(window.electronAPI.startGattScanning).not.toHaveBeenCalled();
        expect(screen.queryByText('Auto-connecting…')).not.toBeInTheDocument();
        expect(screen.queryByText('Checking Bluetooth pairing…')).not.toBeInTheDocument();
      },
    );

    it.each([
      ['connect_timeout', 'pair state timed out'],
      ['internal', 'windows IsPaired: The device is unreachable'],
    ] as const)(
      'does not connect when selecting a radio and pair state fails with %s',
      async (code, error) => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: false, code, error });
        const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
        await selectRadio(user);
        expect(
          await screen.findByRole('button', { name: 'Remove & Re-pair Device' }),
        ).toBeInTheDocument();
        expect(
          screen.getByText(/Could not check whether this radio is paired/),
        ).toBeInTheDocument();
        expect(onConnect).not.toHaveBeenCalled();
        expect(window.electronAPI.startGattScanning).toHaveBeenCalledTimes(1);
      },
    );

    it('Reconnect does not connect when pair state times out', async () => {
      const user = userEvent.setup();
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
      );
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({
        ok: false,
        code: 'connect_timeout',
        error: 'windows pair-state timed out',
      });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
      expect(
        await screen.findByRole('button', { name: 'Remove & Re-pair Device' }),
      ).toBeInTheDocument();
      expect(screen.queryByText('Auto-connecting…')).not.toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
      expect(window.electronAPI.startGattScanning).not.toHaveBeenCalled();
    });

    it('a Reconnect on the new protocol survives the superseded pair-state result', async () => {
      const user = userEvent.setup();
      const meshcoreId = device.deviceId;
      const meshtasticId = '11:22:33:44:55:66';
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'ble', bleDeviceId: meshcoreId }),
      );
      localStorage.setItem(
        'mesh-client:lastConnection:meshtastic',
        JSON.stringify({ type: 'ble', bleDeviceId: meshtasticId }),
      );
      let resolveFirst: (value: { ok: true; paired: boolean }) => void = () => {};
      let resolveSecond: (value: { ok: true; paired: boolean }) => void = () => {};
      vi.mocked(window.electronAPI.gattPairState)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveSecond = resolve;
            }),
        );
      const onConnect = vi.fn().mockResolvedValue(undefined);
      const props = {
        state: disconnectedState,
        mqttStatus: 'disconnected' as const,
        onConnect,
        onAutoConnect: vi.fn().mockResolvedValue(undefined),
        onDisconnect: vi.fn().mockResolvedValue(undefined),
      };
      const view = render(<ConnectionPanel {...props} protocol="meshcore" />);
      await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
      expect(await screen.findByText('Checking Bluetooth pairing…')).toBeInTheDocument();
      view.rerender(<ConnectionPanel {...props} protocol="meshtastic" />);
      await waitFor(() => {
        expect(screen.queryByText('Auto-connecting…')).not.toBeInTheDocument();
        expect(screen.queryByText('Checking Bluetooth pairing…')).not.toBeInTheDocument();
      });
      await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
      expect(await screen.findByText('Checking Bluetooth pairing…')).toBeInTheDocument();
      await act(async () => {
        resolveFirst({ ok: true, paired: true });
        await Promise.resolve();
      });
      expect(onConnect).not.toHaveBeenCalled();
      expect(screen.getByText('Auto-connecting…')).toBeInTheDocument();
      expect(screen.getByText('Checking Bluetooth pairing…')).toBeInTheDocument();
      await act(async () => {
        resolveSecond({ ok: true, paired: true });
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, meshtasticId);
      });
    });

    it('a saved HTTP Reconnect survives a superseded BLE pair-state probe', async () => {
      const httpAddr = '192.168.12.12:8000';
      localStorage.setItem(
        'mesh-client:connectionHistory:meshcore',
        JSON.stringify([
          {
            id: 'ble-row',
            lastUsedAt: 3000,
            type: 'ble',
            bleDeviceId: device.deviceId,
            bleDeviceName: 'Test Radio',
          },
          {
            id: 'http-row',
            lastUsedAt: 1000,
            type: 'http',
            httpAddress: httpAddr,
          },
        ]),
      );
      let resolveBlePairState: (value: { ok: true; paired: boolean }) => void = () => {};
      vi.mocked(window.electronAPI.gattPairState).mockReturnValue(
        new Promise((resolve) => {
          resolveBlePairState = resolve;
        }),
      );
      const onConnect = vi.fn(() => new Promise<void>(() => {})); // still connecting
      render(
        <ConnectionPanel
          state={disconnectedState}
          protocol="meshcore"
          mqttStatus="disconnected"
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const bleReconnect = screen.getByRole('button', { name: /Reconnect to Test Radio/i });
      const httpReconnect = screen.getByRole('button', { name: `Reconnect to ${httpAddr}` });
      const fastUser = userEvent.setup({ delay: null });
      // Queue both clicks before the BLE async marks connecting and hides saved devices.
      void fastUser.click(bleReconnect);
      await fastUser.click(httpReconnect);
      await waitFor(() => {
        expect(screen.getByText('Please wait…')).toBeInTheDocument();
      });
      await act(async () => {
        resolveBlePairState({ ok: true, paired: true });
        await Promise.resolve();
      });
      expect(screen.getByText('Please wait…')).toBeInTheDocument();
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('http', httpAddr);
      });
    });

    it('shows a translated pairing error and keeps the sidecar English in the log', async () => {
      const user = userEvent.setup();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      vi.mocked(window.electronAPI.gattPair).mockResolvedValue({
        ok: false,
        code: 'pairing_required',
        error: 'Windows pairing failed (status=NotReadyToPair)',
      });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await selectRadio(user);
      await user.type(await screen.findByPlaceholderText('PIN'), '654321');
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      expect(await screen.findByText(/This device must be paired first/)).toBeInTheDocument();
      expect(screen.queryByText(/NotReadyToPair/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Windows pairing failed \(status=/)).not.toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
      expect(warn.mock.calls.some((args) => String(args[0]).includes('NotReadyToPair'))).toBe(true);
      warn.mockRestore();
    });

    it('shows the PIN prompt when Windows auto-reconnect skips an unpaired radio', async () => {
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
      );
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await act(async () => {
        await windowsBleAutoReconnectSkip(device.deviceId);
      });
      expect(await screen.findByPlaceholderText('PIN')).toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
      expect(window.electronAPI.gattPair).not.toHaveBeenCalled();
    });

    it('offers Remove & Re-pair when Windows auto-reconnect skips a blocked pair state', async () => {
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
      );
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({
        ok: false,
        code: 'connect_timeout',
        error: 'windows pair-state timed out',
      });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await act(async () => {
        await windowsBleAutoReconnectSkip(device.deviceId);
      });
      expect(
        await screen.findByRole('button', { name: 'Remove & Re-pair Device' }),
      ).toBeInTheDocument();
      expect(screen.getByText(/Could not check whether this radio is paired/)).toBeInTheDocument();
      expect(onConnect).not.toHaveBeenCalled();
    });

    it('Reconnect prompts for a PIN instead of a doomed connect when the bond is gone', async () => {
      const user = userEvent.setup();
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
      );
      vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
      await user.type(await screen.findByPlaceholderText('PIN'), '445566');
      expect(onConnect).not.toHaveBeenCalled();
      expect(window.electronAPI.startGattScanning).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => {
        expect(window.electronAPI.gattPair).toHaveBeenCalledWith(device.deviceId, '445566');
        expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
      });
    });

    it('never queries in-app pairing on darwin', async () => {
      const user = userEvent.setup();
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('darwin');
      const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
      await selectRadio(user);
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledOnce();
      });
      expect(window.electronAPI.gattPairState).not.toHaveBeenCalled();
      expect(window.electronAPI.gattPair).not.toHaveBeenCalled();
    });

    describe('Linux', () => {
      beforeEach(() => {
        vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      });

      const rePair = async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(await screen.findByRole('button', { name: 'Remove & Re-pair Device' }));
        const dialog = await screen.findByRole('alertdialog');
        await user.click(within(dialog).getByRole('button', { name: 'Remove & Re-pair Device' }));
      };

      it('keeps the old bond when Remove & Re-pair is not confirmed', async () => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
        renderPanel(
          'meshcore',
          vi.fn().mockRejectedValue(new Error('pairing_required: subscribe: access denied')),
        );
        await selectRadio(user);
        await user.click(await screen.findByRole('button', { name: 'Remove & Re-pair Device' }));
        const dialog = await screen.findByRole('alertdialog');
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(window.electronAPI.gattUnpair).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Remove & Re-pair Device' })).toBeInTheDocument();
      });

      it('restores the PIN prompt when the PIN cannot be delivered', async () => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
        vi.mocked(window.electronAPI.gattPair).mockReturnValue(new Promise(() => {}));
        vi.mocked(window.electronAPI.gattSubmitPairPin).mockResolvedValue({
          ok: false,
          code: 'session_not_found',
          error: 'no pairing is waiting for a PIN',
        });
        renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
        await selectRadio(user);
        await user.type(await screen.findByPlaceholderText('PIN'), '112233');
        await user.click(screen.getByRole('button', { name: 'Submit' }));
        expect(await screen.findByText(/could not be sent yet/)).toBeInTheDocument();
        expect(screen.getByPlaceholderText('PIN')).toHaveValue('112233');
      });

      it('shows Linux-neutral copy when BlueZ rejects the PIN', async () => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
        pairingWaitsForPin({
          ok: false,
          code: 'authentication_failed',
          error: 'BlueZ rejected the pairing PIN',
        });
        const onConnect = renderPanel('meshcore', vi.fn().mockResolvedValue(undefined));
        await selectRadio(user);
        await user.type(await screen.findByPlaceholderText('PIN'), '000000');
        await user.click(screen.getByRole('button', { name: 'Submit' }));
        expect(await screen.findByText(/PIN pairing failed/)).toBeInTheDocument();
        expect(screen.queryByText(/Windows rejected/)).not.toBeInTheDocument();
        expect(onConnect).not.toHaveBeenCalled();
      });

      it('retries unpair from Remove & Re-pair when removal fails', async () => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
        vi.mocked(window.electronAPI.gattUnpair)
          .mockResolvedValueOnce({
            ok: false,
            code: 'internal',
            error: 'BlueZ remove failed',
          })
          .mockResolvedValue({ ok: true });
        pairingWaitsForPin();
        const onConnect = renderPanel(
          'meshcore',
          vi
            .fn()
            .mockRejectedValueOnce(new Error('pairing_required: subscribe: access denied'))
            .mockResolvedValue(undefined),
        );
        await selectRadio(user);
        await rePair(user);
        await screen.findByRole('button', { name: 'Remove & Re-pair Device' });
        expect(window.electronAPI.gattUnpair).toHaveBeenCalledTimes(1);
        expect(window.electronAPI.gattPair).not.toHaveBeenCalled();
        await rePair(user);
        await user.type(await screen.findByPlaceholderText('PIN'), '112233');
        await user.click(screen.getByRole('button', { name: 'Submit' }));
        await waitFor(() => {
          expect(window.electronAPI.gattUnpair).toHaveBeenCalledTimes(2);
          expect(window.electronAPI.gattSubmitPairPin).toHaveBeenCalledWith(
            device.deviceId,
            '112233',
            pairAttempt(),
          );
          expect(onConnect).toHaveBeenCalledTimes(2);
        });
      });

      it('Remove & Re-pair unpairs, pairs, then connects', async () => {
        const user = userEvent.setup();
        vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
        pairingWaitsForPin();
        const onConnect = renderPanel(
          'meshcore',
          vi
            .fn()
            .mockRejectedValueOnce(new Error('pairing_required: subscribe: access denied'))
            .mockResolvedValue(undefined),
        );
        await selectRadio(user);
        await rePair(user);
        await user.type(await screen.findByPlaceholderText('PIN'), '112233');
        await user.click(screen.getByRole('button', { name: 'Submit' }));
        await waitFor(() => {
          expect(window.electronAPI.gattUnpair).toHaveBeenCalledWith(device.deviceId);
          expect(window.electronAPI.gattSubmitPairPin).toHaveBeenCalledWith(
            device.deviceId,
            '112233',
            pairAttempt(),
          );
          expect(onConnect).toHaveBeenCalledTimes(2);
        });
        const unpairOrder = vi.mocked(window.electronAPI.gattUnpair).mock.invocationCallOrder[0];
        const pairOrder = vi.mocked(window.electronAPI.gattPair).mock.invocationCallOrder[0];
        expect(unpairOrder).toBeLessThan(pairOrder);
      });
    });
  });

  it('does not resume cancelled Linux pairing when the same radio is selected again', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
    // Only the first, cancelled pairing is ever finished; its replacement stays pending.
    let finishPair!: () => void;
    vi.mocked(window.electronAPI.gattPair)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishPair = () => {
            resolve({ ok: true });
          };
        }),
      )
      .mockReturnValue(new Promise(() => {}));
    const onConnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionPanel
        state={disconnectedState}
        protocol="meshcore"
        mqttStatus="disconnected"
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Connect' }));
    act(() => discovered?.(device));
    await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    await user.type(await screen.findByPlaceholderText('PIN'), '3456');
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await user.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    expect(window.electronAPI.gattSubmitPairPin).toHaveBeenLastCalledWith(
      device.deviceId,
      '',
      pairAttempt(0),
    );
    const reopenedRadio = screen
      .getByText('Radio Connection')
      .closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(reopenedRadio).getByRole('button', { name: 'Connect' }));
    act(() => discovered?.(device));
    await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    expect(await screen.findByPlaceholderText('PIN')).toHaveValue('');
    await act(async () => {
      finishPair();
      await Promise.resolve();
    });
    expect(onConnect).not.toHaveBeenCalled();
  });

  it('connects when Cancel lands after Linux pairing already bonded', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.gattPairState)
      .mockResolvedValueOnce({ ok: true, paired: false })
      .mockResolvedValue({ ok: true, paired: true });
    let finishPair!: () => void;
    vi.mocked(window.electronAPI.gattPair).mockReturnValue(
      new Promise((resolve) => {
        finishPair = () => {
          resolve({ ok: true });
        };
      }),
    );
    const onConnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionPanel
        state={disconnectedState}
        protocol="meshcore"
        mqttStatus="disconnected"
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Connect' }));
    act(() => discovered?.(device));
    await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    await screen.findByPlaceholderText('PIN');
    await user.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    await act(async () => {
      finishPair();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
    });
  });

  it('connects when Cancel fails the pair after BlueZ already bonded', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.gattPairState)
      .mockResolvedValueOnce({ ok: true, paired: false })
      .mockResolvedValue({ ok: true, paired: true });
    let finishPair!: () => void;
    vi.mocked(window.electronAPI.gattPair).mockReturnValue(
      new Promise((resolve) => {
        finishPair = () => {
          resolve({
            ok: false,
            code: 'connect_timeout',
            error: 'BlueZ pairing was cancelled or timed out',
          });
        };
      }),
    );
    const onConnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionPanel
        state={disconnectedState}
        protocol="meshcore"
        mqttStatus="disconnected"
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Connect' }));
    act(() => discovered?.(device));
    await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    await screen.findByPlaceholderText('PIN');
    await user.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
    await act(async () => {
      finishPair();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledExactlyOnceWith('ble', undefined, device.deviceId);
    });
  });

  it('cancels a running Linux pairing when the protocol changes', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
    vi.mocked(window.electronAPI.gattPair).mockReturnValue(new Promise(() => {}));
    const panel = (protocol: 'meshcore' | 'meshtastic') => (
      <ConnectionPanel
        state={disconnectedState}
        protocol={protocol}
        mqttStatus="disconnected"
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const view = render(panel('meshcore'));
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Connect' }));
    act(() => discovered?.(device));
    await user.click(await screen.findByRole('button', { name: /Test Radio aa:bb:cc:dd:ee:ff/ }));
    await screen.findByPlaceholderText('PIN');
    view.rerender(panel('meshtastic'));
    expect(screen.queryByPlaceholderText('PIN')).not.toBeInTheDocument();
    expect(window.electronAPI.gattSubmitPairPin).toHaveBeenCalledWith(
      device.deviceId,
      '',
      pairAttempt(),
    );
  });

  it('cancels a running Linux pairing when a saved device is reconnected', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'ble', bleDeviceId: device.deviceId }),
    );
    vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: false });
    vi.mocked(window.electronAPI.gattPair).mockReturnValue(new Promise(() => {}));
    let released!: () => void;
    vi.mocked(window.electronAPI.gattSubmitPairPin).mockReturnValue(
      new Promise((resolve) => {
        released = () => {
          resolve({ ok: true });
        };
      }),
    );
    render(
      <ConnectionPanel
        state={disconnectedState}
        protocol="meshcore"
        mqttStatus="disconnected"
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await user.click(await screen.findByRole('button', { name: /Reconnect/i }));
    await screen.findByPlaceholderText('PIN');
    const probes = vi.mocked(window.electronAPI.gattPairState).mock.calls.length;
    await user.click(screen.getByRole('button', { name: /Reconnect/i }));
    expect(window.electronAPI.gattSubmitPairPin).toHaveBeenCalledWith(
      device.deviceId,
      '',
      pairAttempt(0),
    );
    // The new probe waits until the cancelled pairing has let go of the radio.
    expect(window.electronAPI.gattPairState).toHaveBeenCalledTimes(probes);
    await act(async () => {
      released();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(window.electronAPI.gattPair).toHaveBeenCalledTimes(2);
    });
    expect(pairAttempt(1)).not.toBe(pairAttempt(0));
  });
});
