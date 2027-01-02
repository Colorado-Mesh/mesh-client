import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import {
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  saveMeshcoreObserverSettings,
} from '@/renderer/lib/meshcoreObserverSettings';
import { registerMeshtasticSerialDisconnectTarget } from '@/renderer/lib/serialDisconnectRouter';
import { listAnyInAppSerialHolders } from '@/renderer/lib/serialPortClaim';
import type { GattBleDevice, SerialPort } from '@/shared/electron-api.types';
import type { MeshProtocol } from '@/shared/meshProtocol';

import {
  MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS,
  MESHCORE_MQTT_CHAT_CONNECTION_ID,
} from '../../shared/meshcoreMqttConnections';
import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { useTroubleshooterActionsStore } from '../lib/connectionTroubleshooterActions';
import type { FirmwareCheckResult } from '../lib/firmwareCheck';
import { MESHCORE_IDENTITY_STORAGE_KEY } from '../lib/letsMeshJwt';
import {
  initNobleBleDualRadioStartup,
  resetNobleBleConnectMutexForTests,
} from '../lib/meshcoreDualNobleBleInit';
import { loadPickedSerialPortSignature, savePickedSerialPort } from '../lib/pickedSerialPorts';
import {
  getCachedSecureSecret,
  MESHCORE_IDENTITY_SECRET_KEY,
  MESHTASTIC_MQTT_SECRET_KEY,
  MQTT_PROFILES_SECRET_KEY,
  setSecureSecret,
} from '../lib/secureSecretStorage';
import type { DeviceState } from '../lib/types';
import { mockConsoleWarn, withMockedConsoleWarn } from '../lib/vitestConsoleMock';
import { useMeshcoreMqttFeedStatusStore } from '../stores/meshcoreMqttFeedStatusStore';
import ConnectionPanel from './ConnectionPanel';

const CONNECTION_PANEL_SOURCE = readFileSync(join(__dirname, 'ConnectionPanel.tsx'), 'utf-8');

const disconnectedState: DeviceState = {
  status: 'disconnected',
  myNodeNum: 0,
  reconnectAttempt: 0,
  connectionType: null,
};

afterEach(() => {
  for (const protocol of ['meshtastic', 'meshcore', 'meshcom'] as const) {
    localStorage.removeItem(`mesh-client:connectionHistory:${protocol}`);
    localStorage.removeItem(`mesh-client:lastConnection:${protocol}`);
  }
});

const NOBLE_PLATFORM_USER_AGENT = {
  darwin:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124 Safari/537.36',
  win32: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
} as const;

function mockNobleBlePlatform(platform: 'darwin' | 'win32'): {
  userAgentSpy: ReturnType<typeof vi.spyOn>;
  restore: () => void;
} {
  vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
  const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
  userAgentSpy.mockReturnValue(NOBLE_PLATFORM_USER_AGENT[platform]);
  return {
    userAgentSpy,
    restore: () => {
      userAgentSpy.mockRestore();
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    },
  };
}

function mockMacNoblePlatform(): ReturnType<typeof mockNobleBlePlatform> {
  return mockNobleBlePlatform('darwin');
}

describe('ConnectionPanel MQTT port clamping', () => {
  it('clamps port to 1 when 0 is entered', async () => {
    const user = userEvent.setup();
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    // Navigate to MQTT section — look for the port field by label
    const portInput = screen.queryByLabelText(/^Port$/i);
    if (portInput) {
      await user.clear(portInput);
      await user.type(portInput, '0');
      // After typing, the value should be clamped to 1 (displayed as 1 or 1883 fallback)
      const val = parseInt((portInput as HTMLInputElement).value);
      expect(val).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('HelpTooltip in MQTT form', () => {
  function renderMqttForm(protocol: 'meshtastic' | 'meshcore' = 'meshtastic') {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol={protocol}
      />,
    );
  }

  it('shows non-empty tooltip text on mouseenter for each help icon', async () => {
    const user = userEvent.setup();
    renderMqttForm();
    const helpIcons = document.querySelectorAll('.cursor-help');
    expect(helpIcons.length).toBeGreaterThan(0);
    for (const icon of helpIcons) {
      await user.hover(icon);
      // After hover, a tooltip span should appear with non-empty text
      const tooltips = document.querySelectorAll('.pointer-events-none');
      const visibleTooltip = Array.from(tooltips).find(
        (el) => el.textContent && el.textContent.trim().length > 0,
      );
      expect(visibleTooltip).toBeTruthy();
      await user.unhover(icon);
    }
  });

  it('help icons do not use native title attribute (broken in Electron)', () => {
    renderMqttForm();
    const helpIcons = document.querySelectorAll('.cursor-help');
    expect(helpIcons.length).toBeGreaterThan(0);
    for (const icon of helpIcons) {
      expect(icon.getAttribute('title')).toBeNull();
    }
  });
});

describe('ConnectionPanel accessibility', () => {
  it('has no axe violations in disconnected state', async () => {
    const { container } = render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('has no axe violations for MeshCore disconnected state', async () => {
    const { container } = render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('has no axe violations with populated Saved devices', async () => {
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'tcp-axe',
          lastUsedAt: 2000,
          type: 'tcp',
          httpAddress: '10.0.0.9:4403',
        },
      ]),
    );
    const { container } = render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    expect(screen.getByText('Saved devices')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reconnect/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete/i })).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'shows model, USB id, and last-used detail on a saved serial row (%s)',
    async (protocol) => {
      localStorage.setItem(
        `mesh-client:connectionHistory:${protocol}`,
        JSON.stringify([
          {
            id: 'serial-meta',
            lastUsedAt: Date.now() - 5 * 60_000,
            type: 'serial',
            serialPortId: 'usb:10c4:ea60',
            manufacturerModel: 'T-Beam',
            usbVendorId: 0x10c4,
            usbProductId: 0xea60,
          },
        ]),
      );
      const { container } = render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol={protocol}
        />,
      );
      expect(screen.getByText(/T-Beam · USB 10c4:ea60 · Last used 5m ago/)).toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('shows Connected instead of Reconnect for the active saved TCP endpoint', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'http', httpAddress: '192.168.12.12:8000' }),
    );
    localStorage.setItem(
      'mesh-client:connectionHistory:meshcore',
      JSON.stringify([
        {
          id: 'active-tcp',
          lastUsedAt: 3000,
          type: 'http',
          httpAddress: '192.168.12.12:8000',
          deviceName: 'N4CNR-Rich',
        },
        {
          id: 'other-tcp',
          lastUsedAt: 2000,
          type: 'http',
          httpAddress: '10.0.0.2:5000',
        },
      ]),
    );
    const { container } = render(
      <ConnectionPanel
        state={{
          status: 'configured',
          myNodeNum: 1,
          connectionType: 'http',
          firmwareVersion: '1.18.0',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
        myNodeName="N4CNR-Rich"
      />,
    );
    expect(
      screen.getByLabelText('N4CNR-Rich (192.168.12.12:8000) is the active connection'),
    ).toHaveTextContent('Connected');
    expect(
      screen.queryByRole('button', { name: /Reconnect to N4CNR-Rich/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Reconnect to 10\.0\.0\.2:5000/i }),
    ).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each(['reconnecting', 'stale'] as const)(
    'shows Reconnect instead of Connected while status is %s',
    (status) => {
      localStorage.setItem(
        'mesh-client:lastConnection:meshcore',
        JSON.stringify({ type: 'http', httpAddress: '192.168.12.12:8000' }),
      );
      localStorage.setItem(
        'mesh-client:connectionHistory:meshcore',
        JSON.stringify([
          {
            id: 'active-tcp',
            lastUsedAt: 3000,
            type: 'http',
            httpAddress: '192.168.12.12:8000',
            deviceName: 'N4CNR-Rich',
          },
        ]),
      );
      render(
        <ConnectionPanel
          state={{
            status,
            myNodeNum: 1,
            connectionType: 'http',
            firmwareVersion: '1.18.0',
          }}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
          myNodeName="N4CNR-Rich"
        />,
      );
      expect(screen.queryByLabelText(/is the active connection/i)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Reconnect to N4CNR-Rich/i })).toBeInTheDocument();
    },
  );

  it('does not mark another saved row Connected after deleting the live endpoint', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'http', httpAddress: '192.168.12.12:8000' }),
    );
    localStorage.setItem(
      'mesh-client:connectionHistory:meshcore',
      JSON.stringify([
        {
          id: 'active-tcp',
          lastUsedAt: 3000,
          type: 'http',
          httpAddress: '192.168.12.12:8000',
          deviceName: 'N4CNR-Rich',
        },
        {
          id: 'other-tcp',
          lastUsedAt: 2000,
          type: 'http',
          httpAddress: '10.0.0.2:5000',
        },
      ]),
    );
    render(
      <ConnectionPanel
        state={{
          status: 'configured',
          myNodeNum: 1,
          connectionType: 'http',
          firmwareVersion: '1.18.0',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
        myNodeName="N4CNR-Rich"
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Delete saved device N4CNR-Rich (192.168.12.12:8000)' }),
    );
    await waitFor(() => {
      expect(screen.queryByLabelText(/is the active connection/i)).not.toBeInTheDocument();
    });
    // Remaining row stays Reconnect (not Connected). Label may include myNodeName backfill.
    expect(
      screen.getByRole('button', { name: /Reconnect to .*10\.0\.0\.2:5000/i }),
    ).toBeInTheDocument();
  });
});

describe('ConnectionPanel MQTT connect error', () => {
  it('surfaces error when mqtt.connect rejects', async () => {
    const user = userEvent.setup();
    const { spy: consoleWarnSpy, restore } = mockConsoleWarn();
    vi.mocked(window.electronAPI.mqtt.connect).mockRejectedValueOnce(new Error('broker refused'));
    // Custom (non–device-signing) so Connect reaches mqtt.connect without JWT/identity gates.
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'custom');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.example.com',
        port: 1883,
        username: '',
        password: '',
        topicPrefix: 'meshcore/chat',
        useWebSocket: false,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const connectBtn = screen.getByRole('button', { name: 'Connect mqtt.example.com' });
    await user.click(connectBtn);

    expect(await screen.findByText('broker refused')).toBeInTheDocument();
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\[ConnectionPanel\].*broker refused/s),
    );
    restore();
    localStorage.clear();
  });

  it('does not run LetsMesh preset validation for Meshtastic when meshcore preset was letsmesh', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockClear();
    connect.mockResolvedValue(undefined);

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const mqttCard = screen.getByText('MQTT Connection').closest('.bg-deep-black');
    expect(mqttCard).toBeTruthy();
    const connectBtn = within(mqttCard as HTMLElement).getByRole('button', { name: 'Connect' });
    await user.click(connectBtn);

    expect(connect).toHaveBeenCalledTimes(1);
    const payload = connect.mock.calls[0]?.[0];
    expect(payload?.mqttTransportProtocol).toBe('meshtastic');
    expect(
      screen.queryByText(/LetsMesh requires WebSocket transport on port 443/i),
    ).not.toBeInTheDocument();

    localStorage.removeItem('mesh-client:mqttPreset:meshcore');
  });
});

describe('ConnectionPanel MeshCore MQTT presets', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('lists all MeshCore presets in the network preset picker', () => {
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/test',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    const labels = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(labels).toEqual([
      'LetsMesh',
      'MeshMapper',
      'Colorado Mesh',
      'Waev',
      'Meshat.se',
      'MeshCore.CA',
      'EastMesh',
      'RF Lab',
      'Chicagoland Mesh',
      'Ripple Networks',
      'Custom',
    ]);
  });

  it.each([
    ['RF Lab', 'rflab', 'mqtt.rflab.io'],
    ['Chicagoland Mesh', 'chimesh', 'mqtt.chimesh.org'],
  ])('applies %s broker fields when selected from the picker', async (label, presetId, host) => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/test',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: label }));

    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe(presetId);
    expect(screen.getByLabelText<HTMLInputElement>(/^Server$/i).value).toBe(host);
    expect(screen.getByLabelText<HTMLInputElement>(/^Port$/i).value).toBe('443');
  });

  it('applies Waev broker fields when selected from the picker', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/test',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: 'Waev' }));

    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('waev');
    expect(screen.getByLabelText<HTMLInputElement>(/^Server$/i).value).toBe('mqtt.waev.app');
    expect(screen.getByLabelText<HTMLInputElement>(/^Port$/i).value).toBe('443');
  });

  function renderLetsMeshMeshcorePanel() {
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/test',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        keepalive: 30,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );
  }

  it('shows the Area IATA picklist for device-signing brokers and keeps the preset', () => {
    renderLetsMeshMeshcorePanel();

    const iata = screen.getByRole('button', { name: /^Area IATA$/i });
    expect(iata).toHaveAttribute('aria-expanded', 'false');
    expect(iata.textContent).toMatch(/test/i);
    expect(screen.getByRole('combobox', { name: 'Network Preset' })).toHaveValue('letsmesh');
  });

  it('disables Connect and flags when Area IATA is unset', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: '',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        keepalive: 30,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const iata = screen.getByRole('button', { name: /^Area IATA$/i });
    expect(iata).toHaveAttribute('data-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(/Pick an airport IATA from the list/i);
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockClear();
    await user.click(screen.getByRole('button', { name: 'Connect LetsMesh' }));
    expect(
      (await screen.findAllByText(/Pick an airport IATA from the list/i)).length,
    ).toBeGreaterThan(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('preserves a valid IATA when switching device-signing presets', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/SEA',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: 'Colorado Mesh' }));

    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('coloradomesh');
    expect(screen.getByRole('button', { name: /^Area IATA$/i }).textContent).toMatch(/SEA/i);
  });

  it('offers MeshCore.CA Primary/Backup broker toggle that switches the server', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/test',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: 'MeshCore.CA' }));
    expect(screen.getByLabelText<HTMLInputElement>(/^Server$/i).value).toBe('mqtt1.meshcore.ca');

    const brokerGroup = screen.getByRole('group', { name: 'MeshCore.CA broker' });
    await user.click(within(brokerGroup).getByRole('button', { name: 'Backup' }));
    expect(screen.getByLabelText<HTMLInputElement>(/^Server$/i).value).toBe('mqtt2.meshcore.ca');
  });

  it('does not apply Colorado preset fields when confirm is cancelled', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/test',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        username: '',
        password: '',
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: 'Colorado Mesh' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('letsmesh');
    expect(screen.getByLabelText(/^Server$/i)).toHaveValue('mqtt-us-v1.letsmesh.net');
    // The controlled select must snap back to the current preset after a cancelled confirm
    // (re-query: cancelling remounts the select so the original node is detached).
    expect(screen.getByRole('combobox', { name: 'Network Preset' })).toHaveValue('letsmesh');
  });

  it('shows one-time Colorado region gate and switches to LetsMesh on cancel', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        topicPrefix: 'meshcore/DEN',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        keepalive: 30,
        password: '',
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const dialog = await screen.findByRole('alertdialog', { name: 'Colorado Mesh MQTT' });
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Switch to LetsMesh' }));
    expect(localStorage.getItem('mesh-client:coloradoMqttRegionAck-v1')).toBe('1');
    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('letsmesh');
    expect(
      screen.queryByRole('alertdialog', { name: 'Colorado Mesh MQTT' }),
    ).not.toBeInTheDocument();
  });

  it('keeps Colorado Mesh when the region gate is acknowledged with Stay', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        topicPrefix: 'meshcore/DEN',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        keepalive: 30,
        password: '',
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const dialog = await screen.findByRole('alertdialog', { name: 'Colorado Mesh MQTT' });
    await user.click(within(dialog).getByRole('button', { name: 'I am in Colorado' }));
    expect(localStorage.getItem('mesh-client:coloradoMqttRegionAck-v1')).toBe('1');
    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('coloradomesh');
    expect(screen.getByLabelText(/^Server$/i)).toHaveValue('mqtt.meshcore.coloradomesh.org');
    expect(
      screen.queryByRole('alertdialog', { name: 'Colorado Mesh MQTT' }),
    ).not.toBeInTheDocument();
  });

  it('shows Colorado region gate even when MQTT is already connected', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        topicPrefix: 'meshcore/DEN',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        keepalive: 30,
        password: '',
        autoLaunch: true,
      }),
    );
    localStorage.setItem('mesh-client:migrated:meshcore-letsmesh-default-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-v1', '1');
    localStorage.setItem('mesh-client:migrated:colorado-mesh-port-443-v1', '1');
    localStorage.setItem('mesh-client:migrated:meshcore-topic-iata-shape-v1', '1');

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="connected"
        protocol="meshcore"
      />,
    );

    expect(
      await screen.findByRole('alertdialog', { name: 'Colorado Mesh MQTT' }),
    ).toBeInTheDocument();
  });
});

describe('ConnectionPanel BLE error humanization', () => {
  afterEach(() => {
    localStorage.clear();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.startGattScanning).mockReset();
  });

  it('shows Windows handshake guidance for MeshCore BLE handshake timeout/disconnect', async () => {
    const user = userEvent.setup();
    const { spy: consoleWarnSpy, restore } = mockConsoleWarn();
    const { restore: restorePlatform } = mockNobleBlePlatform('win32');
    vi.mocked(window.electronAPI.startGattScanning).mockRejectedValueOnce(
      new Error(
        'Bluetooth connected but MeshCore protocol handshake did not complete before disconnect/timeout. Retry, keep the device awake and nearby, power-cycle BLE, or use Serial/TCP.',
      ),
    );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(/On Windows, toggle Bluetooth off\/on/i)).toBeInTheDocument();
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /\[ConnectionPanel\].*Bluetooth connected but MeshCore protocol handshake/s,
      ),
    );
    restore();
    restorePlatform();
  });

  it('renders object-shaped BLE errors as JSON instead of [object Object]', async () => {
    const user = userEvent.setup();
    const { spy: consoleWarnSpy, restore } = mockConsoleWarn();
    const { restore: restorePlatform } = mockNobleBlePlatform('win32');
    vi.mocked(window.electronAPI.startGattScanning).mockRejectedValueOnce({
      reason: 'adapter glitch',
      code: 'BLE_OBJECT_ERR',
    });

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(/"reason":"adapter glitch"/)).toBeInTheDocument();
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\[ConnectionPanel\].*"reason":"adapter glitch"/s),
    );
    restore();
    restorePlatform();
  });

  it('shows Windows adapter guidance when BLE adapter is unavailable', async () => {
    const user = userEvent.setup();
    const { spy: consoleWarnSpy, restore } = mockConsoleWarn();
    const { restore: restorePlatform } = mockNobleBlePlatform('win32');
    vi.mocked(window.electronAPI.startGattScanning).mockRejectedValueOnce(
      new Error('Bluetooth adapter is not available'),
    );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    expect(
      await screen.findByText(/update your Bluetooth driver in Device Manager/i),
    ).toBeInTheDocument();
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\[ConnectionPanel\].*Bluetooth adapter is not available/s),
    );
    restore();
    restorePlatform();
  });
});

describe('ConnectionPanel Linux BLE auto-connect', () => {
  function mockLinuxUserAgent(): ReturnType<typeof vi.spyOn> {
    const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
    userAgentSpy.mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    );
    return userAgentSpy;
  }

  it('does not mount-auto-connect BLE when last connection is saved (coordinator owns cold-start)', async () => {
    const userAgentSpy = mockLinuxUserAgent();
    const bleId = 'linux-ble-device';
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    localStorage.setItem(lastConnKey, JSON.stringify({ type: 'ble', bleDeviceId: bleId }));
    const onAutoConnect = vi.fn().mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.startGattScanning).mockClear();

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={onAutoConnect}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('Radio Connection')).toBeInTheDocument();
      });
      expect(onAutoConnect).not.toHaveBeenCalled();
      expect(window.electronAPI.startGattScanning).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(lastConnKey);
      userAgentSpy.mockRestore();
    }
  });

  it('does not start GATT scan for meshcore on Linux mount with saved BLE connection', async () => {
    const userAgentSpy = mockLinuxUserAgent();
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    localStorage.setItem(lastConnKey, JSON.stringify({ type: 'ble', bleDeviceId: 'linux-mc-ble' }));
    vi.mocked(window.electronAPI.startGattScanning).mockClear();

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('Radio Connection')).toBeInTheDocument();
      });
      expect(window.electronAPI.startGattScanning).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(lastConnKey);
      userAgentSpy.mockRestore();
    }
  });
});

describe('ConnectionPanel Linux BLE path', () => {
  let discovered: ((device: GattBleDevice) => void) | undefined;

  beforeEach(() => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.startGattScanning).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.gattPairState).mockResolvedValue({ ok: true, paired: true });
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      discovered = cb;
      return () => {};
    });
  });

  async function selectBleRadio(user: ReturnType<typeof userEvent.setup>, deviceId: string) {
    act(() => discovered?.({ deviceId, deviceName: 'Test Radio' }));
    await user.click(
      await screen.findByRole('button', {
        name: (name) => name.startsWith(`Test Radio ${deviceId}`),
      }),
    );
  }

  it('keeps MeshCore PIN guidance in Linux BLE pairing-related errors', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.startGattScanning).mockClear();
    const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
    userAgentSpy.mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    );
    const onConnect = vi
      .fn()
      .mockRejectedValue(
        new Error(
          'Bluetooth connected but MeshCore protocol handshake did not complete before disconnect/timeout.',
        ),
      );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));
    await selectBleRadio(user, 'bad-device');

    expect(await screen.findByText(/Bluetooth Companion mode/i)).toBeInTheDocument();
    expect(screen.getByText(/paired with your computer using a PIN/i)).toBeInTheDocument();
    userAgentSpy.mockRestore();
  });

  it('clears remembered MeshCore BLE selection after Linux missing-services failure', async () => {
    const user = userEvent.setup();
    const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
    userAgentSpy.mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    );
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    const lastBleKey = 'mesh-client:lastBleDevice:meshcore';
    localStorage.setItem(lastConnKey, JSON.stringify({ type: 'ble', bleDeviceId: 'bad-device' }));
    localStorage.setItem(lastBleKey, 'bad-device');
    const onConnect = vi.fn().mockRejectedValue(new Error('Could not find all requested services'));

    try {
      await withMockedConsoleWarn(async () => {
        render(
          <ConnectionPanel
            state={disconnectedState}
            onConnect={onConnect}
            onAutoConnect={vi.fn().mockResolvedValue(undefined)}
            onDisconnect={vi.fn().mockResolvedValue(undefined)}
            mqttStatus="disconnected"
            protocol="meshcore"
          />,
        );

        const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
        expect(radioCard).toBeTruthy();
        await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));
        await selectBleRadio(user, 'bad-device');

        await waitFor(() => {
          expect(onConnect).toHaveBeenCalledWith('ble', undefined, 'bad-device');
          expect(localStorage.getItem(lastConnKey)).toBeNull();
          expect(localStorage.getItem(lastBleKey)).toBeNull();
        });
      });
    } finally {
      localStorage.removeItem(lastConnKey);
      localStorage.removeItem(lastBleKey);
      userAgentSpy.mockRestore();
    }
  });

  it('clears remembered MeshCore BLE selection after Linux missing-services reconnect failure', async () => {
    const user = userEvent.setup();
    const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
    userAgentSpy.mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    );
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    const lastBleKey = 'mesh-client:lastBleDevice:meshcore';
    localStorage.setItem(lastConnKey, JSON.stringify({ type: 'ble', bleDeviceId: 'bad-device' }));
    localStorage.setItem(lastBleKey, 'bad-device');
    const onConnect = vi.fn().mockRejectedValue(new Error('Could not find all requested services'));

    try {
      await withMockedConsoleWarn(async () => {
        render(
          <ConnectionPanel
            state={disconnectedState}
            onConnect={onConnect}
            onAutoConnect={vi.fn().mockResolvedValue(undefined)}
            onDisconnect={vi.fn().mockResolvedValue(undefined)}
            mqttStatus="disconnected"
            protocol="meshcore"
          />,
        );

        await waitFor(() => {
          expect(screen.getByRole('button', { name: /Reconnect/i })).toBeInTheDocument();
        });

        await user.click(screen.getByRole('button', { name: /Reconnect/i }));

        await waitFor(() => {
          expect(onConnect).toHaveBeenCalledWith('ble', undefined, 'bad-device');
          expect(localStorage.getItem(lastConnKey)).toBeNull();
          expect(localStorage.getItem(lastBleKey)).toBeNull();
        });
      });
    } finally {
      localStorage.removeItem(lastConnKey);
      localStorage.removeItem(lastBleKey);
      userAgentSpy.mockRestore();
    }
  });
});

// ─── Firmware status indicator ────────────────────────────────────

const configuredState: DeviceState = {
  status: 'configured',
  myNodeNum: 1,
  connectionType: 'ble',
  firmwareVersion: '2.5.3',
};

function renderWithFirmware(
  firmwareCheckState?: FirmwareCheckResult,
  onOpenFirmwareReleases?: () => void,
  protocol: MeshProtocol = 'meshtastic',
) {
  return render(
    <ConnectionPanel
      state={configuredState}
      onConnect={vi.fn().mockResolvedValue(undefined)}
      onAutoConnect={vi.fn().mockResolvedValue(undefined)}
      onDisconnect={vi.fn().mockResolvedValue(undefined)}
      mqttStatus="disconnected"
      protocol={protocol}
      firmwareCheckState={firmwareCheckState}
      onOpenFirmwareReleases={onOpenFirmwareReleases}
    />,
  );
}

describe('ConnectionPanel firmware status indicator', () => {
  it('shows plain firmware version text without indicator when firmwareCheckState is not passed', () => {
    renderWithFirmware();
    expect(screen.getByText('2.5.3')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Firmware is up to date')).not.toBeInTheDocument();
  });

  it('hides firmware row entirely when firmwareVersion is undefined', () => {
    render(
      <ConnectionPanel
        state={{ ...configuredState, firmwareVersion: undefined }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
        firmwareCheckState={{ phase: 'up-to-date', latestVersion: '2.5.4' }}
        onOpenFirmwareReleases={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Firmware/)).not.toBeInTheDocument();
  });

  it('shows spinner for checking phase', () => {
    renderWithFirmware({ phase: 'checking' }, vi.fn());
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('shows green checkmark for up-to-date phase', () => {
    renderWithFirmware({ phase: 'up-to-date', latestVersion: '2.5.3' }, vi.fn());
    expect(screen.getByLabelText('Firmware is up to date')).toBeInTheDocument();
  });

  it('shows amber update button with version for update-available phase', () => {
    renderWithFirmware({ phase: 'update-available', latestVersion: '2.5.4' }, vi.fn());
    expect(screen.getByLabelText('Firmware update available: v2.5.4')).toBeInTheDocument();
    expect(screen.getByText('v2.5.4')).toBeInTheDocument();
  });

  it('calls onOpenFirmwareReleases when update-available button is clicked', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    renderWithFirmware({ phase: 'update-available', latestVersion: '2.5.4' }, onOpen);
    await user.click(screen.getByLabelText('Firmware update available: v2.5.4'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('has no axe violations with update-available indicator', async () => {
    const { container } = renderWithFirmware(
      { phase: 'update-available', latestVersion: '2.5.4' },
      vi.fn(),
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ConnectionPanel status i18n and pulse', () => {
  it('translates radio status, connection type, and docs link when connected', () => {
    renderWithFirmware();
    expect(screen.getByText('Configured')).toBeInTheDocument();
    expect(screen.getByText('Bluetooth')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Docs ↗' })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/troubleshooting/',
    );
    expect(screen.getByRole('link', { name: 'Protocol guide ↗' })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/meshtastic/',
    );
    expect(screen.queryByText('configured')).not.toBeInTheDocument();
    expect(screen.queryByText('ble')).not.toBeInTheDocument();
  });

  it.each([
    [
      'meshtastic',
      'https://colorado-mesh.github.io/mesh-client/troubleshooting/',
      'https://colorado-mesh.github.io/mesh-client/meshtastic/',
    ],
    [
      'meshcore',
      'https://colorado-mesh.github.io/mesh-client/troubleshooting-meshcore/',
      'https://colorado-mesh.github.io/mesh-client/meshcore/',
    ],
  ] as const)(
    'links %s Docs to troubleshooting and protocol guide on the docs site',
    (protocol, troubleshootingHref, guideHref) => {
      renderWithFirmware(undefined, undefined, protocol);
      expect(screen.getByRole('link', { name: 'Docs ↗' })).toHaveAttribute(
        'href',
        troubleshootingHref,
      );
      expect(screen.getByRole('link', { name: 'Protocol guide ↗' })).toHaveAttribute(
        'href',
        guideHref,
      );
    },
  );

  it('links MeshCore MQTT auth Docs on the MQTT panel', () => {
    renderWithFirmware(undefined, undefined, 'meshcore');
    expect(screen.getByRole('link', { name: 'MQTT auth ↗' })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/letsmesh-mqtt-auth/',
    );
  });

  it('pulses the reconnecting radio status dot, not the status text', () => {
    render(
      <ConnectionPanel
        state={{ ...configuredState, status: 'reconnecting' }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    const statusText = screen.getByText('Reconnecting');
    expect(statusText).not.toHaveClass('animate-pulse');
    expect(statusText.previousElementSibling).toHaveClass('animate-pulse');
  });

  it('pulses the MQTT connecting dot, not the status text', () => {
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="connecting"
        protocol="meshtastic"
      />,
    );
    const tiles = screen.getByRole('group', { name: 'Link status' });
    const statusText = within(tiles).getByText('Connecting');
    expect(statusText).not.toHaveClass('animate-pulse');
    expect(statusText.parentElement).not.toHaveClass('animate-pulse');
    expect(statusText.previousElementSibling).toHaveClass('bg-status-warning', 'animate-pulse');
  });

  it('shows an unexpected MQTT drop as an error, like the status bar', () => {
    const renderWith = (mqttConnectionLoss: boolean) => (
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        mqttConnectionLoss={mqttConnectionLoss}
        protocol="meshtastic"
      />
    );
    const { rerender } = render(renderWith(true));
    const tiles = screen.getByRole('group', { name: 'Link status' });
    expect(within(tiles).getByText('Error')).toBeInTheDocument();
    // A disconnect the user asked for stays neutral.
    rerender(renderWith(false));
    expect(within(tiles).queryByText('Error')).toBeNull();
  });

  it('translates last-connection transport type', () => {
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'http', httpAddress: '192.168.1.20' }),
    );
    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );
      const reconnect = screen.getByRole('button', { name: 'Reconnect to 192.168.1.20' });
      const lastCard = reconnect.closest('li') ?? reconnect.closest('.bg-deep-black');
      expect(lastCard).toBeTruthy();
      expect(within(lastCard as HTMLElement).getByText('WiFi/HTTP')).toBeInTheDocument();
      expect(within(lastCard as HTMLElement).queryByText(/^http$/i)).not.toBeInTheDocument();
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });
});

describe("ConnectionPanel Meshtastic MQTT presets — Liam's server", () => {
  function renderMeshtasticMqtt() {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
  }

  it("selecting Liam's preset populates liamcottle.net credentials", async () => {
    const user = userEvent.setup();
    renderMeshtasticMqtt();

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: "Liam's" }));

    expect(screen.getByLabelText<HTMLInputElement>(/^Server$/i).value).toBe(
      'mqtt.meshtastic.liamcottle.net',
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Port$/i).value).toBe('1883');
    expect(screen.getByLabelText<HTMLInputElement>(/^Username$/i).value).toBe('uplink');
  });

  it("shows uplink-only warning when Liam's preset is active", async () => {
    const user = userEvent.setup();
    renderMeshtasticMqtt();

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    await user.selectOptions(select, within(select).getByRole('option', { name: "Liam's" }));

    expect(screen.getByText(/uplink-only/i)).toBeInTheDocument();
  });

  it('selecting the Official preset applies official 1883 fields and hides the uplink warning', async () => {
    const user = userEvent.setup();
    renderMeshtasticMqtt();

    const select = screen.getByRole('combobox', { name: 'Network Preset' });
    // First activate Liam's, then switch back to Official
    await user.selectOptions(select, within(select).getByRole('option', { name: "Liam's" }));
    await user.selectOptions(select, within(select).getByRole('option', { name: 'Official' }));

    expect(screen.getByLabelText<HTMLInputElement>(/^Server$/i).value).toBe('mqtt.meshtastic.org');
    expect(screen.getByLabelText<HTMLInputElement>(/^Port$/i).value).toBe('1883');
    expect(screen.queryByText(/uplink-only/i)).not.toBeInTheDocument();
  });
});

describe('ConnectionPanel MQTT cancel while connecting', () => {
  it('calls mqtt.disconnect with meshtastic when Cancel is pressed', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.mqtt.disconnect).mockClear();
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="connecting"
        protocol="meshtastic"
      />,
    );
    const mqttCard = screen.getByText('MQTT Connection').closest('.bg-deep-black');
    expect(mqttCard).toBeTruthy();
    const cancelBtn = within(mqttCard as HTMLElement).getByRole('button', { name: /^Cancel$/i });
    await user.click(cancelBtn);
    expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith('meshtastic');
  });

  it('calls mqtt.disconnect with meshcore when Cancel is pressed', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.mqtt.disconnect).mockClear();
    useMeshcoreMqttFeedStatusStore
      .getState()
      .setStatus(MESHCORE_MQTT_CHAT_CONNECTION_ID, 'connecting');
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="connecting"
        protocol="meshcore"
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Cancel / }));
    expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith('meshcore', 'chat');
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().reset();
    });
  });
});

describe('ConnectionPanel connect views', () => {
  it('shows auto-reconnect banner while status is reconnecting', () => {
    render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'reconnecting',
          connectionType: 'ble',
          connectionLoss: true,
          reconnectAttempt: 2,
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );
    expect(screen.getByText(/Auto-reconnect in progress/i)).toBeInTheDocument();
  });

  it('shows the connecting view while RF connect is in progress', async () => {
    const user = userEvent.setup();
    let resolveConnect!: () => void;
    const onConnect = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve;
        }),
    );
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('radio', { name: /tcp\/ip/i }));
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    resolveConnect();
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalled();
    });
  });

  it('returns to the disconnected view after a connect failure', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn().mockRejectedValue(new Error('Connection refused'));
    await withMockedConsoleWarn(async () => {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      expect(radioCard).toBeTruthy();
      await user.click(
        within(radioCard as HTMLElement).getByRole('radio', { name: /wifi\/http/i }),
      );
      const hostInput = within(radioCard as HTMLElement).getByLabelText(/device address/i);
      fireEvent.change(hostInput, { target: { value: '192.168.1.10' } });
      await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

      await waitFor(() => {
        expect(
          within(
            screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!,
          ).getByRole('button', { name: 'Connect' }),
        ).toBeInTheDocument();
      });
      expect(screen.getByText('Radio Connection')).toBeInTheDocument();
    });
  });

  it('connects via TCP with typed address', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('radio', { name: /wifi\/tcp/i }));
    const hostInput = within(radioCard as HTMLElement).getByLabelText(/device address/i);
    fireEvent.change(hostInput, { target: { value: '192.168.200.4' } });
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith('tcp', '192.168.200.4');
    });
  });

  it('shows the serial port picker while a USB connect waits for a port', async () => {
    const user = userEvent.setup();
    let capturedCb: ((ports: SerialPort[]) => void) | undefined;
    vi.mocked(window.electronAPI.onSerialPortsDiscovered).mockImplementation((cb) => {
      capturedCb = cb;
      return () => {};
    });
    const onConnect = vi.fn(() => new Promise<void>(() => {}));

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('radio', { name: /USB Serial/i }));
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    expect(onConnect).toHaveBeenCalledWith('serial');
    expect(capturedCb).toBeDefined();

    act(() => {
      flushSync(() => {
        capturedCb!([
          { portId: 'port-1', displayName: 'Meshtastic USB', portName: '/dev/ttyUSB0' },
        ]);
      });
    });

    expect(screen.getByText('Select Serial Port')).toBeInTheDocument();
  });

  it('returns to the disconnected view after a failed reconnect from the last-connection card', async () => {
    const user = userEvent.setup();
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'http', httpAddress: '192.168.1.10' }),
    );
    const onConnect = vi.fn().mockRejectedValue(new Error('Connection refused'));

    try {
      await withMockedConsoleWarn(async () => {
        render(
          <ConnectionPanel
            state={disconnectedState}
            onConnect={onConnect}
            onAutoConnect={vi.fn().mockResolvedValue(undefined)}
            onDisconnect={vi.fn().mockResolvedValue(undefined)}
            mqttStatus="disconnected"
            protocol="meshtastic"
          />,
        );

        await user.click(screen.getByRole('button', { name: 'Reconnect to 192.168.1.10' }));

        await waitFor(() => {
          expect(
            within(
              screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!,
            ).getByRole('button', { name: 'Connect' }),
          ).toBeInTheDocument();
        });
        expect(onConnect).toHaveBeenCalledWith('http', '192.168.1.10');
        expect(screen.getByText('Radio Connection')).toBeInTheDocument();
      });
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });

  it('MeshCom NET Console reconnect passes saved type and address to onConnect', async () => {
    const user = userEvent.setup();
    const lastConnKey = 'mesh-client:lastConnection:meshcom';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'netconsole', httpAddress: '10.0.0.9:2323' }),
    );
    const onConnect = vi.fn().mockResolvedValue(undefined);

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcom"
        />,
      );

      await user.click(screen.getByRole('button', { name: /Reconnect to 10\.0\.0\.9:2323/i }));
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledWith('netconsole', '10.0.0.9:2323');
      });
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });
});

describe('ConnectionPanel auto-reconnect banner leftover', () => {
  afterEach(() => {
    localStorage.removeItem('mesh-client:lastBleDevice:meshtastic');
    localStorage.removeItem('mesh-client:lastBleDevice:meshcore');
    localStorage.removeItem('mesh-client:protocol');
    resetNobleBleConnectMutexForTests();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
  });

  function seedDualRadioPrimaryMeshtastic(): ReturnType<typeof mockMacNoblePlatform> {
    const platform = mockMacNoblePlatform();
    localStorage.setItem('mesh-client:lastBleDevice:meshtastic', 'mt-peripheral');
    localStorage.setItem('mesh-client:lastBleDevice:meshcore', 'mc-peripheral');
    localStorage.setItem('mesh-client:protocol', 'meshtastic');
    initNobleBleDualRadioStartup();
    return platform;
  }

  it.each(['meshcore', 'meshtastic'] as const)(
    'does not show leftover auto-reconnect banner on configured %s radio',
    (protocol) => {
      const { restore } = seedDualRadioPrimaryMeshtastic();
      try {
        render(
          <ConnectionPanel
            state={{
              ...configuredState,
              connectionType: 'ble',
            }}
            onConnect={vi.fn().mockResolvedValue(undefined)}
            onAutoConnect={vi.fn().mockResolvedValue(undefined)}
            onDisconnect={vi.fn().mockResolvedValue(undefined)}
            mqttStatus="connected"
            protocol={protocol}
          />,
        );
        expect(screen.queryByText(/Auto-reconnect in progress/i)).not.toBeInTheDocument();
        expect(screen.getByText('Radio Connection')).toBeInTheDocument();
      } finally {
        restore();
      }
    },
  );

  it('does not show dual-radio wait notice while primary auto-connect is in flight', () => {
    // showNobleBleWaitNotice is intentionally false — dual-radio ordering still uses
    // awaitNobleBlePrimaryAutoConnectSettled in the RF auto-connect coordinator, but the
    // ConnectionPanel no longer renders a Noble-wait stage banner.
    const { restore } = seedDualRadioPrimaryMeshtastic();
    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );
      expect(screen.queryByText(/Auto-reconnect in progress/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Waiting for Meshtastic Bluetooth/i)).not.toBeInTheDocument();
      expect(screen.getByText('Radio Connection')).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});

describe('ConnectionPanel BLE noble manual connect', () => {
  it('starts noble scan on manual Connect even when a last BLE device is saved', async () => {
    const user = userEvent.setup();
    const { restore } = mockMacNoblePlatform();
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'ble', bleDeviceId: 'previously-paired-radio' }),
    );
    const onAutoConnect = vi.fn().mockResolvedValue(undefined);
    const onConnect = vi.fn().mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.startGattScanning).mockClear();

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={onAutoConnect}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      await waitFor(() => {
        expect(screen.getByRole('radiogroup', { name: 'Connection Type' })).toBeInTheDocument();
      });
      // Cold-start BLE is owned by ProtocolAutoConnectCoordinator — panel must not mount-connect.
      expect(onAutoConnect).not.toHaveBeenCalled();

      vi.mocked(window.electronAPI.startGattScanning).mockClear();

      const connectionField = screen
        .getByRole('radiogroup', { name: 'Connection Type' })
        .closest('fieldset')?.parentElement;
      expect(connectionField).toBeTruthy();
      await user.click(within(connectionField!).getByRole('radio', { name: /Bluetooth/i }));
      await user.click(within(connectionField!).getByRole('button', { name: /^Connect$/i }));

      await waitFor(() => {
        expect(window.electronAPI.startGattScanning).toHaveBeenCalledWith('meshtastic');
      });
      expect(onConnect).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(lastConnKey);
      restore();
    }
  });
});

describe('ConnectionPanel ProtocolAutoConnectCoordinator cancel', () => {
  it('cancels ProtocolAutoConnectCoordinator when user clicks Reconnect with a pending last connection', async () => {
    const user = userEvent.setup();
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'tcp', httpAddress: '192.168.1.50:4403' }),
    );
    const gate = await import('../lib/protocolRfAutoConnectGate');
    const cancelSpy = vi.spyOn(gate, 'cancelProtocolRfAutoConnect');
    const onConnect = vi.fn().mockResolvedValue(undefined);

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      await user.click(
        await screen.findByRole('button', { name: 'Reconnect to 192.168.1.50:4403' }),
      );

      expect(cancelSpy).toHaveBeenCalledWith('meshtastic');
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledWith('tcp', '192.168.1.50:4403');
      });
      const cancelOrder = cancelSpy.mock.invocationCallOrder[0];
      const connectOrder = onConnect.mock.invocationCallOrder[0];
      if (cancelOrder === undefined || connectOrder === undefined) {
        throw new Error('expected cancelProtocolRfAutoConnect and onConnect call order');
      }
      expect(cancelOrder).toBeLessThan(connectOrder);
    } finally {
      cancelSpy.mockRestore();
      localStorage.removeItem(lastConnKey);
    }
  });

  it('cancels all LoRa RF auto-connects before manual serial Connect (cross-protocol USB race)', async () => {
    const user = userEvent.setup();
    const claim = await import('../lib/serialPortClaim');
    const cancelAllSpy = vi.spyOn(claim, 'cancelAllLoraRfAutoConnect');
    const onConnect = vi.fn().mockResolvedValue(undefined);

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );

      const connectionField = screen
        .getByRole('radiogroup', { name: 'Connection Type' })
        .closest('fieldset')?.parentElement;
      expect(connectionField).toBeTruthy();
      await user.click(within(connectionField!).getByRole('radio', { name: /USB Serial/i }));
      await user.click(within(connectionField!).getByRole('button', { name: /^Connect$/i }));

      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledWith('serial');
      });
      // Must cancel every LoRa protocol (not only meshcore) so Meshtastic cannot keep COM locked.
      expect(cancelAllSpy).toHaveBeenCalled();
      const cancelOrder = cancelAllSpy.mock.invocationCallOrder[0];
      const connectOrder = onConnect.mock.invocationCallOrder[0];
      if (cancelOrder === undefined || connectOrder === undefined) {
        throw new Error('expected cancelAllLoraRfAutoConnect and onConnect call order');
      }
      expect(cancelOrder).toBeLessThan(connectOrder);
    } finally {
      cancelAllSpy.mockRestore();
    }
  });
});

describe('ConnectionPanel last-connection restoration across protocol switches', () => {
  const panelProps = {
    onConnect: vi.fn().mockResolvedValue(undefined),
    onAutoConnect: vi.fn().mockResolvedValue(undefined),
    onDisconnect: vi.fn().mockResolvedValue(undefined),
    mqttStatus: 'disconnected' as const,
  };

  it('does not overwrite stored MeshCore TCP host with localhost when switching from Meshtastic while configured', async () => {
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    const stored = { type: 'http' as const, httpAddress: '192.168.1.172:5000' };
    localStorage.setItem(lastConnKey, JSON.stringify(stored));

    const meshcoreConfigured: DeviceState = {
      status: 'configured',
      myNodeNum: 1,
      reconnectAttempt: 0,
      connectionType: 'http',
    };

    try {
      // Shared ConnectionPanel instance: first mount as Meshtastic leaves tcpHost at default localhost.
      const view = render(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );

      // MeshCore auto-connected in the background; user switches protocol to MeshCore.
      view.rerender(
        <ConnectionPanel {...panelProps} state={meshcoreConfigured} protocol="meshcore" />,
      );

      await waitFor(() => {
        const raw = localStorage.getItem(lastConnKey);
        expect(raw).toBeTruthy();
        expect(JSON.parse(raw!)).toEqual(stored);
      });

      // Disconnect so the TCP host field is visible, then confirm UI rehydrated.
      view.rerender(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshcore" />,
      );
      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      expect(radioCard).toBeTruthy();
      await userEvent
        .setup()
        .click(within(radioCard as HTMLElement).getByRole('radio', { name: /tcp\/ip/i }));
      expect(within(radioCard as HTMLElement).getByLabelText(/^Host$/i)).toHaveValue(
        '192.168.1.172',
      );
      expect(JSON.parse(localStorage.getItem(lastConnKey)!)).toEqual(stored);
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });

  it('does not replace a saved MeshCore BLE last-connection when switching onto a configured HTTP session', async () => {
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    const lastBleKey = 'mesh-client:lastBleDevice:meshcore';
    const stored = {
      type: 'ble' as const,
      bleDeviceId: 'aa-bb-cc-dd-ee-ff',
      bleDeviceName: 'MeshCore-Saved',
    };
    localStorage.setItem(lastConnKey, JSON.stringify(stored));
    localStorage.setItem(lastBleKey, stored.bleDeviceId);

    const meshcoreConfiguredHttp: DeviceState = {
      status: 'configured',
      myNodeNum: 1,
      reconnectAttempt: 0,
      connectionType: 'http',
    };

    try {
      const view = render(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );
      view.rerender(
        <ConnectionPanel {...panelProps} state={meshcoreConfiguredHttp} protocol="meshcore" />,
      );

      await waitFor(() => {
        expect(JSON.parse(localStorage.getItem(lastConnKey)!)).toEqual(stored);
      });
      // Allow rehydrate (connectionType → ble) to settle; must still not clobber BLE with HTTP.
      await waitFor(() => {
        expect(JSON.parse(localStorage.getItem(lastConnKey)!)).toEqual(stored);
      });
    } finally {
      localStorage.removeItem(lastConnKey);
      localStorage.removeItem(lastBleKey);
    }
  });

  it('does not keep Meshtastic native TCP selected when switching to MeshCom', async () => {
    const meshcomKey = 'mesh-client:lastConnection:meshcom';
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: 'meshtastic.local:4403' }),
    );

    try {
      const view = render(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );
      const radioCard = () => screen.getByText('Radio Connection').closest('.bg-deep-black');
      await waitFor(() => {
        expect(
          within(radioCard() as HTMLElement).getByRole('radio', { name: /tcp/i }),
        ).toBeChecked();
      });

      view.rerender(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshcom" />,
      );

      await waitFor(() => {
        expect(
          within(radioCard() as HTMLElement).getByRole('radio', { name: /bluetooth/i }),
        ).toBeChecked();
      });
      // Stale Meshtastic tcp must not be rewritten onto MeshCom lastConnection.
      expect(localStorage.getItem(meshcomKey)).toBeNull();
    } finally {
      localStorage.removeItem('mesh-client:lastConnection:meshtastic');
      localStorage.removeItem(meshcomKey);
    }
  });

  it('restores Meshtastic HTTP address after switching away and back', async () => {
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    const stored = { type: 'http' as const, httpAddress: '192.168.1.20' };
    localStorage.setItem(lastConnKey, JSON.stringify(stored));

    try {
      const view = render(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );
      view.rerender(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshcore" />,
      );
      view.rerender(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );

      await waitFor(() => {
        const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
        expect(radioCard).toBeTruthy();
        expect(
          within(radioCard as HTMLElement).getByRole('radio', { name: /wifi\/http/i }),
        ).toBeChecked();
        expect(within(radioCard as HTMLElement).getByLabelText(/device address/i)).toHaveValue(
          '192.168.1.20',
        );
      });
      expect(JSON.parse(localStorage.getItem(lastConnKey)!)).toEqual(stored);
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });

  it('restores Meshtastic TCP address after switching away and back', async () => {
    const lastConnKey = 'mesh-client:lastConnection:meshtastic';
    const stored = { type: 'tcp' as const, httpAddress: '192.168.1.50:4403' };
    localStorage.setItem(lastConnKey, JSON.stringify(stored));

    try {
      const view = render(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );
      view.rerender(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshcore" />,
      );
      view.rerender(
        <ConnectionPanel {...panelProps} state={disconnectedState} protocol="meshtastic" />,
      );

      await waitFor(() => {
        const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
        expect(radioCard).toBeTruthy();
        expect(
          within(radioCard as HTMLElement).getByRole('radio', { name: /wifi\/tcp/i }),
        ).toBeChecked();
        expect(within(radioCard as HTMLElement).getByLabelText(/device address/i)).toHaveValue(
          '192.168.1.50:4403',
        );
      });
      expect(JSON.parse(localStorage.getItem(lastConnKey)!)).toEqual(stored);
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });
});

describe('ConnectionPanel MeshCore TCP port field', () => {
  it('renders host and port inputs with default port 5000 when TCP/IP is selected', async () => {
    const user = userEvent.setup();
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();

    const tcpBtn = within(radioCard as HTMLElement).getByRole('radio', { name: /tcp\/ip/i });
    await user.click(tcpBtn);

    const hostInput = within(radioCard as HTMLElement).getByLabelText(/^Host$/i);
    const portInput = within(radioCard as HTMLElement).getByLabelText(/^Port$/i);
    expect(hostInput).toBeInTheDocument();
    expect(portInput).toBeInTheDocument();
    expect((portInput as HTMLInputElement).value).toBe('5000');
  });

  it('passes host:port to onConnect when a custom port is set', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn().mockResolvedValue(undefined);
    await withMockedConsoleWarn(async () => {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );

      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      expect(radioCard).toBeTruthy();

      const tcpBtn = within(radioCard as HTMLElement).getByRole('radio', { name: /tcp\/ip/i });
      await user.click(tcpBtn);

      const portInput = within(radioCard as HTMLElement).getByLabelText(/^Port$/i);
      fireEvent.change(portInput, { target: { value: '5001' } });

      await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

      expect(onConnect).toHaveBeenCalledWith('http', 'localhost:5001');
    });
  });

  it.each([
    ['0', 'localhost:5000'],
    ['65536', 'localhost:5000'],
    ['abc', 'localhost:5000'],
  ])('falls back to port 5000 for invalid port %s', async (badPort, expectedAddress) => {
    const user = userEvent.setup();
    const onConnect = vi.fn().mockResolvedValue(undefined);
    await withMockedConsoleWarn(async () => {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );

      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      const tcpBtn = within(radioCard as HTMLElement).getByRole('radio', { name: /tcp\/ip/i });
      await user.click(tcpBtn);

      const portInput = within(radioCard as HTMLElement).getByLabelText(/^Port$/i);
      fireEvent.change(portInput, { target: { value: badPort } });

      await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

      expect(onConnect).toHaveBeenCalledWith('http', expectedAddress);
    });
  });
});

describe('ConnectionPanel Meshtastic MQTT autoLaunch persistence', () => {
  function renderMeshtasticMqttPanel() {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
  }

  it('persists autoLaunch immediately when toggled', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:mqttSettings', JSON.stringify({ autoLaunch: false }));
    renderMeshtasticMqttPanel();

    await user.click(screen.getByRole('checkbox', { name: 'Auto-connect on application start' }));

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('mesh-client:mqttSettings') ?? '{}');
      expect(saved.autoLaunch).toBe(true);
    });
    expect(getCachedSecureSecret(MESHTASTIC_MQTT_SECRET_KEY)).not.toContain('autoLaunch');
  });
});

describe('ConnectionPanel MQTT channel PSKs', () => {
  const KEY_A = '1PG7OiApB1nwvP+rz05pAQ==';
  const KEY_B = 'AAAAAAAAAAAAAAAAAAAAAA==';
  const INVALID_LENGTH_PSK = btoa(String.fromCharCode(...new Uint8Array(20).fill(2)));

  function renderMeshtasticMqtt() {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
  }

  it('passes multiple comma-separated channel PSKs to mqtt.connect without blur', async () => {
    const user = userEvent.setup();
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockClear();
    connect.mockResolvedValue(undefined);

    renderMeshtasticMqtt();

    const mqttCard = screen.getByText('MQTT Connection').closest('.bg-deep-black');
    expect(mqttCard).toBeTruthy();
    const textarea = document.getElementById('mqtt-channel-psks') as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, `${KEY_A}, ${KEY_B}`);

    const connectBtn = within(mqttCard as HTMLElement).getByRole('button', { name: 'Connect' });
    await user.click(connectBtn);

    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({
        channelPsks: [KEY_A, KEY_B],
      }),
    );
  });

  it('keeps a trailing newline while typing a second PSK and commits both on blur', async () => {
    const user = userEvent.setup();
    localStorage.removeItem('mesh-client:mqttSettings');
    renderMeshtasticMqtt();

    const textarea = document.getElementById('mqtt-channel-psks') as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, KEY_A);
    await user.keyboard('{Enter}');
    expect(textarea.value).toBe(`${KEY_A}\n`);
    await user.type(textarea, KEY_B);
    expect(textarea.value).toBe(`${KEY_A}\n${KEY_B}`);
    fireEvent.blur(textarea);

    await waitFor(() => {
      const saved = JSON.parse(getCachedSecureSecret(MESHTASTIC_MQTT_SECRET_KEY) ?? '{}');
      expect(saved.channelPsks).toEqual([KEY_A, KEY_B]);
    });
    expect(localStorage.getItem('mesh-client:mqttSettings')).not.toContain(KEY_A);
    expect(localStorage.getItem('mesh-client:mqttSettings')).not.toContain(KEY_B);
  });

  it('shows invalid length warning after blur', async () => {
    const user = userEvent.setup();
    renderMeshtasticMqtt();

    const textarea = document.getElementById('mqtt-channel-psks') as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, INVALID_LENGTH_PSK);
    fireEvent.blur(textarea);

    await waitFor(() => {
      expect(
        screen.getByText(/Each key must decode to 16 bytes \(AES-128\) or 32 bytes \(AES-256\)/),
      ).toBeInTheDocument();
    });
  });

  it('shows invalid base64 warning after blur', async () => {
    const user = userEvent.setup();
    renderMeshtasticMqtt();

    const textarea = document.getElementById('mqtt-channel-psks') as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, 'not!!!base64');
    fireEvent.blur(textarea);

    await waitFor(() => {
      expect(screen.getByText(/Invalid base64 on a channel PSK line/)).toBeInTheDocument();
    });
  });

  it('clears validation warning when draft is edited', async () => {
    const user = userEvent.setup();
    renderMeshtasticMqtt();

    const textarea = document.getElementById('mqtt-channel-psks') as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, INVALID_LENGTH_PSK);
    fireEvent.blur(textarea);
    await waitFor(() => {
      expect(screen.getByText(/Each key must decode to 16 bytes/)).toBeInTheDocument();
    });

    await user.type(textarea, 'x');
    await waitFor(() => {
      expect(screen.queryByText(/Each key must decode to 16 bytes/)).not.toBeInTheDocument();
    });
  });

  it('shows MQTT-only @index hint when no radio is configured and no @index lines', () => {
    renderMeshtasticMqtt();

    expect(
      screen.getByText(/Without a radio connected, inbound MQTT messages route to chat tabs/i),
    ).toBeInTheDocument();
  });

  it('hides MQTT-only @index hint when draft includes ChannelName@index', async () => {
    renderMeshtasticMqtt();

    const textarea = document.getElementById('mqtt-channel-psks') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: `LongFast@1=${KEY_B}` } });

    await waitFor(() => {
      expect(
        screen.queryByText(/Without a radio connected, inbound MQTT messages route to chat tabs/i),
      ).not.toBeInTheDocument();
    });
  });

  it('hides MQTT-only @index hint when radio is configured', () => {
    render(
      <ConnectionPanel
        state={configuredState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    expect(
      screen.queryByText(/Without a radio connected, inbound MQTT messages route to chat tabs/i),
    ).not.toBeInTheDocument();
  });
});

describe('ConnectionPanel LetsMesh username sync', () => {
  const PUB_HEX = 'a'.repeat(64);

  function renderMeshcoreLetsMesh() {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );
  }

  it('shows the MQTT client key with a copy button once the identity has a key pair', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: PUB_HEX }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify('a'.repeat(128)));
    try {
      renderMeshcoreLetsMesh();
      const copy = await screen.findByRole('button', { name: 'Copy client key' });
      const field = copy.parentElement;
      expect(field).toHaveTextContent(PUB_HEX.toUpperCase().slice(0, 16));
      expect(field).toHaveTextContent(PUB_HEX.toUpperCase().slice(-20));
    } finally {
      localStorage.removeItem('mesh-client:mqttPreset:meshcore');
      localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
    }
  });

  it('populates username from identity on mount and after debounced identity updates', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: PUB_HEX }));
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');

    try {
      renderMeshcoreLetsMesh();

      const usernameInput = await screen.findByLabelText<HTMLInputElement>(/^Username$/i);
      expect(usernameInput.value).toBe(`v1_${PUB_HEX.toUpperCase()}`);

      const callsBeforeBurst = getItemSpy.mock.calls.filter(
        ([key]) => key === MESHCORE_IDENTITY_STORAGE_KEY,
      ).length;

      act(() => {
        window.dispatchEvent(new Event('meshclient:meshcoreIdentityUpdated'));
        window.dispatchEvent(new Event('meshclient:meshcoreIdentityUpdated'));
        window.dispatchEvent(new Event('meshclient:meshcoreIdentityUpdated'));
      });

      await waitFor(
        () => {
          const callsAfterBurst = getItemSpy.mock.calls.filter(
            ([key]) => key === MESHCORE_IDENTITY_STORAGE_KEY,
          ).length;
          expect(callsAfterBurst - callsBeforeBurst).toBeLessThanOrEqual(2);
        },
        { timeout: 500 },
      );
      expect(usernameInput.value).toBe(`v1_${PUB_HEX.toUpperCase()}`);
    } finally {
      localStorage.removeItem('mesh-client:mqttPreset:meshcore');
      localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
      getItemSpy.mockRestore();
    }
  });
});

describe('ConnectionPanel Reticulum', () => {
  it('shows Reticulum stack panel instead of BLE spinner while sidecar is connecting', async () => {
    const lastConnKey = 'mesh-client:lastConnection:reticulum';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'ble', bleDeviceId: 'saved-reticulum-ble' }),
    );
    const onAutoConnect = vi.fn().mockResolvedValue(undefined);

    try {
      render(
        <ConnectionPanel
          state={{ ...disconnectedState, status: 'connecting' }}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={onAutoConnect}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="reticulum"
          onStartReticulumStack={vi.fn().mockResolvedValue(undefined)}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('Reticulum stack')).toBeInTheDocument();
      });
      expect(screen.queryByText(/Scanning for Bluetooth devices/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Auto-connecting/i)).not.toBeInTheDocument();
      expect(onAutoConnect).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });

  it('Cancel fire-and-forgets onDisconnect and stops a GATT scan only where one runs', () => {
    // handleCancelConnection backs the connecting view Cancel; a hung onDisconnect must not block it.
    expect(CONNECTION_PANEL_SOURCE).toMatch(/void onDisconnect\(\)\.catch\(\(e: unknown\) => \{/);
    expect(CONNECTION_PANEL_SOURCE).toMatch(
      /if \(capabilities\.hasGattBleScanning\) \{\s*void window\.electronAPI\.stopGattScanning\(protocol\)/,
    );
  });
});

describe('ConnectionPanel device picker sort', () => {
  it('sorts BLE devices by RSSI then Name', async () => {
    const user = userEvent.setup();
    const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
    userAgentSpy.mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    );

    const discovered = { cb: null as ((device: GattBleDevice) => void) | null };
    vi.mocked(window.electronAPI.startGattScanning).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      discovered.cb = cb;
      return () => {};
    });

    const onConnect = vi.fn(
      () =>
        new Promise<void>(() => {
          /* leave connecting so picker stays open */
        }),
    );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    await waitFor(() => {
      expect(discovered.cb).toBeTruthy();
    });
    act(() => {
      for (const device of [
        { deviceId: 'id-z', deviceName: 'Zulu', rssi: -90 },
        { deviceId: 'id-a', deviceName: 'Alpha', rssi: -40 },
        { deviceId: 'id-m', deviceName: 'Mid', rssi: -70 },
        { deviceId: 'id-n', deviceName: 'NoRssi' },
      ]) {
        discovered.cb?.(device);
      }
    });

    const names = () =>
      screen
        .getAllByRole('button')
        .map((el) => el.getAttribute('aria-label') ?? '')
        .filter((label) => /Alpha|Mid|Zulu|NoRssi/.test(label) && label.includes('id-'))
        .map((label) => label.split(' ')[0]);

    await waitFor(() => {
      expect(names()).toEqual(['Alpha', 'Mid', 'Zulu', 'NoRssi']);
    });

    await user.click(screen.getByRole('button', { name: 'Sort by Name, A to Z' }));
    expect(names()).toEqual(['Alpha', 'Mid', 'NoRssi', 'Zulu']);

    await user.click(screen.getByRole('button', { name: 'Sort by Name, A to Z' }));
    expect(names()).toEqual(['Zulu', 'NoRssi', 'Mid', 'Alpha']);

    userAgentSpy.mockRestore();
  });

  it('sorts serial ports A–Z by default and reverses on Name click', async () => {
    const user = userEvent.setup();
    let capturedCb: ((ports: SerialPort[]) => void) | undefined;
    vi.mocked(window.electronAPI.onSerialPortsDiscovered).mockImplementation((cb) => {
      capturedCb = cb;
      return () => {};
    });
    const onConnect = vi.fn(() => new Promise<void>(() => {}));

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('radio', { name: /USB Serial/i }));
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    act(() => {
      flushSync(() => {
        capturedCb!([
          { portId: 'z', displayName: 'Zulu USB', portName: '/dev/ttyUSB1' },
          { portId: 'a', displayName: 'Alpha USB', portName: '/dev/ttyUSB0' },
        ]);
      });
    });

    const names = () =>
      screen
        .getAllByRole('button')
        .map((el) => el.getAttribute('aria-label') ?? '')
        .filter((label) => label.includes('USB'))
        .map((label) => (label.includes('Alpha') ? 'Alpha USB' : 'Zulu USB'));

    expect(screen.getByText('Select Serial Port')).toBeInTheDocument();
    expect(names()).toEqual(['Alpha USB', 'Zulu USB']);

    await user.click(screen.getByRole('button', { name: 'Sort by Name, A to Z' }));
    expect(names()).toEqual(['Zulu USB', 'Alpha USB']);
  });
});

describe('ConnectionPanel BLE MAC identity', () => {
  const darwinUuid = 'eccf2847e1fd3f5f0811064db1639a3d';
  const lastConnKey = 'mesh-client:lastConnection:meshtastic';

  beforeEach(() => {
    localStorage.clear();
    vi.mocked(window.electronAPI.startGattScanning).mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('shows formatted MAC in the picker when GATT provides address for a CoreBluetooth UUID', async () => {
    const user = userEvent.setup();
    const { restore } = mockMacNoblePlatform();
    let capturedCb:
      | ((device: {
          deviceId: string;
          deviceName: string;
          rssi?: number | null;
          address?: string | null;
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      capturedCb = cb;
      return () => {};
    });
    const onConnect = vi.fn(
      () =>
        new Promise<void>(() => {
          /* leave connecting so picker stays open */
        }),
    );

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      expect(radioCard).toBeTruthy();
      await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

      await waitFor(() => {
        expect(capturedCb).toBeTruthy();
      });
      act(() => {
        capturedCb?.({
          deviceId: darwinUuid,
          deviceName: 'MeshCore',
          address: 'aa-bb-cc-dd-ee-ff',
          rssi: -55,
        });
      });

      await waitFor(() => {
        expect(screen.getByText('aa:bb:cc:dd:ee:ff')).toBeInTheDocument();
      });
      expect(screen.queryByText(darwinUuid)).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /MeshCore aa:bb:cc:dd:ee:ff/ }),
      ).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('shows formatted MAC in the MeshCore BLE picker when address is provided', async () => {
    const user = userEvent.setup();
    const { restore } = mockMacNoblePlatform();
    let capturedCb:
      | ((device: {
          deviceId: string;
          deviceName: string;
          rssi?: number | null;
          address?: string | null;
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      capturedCb = cb;
      return () => {};
    });
    const onConnect = vi.fn(
      () =>
        new Promise<void>(() => {
          /* leave connecting so picker stays open */
        }),
    );

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );

      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      expect(radioCard).toBeTruthy();
      await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

      await waitFor(() => {
        expect(capturedCb).toBeTruthy();
      });
      act(() => {
        capturedCb?.({
          deviceId: darwinUuid,
          deviceName: 'MeshCore-NV0N',
          address: 'ac:a7:04:00:d6:f1',
          rssi: -62,
        });
      });

      await waitFor(() => {
        expect(screen.getByText('ac:a7:04:00:d6:f1')).toBeInTheDocument();
      });
      expect(screen.queryByText(darwinUuid)).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('clears remembered MeshCore BLE selection after missing-services connect failure', async () => {
    const user = userEvent.setup();
    const { restore } = mockMacNoblePlatform();
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    const lastBleKey = 'mesh-client:lastBleDevice:meshcore';
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({
        type: 'ble',
        bleDeviceId: darwinUuid,
        bleDeviceName: 'MeshCore-NV0N',
        bleMac: 'ac:a7:04:00:d6:f1',
      }),
    );
    localStorage.setItem(lastBleKey, darwinUuid);
    let capturedCb:
      | ((device: {
          deviceId: string;
          deviceName: string;
          rssi?: number | null;
          address?: string | null;
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      capturedCb = cb;
      return () => {};
    });
    const onConnect = vi
      .fn()
      .mockRejectedValue(new Error('Failed to find required BLE characteristics'));

    try {
      await withMockedConsoleWarn(async () => {
        render(
          <ConnectionPanel
            state={disconnectedState}
            onConnect={onConnect}
            onAutoConnect={vi.fn().mockResolvedValue(undefined)}
            onDisconnect={vi.fn().mockResolvedValue(undefined)}
            mqttStatus="disconnected"
            protocol="meshcore"
          />,
        );

        expect(screen.getByRole('button', { name: /Reconnect/i })).toBeInTheDocument();
        const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
        expect(radioCard).toBeTruthy();
        await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

        await waitFor(() => {
          expect(capturedCb).toBeTruthy();
        });
        act(() => {
          capturedCb?.({
            deviceId: darwinUuid,
            deviceName: 'MeshCore-NV0N',
            address: 'ac:a7:04:00:d6:f1',
            rssi: -62,
          });
        });

        await user.click(
          await screen.findByRole('button', { name: /MeshCore-NV0N ac:a7:04:00:d6:f1/i }),
        );

        await waitFor(() => {
          expect(localStorage.getItem(lastConnKey)).toBeNull();
          expect(localStorage.getItem(lastBleKey)).toBeNull();
        });
        await waitFor(() => {
          expect(screen.queryByRole('button', { name: /Reconnect/i })).not.toBeInTheDocument();
        });
      });
    } finally {
      localStorage.removeItem(lastConnKey);
      localStorage.removeItem(lastBleKey);
      restore();
    }
  });

  it('shows Bluetooth MAC on Last Connection and the connected Radio Connection card', () => {
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({
        type: 'ble',
        bleDeviceId: darwinUuid,
        bleDeviceName: 'MeshCore',
        bleMac: 'aa:bb:cc:dd:ee:ff',
      }),
    );

    try {
      const { unmount } = render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );
      expect(screen.getByText('MeshCore')).toBeInTheDocument();
      expect(screen.getByText('aa:bb:cc:dd:ee:ff')).toBeInTheDocument();
      unmount();

      render(
        <ConnectionPanel
          state={configuredState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );
      expect(screen.getByText('Bluetooth MAC')).toBeInTheDocument();
      // MAC appears on the Radio Connection card and in Saved devices.
      expect(screen.getAllByText('aa:bb:cc:dd:ee:ff').length).toBeGreaterThanOrEqual(1);
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });

  it('labels a UUID-only last device as Bluetooth ID, not MAC', () => {
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({
        type: 'ble',
        bleDeviceId: darwinUuid,
        bleDeviceName: 'MeshCore',
      }),
    );

    try {
      render(
        <ConnectionPanel
          state={configuredState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );
      expect(screen.getByText('Bluetooth ID')).toBeInTheDocument();
      // UUID appears on the Radio Connection card and in Saved devices after seed.
      expect(screen.getAllByText(darwinUuid).length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByText('Bluetooth MAC')).not.toBeInTheDocument();
    } finally {
      localStorage.removeItem(lastConnKey);
    }
  });

  it('clears reconnect card when BLE selection-cleared event is emitted', async () => {
    const lastConnKey = 'mesh-client:lastConnection:meshcore';
    const historyKey = 'mesh-client:connectionHistory:meshcore';
    localStorage.setItem(lastConnKey, JSON.stringify({ type: 'ble', bleDeviceId: darwinUuid }));

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshcore"
        />,
      );

      expect(screen.getByRole('button', { name: /Reconnect/i })).toBeInTheDocument();
      act(() => {
        window.dispatchEvent(
          new CustomEvent('mesh-client:ble-selection-cleared', {
            detail: { protocol: 'meshcore', bleDeviceId: darwinUuid },
          }),
        );
      });
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /Reconnect/i })).not.toBeInTheDocument();
      });
    } finally {
      localStorage.removeItem(lastConnKey);
      localStorage.removeItem(historyKey);
    }
  });

  it('formats a compact 12-hex picker deviceId as a colon MAC', async () => {
    const user = userEvent.setup();
    const userAgentSpy = vi.spyOn(window.navigator, 'userAgent', 'get');
    userAgentSpy.mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    );

    const discovered = { cb: null as ((device: GattBleDevice) => void) | null };
    vi.mocked(window.electronAPI.startGattScanning).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.onGattDeviceDiscovered).mockImplementation((cb) => {
      discovered.cb = cb;
      return () => {};
    });
    const onConnect = vi.fn(
      () =>
        new Promise<void>(() => {
          /* leave connecting so picker stays open */
        }),
    );

    try {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={onConnect}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
      expect(radioCard).toBeTruthy();
      await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

      await waitFor(() => {
        expect(discovered.cb).toBeTruthy();
      });
      act(() => discovered.cb?.({ deviceId: 'AABBCCDDEEFF', deviceName: 'MeshCore', rssi: -40 }));

      await waitFor(() => {
        expect(screen.getByText('aa:bb:cc:dd:ee:ff')).toBeInTheDocument();
      });
    } finally {
      userAgentSpy.mockRestore();
    }
  });
});

describe('ConnectionPanel link tiles and disconnect actions', () => {
  const tak = {
    running: true,
    port: 8087,
    serverError: false,
    clientLoss: false,
  };

  it('shows radio, MQTT and TAK tiles and opens the TAK panel', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const { container } = render(
      <ConnectionPanel
        state={configuredState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="connected"
        protocol="meshtastic"
        tak={{ ...tak, onOpen }}
      />,
    );
    const tiles = screen.getByRole('group', { name: 'Link status' });
    expect(within(tiles).getByText('Radio link')).toBeInTheDocument();
    expect(within(tiles).getByText('Configured')).toBeInTheDocument();
    expect(within(tiles).getByText('MQTT')).toBeInTheDocument();
    expect(within(tiles).getByText('Connected')).toBeInTheDocument();
    expect(within(tiles).getByText('Running')).toBeInTheDocument();
    expect(within(tiles).getByText('Port 8087')).toBeInTheDocument();

    await user.click(within(tiles).getByRole('button', { name: 'Open TAK' }));
    expect(onOpen).toHaveBeenCalledOnce();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('offers disconnecting radio and MQTT together from the split menu', async () => {
    const user = userEvent.setup();
    const onDisconnect = vi.fn().mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.mqtt.disconnect).mockClear();
    render(
      <ConnectionPanel
        state={configuredState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={onDisconnect}
        mqttStatus="connected"
        protocol="meshtastic"
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'More disconnect options' }));
    await user.click(screen.getByRole('menuitem', { name: /Disconnect radio and MQTT/ }));

    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith('meshtastic');
  });

  it('uses a plain Disconnect button when MQTT is not connected', async () => {
    const user = userEvent.setup();
    const onDisconnect = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionPanel
        state={configuredState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={onDisconnect}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    expect(
      within(radio).queryByRole('button', { name: 'More disconnect options' }),
    ).not.toBeInTheDocument();
    await user.click(within(radio).getByRole('button', { name: 'Disconnect' }));
    expect(onDisconnect).toHaveBeenCalledOnce();
  });

  it.each(['meshtastic', 'meshcore'] as const)(
    'has no Quit row of its own on %s: the header Disconnect & Quit covers it',
    (protocol) => {
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="connected"
          protocol={protocol}
        />,
      );
      expect(screen.queryByRole('button', { name: /quit/i })).toBeNull();
      expect(screen.queryByText('Closes Mesh Client.')).toBeNull();
    },
  );
});

describe('ConnectionPanel Meshtastic MQTT profiles', () => {
  const baseSettings = {
    server: 'mqtt.meshtastic.org',
    port: 1883,
    username: 'meshdev',
    password: 'large4cats',
    topicPrefix: 'msh/US',
    autoLaunch: false,
  };
  const profiles = [
    { ...baseSettings, id: 'nwi', name: 'NW Indiana', topicPrefix: 'msh/US/IN/NWI' },
    {
      ...baseSettings,
      id: 'chi',
      name: 'Chicago',
      server: 'mqtt.chimesh.org',
      topicPrefix: 'msh/US/IL/Chi',
    },
  ];

  const storedProfiles = profiles.map((profile) => ({
    id: profile.id,
    name: profile.name,
    server: profile.server,
    port: profile.port,
    username: profile.username,
    topicPrefix: profile.topicPrefix,
  }));

  beforeEach(async () => {
    localStorage.clear();
    const storedBaseSettings: Record<string, unknown> = { ...baseSettings };
    delete storedBaseSettings.password;
    localStorage.setItem('mesh-client:mqttSettings', JSON.stringify(storedBaseSettings));
    localStorage.setItem('mesh-client:mqttProfiles:meshtastic', JSON.stringify(storedProfiles));
    await setSecureSecret(
      MESHTASTIC_MQTT_SECRET_KEY,
      JSON.stringify({ password: baseSettings.password }),
    );
    await setSecureSecret(
      MQTT_PROFILES_SECRET_KEY,
      JSON.stringify({ nwi: baseSettings.password, chi: baseSettings.password }),
    );
    vi.mocked(window.electronAPI.mqtt.connect).mockClear();
    vi.mocked(window.electronAPI.mqtt.updateTopicPrefix).mockClear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  function renderPanel(mqttStatus: 'connected' | 'disconnected') {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus={mqttStatus}
        protocol="meshtastic"
      />,
    );
  }

  const presetSelect = () =>
    document.getElementById('conn-meshtastic-network-preset-select') as HTMLSelectElement;
  const liveProfileSelect = () => screen.getByRole('combobox', { name: 'Saved profile' });

  it('lists saved profiles and applies one without connecting', async () => {
    const user = userEvent.setup();
    renderPanel('disconnected');
    expect(screen.getByRole('option', { name: 'Saved: Chicago' })).toBeInTheDocument();

    await user.selectOptions(presetSelect(), 'profile:chi');
    expect((document.getElementById('mqtt-server') as HTMLInputElement).value).toBe(
      'mqtt.chimesh.org',
    );
    expect((document.getElementById('mqtt-topic-prefix') as HTMLInputElement).value).toBe(
      'msh/US/IL/Chi',
    );
    expect(presetSelect().value).toBe('profile:chi');
    expect(window.electronAPI.mqtt.connect).not.toHaveBeenCalled();
    expect(window.electronAPI.mqtt.updateTopicPrefix).not.toHaveBeenCalled();
  });

  it('re-subscribes with updateTopicPrefix when only the topic changes on a live session', async () => {
    const user = userEvent.setup();
    renderPanel('connected');
    expect(
      screen.getByRole('option', { name: 'Current settings (not saved)' }),
    ).toBeInTheDocument();
    await user.selectOptions(liveProfileSelect(), 'profile:nwi');
    expect(window.electronAPI.mqtt.updateTopicPrefix).toHaveBeenCalledWith({
      topicPrefix: 'msh/US/IN/NWI',
    });
    await waitFor(() => {
      expect((liveProfileSelect() as HTMLSelectElement).value).toBe('profile:nwi');
    });
    expect(window.electronAPI.mqtt.connect).not.toHaveBeenCalled();
    expect(screen.queryByText(/reconnect MQTT to use this profile/i)).toBeNull();
  });

  it('keeps settings unchanged when the live topic update is rejected', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.mqtt.updateTopicPrefix).mockRejectedValueOnce(
      new Error('topicPrefix too long'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderPanel('connected');
    await user.selectOptions(liveProfileSelect(), 'profile:nwi');
    await waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('updateTopicPrefix failed'));
    });
    expect((liveProfileSelect() as HTMLSelectElement).value).toBe('');
    warn.mockRestore();
  });

  it('ignores a topic update that resolves after MQTT disconnects', async () => {
    const user = userEvent.setup();
    let resolveUpdate: () => void = () => {};
    vi.mocked(window.electronAPI.mqtt.updateTopicPrefix).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const { rerender } = renderPanel('connected');
    await user.selectOptions(liveProfileSelect(), 'profile:nwi');
    rerender(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    resolveUpdate();
    await new Promise((r) => setTimeout(r, 0));
    expect((document.getElementById('mqtt-topic-prefix') as HTMLInputElement).value).toBe('msh/US');
  });

  it('ignores a prior-session topic update that resolves after a reconnect', async () => {
    const user = userEvent.setup();
    let resolveUpdate: () => void = () => {};
    vi.mocked(window.electronAPI.mqtt.updateTopicPrefix).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const panel = (mqttStatus: 'connected' | 'disconnected') => (
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus={mqttStatus}
        protocol="meshtastic"
      />
    );
    const { rerender } = render(panel('connected'));
    await user.selectOptions(liveProfileSelect(), 'profile:nwi');
    rerender(panel('disconnected'));
    rerender(panel('connected'));
    resolveUpdate();
    await new Promise((r) => setTimeout(r, 0));
    expect((liveProfileSelect() as HTMLSelectElement).value).toBe('');
  });

  it('applies only the latest of overlapping topic updates', async () => {
    const user = userEvent.setup();
    await setSecureSecret(
      MQTT_PROFILES_SECRET_KEY,
      JSON.stringify({
        nwi: baseSettings.password,
        chi: baseSettings.password,
        il: baseSettings.password,
      }),
    );
    localStorage.setItem(
      'mesh-client:mqttProfiles:meshtastic',
      JSON.stringify([
        ...profiles,
        { ...baseSettings, id: 'il', name: 'Illinois', topicPrefix: 'msh/US/IL' },
      ]),
    );
    let resolveFirst: () => void = () => {};
    vi.mocked(window.electronAPI.mqtt.updateTopicPrefix).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    renderPanel('connected');
    await user.selectOptions(liveProfileSelect(), 'profile:nwi');
    await user.selectOptions(liveProfileSelect(), 'profile:il');
    await waitFor(() => {
      expect((liveProfileSelect() as HTMLSelectElement).value).toBe('profile:il');
    });
    resolveFirst();
    await new Promise((r) => setTimeout(r, 0));
    expect((liveProfileSelect() as HTMLSelectElement).value).toBe('profile:il');
  });

  it('never sends a wildcard profile prefix to a live session', async () => {
    const user = userEvent.setup();
    await setSecureSecret(
      MQTT_PROFILES_SECRET_KEY,
      JSON.stringify({ wild: baseSettings.password }),
    );
    localStorage.setItem(
      'mesh-client:mqttProfiles:meshtastic',
      JSON.stringify([{ ...baseSettings, id: 'wild', name: 'Wild', topicPrefix: 'msh/+/IN' }]),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderPanel('connected');
    await user.selectOptions(liveProfileSelect(), 'profile:wild');
    expect(window.electronAPI.mqtt.updateTopicPrefix).not.toHaveBeenCalled();
    expect((liveProfileSelect() as HTMLSelectElement).value).toBe('');
    warn.mockRestore();
  });

  it('disables the profile picker while MQTT is connecting', () => {
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="connecting"
        protocol="meshtastic"
      />,
    );
    expect(presetSelect().disabled).toBe(true);
  });

  it('keeps a broker change pending on a live session until MQTT disconnects', async () => {
    const user = userEvent.setup();
    const { rerender } = renderPanel('connected');
    await user.selectOptions(liveProfileSelect(), 'profile:chi');
    expect(window.electronAPI.mqtt.updateTopicPrefix).not.toHaveBeenCalled();
    expect(window.electronAPI.mqtt.connect).not.toHaveBeenCalled();
    expect(screen.getByText(/reconnect MQTT to use this profile/i)).toBeInTheDocument();
    expect((liveProfileSelect() as HTMLSelectElement).value).toBe('');
    expect(
      (JSON.parse(localStorage.getItem('mesh-client:mqttSettings') ?? '{}') as { server?: string })
        .server,
    ).toBe('mqtt.meshtastic.org');

    rerender(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );
    expect((document.getElementById('mqtt-server') as HTMLInputElement).value).toBe(
      'mqtt.chimesh.org',
    );
    expect(presetSelect().value).toBe('profile:chi');
    expect(window.electronAPI.mqtt.connect).not.toHaveBeenCalled();
  });

  it('saves, renames and deletes profiles with inline names', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:mqttProfiles:meshtastic', '[]');
    renderPanel('disconnected');

    await user.click(screen.getByRole('button', { name: 'Save current as profile' }));
    await user.type(screen.getByRole('textbox', { name: 'Profile name' }), 'USA{Enter}');
    expect(presetSelect().selectedOptions[0]?.textContent).toBe('Saved: USA');

    await user.click(screen.getByRole('button', { name: 'Rename MQTT profile USA' }));
    const nameInput = screen.getByRole('textbox', { name: 'Profile name' });
    await user.clear(nameInput);
    await user.type(nameInput, 'National{Enter}');
    const stored = JSON.parse(
      localStorage.getItem('mesh-client:mqttProfiles:meshtastic') ?? '[]',
    ) as { name: string; server: string }[];
    expect(stored).toEqual([
      expect.objectContaining({ name: 'National', server: 'mqtt.meshtastic.org' }),
    ]);

    await user.click(screen.getByRole('button', { name: 'Delete MQTT profile National' }));
    expect(screen.queryByRole('option', { name: 'Saved: National' })).toBeNull();
    expect(localStorage.getItem('mesh-client:mqttProfiles:meshtastic')).toBe('[]');
  });

  it('restores the last persisted profile list when a save fails', async () => {
    const user = userEvent.setup();
    renderPanel('disconnected');
    await user.selectOptions(presetSelect(), 'profile:nwi');
    await screen.findByRole('button', { name: 'Delete MQTT profile NW Indiana' });
    vi.mocked(window.electronAPI.secureSecrets.set).mockRejectedValueOnce(
      new Error('profile save failed'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await user.click(screen.getByRole('button', { name: 'Delete MQTT profile NW Indiana' }));

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Saved: NW Indiana' })).toBeInTheDocument();
    });
    expect(localStorage.getItem('mesh-client:mqttProfiles:meshtastic')).toBe(
      JSON.stringify(storedProfiles),
    );
    warn.mockRestore();
  });
});

describe('ConnectionPanel saved device history', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('shows Saved devices while configured after seeding from lastConnection', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.9:4403' }),
    );

    render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'tcp',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Saved devices')).toBeInTheDocument();
      expect(screen.getByText('10.0.0.9:4403')).toBeInTheDocument();
    });
  });

  it('shows the saved radio name with the endpoint as the detail line', async () => {
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'tcp-named',
          lastUsedAt: 2000,
          type: 'tcp',
          httpAddress: '10.0.0.9:4403',
          deviceName: 'Ridge Fox',
        },
      ]),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.9:4403', deviceName: 'Ridge Fox' }),
    );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    expect(await screen.findByText('Ridge Fox')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.9:4403')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reconnect to Ridge Fox (10.0.0.9:4403)' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Delete saved device Ridge Fox (10.0.0.9:4403)' }),
    ).toBeInTheDocument();
  });

  it('stores the radio name on the saved endpoint once it is known', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.9:4403' }),
    );

    render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'tcp',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
        myNodeName="Ridge Fox"
      />,
    );

    await waitFor(() => {
      const raw = localStorage.getItem('mesh-client:connectionHistory:meshtastic');
      expect(raw).toContain('Ridge Fox');
      expect(JSON.parse(raw!)[0]?.deviceName).toBe('Ridge Fox');
    });
  });

  it('falls back to the endpoint when the saved radio name is blank', async () => {
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'tcp-blank-name',
          lastUsedAt: 2000,
          type: 'tcp',
          httpAddress: '10.0.0.9:4403',
          deviceName: '   ',
        },
      ]),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.9:4403', deviceName: '   ' }),
    );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    expect(await screen.findByText('10.0.0.9:4403')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect to 10.0.0.9:4403' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Delete saved device 10.0.0.9:4403' }),
    ).toBeInTheDocument();
  });

  it.each(['port-1', 'a port of the last app start'])(
    'notes which port it answers the picker with after a click on the saved radio %s',
    async (savedId) => {
      const user = userEvent.setup();
      let discover: ((ports: SerialPort[]) => void) | undefined;
      vi.mocked(window.electronAPI.onSerialPortsDiscovered).mockImplementation((cb) => {
        discover = cb;
        return () => {};
      });
      localStorage.setItem(
        'mesh-client:connectionHistory:meshtastic',
        JSON.stringify([{ id: 'row', lastUsedAt: 1, type: 'serial', serialPortId: savedId }]),
      );
      render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn(() => new Promise<void>(() => {}))}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol="meshtastic"
        />,
      );

      await user.click(screen.getByRole('button', { name: `Reconnect to ${savedId}` }));
      act(() => {
        discover!([{ portId: 'port-1', displayName: 'My USB', portName: '/dev/ttyUSB0' }]);
      });
      if (savedId !== 'port-1') await user.click(screen.getByRole('button', { name: /My USB/ }));
      expect(window.electronAPI.selectSerialPort).toHaveBeenLastCalledWith('port-1');

      const port = { getInfo: () => ({ usbProductId: 1 }) };
      savePickedSerialPort('meshtastic', port as Parameters<typeof savePickedSerialPort>[1]);
      expect(loadPickedSerialPortSignature('meshtastic', 'port-1')?.usbProductId).toBe(1);
    },
  );

  it('does not backfill the previous protocol endpoint under MeshCore on switch', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({
        type: 'serial',
        serialPortId: '/dev/ttyUSB0',
        deviceName: 'Meshtastic Radio',
      }),
    );
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'mt-serial',
          lastUsedAt: 1000,
          type: 'serial',
          serialPortId: '/dev/ttyUSB0',
          deviceName: 'Meshtastic Radio',
        },
      ]),
    );
    const meshcoreStored = {
      type: 'http' as const,
      httpAddress: '192.168.1.172:5000',
      deviceName: 'MeshCore Radio',
    };
    localStorage.setItem('mesh-client:lastConnection:meshcore', JSON.stringify(meshcoreStored));
    localStorage.setItem(
      'mesh-client:connectionHistory:meshcore',
      JSON.stringify([{ id: 'mc-http', lastUsedAt: 2000, ...meshcoreStored }]),
    );

    const view = render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'serial',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
        myNodeName="Meshtastic Radio"
      />,
    );

    view.rerender(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'http',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
        myNodeName="MeshCore Radio"
      />,
    );

    await waitFor(() => {
      const last = JSON.parse(localStorage.getItem('mesh-client:lastConnection:meshcore')!);
      expect(last).toMatchObject(meshcoreStored);
      const history = JSON.parse(localStorage.getItem('mesh-client:connectionHistory:meshcore')!);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject(meshcoreStored);
      expect(
        history.some((e: { serialPortId?: string }) => e.serialPortId === '/dev/ttyUSB0'),
      ).toBe(false);
    });
  });

  it('names an unnamed MeshCore HTTP destination after switching from Meshtastic serial', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({
        type: 'serial',
        serialPortId: '/dev/ttyUSB0',
        deviceName: 'Meshtastic Radio',
      }),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'http', httpAddress: '192.168.1.172:5000' }),
    );
    localStorage.setItem(
      'mesh-client:connectionHistory:meshcore',
      JSON.stringify([
        {
          id: 'mc-http-unnamed',
          lastUsedAt: 2000,
          type: 'http',
          httpAddress: '192.168.1.172:5000',
        },
      ]),
    );

    const view = render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'serial',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
        myNodeName="Meshtastic Radio"
      />,
    );

    view.rerender(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'http',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
        myNodeName="MeshCore Radio"
      />,
    );

    await waitFor(() => {
      const last = JSON.parse(localStorage.getItem('mesh-client:lastConnection:meshcore')!);
      expect(last).toMatchObject({
        type: 'http',
        httpAddress: '192.168.1.172:5000',
        deviceName: 'MeshCore Radio',
      });
      const history = JSON.parse(localStorage.getItem('mesh-client:connectionHistory:meshcore')!);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        type: 'http',
        httpAddress: '192.168.1.172:5000',
        deviceName: 'MeshCore Radio',
      });
      expect(
        history.some((e: { serialPortId?: string }) => e.serialPortId === '/dev/ttyUSB0'),
      ).toBe(false);
    });
  });

  it('backfills MeshCom KISS when live state reports tcp but MRU is stored as http', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcom',
      JSON.stringify({ type: 'http', httpAddress: '127.0.0.1:8001' }),
    );

    render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'tcp',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcom"
        myNodeName="IK5XMK-12"
      />,
    );

    await waitFor(() => {
      const last = JSON.parse(localStorage.getItem('mesh-client:lastConnection:meshcom')!);
      expect(last).toMatchObject({
        type: 'http',
        httpAddress: '127.0.0.1:8001',
        deviceName: 'IK5XMK-12',
      });
    });
  });

  it('lists multiple saved TCP hosts and reconnects the selected one', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'tcp-2',
          lastUsedAt: 2000,
          type: 'tcp',
          httpAddress: '10.0.0.2:4403',
        },
        {
          id: 'tcp-1',
          lastUsedAt: 1000,
          type: 'tcp',
          httpAddress: '10.0.0.1:4403',
        },
      ]),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.2:4403' }),
    );
    const onConnect = vi.fn().mockResolvedValue(undefined);

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    expect(screen.getByText('Saved devices')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.2:4403')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.1:4403')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reconnect to 10.0.0.1:4403' }));
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith('tcp', '10.0.0.1:4403');
    });
  });

  it('deletes a saved device from history', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'tcp-keep',
          lastUsedAt: 2000,
          type: 'tcp',
          httpAddress: '10.0.0.2:4403',
        },
        {
          id: 'tcp-drop',
          lastUsedAt: 1000,
          type: 'tcp',
          httpAddress: '10.0.0.1:4403',
        },
      ]),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.2:4403' }),
    );

    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Delete saved device 10.0.0.1:4403' }));
    expect(screen.queryByText('10.0.0.1:4403')).not.toBeInTheDocument();
    expect(screen.getByText('10.0.0.2:4403')).toBeInTheDocument();
  });

  it('shows Saved devices and transport controls after disconnecting a configured radio', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'mesh-client:connectionHistory:meshcore',
      JSON.stringify([
        {
          id: 'mc-tcp',
          lastUsedAt: 2000,
          type: 'http',
          httpAddress: '192.168.1.172:5000',
        },
      ]),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'http', httpAddress: '192.168.1.172:5000' }),
    );
    const onDisconnect = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'http',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={onDisconnect}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    // Connected view also shows Saved devices so the list is visible without disconnecting.
    expect(screen.getByText('Saved devices')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.172:5000')).toBeInTheDocument();
    const radio = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    await user.click(within(radio).getByRole('button', { name: 'Disconnect' }));
    expect(onDisconnect).toHaveBeenCalled();

    rerender(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={onDisconnect}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    expect(screen.getByText('Saved devices')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.172:5000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reconnect/i })).toBeInTheDocument();
    const radioAfter = screen.getByText('Radio Connection').closest<HTMLElement>('.bg-deep-black')!;
    expect(within(radioAfter).getByRole('button', { name: /^Connect$/i })).toBeInTheDocument();
    expect(within(radioAfter).getByRole('radio', { name: /TCP\/IP/i })).toBeInTheDocument();
  });

  it('upserts history when a second TCP host becomes configured', async () => {
    localStorage.setItem(
      'mesh-client:connectionHistory:meshtastic',
      JSON.stringify([
        {
          id: 'tcp-seed',
          lastUsedAt: 1000,
          type: 'tcp',
          httpAddress: '10.0.0.1:4403',
        },
      ]),
    );
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.0.0.2:4403' }),
    );
    const { rerender } = render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'connected',
          connectionType: 'tcp',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    rerender(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'configured',
          connectionType: 'tcp',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshtastic"
      />,
    );

    await waitFor(() => {
      const raw = localStorage.getItem('mesh-client:connectionHistory:meshtastic');
      expect(raw).toBeTruthy();
      const parsed = JSON.parse(raw!) as { httpAddress?: string }[];
      expect(parsed.map((e) => e.httpAddress)).toEqual(['10.0.0.2:4403', '10.0.0.1:4403']);
    });
  });
});

describe('ConnectionPanel MeshCore MQTT feeds', () => {
  const FEEDS_KEY = 'mesh-client:mqttFeeds:meshcore';

  const renderPanel = (mqttStatus: 'connected' | 'disconnected' = 'disconnected') =>
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus={mqttStatus}
        protocol="meshcore"
      />,
    );

  const advanced = (): HTMLDetailsElement => {
    const section = document.querySelector('[data-setting-anchor="connection.mqtt.meshcoreFeeds"]');
    if (!(section instanceof HTMLDetailsElement)) throw new Error('no Advanced section');
    return section;
  };

  /** The open settings editor of one broker, wherever it is on the card. */
  const editorOf = (name: string): HTMLDetailsElement | null =>
    screen.getByText(`Edit ${name} settings`).closest('details');

  const seededFeed = (index: number, enabled: boolean) => ({
    id: `feed-${index}`,
    name: `Feed ${index}`,
    preset: 'custom',
    enabled,
    settings: {
      server: `broker-${index}.local`,
      port: 1883,
      username: '',
      topicPrefix: 'meshcore/DEN',
      useWebSocket: false,
      tlsEnabled: false,
      meshcorePacketLoggerEnabled: true,
    },
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'custom');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        topicPrefix: 'meshcore/DEN',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
      }),
    );
    for (const key of [
      'mesh-client:migrated:meshcore-letsmesh-default-v1',
      'mesh-client:migrated:meshcore-topic-iata-v1',
      'mesh-client:migrated:colorado-mesh-port-443-v1',
      'mesh-client:migrated:meshcore-topic-iata-shape-v1',
      'mesh-client:coloradoMqttRegionAck-v1',
    ]) {
      localStorage.setItem(key, '1');
    }
    useMeshcoreMqttFeedStatusStore.getState().reset();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('keeps feeds out of the way in a closed Advanced section', () => {
    renderPanel();

    const chat = screen.getByRole('list', { name: 'Chat connection' });
    expect(within(chat).getAllByRole('listitem')).toHaveLength(1);
    expect(advanced().open).toBe(false);
    expect(advanced()).not.toContainElement(chat);
    expect(advanced()).toContainElement(screen.getByText('Add feed'));
    expect(screen.queryByRole('list', { name: 'Advanced: manual feeds' })).toBeNull();
  });

  it('opens Advanced by itself for someone who already has feeds', () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, false)] }));
    renderPanel();

    expect(advanced().open).toBe(true);
    const feeds = screen.getByRole('list', { name: 'Advanced: manual feeds' });
    expect(within(feeds).getByText('Feed 0')).toBeVisible();
    const chat = screen.getByRole('list', { name: 'Chat connection' });
    expect(within(chat).queryByText('Feed 0')).toBeNull();
  });

  it('edits a feed inside Advanced while the rest of the card stays on chat', async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    act(() => {
      useMeshcoreMqttFeedStatusStore
        .getState()
        .setStatus(MESHCORE_MQTT_CHAT_CONNECTION_ID, 'connected');
    });
    const user = userEvent.setup();
    renderPanel('connected');

    await user.click(screen.getByRole('button', { name: 'Edit Feed 0' }));
    expect(advanced()).toContainElement(screen.getByLabelText('Server'));
    expect(editorOf('mqtt-us-v1.letsmesh.net')?.open).toBe(false);
    expect(screen.getByTestId('mqtt-broker-summary')).toHaveTextContent(
      'mqtt-us-v1.letsmesh.net:443',
    );
    expect(screen.getByRole('group', { name: 'Link status' })).toHaveTextContent(
      'mqtt-us-v1.letsmesh.net:443',
    );

    await user.click(screen.getByRole('button', { name: 'Edit mqtt-us-v1.letsmesh.net' }));
    expect(advanced()).not.toContainElement(screen.getByLabelText('Server'));
    expect(screen.queryByText('Edit Feed 0 settings')).toBeNull();
  });

  it('opens a feed editor under its own row, and Edit closes it again', async () => {
    localStorage.setItem(
      FEEDS_KEY,
      JSON.stringify({ version: 1, feeds: [seededFeed(0, true), seededFeed(1, false)] }),
    );
    const user = userEvent.setup();
    renderPanel();
    const edit = screen.getByRole('button', { name: 'Edit Feed 0' });
    expect(edit).toHaveAttribute('aria-expanded', 'false');

    await user.click(edit);
    expect(edit).toHaveAttribute('aria-expanded', 'true');
    expect(edit.closest('li')).toContainElement(screen.getByLabelText('Server'));

    await user.click(screen.getByRole('button', { name: 'Edit Feed 1' }));
    expect(edit).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Server')).toHaveValue('broker-1.local');

    await user.click(screen.getByRole('button', { name: 'Edit Feed 1' }));
    expect(screen.queryByText('Edit Feed 1 settings')).toBeNull();
  });

  it('hands over from a feed to chat when the chat settings are opened by their bar', async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Edit Feed 0' }));
    expect(screen.getByLabelText('Server')).toHaveValue('broker-0.local');

    const bar = editorOf('mqtt-us-v1.letsmesh.net')!;
    await act(async () => {
      bar.open = true;
      await Promise.resolve();
      fireEvent(bar, new Event('toggle'));
    });
    expect(screen.getByLabelText('Server')).toHaveValue('mqtt-us-v1.letsmesh.net');
    expect(bar).toContainElement(screen.getByLabelText('Server'));
    // Same element, so keyboard focus on the bar survives.
    expect(bar.isConnected).toBe(true);
    expect(bar.open).toBe(true);
    expect(screen.queryByText('Edit Feed 0 settings')).toBeNull();
  });

  it('keeps the retry limits of chat and a feed apart', async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Edit Feed 0' }));

    const [chat, feed] = screen.getAllByLabelText<HTMLInputElement>('Max Retries');
    expect(advanced()).not.toContainElement(chat);
    expect(advanced()).toContainElement(feed);
    const [moreChat, moreFeed] = screen.getAllByRole('button', { name: 'Increase Max Retries' });
    const before = Number(chat.value);
    expect(Number(feed.value)).toBe(before);

    await user.click(moreChat);
    expect([Number(chat.value), Number(feed.value)]).toEqual([before + 1, before]);
    await user.click(moreFeed);
    await user.click(moreFeed);
    expect([Number(chat.value), Number(feed.value)]).toEqual([before + 1, before + 2]);
  });

  it('opens a closed Advanced to show why a feed failed', () => {
    let emit: Parameters<typeof window.electronAPI.mqtt.onError>[0] = () => {};
    vi.mocked(window.electronAPI.mqtt.onError).mockImplementation((cb) => {
      emit = cb;
      return () => {};
    });
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    renderPanel();
    advanced().open = false;
    const fail = () => {
      act(() => {
        emit({ error: 'connect ECONNREFUSED', protocol: 'meshcore', connectionId: 'feed-0' });
      });
    };
    fail();
    expect(advanced().open).toBe(true);
    expect(advanced()).toContainElement(screen.getByText(/^Feed 0: /));

    // The same failure again, on the next retry, does not undo closing it by hand.
    advanced().open = false;
    fail();
    expect(advanced().open).toBe(false);
  });

  it('takes the error away with the feed it was about', async () => {
    let emit: Parameters<typeof window.electronAPI.mqtt.onError>[0] = () => {};
    vi.mocked(window.electronAPI.mqtt.onError).mockImplementation((cb) => {
      emit = cb;
      return () => {};
    });
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    const user = userEvent.setup();
    renderPanel();
    act(() => {
      emit({ error: 'connect ECONNREFUSED', protocol: 'meshcore', connectionId: 'feed-0' });
    });
    expect(screen.getByText(/^Feed 0: /)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Delete Feed 0' }));
    expect(screen.queryByText(/^Feed 0: /)).toBeNull();
  });

  it('adds a feed without opening its editor', async () => {
    const user = userEvent.setup();
    renderPanel();

    expect(screen.getByRole('button', { name: 'Edit mqtt-us-v1.letsmesh.net' })).toBeVisible();

    await user.click(screen.getByText('Advanced: manual feeds'));
    await user.click(screen.getByRole('button', { name: 'Add feed' }));

    expect(screen.getByText('New broker')).toBeVisible();
    expect(editorOf('mqtt-us-v1.letsmesh.net')?.open).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Edit New broker' }));
    expect(editorOf('New broker')?.open).toBe(true);
    expect(screen.getByLabelText('Name')).toHaveValue('New broker');
    const preset = screen.getByRole('combobox', { name: 'Network Preset' });
    expect(within(preset).getAllByRole('option')).toHaveLength(11);

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Local analyzer');
    expect(screen.getByText('Local analyzer')).toBeInTheDocument();
  });

  it('exits the editor with Close or Done', async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();

    await user.click(screen.getByRole('button', { name: 'Edit mqtt-us-v1.letsmesh.net' }));
    expect(container.querySelector('details')?.open).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(container.querySelector('details')?.open).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Edit mqtt-us-v1.letsmesh.net' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(container.querySelector('details')?.open).toBe(false);
  });

  it('edits a feed while connected and offers Reconnect only after a change', async () => {
    localStorage.setItem(
      FEEDS_KEY,
      JSON.stringify({ version: 1, chatName: 'Home mesh', feeds: [seededFeed(0, true)] }),
    );
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-0', 'connected');
    });
    const user = userEvent.setup();
    renderPanel('connected');

    expect(screen.getByText('Home mesh')).toBeInTheDocument();
    expect(screen.getByText('Feed 0')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reconnect Feed 0$/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit Feed 0' }));
    expect(editorOf('Feed 0')?.open).toBe(true);
    const preset = screen.getByRole('combobox', { name: 'Network Preset' });
    expect(preset).toHaveValue('custom');
    expect(screen.getByLabelText('Server')).toHaveValue('broker-0.local');
    const row = within(screen.getByRole('list', { name: 'Advanced: manual feeds' }));
    expect(row.getByText('broker-0.local:1883', { exact: false })).toBeInTheDocument();
    expect(row.getByText('meshcore/DEN/meshcore/packets', { exact: false })).toBeInTheDocument();

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Denver analyzer');
    expect(screen.getByText('Denver analyzer')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Reconnect Denver analyzer$/i }),
    ).not.toBeInTheDocument();

    const server = screen.getByLabelText('Server');
    await user.clear(server);
    await user.type(server, 'analyzer.denver.local');
    expect(screen.getByRole('button', { name: 'Reconnect Denver analyzer' })).toBeVisible();
  });

  it('shows connect and disconnect per connection status', () => {
    localStorage.setItem(
      FEEDS_KEY,
      JSON.stringify({
        version: 1,
        chatName: 'Home mesh',
        feeds: [seededFeed(0, true), seededFeed(1, true)],
      }),
    );
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-0', 'connected');
      useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-1', 'disconnected');
    });
    renderPanel('connected');

    expect(screen.getByRole('button', { name: 'Disconnect Feed 0' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Connect Feed 0' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Feed 1' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Disconnect Feed 1' })).not.toBeInTheDocument();
  });

  it('blocks enabling a feed past the concurrent-connection cap', async () => {
    localStorage.setItem(
      FEEDS_KEY,
      JSON.stringify({
        version: 1,
        feeds: [
          ...Array.from({ length: MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS }, (_, i) =>
            seededFeed(i, true),
          ),
          seededFeed(MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS, false),
        ],
      }),
    );
    renderPanel();

    const toggle = screen.getByLabelText<HTMLInputElement>(
      `Connect Feed ${MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS} on launch`,
    );
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);

    expect(await screen.findByRole('status')).toHaveTextContent(
      `at most ${MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS} feeds connect at once`,
    );
    expect(toggle.checked).toBe(false);
  });

  it('names the chat entry after its preset instead of a hardcoded label', () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        topicPrefix: 'meshcore/DEN',
        port: 443,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
      }),
    );
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    renderPanel();
    const list = screen.getByRole('list', { name: 'Chat connection' });
    expect(within(list).getByText('Colorado Mesh')).toBeInTheDocument();
    expect(within(list).getByText('Chat')).toBeInTheDocument();
  });

  it('renames the chat connection', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Edit mqtt-us-v1.letsmesh.net' }));
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Colorado chat');
    expect(screen.getByText('Colorado chat')).toBeInTheDocument();
  });

  it('disconnects a feed on delete while status is disconnected', async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-0', 'disconnected');
    });
    vi.mocked(window.electronAPI.mqtt.disconnect).mockClear();
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Delete Feed 0' }));
    expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith('meshcore', 'feed-0');
    expect(screen.queryByText('Feed 0')).not.toBeInTheDocument();
  });

  it('deletes a feed', async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Delete Feed 0' }));
    expect(screen.queryByText('Feed 0')).not.toBeInTheDocument();
  });

  it('shows per-feed connection status from the status store', () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-0', 'connected');
    });
    renderPanel();
    expect(screen.getByText('Connected')).toBeInTheDocument();
  });

  describe('packet logger on the chat connection', () => {
    const LOGGER = { name: /^Packet logger/ };

    const openChatEditor = async (preset: string, logger: boolean) => {
      localStorage.setItem('mesh-client:mqttPreset:meshcore', preset);
      const saved = JSON.parse(
        localStorage.getItem('mesh-client:mqttSettings:meshcore') ?? '{}',
      ) as Record<string, unknown>;
      localStorage.setItem(
        'mesh-client:mqttSettings:meshcore',
        JSON.stringify({ ...saved, meshcorePacketLoggerEnabled: logger }),
      );
      localStorage.setItem(
        FEEDS_KEY,
        JSON.stringify({ version: 1, chatName: 'Home mesh', feeds: [] }),
      );
      const user = userEvent.setup();
      renderPanel();
      await user.click(screen.getByRole('button', { name: 'Edit Home mesh' }));
      return user;
    };

    it.each([...new Set(MESHCORE_OBSERVER_ANALYZERS.map(({ preset }) => preset))])(
      'points to the observer instead for %s, which the observer covers',
      async (preset) => {
        await openChatEditor(preset, false);
        expect(screen.queryByRole('checkbox', LOGGER)).toBeNull();
        const pointer = document.querySelector(
          '[data-setting-anchor="connection.mqtt.meshcorePacketLogger"]',
        );
        expect(pointer).toHaveTextContent(/turn on the Observer below/);
      },
    );

    it.each(['custom', 'ripple'])(
      'stays for %s, which the observer cannot reach',
      async (preset) => {
        const user = await openChatEditor(preset, false);
        const logger = screen.getByRole('checkbox', LOGGER);
        expect(logger).not.toBeChecked();
        expect(screen.queryByText(/turn on the Observer below/)).toBeNull();
        await user.click(logger);
        expect(screen.getByRole('checkbox', LOGGER)).toBeChecked();
      },
    );

    it('stays for someone who already uses it, also right after switching it off', async () => {
      const user = await openChatEditor('letsmesh', true);
      const logger = screen.getByRole('checkbox', LOGGER);
      expect(logger).toBeChecked();
      await user.click(logger);
      expect(screen.getByRole('checkbox', LOGGER)).not.toBeChecked();
      expect(screen.getByRole('checkbox', LOGGER)).toHaveFocus();
    });
  });

  it('offers the observer, off, for MeshCore only', () => {
    const { unmount } = renderPanel();
    expect(screen.getByRole('switch', { name: 'Observer' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    unmount();
    for (const protocol of ['meshtastic', 'meshcom'] as const) {
      const other = render(
        <ConnectionPanel
          state={disconnectedState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol={protocol}
        />,
      );
      expect(screen.queryByRole('switch', { name: 'Observer' })).toBeNull();
      other.unmount();
    }
  });

  it('leaves observer errors to the observer section', () => {
    let emit: Parameters<typeof window.electronAPI.mqtt.onError>[0] = () => {};
    vi.mocked(window.electronAPI.mqtt.onError).mockImplementation((cb) => {
      emit = cb;
      return () => {};
    });
    renderPanel();
    act(() => {
      emit({
        error: 'Connection refused: Not authorized',
        protocol: 'meshcore',
        connectionId: 'observer:waev',
      });
    });
    expect(screen.queryByText(/Unnamed feed/)).toBeNull();
    act(() => {
      emit({
        error: 'Connection refused: Not authorized',
        protocol: 'meshcore',
        connectionId: 'feed-9',
      });
    });
    expect(screen.getByText(/Unnamed feed/)).toBeInTheDocument();
  });

  it('shows the chat broker as connected only when chat is, not for an analyzer', () => {
    // `mqttStatus` covers every MeshCore broker, so an analyzer alone makes it connected.
    const chatHost = 'mqtt-us-v1.letsmesh.net';
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().setStatus('observer:meshmapper', 'connected');
    });
    renderPanel('connected');
    const tiles = screen.getByRole('group', { name: 'Link status' });
    expect(screen.getByRole('button', { name: `Connect ${chatHost}` })).toBeInTheDocument();
    expect(tiles).not.toHaveTextContent(chatHost);

    act(() => {
      useMeshcoreMqttFeedStatusStore
        .getState()
        .setStatus(MESHCORE_MQTT_CHAT_CONNECTION_ID, 'connected');
    });
    expect(screen.getByRole('button', { name: `Disconnect ${chatHost}` })).toBeInTheDocument();
    expect(tiles).toHaveTextContent(`${chatHost}:443`);
  });

  it('turns the observer off with Disconnect all, not with a single feed', async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify({ version: 1, feeds: [seededFeed(0, true)] }));
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/DEN',
      analyzers: ['waev'],
    });
    act(() => {
      useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-0', 'connected');
    });
    const user = userEvent.setup();
    renderPanel('connected');
    await user.click(screen.getByRole('button', { name: 'Disconnect Feed 0' }));
    expect(loadMeshcoreObserverSettings().enabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Disconnect all' }));
    expect(loadMeshcoreObserverSettings()).toEqual({
      enabled: false,
      topicPrefix: 'meshcore/DEN',
      analyzers: ['waev'],
    });
    expect(screen.getByRole('switch', { name: 'Observer' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('lets the user delete the MeshCore chat broker (e.g. Colorado Mesh) and add one back later', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        topicPrefix: 'meshcore/DEN',
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        autoLaunch: false,
      }),
    );
    const user = userEvent.setup();
    renderPanel();

    const chatList = screen.getByRole('list', { name: 'Chat connection' });
    expect(within(chatList).getByText('Colorado Mesh')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete Colorado Mesh' }));

    expect(await screen.findByText(/No chat broker configured/i)).toBeInTheDocument();
    expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith(
      'meshcore',
      MESHCORE_MQTT_CHAT_CONNECTION_ID,
    );
    expect(screen.queryByRole('button', { name: 'Delete Colorado Mesh' })).toBeNull();
    expect(screen.queryByTestId('mqtt-broker-summary')).toBeNull();
    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('custom');
    expect(
      (
        JSON.parse(localStorage.getItem('mesh-client:mqttSettings:meshcore') ?? '{}') as {
          server?: string;
        }
      ).server,
    ).toBe('');

    // Observer remains available and usable without a chat broker.
    expect(screen.getByRole('switch', { name: 'Observer' })).toBeInTheDocument();

    // Clicking "Add chat broker" opens the editor so a broker can be configured again.
    await user.click(screen.getByRole('button', { name: 'Add chat broker' }));
    expect(screen.getByLabelText('Server')).toBeInTheDocument();
  });

  it('keeps the MeshCore chat broker visible and shows an error when disconnect or persistence fails during deletion', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        topicPrefix: 'meshcore/DEN',
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        autoLaunch: true,
      }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();
    renderPanel();

    vi.mocked(window.electronAPI.mqtt.disconnect).mockRejectedValueOnce(new Error('IPC busy'));
    await user.click(screen.getByRole('button', { name: 'Delete Colorado Mesh' }));
    expect(await screen.findByText(/IPC busy/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Colorado Mesh' })).toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('coloradomesh');

    vi.mocked(window.electronAPI.secureSecrets.set).mockRejectedValueOnce(
      new Error('keyring locked'),
    );
    await user.click(screen.getByRole('button', { name: 'Delete Colorado Mesh' }));
    expect(await screen.findByText(/Could not save broker settings/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Colorado Mesh' })).toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:mqttPreset:meshcore')).toBe('coloradomesh');
    warn.mockRestore();
  });

  it('warns inside the Colorado Mesh chat editor when an unsupported Area IATA is selected', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem('mesh-client:coloradoMqttRegionAck-v1', '1');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        topicPrefix: 'meshcore/WBU',
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
        autoLaunch: false,
      }),
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('button', { name: 'Edit Colorado Mesh' }));
    expect(screen.getByText(/WBU is rejected by the broker/i)).toBeInTheDocument();
  });
});

describe('ConnectionPanel serial held-by-other banner', () => {
  const lastConnKey = 'mesh-client:lastConnection:meshcore';

  afterEach(() => {
    registerMeshtasticSerialDisconnectTarget(null);
    localStorage.removeItem(lastConnKey);
  });

  it('shows USB hold hint while MeshCore is Connecting on serial when Meshtastic holds USB', async () => {
    localStorage.setItem(
      lastConnKey,
      JSON.stringify({ type: 'serial', serialPortId: 'wio-port-1' }),
    );
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () => true,
      onDisconnected: vi.fn(),
    });
    // Same @/ module graph ConnectionPanel uses — relative ../lib can be a duplicate instance.
    expect(listAnyInAppSerialHolders('meshcore')).toEqual(['meshtastic']);

    render(
      <ConnectionPanel
        state={{
          ...disconnectedState,
          status: 'connecting',
          connectionType: 'serial',
        }}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcore"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/still has a USB serial connection in Mesh Client/i),
      ).toBeInTheDocument();
    });
  });
});

describe('ConnectionPanel protocol keep-alive (LoRa <-> Reticulum)', () => {
  it('keeps LoRa Connection and ReticulumStackPanel mounted as hidden siblings across MC <-> RN switches', () => {
    const baseProps = {
      state: disconnectedState,
      onConnect: vi.fn().mockResolvedValue(undefined),
      onAutoConnect: vi.fn().mockResolvedValue(undefined),
      onDisconnect: vi.fn().mockResolvedValue(undefined),
      mqttStatus: 'disconnected' as const,
      isActive: true,
    };

    const { container, rerender } = render(<ConnectionPanel {...baseProps} protocol="meshcore" />);

    const loraHeading = screen.getByText('Radio Connection');
    expect(loraHeading).toBeVisible();
    expect(container.querySelectorAll('[data-panel-anchor="Connection"]')).toHaveLength(1);

    // Switch to Reticulum while Connection tab is active: LoRa stays mounted (hidden), RN mounts.
    rerender(<ConnectionPanel {...baseProps} protocol="reticulum" />);
    expect(screen.getByText('Radio Connection')).toBe(loraHeading);
    expect(loraHeading).not.toBeVisible();
    expect(container.querySelectorAll('[data-panel-anchor="Connection"]')).toHaveLength(1);

    const rnAnchor = container.querySelector('[data-panel-anchor="Connection"]');
    expect(rnAnchor).not.toBeNull();

    // Switch back to MeshCore: same LoRa DOM node becomes visible again and RN stays mounted (hidden).
    rerender(<ConnectionPanel {...baseProps} protocol="meshcore" />);
    expect(screen.getByText('Radio Connection')).toBe(loraHeading);
    expect(loraHeading).toBeVisible();
    expect(container.contains(rnAnchor)).toBe(true);
    expect(rnAnchor).toHaveAttribute('hidden');
    expect(container.querySelectorAll('[data-panel-anchor="Connection"]')).toHaveLength(1);
  });

  it('defers mounting ReticulumStackPanel when switching to Reticulum while Connection panel is inactive', () => {
    const baseProps = {
      state: disconnectedState,
      onConnect: vi.fn().mockResolvedValue(undefined),
      onAutoConnect: vi.fn().mockResolvedValue(undefined),
      onDisconnect: vi.fn().mockResolvedValue(undefined),
      mqttStatus: 'disconnected' as const,
      isActive: false,
    };

    const { container, rerender } = render(<ConnectionPanel {...baseProps} protocol="meshcore" />);
    const loraHeading = screen.getByText('Radio Connection');

    // Switching to Reticulum while on Chat/Peers/Map must hide LoRa without mounting ReticulumStackPanel.
    rerender(<ConnectionPanel {...baseProps} protocol="reticulum" isActive={false} />);
    expect(screen.getByText('Radio Connection')).toBe(loraHeading);
    expect(container.querySelectorAll('[data-panel-anchor="Connection"]')).toHaveLength(0);

    // Visiting Reticulum Connection (isActive=true) mounts ReticulumStackPanel on demand.
    rerender(<ConnectionPanel {...baseProps} protocol="reticulum" isActive />);
    expect(container.querySelectorAll('[data-panel-anchor="Connection"]')).toHaveLength(1);
  });
});

describe('ConnectionPanel serial DTR/RTS deassert toggle (#1651)', () => {
  const baseProps = {
    state: disconnectedState,
    onConnect: vi.fn().mockResolvedValue(undefined),
    onAutoConnect: vi.fn().mockResolvedValue(undefined),
    onDisconnect: vi.fn().mockResolvedValue(undefined),
    mqttStatus: 'disconnected' as const,
  };
  const TOGGLE_NAME = /Release DTR\/RTS after opening USB serial/i;

  afterEach(() => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    localStorage.removeItem('mesh-client:serialDeassertControlLines');
  });

  async function selectUsbSerial(user: ReturnType<typeof userEvent.setup>) {
    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    await user.click(within(radioCard as HTMLElement).getByRole('radio', { name: /USB Serial/i }));
  }

  it.each(['linux', 'darwin'] as const)('is hidden on %s', async (platform) => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
    const user = userEvent.setup();
    render(<ConnectionPanel {...baseProps} protocol="meshcore" />);
    await selectUsbSerial(user);
    expect(screen.queryByRole('checkbox', { name: TOGGLE_NAME })).not.toBeInTheDocument();
  });

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'is shown on win32 for USB serial (%s), default on, and persists off',
    async (protocol) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
      const user = userEvent.setup();
      render(<ConnectionPanel {...baseProps} protocol={protocol} />);
      expect(screen.queryByRole('checkbox', { name: TOGGLE_NAME })).not.toBeInTheDocument();
      await selectUsbSerial(user);
      const toggle = screen.getByRole('checkbox', { name: TOGGLE_NAME });
      expect(toggle).toBeChecked();
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
      expect(localStorage.getItem('mesh-client:serialDeassertControlLines')).toBe('0');
    },
  );

  it('keeps the checkbox checked when saving the preference fails', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    const user = userEvent.setup();
    render(<ConnectionPanel {...baseProps} protocol="meshcore" />);
    await selectUsbSerial(user);
    const toggle = screen.getByRole('checkbox', { name: TOGGLE_NAME });
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      await user.click(toggle);
      expect(toggle).toBeChecked();
    } finally {
      setItem.mockRestore();
      debug.mockRestore();
    }
    expect(localStorage.getItem('mesh-client:serialDeassertControlLines')).toBeNull();
  });
});

describe('ConnectionPanel sibling-port troubleshooter action', () => {
  const panelProps = {
    state: disconnectedState,
    onConnect: vi.fn().mockResolvedValue(undefined),
    onAutoConnect: vi.fn().mockResolvedValue(undefined),
    onDisconnect: vi.fn().mockResolvedValue(undefined),
    mqttStatus: 'disconnected' as const,
  };

  it('applies the saved MeshCore host, not the host typed in the form', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshcore',
      JSON.stringify({ type: 'http', httpAddress: '10.1.2.3:5000' }),
    );
    render(<ConnectionPanel {...panelProps} protocol="meshcore" />);
    const host = await screen.findByRole('textbox', { name: 'Host' });
    expect(host).toHaveValue('10.1.2.3');
    fireEvent.change(host, { target: { value: '9.9.9.9' } });
    act(() => {
      void useTroubleshooterActionsStore
        .getState()
        .byProtocol.meshcore?.switch_to_sibling_port?.('4403');
    });
    expect(host).toHaveValue('10.1.2.3');
    expect(document.getElementById('connection-meshcore-tcp-port')).toHaveValue(4403);
  });

  it('applies the saved Meshtastic host when the form is editing a different address', async () => {
    localStorage.setItem(
      'mesh-client:lastConnection:meshtastic',
      JSON.stringify({ type: 'tcp', httpAddress: '10.1.2.3:4403' }),
    );
    render(<ConnectionPanel {...panelProps} protocol="meshtastic" />);
    const tcp = await screen.findByRole('textbox', { name: /device address/i });
    fireEvent.change(tcp, { target: { value: '9.9.9.9:4403' } });
    act(() => {
      void useTroubleshooterActionsStore
        .getState()
        .byProtocol.meshtastic?.switch_to_sibling_port?.('80');
    });
    expect(screen.getByRole('textbox', { name: /device address/i })).toHaveValue('10.1.2.3');
  });
});

describe('ConnectionPanel MQTT layout order', () => {
  function renderMqttPanel(
    protocol: MeshProtocol,
    mqttStatus: 'connected' | 'connecting' | 'disconnected' = 'disconnected',
  ) {
    return render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={vi.fn().mockResolvedValue(undefined)}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus={mqttStatus}
        protocol={protocol}
      />,
    );
  }

  function mqttAnchor(name: string): Element | null {
    return document.querySelector(`[data-setting-anchor="${name}"]`);
  }

  function expectBefore(first: Element | null, second: Element | null): void {
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first!.compareDocumentPosition(second!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }

  it('orders Meshtastic as brokers → summary → fields → options when idle', () => {
    renderMqttPanel('meshtastic');
    const summary = screen.getByTestId('mqtt-broker-summary');
    expectBefore(
      mqttAnchor('connection.mqtt.meshtasticPreset'),
      mqttAnchor('connection.mqtt.meshtasticFeeds'),
    );
    expectBefore(mqttAnchor('connection.mqtt.meshtasticFeeds'), summary);
    expectBefore(summary, mqttAnchor('connection.mqtt.server'));
    expectBefore(mqttAnchor('connection.mqtt.server'), mqttAnchor('connection.mqtt.maxRetries'));
    // The chart stays hidden until a session exists.
    expect(mqttAnchor('connection.mqtt.protocolRate')).toBeNull();
  });

  it('lists the Meshtastic primary broker as a Chat row in the broker list', () => {
    localStorage.clear();
    renderMqttPanel('meshtastic');
    const brokers = screen.getByRole('list', { name: 'Brokers' });

    expect(within(brokers).getByText('Chat')).toBeInTheDocument();
    expect(within(brokers).getByText('Official')).toBeInTheDocument();
    expect(
      within(brokers).getByText('mqtt.meshtastic.org:1883', { exact: false }),
    ).toBeInTheDocument();
  });

  it('connects the Meshtastic primary broker from its broker row', async () => {
    localStorage.clear();
    vi.mocked(window.electronAPI.mqtt.connect).mockClear();
    const user = userEvent.setup();
    renderMqttPanel('meshtastic');
    const brokers = screen.getByRole('list', { name: 'Brokers' });

    await user.click(within(brokers).getByRole('button', { name: 'Connect Official' }));

    await waitFor(() => {
      expect(window.electronAPI.mqtt.connect).toHaveBeenCalledWith(
        expect.objectContaining({
          server: 'mqtt.meshtastic.org',
          port: 1883,
          mqttTransportProtocol: 'meshtastic',
        }),
      );
    });
  });

  it('orders MeshCore as chat → summary → editor → options → observer → feeds when idle', () => {
    renderMqttPanel('meshcore');
    const summary = screen.getByTestId('mqtt-broker-summary');
    expectBefore(mqttAnchor('connection.mqtt.meshcoreChat'), summary);
    expectBefore(
      mqttAnchor('connection.mqtt.meshcoreObserver'),
      mqttAnchor('connection.mqtt.meshcoreFeeds'),
    );
    expectBefore(summary, mqttAnchor('connection.mqtt.meshcoreFeedName'));
    // Between the chat row and its editor, the chat broker's settings read as the observer's.
    expectBefore(
      mqttAnchor('connection.mqtt.maxRetries'),
      mqttAnchor('connection.mqtt.meshcoreObserver'),
    );
  });

  it('orders MeshCom as brokers → summary → fields when idle', () => {
    renderMqttPanel('meshcom');
    const summary = screen.getByTestId('mqtt-broker-summary');
    expectBefore(mqttAnchor('connection.mqtt.meshcomProfiles'), summary);
    expectBefore(summary, mqttAnchor('connection.mqtt.server'));
  });

  it('puts the chart first and omits primary fields on a live Meshtastic session', () => {
    renderMqttPanel('meshtastic', 'connected');
    const chart = mqttAnchor('connection.mqtt.protocolRate');
    const summary = screen.getByTestId('mqtt-broker-summary');
    expectBefore(chart, mqttAnchor('connection.mqtt.meshtasticFeeds'));
    expectBefore(mqttAnchor('connection.mqtt.meshtasticFeeds'), summary);
    expect(mqttAnchor('connection.mqtt.server')).toBeNull();
  });

  it('puts the chart before the MeshCore chat connection on a live session', () => {
    renderMqttPanel('meshcore', 'connected');
    const summary = screen.getByTestId('mqtt-broker-summary');
    expectBefore(
      mqttAnchor('connection.mqtt.protocolRate'),
      mqttAnchor('connection.mqtt.meshcoreChat'),
    );
    expectBefore(mqttAnchor('connection.mqtt.meshcoreChat'), summary);
  });

  it('does not render an empty connection-hints notice for MeshCom', () => {
    renderMqttPanel('meshcom');
    expect(screen.queryByTestId('connection-hints')).toBeNull();
  });

  it('keeps connection hints for Meshtastic', () => {
    renderMqttPanel('meshtastic');
    expect(screen.getByTestId('connection-hints')).toBeInTheDocument();
  });

  it('shows the MeshCom country/license hint while connecting', async () => {
    const user = userEvent.setup();
    let resolveConnect!: () => void;
    const onConnect = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve;
        }),
    );
    render(
      <ConnectionPanel
        state={disconnectedState}
        onConnect={onConnect}
        onAutoConnect={vi.fn().mockResolvedValue(undefined)}
        onDisconnect={vi.fn().mockResolvedValue(undefined)}
        mqttStatus="disconnected"
        protocol="meshcom"
      />,
    );

    const radioCard = screen.getByText('Radio Connection').closest('.bg-deep-black');
    expect(radioCard).toBeTruthy();
    await user.click(within(radioCard as HTMLElement).getByRole('radio', { name: /udp/i }));
    await user.type(
      within(radioCard as HTMLElement).getByLabelText(/device address/i),
      '192.168.1.50',
    );
    await user.click(within(radioCard as HTMLElement).getByRole('button', { name: 'Connect' }));

    expect(screen.getByText(/MeshCom uses ham-band LoRa/)).toBeInTheDocument();
    resolveConnect();
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalled();
    });
  });
});
