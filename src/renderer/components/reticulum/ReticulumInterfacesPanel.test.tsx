import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { GPS_SETTINGS_STORAGE_KEY } from '@/renderer/lib/gpsSource';
import {
  buildDefaultHubAddRequest,
  RETICULUM_DEFAULT_HUB_PRESETS,
} from '@/renderer/lib/reticulum/reticulumDefaultHubPresets';
import type {
  ReticulumInterfaceRow,
  ReticulumSerialPortOption,
} from '@/renderer/lib/reticulum/useReticulumInterfaceSnapshot';
import { useConnectionStore } from '@/renderer/stores/connectionStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { RETICULUM_BACKBONE_DIRECTORY_URL } from '@/shared/reticulumDecommissionedHubs';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { addToastMock, restartStackMock } = vi.hoisted(() => ({
  addToastMock: vi.fn(),
  restartStackMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/renderer/components/Toast', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

vi.mock('@/renderer/lib/sessions/reticulumSession', () => ({
  tryGetReticulumSession: () => ({
    restartStack: restartStackMock,
  }),
}));

import { resetReticulumTcpLinkQualityStickyCacheForTests } from '@/renderer/hooks/useReticulumTcpLinkQualityMap';

import { ReticulumInterfacesPanel } from './ReticulumInterfacesPanel';

const defaultProps = {
  sidecarApiReady: true,
  connecting: false,
  interfaces: [] as ReticulumInterfaceRow[],
  serialPorts: [] as ReticulumSerialPortOption[],
  serialPortPaths: [] as string[],
  effectivePrimaryLocalSerialInterfaceId: null as string | null,
  onRefresh: vi.fn().mockResolvedValue(undefined),
  onBeginBleConnectGrace: vi.fn(),
};

const rmapCapableRnode: ReticulumInterfaceRow = {
  id: 'rnode-41f4',
  name: 'RNode 41F4',
  type: 'rnode',
  enabled: true,
  status: 'up',
  serial_port: 'ble://eccf2847-e1fd-3f5f-0811-064db1639a3d',
  discoverable: false,
};

const rmapWorldHub: ReticulumInterfaceRow = {
  id: 'rmap-world',
  name: 'RMAP World',
  type: 'tcp',
  enabled: true,
  status: 'up',
  host: 'rmap.world',
  port: 4242,
};

describe('ReticulumInterfacesPanel', () => {
  beforeEach(() => {
    resetReticulumTcpLinkQualityStickyCacheForTests();
    addToastMock.mockClear();
    restartStackMock.mockClear();
    localStorage.removeItem(GPS_SETTINGS_STORAGE_KEY);
    useConnectionStore.setState({ connections: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    window.electronAPI.reticulum.proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyDelete = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.hostLink.probeTcpRtt = vi.fn().mockResolvedValue(42);
    window.electronAPI.bleCoexistence.acquireScan = vi.fn().mockResolvedValue({
      ok: true,
      connections: [],
      scanOwner: 'reticulum',
    });
    window.electronAPI.bleCoexistence.releaseScan = vi.fn().mockResolvedValue({});
    hydrateAxeThemeColors(document.documentElement);
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/serial/ports') {
        return Promise.resolve({ ports: [] });
      }
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: false });
      }
      if (path === '/api/v1/rnode/presets') {
        return Promise.resolve({ presets: [] });
      }
      if (path === '/api/v1/config/audit') {
        return Promise.resolve({ issues: [] });
      }
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({
          enable_transport: true,
          share_instance: false,
          loglevel: 4,
        });
      }
      if (path === '/api/v1/interfaces') {
        return Promise.resolve({ interfaces: [rmapCapableRnode, rmapWorldHub] });
      }
      return Promise.resolve({});
    });
  });

  it('shows offline reason on local serial interface rows', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'heltec',
            name: 'Heltec V3',
            type: 'rnode',
            enabled: true,
            status: 'down',
            serial_port: '/dev/cu.usbserial-7',
          },
        ]}
        serialPorts={[{ path: '/dev/cu.usbserial-0001' }]}
        serialPortPaths={['/dev/cu.usbserial-0001']}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.localOfflineRowStale'),
    ).toBeInTheDocument();
  });

  it('shows bitrate and host TX queue fill on RF rows only, flagging a nearly full queue', async () => {
    const { container } = render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-rf',
            name: 'My RNode',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: '/dev/ttyUSB0',
            bandwidth: 125_000,
            spreading_factor: 7,
            coding_rate: 5,
            tx_queue_used: 60,
            tx_queue_max: 64,
          },
          {
            id: 'tcp-hub',
            name: 'Hub',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'hub.example.org',
            port: 4965,
            tx_queue_used: 1,
            tx_queue_max: 64,
          },
        ]}
      />,
    );
    const detail = screen.getByTestId('reticulum-rf-detail-rnode-rf');
    expect(
      within(detail).getByText('connectionPanel.reticulumInterfaces.rfBitrate'),
    ).toBeInTheDocument();
    expect(
      within(detail).getByText('connectionPanel.reticulumInterfaces.rfTxQueueNearlyFull'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('reticulum-rf-detail-tcp-hub')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('links to the Reticulum backbone directory in the Interfaces body (not nested in summary)', async () => {
    const { container } = render(<ReticulumInterfacesPanel {...defaultProps} />);
    const link = screen.getByRole('link', {
      name: 'connectionPanel.reticulumInterfaces.backboneDirectoryLinkAria',
    });
    expect(link).toHaveAttribute('href', RETICULUM_BACKBONE_DIRECTORY_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.closest('summary')).toBeNull();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.backboneEnableGuidanceLead'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.backboneEnableGuidanceBody'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.addDefaultHubs'),
    ).toBeInTheDocument();
    expect(RETICULUM_DEFAULT_HUB_PRESETS.some((p) => p.host.includes('dublin'))).toBe(true);
    expect(RETICULUM_DEFAULT_HUB_PRESETS.some((p) => p.host.includes('betweentheborders'))).toBe(
      true,
    );
    expect(RETICULUM_DEFAULT_HUB_PRESETS.some((p) => p.host.includes('amsterdam'))).toBe(false);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('groups interface rows by backbone region and User Defined', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'dublin',
            name: 'RNS Dublin Mainnet',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'dublin.connect.reticulum.network',
            port: 4965,
            mode: 'boundary',
          },
          {
            id: 'rnode-1',
            name: 'My RNode',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: '/dev/ttyUSB0',
          },
        ]}
      />,
    );
    expect(screen.getByTestId('reticulum-iface-group-primary_global')).toBeInTheDocument();
    expect(screen.getByTestId('reticulum-iface-group-user_defined')).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.defaultHubRegion.primary_global'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.interfaceListGroup.user_defined'),
    ).toBeInTheDocument();
  });

  it('warns when more than three default backbones are enabled', () => {
    const enabledPresets = RETICULUM_DEFAULT_HUB_PRESETS.filter((p) => p.type === 'tcp').slice(
      0,
      4,
    );
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={enabledPresets.map((preset, index) => ({
          id: `hub-${index}`,
          name: preset.name,
          type: preset.type,
          enabled: true,
          status: 'down',
          host: preset.host,
          port: preset.port,
          mode: 'boundary',
        }))}
      />,
    );
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.backboneEnableTooMany'),
    ).toBeInTheDocument();
  });

  it('does not flag BLE RNode interface rows as stale USB serial ports', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: true,
            status: 'down',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
        ]}
        serialPorts={[{ path: '/dev/cu.usbserial-1' }]}
        serialPortPaths={['/dev/cu.usbserial-1']}
      />,
    );

    expect(screen.getByText('connectionPanel.reticulumInterfaces.rowSummary')).toBeInTheDocument();
    expect(
      screen.queryByText('connectionPanel.reticulumInterfaces.localOfflineRowStale'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.localOfflineRowBle'),
    ).toBeInTheDocument();
  });

  it('always shows Signal UI on enabled BLE RNode rows even when RSSI is unknown', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
        ]}
      />,
    );

    const meter = screen.getByTestId('reticulum-ble-signal-rnode-ble');
    expect(meter).toBeInTheDocument();
    expect(within(meter).getByText('connectionPanel.hostSignalUnavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('reticulum-tcp-link-rnode-ble')).not.toBeInTheDocument();
  });

  it('shows BLE RSSI dBm on enabled BLE RNode rows when scan provides RSSI', async () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: true });
      }
      if (typeof path === 'string' && path.startsWith('/api/v1/ble/scan')) {
        return Promise.resolve({
          devices: [{ address: 'AA:BB:CC:DD:EE:FF', rssi: -63, kind: 'rnode' }],
        });
      }
      if (path === '/api/v1/serial/ports') return Promise.resolve({ ports: [] });
      if (path === '/api/v1/rnode/presets') return Promise.resolve({ presets: [] });
      if (path === '/api/v1/config/audit') return Promise.resolve({ issues: [] });
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({
          enable_transport: true,
          share_instance: false,
          loglevel: 4,
        });
      }
      return Promise.resolve({});
    });

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        within(screen.getByTestId('reticulum-ble-signal-rnode-ble')).getByText(
          'connectionPanel.bleRssiDbm',
        ),
      ).toBeInTheDocument();
    });
  });

  it('shows BLE RSSI from iface.host_rssi when scan map is empty', () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: true });
      }
      if (typeof path === 'string' && path.startsWith('/api/v1/ble/scan')) {
        return Promise.resolve({ devices: [] });
      }
      if (path === '/api/v1/serial/ports') return Promise.resolve({ ports: [] });
      if (path === '/api/v1/rnode/presets') return Promise.resolve({ presets: [] });
      if (path === '/api/v1/config/audit') return Promise.resolve({ issues: [] });
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({
          enable_transport: true,
          share_instance: false,
          loglevel: 4,
        });
      }
      return Promise.resolve({});
    });

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
            host_rssi: -54,
          },
        ]}
      />,
    );

    const meter = screen.getByTestId('reticulum-ble-signal-rnode-ble');
    expect(within(meter).getByText('connectionPanel.bleRssiDbm')).toBeInTheDocument();
    expect(
      within(meter).queryByText('connectionPanel.hostSignalUnavailable'),
    ).not.toBeInTheDocument();
  });

  it('seeds BLE RSSI while sidecar is running during connecting (api not ready)', async () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: true });
      }
      if (typeof path === 'string' && path.startsWith('/api/v1/ble/scan')) {
        return Promise.resolve({
          devices: [{ address: 'AA:BB:CC:DD:EE:FF', rssi: -59, kind: 'rnode' }],
        });
      }
      if (path === '/api/v1/serial/ports') return Promise.resolve({ ports: [] });
      if (path === '/api/v1/rnode/presets') return Promise.resolve({ presets: [] });
      if (path === '/api/v1/config/audit') return Promise.resolve({ issues: [] });
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({
          enable_transport: true,
          share_instance: false,
          loglevel: 4,
        });
      }
      return Promise.resolve({});
    });

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        sidecarApiReady={false}
        sidecarRunning
        connecting
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        within(screen.getByTestId('reticulum-ble-signal-rnode-ble')).getByText(
          'connectionPanel.bleRssiDbm',
        ),
      ).toBeInTheDocument();
    });
    expect(window.electronAPI.reticulum.proxyGet).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/ble/scan'),
    );
  });

  it('shows Link quality on enabled TCP Client rows', async () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        sidecarApiReady={false}
        interfaces={[rmapWorldHub]}
      />,
    );

    const meter = screen.getByTestId('reticulum-tcp-link-rmap-world');
    expect(meter).toBeInTheDocument();
    await waitFor(() => {
      expect(within(meter).getByText('connectionPanel.linkQualityMs')).toBeInTheDocument();
    });
    expect(window.electronAPI.hostLink.probeTcpRtt).toHaveBeenCalledWith('rmap.world', 4242);
  });

  it('seeds Link quality when sidecar is already ready and cache is empty', async () => {
    render(
      <ReticulumInterfacesPanel {...defaultProps} sidecarApiReady interfaces={[rmapWorldHub]} />,
    );

    const meter = screen.getByTestId('reticulum-tcp-link-rmap-world');
    await waitFor(() => {
      expect(within(meter).getByText('connectionPanel.linkQualityMs')).toBeInTheDocument();
    });
    expect(window.electronAPI.hostLink.probeTcpRtt).toHaveBeenCalledWith('rmap.world', 4242);
  });

  it('does not show host-link meters on serial RNode rows', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'heltec',
            name: 'Heltec V3',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: '/dev/cu.usbserial-7',
          },
        ]}
        serialPortPaths={['/dev/cu.usbserial-7']}
      />,
    );

    expect(screen.queryByTestId('reticulum-ble-signal-heltec')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reticulum-tcp-link-heltec')).not.toBeInTheDocument();
  });

  it('hides Signal UI when BLE RNode interface is disabled', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: false,
            status: 'down',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
        ]}
      />,
    );
    expect(screen.queryByTestId('reticulum-ble-signal-rnode-ble')).not.toBeInTheDocument();
  });

  it('shows Link quality unavailable when TCP probe fails', async () => {
    window.electronAPI.hostLink.probeTcpRtt = vi.fn().mockResolvedValue(null);
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        sidecarApiReady={false}
        interfaces={[rmapWorldHub]}
      />,
    );
    const meter = screen.getByTestId('reticulum-tcp-link-rmap-world');
    await waitFor(() => {
      expect(within(meter).getByText('connectionPanel.linkQualityUnavailable')).toBeInTheDocument();
    });
  });

  it('hides Link quality when TCP Client interface is disabled', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[{ ...rmapWorldHub, enabled: false }]}
      />,
    );
    expect(screen.queryByTestId('reticulum-tcp-link-rmap-world')).not.toBeInTheDocument();
  });

  it('shows both BLE Signal and TCP Link quality when both interface types are enabled', async () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        sidecarApiReady={false}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'RNode BLE',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
          rmapWorldHub,
        ]}
      />,
    );
    expect(screen.getByTestId('reticulum-ble-signal-rnode-ble')).toBeInTheDocument();
    expect(screen.getByTestId('reticulum-tcp-link-rmap-world')).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(screen.getByTestId('reticulum-tcp-link-rmap-world')).getByText(
          'connectionPanel.linkQualityMs',
        ),
      ).toBeInTheDocument();
    });
  });

  it('edit BLE RNode shows Bluetooth address instead of serial stale hint', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-ble',
            name: 'rnode-c74c3816',
            type: 'rnode',
            enabled: true,
            status: 'down',
            serial_port: 'ble://AA:BB:CC:DD:EE:FF',
          },
        ]}
        serialPorts={[{ path: '/dev/cu.usbserial-1' }]}
        serialPortPaths={['/dev/cu.usbserial-1']}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );

    await waitFor(() => {
      expect(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.rnodeTransportBle'),
      ).toHaveValue('ble://AA:BB:CC:DD:EE:FF');
    });
  });

  it('opens serial device picker from add interface flow', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/serial/ports') {
        return Promise.resolve({ ports: [{ path: '/dev/cu.usbserial-1', label: 'Radio USB' }] });
      }
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: false });
      }
      if (path === '/api/v1/rnode/presets') {
        return Promise.resolve({ presets: [] });
      }
      if (path === '/api/v1/config/audit') {
        return Promise.resolve({ issues: [] });
      }
      return Promise.resolve({});
    });

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        serialPorts={[{ path: '/dev/cu.usbserial-1', label: 'Radio USB' }]}
        serialPortPaths={['/dev/cu.usbserial-1']}
      />,
    );

    const typeSelect = screen.getByLabelText('connectionPanel.reticulumInterfaces.type');
    await user.selectOptions(typeSelect, 'rnode');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.pickDevice' }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('dialog', {
          name: 'connectionPanel.reticulumInterfaces.pickerSerialTitle',
        }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Radio USB')).toBeInTheDocument();
  });

  it('opens BLE RNode picker when transport is Bluetooth', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: true });
      }
      if (path === '/api/v1/ble/scan') {
        return Promise.resolve({ devices: [] });
      }
      if (path === '/api/v1/rnode/presets') {
        return Promise.resolve({ presets: [] });
      }
      if (path === '/api/v1/serial/ports') {
        return Promise.resolve({ ports: [] });
      }
      return Promise.resolve({});
    });

    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyGet).toHaveBeenCalledWith(
        '/api/v1/ble/availability',
      );
    });

    const typeSelect = screen.getByLabelText('connectionPanel.reticulumInterfaces.type');
    await user.selectOptions(typeSelect, 'rnode');
    const transportSelect = screen.getByLabelText(
      'connectionPanel.reticulumInterfaces.rnodeTransport',
    );
    await user.selectOptions(transportSelect, 'ble');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.pickDevice' }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('dialog', {
          name: 'connectionPanel.reticulumInterfaces.pickerBleRnodeTitle',
        }),
      ).toBeInTheDocument();
    });
  });

  it('shows rnodeTransportBleHint only for BLE transport', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: true });
      }
      if (path === '/api/v1/rnode/presets') {
        return Promise.resolve({ presets: [] });
      }
      if (path === '/api/v1/config/audit') {
        return Promise.resolve({ issues: [] });
      }
      if (path === '/api/v1/serial/ports') {
        return Promise.resolve({ ports: [] });
      }
      return Promise.resolve({});
    });

    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyGet).toHaveBeenCalledWith(
        '/api/v1/ble/availability',
      );
    });

    const typeSelect = screen.getByLabelText('connectionPanel.reticulumInterfaces.type');
    await user.selectOptions(typeSelect, 'rnode');
    const transportSelect = screen.getByLabelText(
      'connectionPanel.reticulumInterfaces.rnodeTransport',
    );

    await user.selectOptions(transportSelect, 'serial');
    expect(
      screen.queryByText('connectionPanel.reticulumInterfaces.rnodeTransportBleHint'),
    ).not.toBeInTheDocument();

    await user.selectOptions(transportSelect, 'ble');
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.rnodeTransportBleHint'),
    ).toBeInTheDocument();

    await user.selectOptions(transportSelect, 'wifi');
    expect(
      screen.queryByText('connectionPanel.reticulumInterfaces.rnodeTransportBleHint'),
    ).not.toBeInTheDocument();
  });

  it('does not flag Wi-Fi RNode tcp:// interface rows as stale USB serial ports', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-wifi',
            name: 'RNode WiFi',
            type: 'rnode',
            enabled: true,
            status: 'down',
            serial_port: 'tcp://192.168.1.42:7633',
          },
        ]}
        serialPorts={[]}
        serialPortPaths={[]}
      />,
    );

    expect(screen.getByText('connectionPanel.reticulumInterfaces.rowSummary')).toBeInTheDocument();
    expect(
      screen.queryByText('connectionPanel.reticulumInterfaces.localOfflineRowStale'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.localOfflineRowWifi'),
    ).toBeInTheDocument();
  });

  it('posts tcp:// serial_port when adding Wi-Fi RNode transport', async () => {
    const user = userEvent.setup();
    render(<ReticulumInterfacesPanel {...defaultProps} />);

    const typeSelect = screen.getByLabelText('connectionPanel.reticulumInterfaces.type');
    await user.selectOptions(typeSelect, 'rnode');
    const transportSelect = screen.getByLabelText(
      'connectionPanel.reticulumInterfaces.rnodeTransport',
    );
    await user.selectOptions(transportSelect, 'wifi');
    await user.type(
      screen.getByLabelText('connectionPanel.reticulumInterfaces.rnodeWifiHost'),
      '192.168.1.10',
    );
    await user.type(screen.getByLabelText('connectionPanel.reticulumInterfaces.callsign'), 'NV0N');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.add' }),
    );

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith('/api/v1/interfaces', {
        type: 'rnode',
        serial_port: 'tcp://192.168.1.10',
        flow_control: true,
        preset: 'rnode_us',
        frequency: 914875000,
        bandwidth: 125000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: 17,
        callsign: 'NV0N',
        name: '192.168.1.10',
        mode: 'access_point',
        bootstrap_only: false,
      });
    });
  });

  it('posts boundary mode when adding a TCP interface', async () => {
    const user = userEvent.setup();
    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await user.type(
      screen.getByLabelText('connectionPanel.reticulumInterfaces.host'),
      'example.org',
    );
    expect(screen.getByLabelText('connectionPanel.reticulumInterfaces.modeAria')).toHaveValue(
      'boundary',
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.add' }),
    );

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
        '/api/v1/interfaces',
        expect.objectContaining({
          type: 'tcp',
          host: 'example.org',
          mode: 'boundary',
        }),
      );
    });
  });

  it('includes mode in edit save patch', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = proxyPut;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub',
            name: 'Hub',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'example.org',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    const modeSelect = document.getElementById('edit-mode-hub');
    expect(modeSelect).toBeTruthy();
    await user.selectOptions(modeSelect!, 'gateway');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/hub',
        expect.objectContaining({ mode: 'gateway' }),
      );
    });
  });

  describe('catalog-driven interface types', () => {
    const serialPorts: ReticulumSerialPortOption[] = [
      { path: '/dev/ttyUSB0', label: 'USB Serial' },
    ];

    async function selectAddType(user: ReturnType<typeof userEvent.setup>, type: string) {
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.type'),
        type,
      );
    }

    const clickAdd = (user: ReturnType<typeof userEvent.setup>) =>
      user.click(screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.add' }));

    it('offers the three new types in the type select', () => {
      render(<ReticulumInterfacesPanel {...defaultProps} />);
      const select = screen.getByLabelText('connectionPanel.reticulumInterfaces.type');
      const values = within(select)
        .getAllByRole('option')
        .map((option) => (option as HTMLOptionElement).value);
      expect(values).toEqual(expect.arrayContaining(['serial', 'ax25kiss', 'local']));
    });

    it('posts a serial interface with its device path and line params', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} serialPorts={serialPorts} />);

      await selectAddType(user, 'serial');
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.port'),
        '/dev/ttyUSB0',
      );
      await clickAdd(user);

      await waitFor(() => {
        expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
          '/api/v1/interfaces',
          expect.objectContaining({
            type: 'serial',
            serial_port: '/dev/ttyUSB0',
            // Unbound catalog fields ride in extra_config, defaults included.
            extra_config: expect.objectContaining({ speed: '9600', parity: 'N' }),
          }),
        );
      });
    });

    it('posts an ax25kiss interface with callsign and ssid', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} serialPorts={serialPorts} />);

      await selectAddType(user, 'ax25kiss');
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.port'),
        '/dev/ttyUSB0',
      );
      await user.type(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.callsign'),
        'KD5IHC',
      );
      await user.type(screen.getByLabelText('connectionPanel.reticulumInterfaces.field.ssid'), '7');
      await clickAdd(user);

      await waitFor(() => {
        expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
          '/api/v1/interfaces',
          expect.objectContaining({
            type: 'ax25kiss',
            serial_port: '/dev/ttyUSB0',
            callsign: 'KD5IHC',
            extra_config: expect.objectContaining({ ssid: '7' }),
          }),
        );
      });
    });

    it('blocks an ax25kiss add when ssid is out of range', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} serialPorts={serialPorts} />);

      await selectAddType(user, 'ax25kiss');
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.port'),
        '/dev/ttyUSB0',
      );
      await user.type(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.callsign'),
        'KD5IHC',
      );
      await user.type(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.ssid'),
        '16',
      );
      await clickAdd(user);

      expect(window.electronAPI.reticulum.proxyPost).not.toHaveBeenCalledWith(
        '/api/v1/interfaces',
        expect.objectContaining({ type: 'ax25kiss' }),
      );
    });

    it('blocks an ax25kiss add when the callsign is missing', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} serialPorts={serialPorts} />);

      await selectAddType(user, 'ax25kiss');
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.port'),
        '/dev/ttyUSB0',
      );
      await user.type(screen.getByLabelText('connectionPanel.reticulumInterfaces.field.ssid'), '0');
      await clickAdd(user);

      expect(window.electronAPI.reticulum.proxyPost).not.toHaveBeenCalledWith(
        '/api/v1/interfaces',
        expect.objectContaining({ type: 'ax25kiss' }),
      );
    });

    it('posts a local interface with a numeric port rather than a device path', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} />);

      await selectAddType(user, 'local');
      await clickAdd(user);

      await waitFor(() => {
        expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
          '/api/v1/interfaces',
          expect.objectContaining({ type: 'local', port: 37428 }),
        );
      });
      const [, body] = (window.electronAPI.reticulum.proxyPost as ReturnType<typeof vi.fn>).mock
        .calls[0] as [string, Record<string, unknown>];
      expect(body.serial_port).toBeUndefined();
    });

    it('hides advanced line params behind a disclosure', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} serialPorts={serialPorts} />);

      await selectAddType(user, 'serial');
      expect(
        screen.getByText('connectionPanel.reticulumInterfaces.advancedFields'),
      ).toBeInTheDocument();
      // Speed stays visible; the timing/line params collapse.
      expect(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.field.speed'),
      ).toBeInTheDocument();
    });

    it('seeds and saves the edit patch for an ax25kiss row', async () => {
      const user = userEvent.setup();
      const proxyPut = vi.fn().mockResolvedValue({ ok: true });
      window.electronAPI.reticulum.proxyPut = proxyPut;

      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          serialPorts={serialPorts}
          interfaces={[
            {
              id: 'tnc',
              name: 'Packet TNC',
              type: 'ax25kiss',
              enabled: true,
              status: 'up',
              serial_port: '/dev/ttyUSB0',
              callsign: 'KD5IHC',
              extra_config: { ssid: '3' },
            },
          ]}
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
      );

      const ssid = document.getElementById('edit-iface-tnc-ssid') as HTMLInputElement | null;
      expect(ssid?.value).toBe('3');
      await user.clear(ssid!);
      await user.type(ssid!, '9');

      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
      );

      await waitFor(() => {
        expect(proxyPut).toHaveBeenCalledWith(
          '/api/v1/interfaces/tnc',
          expect.objectContaining({
            type: 'ax25kiss',
            callsign: 'KD5IHC',
            extra_config: expect.objectContaining({ ssid: '9' }),
          }),
        );
      });
    });

    it('has no axe violations on the serial field set', async () => {
      const user = userEvent.setup();
      const { container } = render(
        <ReticulumInterfacesPanel {...defaultProps} serialPorts={serialPorts} />,
      );
      await selectAddType(user, 'ax25kiss');
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  it('resets recommended mode when switching add interface type', async () => {
    const user = userEvent.setup();
    render(<ReticulumInterfacesPanel {...defaultProps} />);

    expect(screen.getByLabelText('connectionPanel.reticulumInterfaces.modeAria')).toHaveValue(
      'boundary',
    );
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.modeDescriptions.boundary'),
    ).toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText('connectionPanel.reticulumInterfaces.type'),
      'rnode',
    );
    expect(screen.getByLabelText('connectionPanel.reticulumInterfaces.modeAria')).toHaveValue(
      'access_point',
    );
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.modeDescriptions.access_point'),
    ).toBeInTheDocument();
  });

  it('keeps Add interface outside the Mode select so description cannot overlap the button', async () => {
    const { container } = render(<ReticulumInterfacesPanel {...defaultProps} />);

    const mode = screen.getByLabelText('connectionPanel.reticulumInterfaces.modeAria');
    const add = screen.getByRole('button', {
      name: 'connectionPanel.reticulumInterfaces.add',
    });
    const description = screen.getByText(
      'connectionPanel.reticulumInterfaces.modeDescriptions.boundary',
    );

    expect(mode.closest('div')).not.toContainElement(add);
    expect(mode.closest('div')).not.toContainElement(description);
    expect(
      add.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('clears mode on edit save when empty option selected', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = proxyPut;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub',
            name: 'Hub',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'example.org',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    const modeSelect = document.getElementById('edit-mode-hub');
    expect(modeSelect).toBeTruthy();
    await user.selectOptions(modeSelect!, '');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/hub',
        expect.objectContaining({ mode: '' }),
      );
    });
  });

  it('posts IFAC fields when adding a TCP interface', async () => {
    const user = userEvent.setup();
    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await user.type(
      screen.getByLabelText('connectionPanel.reticulumInterfaces.host'),
      'private.example',
    );
    await user.type(
      screen.getByLabelText('connectionPanel.reticulumInterfaces.networkNameAria'),
      'private_ret',
    );
    await user.type(
      screen.getByLabelText('connectionPanel.reticulumInterfaces.passphraseAria'),
      'secret-pass',
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.add' }),
    );

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
        '/api/v1/interfaces',
        expect.objectContaining({
          type: 'tcp',
          host: 'private.example',
          network_name: 'private_ret',
          passphrase: 'secret-pass',
        }),
      );
    });
  });

  it('prefills IFAC and advanced fields when opening edit', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'ttp-tcp',
            name: 'TTP_TCP',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'rns.thetechprepper.com',
            port: 11312,
            mode: 'boundary',
            network_name: 'ttp_internal',
            passphrase: 'resistance202606',
            extra_config: { forward_interval: '300' },
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    expect(document.getElementById('edit-ifac-ttp-tcp-network-name')).toHaveValue('ttp_internal');
    expect(document.getElementById('edit-ifac-ttp-tcp-passphrase')).toHaveValue('resistance202606');
    expect(document.getElementById('edit-advanced-ttp-tcp')).toHaveValue('forward_interval = 300');
  });

  it('clears a catalog-only extra_config key instead of restoring the stored value', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = proxyPut;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'backbone-1',
            name: 'Listener',
            type: 'backbone',
            enabled: true,
            status: 'up',
            port: 4242,
            mode: 'gateway',
            extra_config: { listen_on: '0.0.0.0', client_limit: '250' },
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    // The Advanced editor no longer duplicates catalog-owned keys.
    expect(document.getElementById('edit-advanced-backbone-1')).toHaveValue('');
    const clientLimit = document.getElementById(
      'edit-iface-backbone-1-client_limit',
    ) as HTMLInputElement | null;
    expect(clientLimit).toBeTruthy();
    await user.clear(clientLimit!);
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/backbone-1',
        expect.objectContaining({
          port: 4242,
          extra_config: { listen_on: '0.0.0.0' },
        }),
      );
    });
  });

  it('rejects Advanced entries for catalog-managed keys', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = proxyPut;
    addToastMock.mockClear();

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'backbone-1',
            name: 'Listener',
            type: 'backbone',
            enabled: true,
            status: 'up',
            port: 4242,
            mode: 'gateway',
            extra_config: { listen_on: '0.0.0.0' },
          },
        ]}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    const advanced = document.getElementById('edit-advanced-backbone-1');
    expect(advanced).toBeTruthy();
    await user.clear(advanced!);
    await user.type(advanced!, 'client_limit = 5');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    expect(proxyPut).not.toHaveBeenCalled();
    expect(
      addToastMock.mock.calls.some(([message]) =>
        String(message).startsWith(
          'connectionPanel.reticulumInterfaces.advancedCatalogKeyReserved',
        ),
      ),
    ).toBe(true);
  });

  it('sends an explicit empty host when a Backbone target_host is cleared', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = proxyPut;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'backbone-2',
            name: 'Remote',
            type: 'backbone',
            enabled: true,
            status: 'up',
            host: 'backbone.example.com',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    const targetHost = document.getElementById('edit-iface-backbone-2-target_host');
    expect(targetHost).toBeTruthy();
    await user.clear(targetHost!);
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/backbone-2',
        expect.objectContaining({ host: '' }),
      );
    });
  });

  it('includes IFAC and extra_config in edit save patch', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPut = proxyPut;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub',
            name: 'Hub',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'example.org',
            port: 4242,
            mode: 'boundary',
            network_name: 'old_net',
            passphrase: 'old_pass',
            extra_config: { forward_interval: '100' },
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    const networkInput = document.getElementById('edit-ifac-hub-network-name');
    expect(networkInput).toBeTruthy();
    await user.clear(networkInput!);
    await user.type(networkInput!, 'new_net');
    const advanced = document.getElementById('edit-advanced-hub');
    expect(advanced).toBeTruthy();
    await user.clear(advanced!);
    await user.type(
      advanced!,
      'forward_interval = 300{Enter}max_distance = 50{Enter}network_name = ignore',
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/hub',
        expect.objectContaining({
          network_name: 'new_net',
          passphrase: 'old_pass',
          extra_config: {
            forward_interval: '300',
            max_distance: '50',
          },
        }),
      );
    });
  });

  it('RET-29: sends empty string (not null) when clearing IFAC network_name and passphrase on edit', async () => {
    const user = userEvent.setup();
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.reticulum.proxyPut).mockImplementation(proxyPut);

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub-ifac',
            name: 'Hub IFAC',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'example.org',
            port: 4242,
            mode: 'boundary',
            network_name: 'secret_net',
            passphrase: 'secret_pass',
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    const networkInput = document.getElementById('edit-ifac-hub-ifac-network-name');
    const passphraseInput = document.getElementById('edit-ifac-hub-ifac-passphrase');
    expect(networkInput).toBeTruthy();
    expect(passphraseInput).toBeTruthy();
    await user.clear(networkInput!);
    await user.clear(passphraseInput!);
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/hub-ifac',
        expect.objectContaining({
          network_name: '',
          passphrase: '',
        }),
      );
    });
  });

  it('shows row summary with mode when interface has a mode', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub',
            name: 'Hub',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'example.org',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.rowSummaryWithMode'),
    ).toBeInTheDocument();
  });

  it('keeps empty mode on edit for legacy interfaces without inventing a default', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub',
            name: 'Hub',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'example.org',
            port: 4242,
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );
    expect(document.getElementById('edit-mode-hub')).toHaveValue('');
  });

  it('edit Wi-Fi RNode shows host and port fields', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rnode-wifi',
            name: 'rnode-wifi',
            type: 'rnode',
            enabled: true,
            status: 'down',
            serial_port: 'tcp://10.0.0.50',
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    );

    await waitFor(() => {
      expect(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.rnodeWifiHost'),
      ).toHaveValue('10.0.0.50');
      expect(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.rnodeWifiPort'),
      ).toHaveValue(String(7633));
    });
  });

  it('does not duplicate disable when audit suggests disable on user-managed interface', async () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/config/audit') {
        return Promise.resolve({
          issues: [
            {
              kind: 'tcp_unreachable',
              severity: 'warning',
              interface_id: 'hub-dublin',
              interface_name: 'RNS Testnet Dublin',
              message: 'unreachable',
              repair_kind: 'disable',
            },
          ],
        });
      }
      if (path === '/api/v1/ble/availability') {
        return Promise.resolve({ available: false });
      }
      if (path === '/api/v1/rnode/presets') {
        return Promise.resolve({ presets: [] });
      }
      return Promise.resolve({});
    });

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub-dublin',
            name: 'RNS Testnet Dublin',
            type: 'tcp',
            enabled: true,
            status: 'down',
            host: 'dublin.example',
            port: 4242,
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText('diagnosticsPanel.reticulum.audit.tcp_unreachable'),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.disableAria' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'connectionPanel.reticulumInterfaces.auditDisable' }),
    ).not.toBeInTheDocument();
  });

  it('shows runtime badge and hides edit/delete for SharedInstanceServer', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'shared',
            name: 'SharedInstanceServer',
            type: 'tcp',
            enabled: true,
            status: 'up',
          },
        ]}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.runtimeBadge'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'connectionPanel.reticulumInterfaces.delete' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('reticulum-iface-select-shared')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reticulum-iface-selection-toolbar')).not.toBeInTheDocument();
  });

  it('mutes disabled interface rows and keeps enabled rows full contrast', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'hub-on',
            name: 'RNS Beleth',
            type: 'tcp',
            enabled: true,
            status: 'up',
            host: 'rns.beleth.net',
            port: 4242,
            mode: 'boundary',
          },
          {
            id: 'hub-off',
            name: 'RNS AceHoss',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'rns.acehoss.net',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );

    expect(screen.getByTestId('reticulum-iface-row-hub-on')).toHaveAttribute(
      'data-enabled',
      'true',
    );
    expect(screen.getByTestId('reticulum-iface-row-hub-off')).toHaveAttribute(
      'data-enabled',
      'false',
    );
    expect(
      screen.getByTestId('reticulum-iface-row-hub-off').querySelector('[data-interface-disabled]'),
    ).not.toBeNull();
    expect(
      screen.getByTestId('reticulum-iface-row-hub-on').querySelector('[data-interface-disabled]'),
    ).toBeNull();
  });

  it('selects deletable interfaces and bulk-deletes via confirm', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const proxyDelete = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyDelete = proxyDelete;

    const { container } = render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        onRefresh={onRefresh}
        interfaces={[
          {
            id: 'hub-a',
            name: 'RNS Beleth',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'rns.beleth.net',
            port: 4242,
            mode: 'boundary',
          },
          {
            id: 'hub-b',
            name: 'RNS AceHoss',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'rns.acehoss.net',
            port: 4242,
            mode: 'boundary',
          },
          {
            id: 'shared',
            name: 'SharedInstanceServer',
            type: 'tcp',
            enabled: true,
            status: 'up',
          },
        ]}
      />,
    );

    expect(screen.getByTestId('reticulum-iface-select-hub-a')).toBeInTheDocument();
    expect(screen.getByTestId('reticulum-iface-select-hub-b')).toBeInTheDocument();
    expect(screen.queryByTestId('reticulum-iface-select-shared')).not.toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.selectAllAria' }),
    );
    expect(screen.getByTestId('reticulum-iface-select-hub-a')).toBeChecked();
    expect(screen.getByTestId('reticulum-iface-select-hub-b')).toBeChecked();

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.deleteSelectedAria',
      }),
    );
    expect(
      await screen.findByText('connectionPanel.reticulumInterfaces.deleteSelectedConfirmTitle'),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.deleteSelectedConfirm',
      }),
    );

    await waitFor(() => {
      expect(proxyDelete).toHaveBeenCalledTimes(2);
    });
    expect(proxyDelete).toHaveBeenCalledWith('/api/v1/interfaces/hub-a');
    expect(proxyDelete).toHaveBeenCalledWith('/api/v1/interfaces/hub-b');
    expect(onRefresh).toHaveBeenCalled();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('surfaces partial bulk-delete failure and still refreshes after successes', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const proxyDelete = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'busy' });
    window.electronAPI.reticulum.proxyDelete = proxyDelete;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        onRefresh={onRefresh}
        interfaces={[
          {
            id: 'hub-a',
            name: 'RNS Beleth',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'rns.beleth.net',
            port: 4242,
            mode: 'boundary',
          },
          {
            id: 'hub-b',
            name: 'RNS AceHoss',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'rns.acehoss.net',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );

    await user.click(screen.getByTestId('reticulum-iface-select-hub-a'));
    await user.click(screen.getByTestId('reticulum-iface-select-hub-b'));
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.deleteSelectedAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.deleteSelectedConfirm',
      }),
    );

    await waitFor(() => {
      expect(proxyDelete).toHaveBeenCalledTimes(2);
    });
    expect(onRefresh).toHaveBeenCalled();
    expect(
      await screen.findByText('connectionPanel.reticulumInterfaces.deleteSelectedPartialFailed'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('reticulum-iface-select-hub-b')).toBeChecked();
  });

  it('does not refresh when every bulk delete fails', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.reticulum.proxyDelete = vi.fn().mockResolvedValue({ ok: false });

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        onRefresh={onRefresh}
        interfaces={[
          {
            id: 'hub-a',
            name: 'RNS Beleth',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'rns.beleth.net',
            port: 4242,
            mode: 'boundary',
          },
        ]}
      />,
    );

    await user.click(screen.getByTestId('reticulum-iface-select-hub-a'));
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.deleteSelectedAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.deleteSelectedConfirm',
      }),
    );

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyDelete).toHaveBeenCalled();
    });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(restartStackMock).not.toHaveBeenCalled();
    expect(
      await screen.findByText('connectionPanel.reticulumInterfaces.deleteSelectedPartialFailed'),
    ).toBeInTheDocument();
  });

  it('shows primary controls when two enabled local serial interfaces exist', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        effectivePrimaryLocalSerialInterfaceId="usb-rnode"
        interfaces={[
          {
            id: 'usb-rnode',
            name: 'USB RNode',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: '/dev/ttyUSB0',
          },
          {
            id: 'ble-rnode',
            name: 'BLE RNode',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: 'ble://aa:bb:cc:dd:ee:ff',
          },
        ]}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.primaryLocalSummary'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.primaryLocalBadge'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.setPrimaryLocalAria',
      }),
    ).toBeInTheDocument();
  });

  it('hides primary controls with only one enabled local serial interface', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        effectivePrimaryLocalSerialInterfaceId="usb-rnode"
        interfaces={[
          {
            id: 'usb-rnode',
            name: 'USB RNode',
            type: 'rnode',
            enabled: true,
            status: 'up',
            serial_port: '/dev/ttyUSB0',
          },
        ]}
      />,
    );

    expect(
      screen.queryByText('connectionPanel.reticulumInterfaces.primaryLocalSummary'),
    ).not.toBeInTheDocument();
  });
  it('opens hub picker and adds Primary & Global presets by default', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    const primary = RETICULUM_DEFAULT_HUB_PRESETS.filter((p) => p.region === 'primary_global');

    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    expect(
      screen.getByRole('dialog', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerTitle',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubRegion.primary_global',
      }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubRegion.specialty',
      }),
    ).not.toBeChecked();

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    await waitFor(() => {
      expect(proxyPost).toHaveBeenCalledTimes(primary.length);
    });
    for (const preset of primary) {
      expect(proxyPost).toHaveBeenCalledWith(
        '/api/v1/interfaces',
        buildDefaultHubAddRequest(preset),
      );
    }
    expect(defaultProps.onRefresh).toHaveBeenCalled();
  });

  it('cancels hub picker without calling the API', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;

    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerTitle',
    });
    await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    expect(proxyPost).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('dialog', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerTitle',
      }),
    ).not.toBeInTheDocument();
  });

  it('adds Primary & Global plus North America when both regions are selected', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    const expected = RETICULUM_DEFAULT_HUB_PRESETS.filter(
      (p) => p.region === 'primary_global' || p.region === 'north_america',
    );

    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    await user.click(
      screen.getByRole('checkbox', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubRegion.north_america',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    await waitFor(() => {
      expect(proxyPost).toHaveBeenCalledTimes(expected.length);
    });
    for (const preset of expected) {
      expect(proxyPost).toHaveBeenCalledWith(
        '/api/v1/interfaces',
        buildDefaultHubAddRequest(preset),
      );
    }
    expect(window.electronAPI.reticulum.proxyPut).not.toHaveBeenCalled();
  });

  it('shows a red decommissioned badge on decommissioned TCP hub rows', () => {
    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rns-testnet-amsterdam',
            name: 'RNS Testnet Amsterdam',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'amsterdam.connect.reticulum.network',
            port: 4965,
            mode: 'boundary',
          },
        ]}
      />,
    );

    expect(screen.getByTestId('reticulum-decommissioned-rns-testnet-amsterdam')).toHaveTextContent(
      'connectionPanel.reticulumInterfaces.decommissionedBadge',
    );
  });

  it('blocks enabling a decommissioned hub without calling enable or restarting', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'rns-testnet-amsterdam',
            name: 'RNS Testnet Amsterdam',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'amsterdam.connect.reticulum.network',
            port: 4965,
            mode: 'boundary',
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.enableAria' }),
    );

    expect(
      await screen.findByText('connectionPanel.reticulumInterfaces.decommissionedHubEnableBlocked'),
    ).toBeInTheDocument();
    expect(proxyPost).not.toHaveBeenCalledWith(
      '/api/v1/interfaces/rns-testnet-amsterdam/enable',
      expect.anything(),
    );
  });

  it('disables decommissioned hubs and adds selected Primary & Global presets', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    window.electronAPI.reticulum.proxyPut = proxyPut;
    const primary = RETICULUM_DEFAULT_HUB_PRESETS.filter((p) => p.region === 'primary_global');

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'ams',
            name: 'RNS Testnet Amsterdam',
            type: 'tcp',
            enabled: true,
            status: 'down',
            host: 'amsterdam.connect.reticulum.network',
            port: 4965,
            mode: 'boundary',
          },
          {
            id: 'us-east',
            name: 'RNS_Transport_US-East',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: '45.77.109.86',
            port: 4965,
            mode: 'boundary',
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledTimes(1);
      expect(proxyPost).toHaveBeenCalledTimes(primary.length);
    });
    expect(proxyPut).toHaveBeenCalledWith('/api/v1/interfaces/ams', { enabled: false });
    expect(defaultProps.onRefresh).toHaveBeenCalled();
  });

  it('repairs only when all endpoints exist but a preset name is wrong', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    window.electronAPI.reticulum.proxyPut = proxyPut;
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        onRefresh={onRefresh}
        interfaces={RETICULUM_DEFAULT_HUB_PRESETS.map((preset, index) => ({
          id: `hub-${index}`,
          name: preset.id === 'dublin-mainnet' ? 'Wrong Dublin Name' : preset.name,
          type: preset.type,
          enabled: false,
          status: 'down',
          host: preset.host,
          port: preset.port,
          mode: 'boundary',
        }))}
      />,
    );

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledTimes(1);
    });
    expect(proxyPost).not.toHaveBeenCalled();
    expect(onRefresh).toHaveBeenCalled();
  });

  it('does nothing when selected default hubs are fully configured', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    window.electronAPI.reticulum.proxyPut = proxyPut;
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        onRefresh={onRefresh}
        interfaces={RETICULUM_DEFAULT_HUB_PRESETS.map((preset, index) => ({
          id: `hub-${index}`,
          name: preset.name,
          type: preset.type,
          enabled: false,
          status: 'down',
          host: preset.host,
          port: preset.port,
          mode: 'boundary',
        }))}
      />,
    );

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    expect(proxyPost).not.toHaveBeenCalled();
    expect(proxyPut).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('continues sync when default hub repair fails', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    const proxyPut = vi.fn().mockResolvedValue({ ok: false, error: 'repair failed' });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    window.electronAPI.reticulum.proxyPut = proxyPut;

    render(
      <ReticulumInterfacesPanel
        {...defaultProps}
        interfaces={[
          {
            id: 'dublin',
            name: 'Custom Dublin',
            type: 'tcp',
            enabled: false,
            status: 'down',
            host: 'dublin.connect.reticulum.network',
            port: 4965,
          },
        ]}
      />,
    );

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledTimes(1);
      expect(proxyPost).toHaveBeenCalled();
    });
  });

  it('shows identity hint and disables default hubs when identity is not configured', () => {
    render(<ReticulumInterfacesPanel {...defaultProps} identityConfigured={false} />);

    expect(
      screen.getByText('connectionPanel.reticulumInterfaces.identityRequiredHint'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    ).toBeDisabled();
  });

  it('humanizes identity-not-configured sidecar error when adding default hubs', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.proxyPost = vi
      .fn()
      .mockResolvedValue({ ok: false, error: 'identity not configured' });

    render(<ReticulumInterfacesPanel {...defaultProps} />);

    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumInterfaces.defaultHubsPickerConfirmAria',
      }),
    );

    expect(
      await screen.findByText('connectionPanel.reticulumInterfaces.identityNotConfigured'),
    ).toBeInTheDocument();
    expect(screen.queryByText('identity not configured')).not.toBeInTheDocument();
  });

  describe('RMAP discoverable toggle restart confirm', () => {
    beforeEach(() => {
      localStorage.setItem(
        GPS_SETTINGS_STORAGE_KEY,
        JSON.stringify({ staticLat: 40.19444, staticLon: -105.06722 }),
      );
    });

    it.each([
      {
        id: 'rnode-1',
        name: 'RNode USB',
        type: 'rnode',
        serial_port: '/dev/ttyUSB0',
      },
      {
        id: 'kiss-1',
        name: 'KISS',
        type: 'kiss',
        serial_port: '/dev/kiss',
      },
      {
        id: 'ax25-1',
        name: 'AX.25',
        type: 'ax25kiss',
        serial_port: '/dev/ax25',
      },
      { id: 'i2p-1', name: 'I2P', type: 'i2p' },
      { id: 'backbone-1', name: 'Public Gateway', type: 'backbone' },
    ] as const)('shows RMAP checkbox for eligible $type', (partial) => {
      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[{ ...partial, enabled: true, status: 'up', discoverable: false }]}
        />,
      );
      expect(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
        }),
      ).toBeInTheDocument();
    });

    it('hides RMAP checkbox for tcp hubs, system-managed, and non-advertizable types', () => {
      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[
            rmapWorldHub,
            {
              id: 'shared',
              name: 'SharedInstanceServer',
              type: 'rnode',
              enabled: true,
              status: 'up',
              serial_port: '/dev/ttyUSB0',
            },
            {
              id: 'auto-1',
              name: 'Default Interface',
              type: 'auto',
              enabled: true,
              status: 'up',
            },
            { id: 'ble-1', name: 'BLE Peer', type: 'ble_peer', enabled: true, status: 'up' },
            { id: 'udp-1', name: 'UDP', type: 'udp', enabled: true, status: 'up' },
            { id: 'pipe-1', name: 'Pipe', type: 'pipe', enabled: true, status: 'up' },
            {
              id: 'multi-1',
              name: 'RNode Multi',
              type: 'rnode_multi',
              enabled: true,
              status: 'up',
              serial_port: '/dev/ttyUSB1',
            },
          ]}
        />,
      );
      expect(
        screen.queryByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
        }),
      ).not.toBeInTheDocument();
    });

    it('refreshes then shows restart confirm; confirm restarts the stack', async () => {
      const user = userEvent.setup();
      const onRefresh = vi.fn().mockResolvedValue(undefined);

      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          onRefresh={onRefresh}
          interfaces={[rmapCapableRnode, rmapWorldHub]}
        />,
      );

      await user.click(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
        }),
      );

      await waitFor(() => {
        expect(onRefresh).toHaveBeenCalled();
      });
      expect(await screen.findByText('reticulumRmapDiscovery.restartTitle')).toBeInTheDocument();
      expect(restartStackMock).not.toHaveBeenCalled();

      const dialog = screen.getByRole('alertdialog');
      await user.click(
        within(dialog).getByRole('button', { name: 'reticulumRmapDiscovery.restartConfirm' }),
      );

      await waitFor(() => {
        expect(restartStackMock).toHaveBeenCalled();
      });
      expect(screen.queryByText('reticulumRmapDiscovery.restartTitle')).not.toBeInTheDocument();
    });

    it('cancel closes restart confirm and shows the restart hint', async () => {
      const user = userEvent.setup();
      const onRefresh = vi.fn().mockResolvedValue(undefined);

      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          onRefresh={onRefresh}
          interfaces={[rmapCapableRnode, rmapWorldHub]}
        />,
      );

      await user.click(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
        }),
      );

      expect(await screen.findByText('reticulumRmapDiscovery.restartTitle')).toBeInTheDocument();

      const dialog = screen.getByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));

      expect(screen.queryByText('reticulumRmapDiscovery.restartTitle')).not.toBeInTheDocument();
      expect(
        screen.getByText('connectionPanel.reticulumInterfaces.restartStackHint'),
      ).toBeInTheDocument();
      expect(restartStackMock).not.toHaveBeenCalled();
    });

    it('still shows restart confirm when onRefresh rejects after a successful toggle', async () => {
      const user = userEvent.setup();
      const onRefresh = vi.fn().mockRejectedValue(new Error('refresh failed'));

      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          onRefresh={onRefresh}
          interfaces={[rmapCapableRnode, rmapWorldHub]}
        />,
      );

      await user.click(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
        }),
      );

      expect(await screen.findByText('reticulumRmapDiscovery.restartTitle')).toBeInTheDocument();
      expect(addToastMock).toHaveBeenCalledWith(
        'connectionPanel.reticulumInterfaces.rmapEnableSuccess',
        'success',
      );
      expect(addToastMock).not.toHaveBeenCalledWith(
        expect.stringContaining('rmapToggleFailed'),
        'error',
      );
    });
  });

  describe('flow control', () => {
    it('shows a checked flow-control checkbox and posts flow_control: true when adding an RNode', async () => {
      const user = userEvent.setup();
      const proxyPost = vi.fn().mockResolvedValue({ ok: true });
      window.electronAPI.reticulum.proxyPost = proxyPost;

      render(<ReticulumInterfacesPanel {...defaultProps} />);

      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.type'),
        'rnode',
      );
      const flowControl = screen.getByRole('checkbox', {
        name: 'connectionPanel.reticulumInterfaces.flowControl',
      });
      expect(flowControl).toBeChecked();
      await user.type(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.callsign'),
        'NV0N',
      );
      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.add' }),
      );

      await waitFor(() => {
        expect(proxyPost).toHaveBeenCalledWith(
          '/api/v1/interfaces',
          expect.objectContaining({ type: 'rnode', flow_control: true }),
        );
      });
    });

    it('shows the BLE flow-control hint when the add form is on Bluetooth transport', async () => {
      const user = userEvent.setup();
      window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
        if (path === '/api/v1/ble/availability') {
          return Promise.resolve({ available: true });
        }
        if (path === '/api/v1/rnode/presets') {
          return Promise.resolve({ presets: [] });
        }
        if (path === '/api/v1/config/audit') {
          return Promise.resolve({ issues: [] });
        }
        if (path === '/api/v1/serial/ports') {
          return Promise.resolve({ ports: [] });
        }
        return Promise.resolve({});
      });
      const { container } = render(<ReticulumInterfacesPanel {...defaultProps} />);

      await waitFor(() => {
        expect(window.electronAPI.reticulum.proxyGet).toHaveBeenCalledWith(
          '/api/v1/ble/availability',
        );
      });
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.type'),
        'rnode',
      );
      await user.selectOptions(
        screen.getByLabelText('connectionPanel.reticulumInterfaces.rnodeTransport'),
        'ble',
      );
      expect(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.flowControl',
        }),
      ).toBeChecked();
      expect(
        screen.getByText('connectionPanel.reticulumInterfaces.flowControlBleHint'),
      ).toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('does not show a flow-control checkbox for TCP add', () => {
      render(<ReticulumInterfacesPanel {...defaultProps} />);
      expect(
        screen.queryByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.flowControl',
        }),
      ).not.toBeInTheDocument();
    });

    it.each([
      { serial_port: '/dev/ttyUSB0', label: 'serial RNode' },
      { serial_port: 'ble://AA:BB:CC:DD:EE:FF', label: 'BLE RNode' },
      { serial_port: 'tcp://192.168.1.50', label: 'Wi-Fi RNode' },
    ])('shows the flow-control checkbox when editing a $label', async ({ serial_port }) => {
      const user = userEvent.setup();
      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[
            {
              id: 'rnode-1',
              name: 'RNode',
              type: 'rnode',
              enabled: true,
              status: 'up',
              serial_port,
              callsign: 'NV0N',
              flow_control: true,
            },
          ]}
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
      );
      expect(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.flowControl',
        }),
      ).toBeChecked();
    });

    it('reflects flow_control: false from the row and posts flow_control: false when saving', async () => {
      const user = userEvent.setup();
      const proxyPut = vi.fn().mockResolvedValue({ ok: true });
      window.electronAPI.reticulum.proxyPut = proxyPut;

      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[
            {
              id: 'rnode-1',
              name: 'RNode',
              type: 'rnode',
              enabled: true,
              status: 'up',
              serial_port: '/dev/ttyUSB0',
              callsign: 'NV0N',
              flow_control: true,
            },
          ]}
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
      );
      const flowControl = screen.getByRole('checkbox', {
        name: 'connectionPanel.reticulumInterfaces.flowControl',
      });
      expect(flowControl).toBeChecked();
      await user.click(flowControl);
      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.saveEdit' }),
      );

      await waitFor(() => {
        expect(proxyPut).toHaveBeenCalledWith(
          '/api/v1/interfaces/rnode-1',
          expect.objectContaining({ flow_control: false }),
        );
      });
      const patch = proxyPut.mock.calls[0][1] as Record<string, unknown>;
      // Typed field only — never leaked into the Advanced extra_config bag.
      expect((patch.extra_config as Record<string, string>).flow_control).toBeUndefined();
    });

    it('does not show a flow-control checkbox when editing a TCP hub', async () => {
      const user = userEvent.setup();
      render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[
            {
              id: 'hub',
              name: 'Hub',
              type: 'tcp',
              enabled: true,
              status: 'up',
              host: 'example.org',
              port: 4242,
            },
          ]}
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
      );
      expect(
        screen.queryByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.flowControl',
        }),
      ).not.toBeInTheDocument();
    });
  });

  describe('effective runtime mode badge', () => {
    const divergedRnode: ReticulumInterfaceRow = {
      ...rmapCapableRnode,
      mode: 'full',
      runtime_mode: 'access_point',
      discoverable: true,
    };

    it('shows effective-mode badge when configured and runtime modes diverge', async () => {
      const { container } = render(
        <ReticulumInterfacesPanel {...defaultProps} interfaces={[divergedRnode, rmapWorldHub]} />,
      );
      expect(screen.getByTestId('reticulum-runtime-mode-rnode-41f4')).toBeInTheDocument();
      expect(
        screen.getAllByLabelText('connectionPanel.reticulumInterfaces.effectiveModeAria').length,
      ).toBeGreaterThanOrEqual(2);
      expect(
        screen.getByRole('checkbox', {
          name: 'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
        }),
      ).toBeInTheDocument();
      expect(screen.getByTestId('reticulum-runtime-mode-rnode-41f4-rmap')).toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('hides badge when modes match or runtime_mode is omitted', () => {
      const { rerender } = render(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[{ ...rmapCapableRnode, mode: 'full', runtime_mode: 'full' }, rmapWorldHub]}
        />,
      );
      expect(screen.queryByTestId('reticulum-runtime-mode-rnode-41f4')).not.toBeInTheDocument();

      rerender(
        <ReticulumInterfacesPanel
          {...defaultProps}
          interfaces={[{ ...rmapCapableRnode, mode: 'full' }, rmapWorldHub]}
        />,
      );
      expect(screen.queryByTestId('reticulum-runtime-mode-rnode-41f4')).not.toBeInTheDocument();
    });

    it('shows effective-mode badge next to mode select while editing', async () => {
      const user = userEvent.setup();
      render(<ReticulumInterfacesPanel {...defaultProps} interfaces={[divergedRnode]} />);
      await user.click(
        screen.getByRole('button', { name: 'connectionPanel.reticulumInterfaces.edit' }),
      );
      expect(screen.getByTestId('reticulum-runtime-mode-rnode-41f4-edit')).toBeInTheDocument();
    });
  });
});
