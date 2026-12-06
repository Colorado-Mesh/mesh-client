import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithToast } from '../lib/testRenderHelpers';
import { MESHTASTIC_MODULE_APPLY_TIMEOUT_MS } from '../lib/timeConstants';
import ModulePanel from './ModulePanel';
import { ToastProvider } from './Toast';

const baseProps = {
  moduleConfigs: {
    telemetry: {
      deviceUpdateInterval: 1800,
      environmentUpdateInterval: 1800,
      environmentMeasurementEnabled: false,
      powerMeasurementEnabled: false,
      airQualityEnabled: false,
    },
  } as Record<string, unknown>,
  onSetModuleConfig: vi.fn().mockResolvedValue(undefined),
  onSetCannedMessages: vi.fn().mockResolvedValue(undefined),
  onCommit: vi.fn().mockResolvedValue(undefined),
  isConnected: true,
};

describe('ModulePanel', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows connect banner when disconnected', () => {
    renderWithToast(<ModulePanel {...baseProps} isConnected={false} />);
    expect(
      screen.getByText('Connect to a device to modify module configuration.'),
    ).toBeInTheDocument();
  });

  it('shows waiting banner when connected but module config is empty', () => {
    renderWithToast(<ModulePanel {...baseProps} moduleConfigs={{}} />);
    expect(screen.getByText('Waiting for module config from device…')).toBeInTheDocument();
  });

  it('disables telemetry apply until module slice is hydrated', async () => {
    const user = userEvent.setup();
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          telemetry: {},
        }}
      />,
    );

    const telemetryDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Telemetry Module';
    });
    expect(telemetryDetails).toBeDefined();
    await user.click(telemetryDetails!.querySelector('summary')!);

    expect(
      screen.getByText('Waiting for Telemetry Module settings from the device…'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Telemetry Module' })).toBeDisabled();
  });

  it('applies telemetry module with updated device interval and preserves hidden fields', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
            healthMeasurementEnabled: true,
            powerUpdateInterval: 900,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const telemetryDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Telemetry Module';
    });
    expect(telemetryDetails).toBeDefined();
    const detailsEl = telemetryDetails!;
    await user.click(detailsEl.querySelector('summary')!);

    const deviceTelemetrySwitch = detailsEl.querySelector('[role="switch"]');
    expect(deviceTelemetrySwitch).toBeTruthy();
    await user.click(deviceTelemetrySwitch!);

    const numberInputs = detailsEl.querySelectorAll('input[type="number"]:not([disabled])');
    expect(numberInputs.length).toBeGreaterThanOrEqual(1);
    const intervalInput = numberInputs[0];
    expect(intervalInput).toBeInstanceOf(HTMLInputElement);

    await user.clear(intervalInput);
    await user.type(intervalInput, '3600');

    await user.click(screen.getByRole('button', { name: 'Apply Telemetry Module' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'telemetry',
          value: expect.objectContaining({
            deviceUpdateInterval: 3600,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
            healthMeasurementEnabled: true,
            powerUpdateInterval: 900,
          }),
        },
      });
      expect(onCommit).toHaveBeenCalled();
    });
  });

  it('unlocks global Apply lock when the radio disconnects mid-apply', async () => {
    const user = userEvent.setup();
    let resolveSet: (() => void) | undefined;
    const onSetModuleConfig = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSet = resolve;
        }),
    );
    const onCommit = vi.fn().mockResolvedValue(undefined);

    const { rerender } = renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
          },
          neighborInfo: {
            enabled: false,
            updateInterval: 900,
            transmitOverLora: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const telemetryDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Telemetry Module';
    });
    expect(telemetryDetails).toBeDefined();
    await user.click(telemetryDetails!.querySelector('summary')!);
    await user.click(screen.getByRole('button', { name: 'Apply Telemetry Module' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalled();
    });

    const neighborDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Neighbor Info Module';
    });
    expect(neighborDetails).toBeDefined();
    await user.click(neighborDetails!.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Apply Neighbor Info Module' })).toBeDisabled();

    rerender(
      <ModulePanel
        {...baseProps}
        isConnected={false}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
          },
          neighborInfo: {
            enabled: false,
            updateInterval: 900,
            transmitOverLora: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    rerender(
      <ModulePanel
        {...baseProps}
        isConnected={true}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
          },
          neighborInfo: {
            enabled: false,
            updateInterval: 900,
            transmitOverLora: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Apply Neighbor Info Module' })).not.toBeDisabled();
    });

    resolveSet?.();
  });

  it('times out a hung setModuleConfig and unlocks Apply while still connected', async () => {
    vi.useFakeTimers();
    const onSetModuleConfig = vi.fn(() => new Promise<void>(() => {}));
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
          },
          neighborInfo: {
            enabled: false,
            updateInterval: 900,
            transmitOverLora: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const telemetryDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Telemetry Module';
    });
    expect(telemetryDetails).toBeDefined();
    fireEvent.click(telemetryDetails!.querySelector('summary')!);
    fireEvent.click(screen.getByRole('button', { name: 'Apply Telemetry Module' }));
    expect(onSetModuleConfig).toHaveBeenCalled();

    const neighborDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Neighbor Info Module';
    });
    expect(neighborDetails).toBeDefined();
    fireEvent.click(neighborDetails!.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Apply Neighbor Info Module' })).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MESHTASTIC_MODULE_APPLY_TIMEOUT_MS);
    });

    expect(screen.getByText(/The device did not respond in time/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Neighbor Info Module' })).not.toBeDisabled();
  });

  it('does not treat last-known-only modules as Apply-ready', async () => {
    const user = userEvent.setup();
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
          },
          tak: { team: 1, role: 2 },
        }}
        liveModuleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
            environmentMeasurementEnabled: false,
            powerMeasurementEnabled: false,
            airQualityEnabled: false,
          },
        }}
      />,
    );

    expect(screen.getByText('TAK Module')).toBeInTheDocument();
    const takDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'TAK Module';
    });
    expect(takDetails).toBeDefined();
    await user.click(takDetails!.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Apply TAK Module' })).toBeDisabled();
    expect(
      screen.getByText(/Waiting for TAK Module settings from the device/i),
    ).toBeInTheDocument();
  });

  it('preserves isServer and uses records field for Store & Forward apply', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          storeForward: {
            enabled: true,
            isServer: true,
            records: 100,
            heartbeat: true,
            historyReturnMax: 25,
            historyReturnWindow: 7200,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const sfDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Store & Forward Module';
    });
    expect(sfDetails).toBeDefined();
    await user.click(sfDetails!.querySelector('summary')!);
    await user.click(screen.getByRole('button', { name: 'Apply Store & Forward Module' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'storeForward',
          value: expect.objectContaining({
            enabled: true,
            isServer: true,
            records: 100,
            heartbeat: true,
          }),
        },
      });
    });
  });

  it('blocks serial apply when console override is on but device mode is unset', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          serial: {
            enabled: false,
            echo: true,
            baud: 115200,
            mode: 0,
            overrideConsoleSerialPort: true,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );

    const serialDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Serial Module';
    });
    expect(serialDetails).toBeDefined();
    await user.click(serialDetails!.querySelector('summary')!);
    await user.click(serialDetails!.querySelector('[role="switch"]')!);
    await user.click(screen.getByRole('button', { name: 'Apply Serial Module' }));

    expect(onSetModuleConfig).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(
        screen.getByText(
          'Serial console override is only supported in NMEA, CalTopo, and MeshSolar config modes. Pick one of those modes, or turn console override off.',
        ),
      ).toBeInTheDocument();
    });
  });

  it('preserves serial overrideConsoleSerialPort and mode from device on apply', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          serial: {
            enabled: false,
            echo: true,
            baud: 115200,
            mode: 4,
            overrideConsoleSerialPort: true,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const serialDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Serial Module';
    });
    expect(serialDetails).toBeDefined();
    await user.click(serialDetails!.querySelector('summary')!);

    const enableSwitch = serialDetails!.querySelector('[role="switch"]');
    await user.click(enableSwitch!);
    await user.click(screen.getByRole('button', { name: 'Apply Serial Module' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'serial',
          value: expect.objectContaining({
            enabled: true,
            echo: true,
            baud: 115200,
            mode: 4,
            overrideConsoleSerialPort: true,
          }),
        },
      });
    });
  });

  it('shows unsupported note when serial mode is LOG', async () => {
    const user = userEvent.setup();

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          serial: {
            enabled: true,
            echo: false,
            baud: 115200,
            mode: 9,
            overrideConsoleSerialPort: false,
          },
        }}
      />,
    );

    const serialDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Serial Module';
    });
    expect(serialDetails).toBeDefined();
    await user.click(serialDetails!.querySelector('summary')!);

    const note = screen.getByRole('note');
    expect(note).toHaveTextContent(
      /Meshtastic firmware currently does not emit serial output in this mode/i,
    );
  });

  it('hides unsupported note when serial mode is NMEA', async () => {
    const user = userEvent.setup();

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          serial: {
            enabled: true,
            echo: false,
            baud: 115200,
            mode: 4,
            overrideConsoleSerialPort: false,
          },
        }}
      />,
    );

    const serialDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Serial Module';
    });
    expect(serialDetails).toBeDefined();
    await user.click(serialDetails!.querySelector('summary')!);

    expect(
      screen.queryByText(/Meshtastic firmware currently does not emit serial output in this mode/i),
    ).not.toBeInTheDocument();
  });

  it('applies refreshed serial mode and console override after post-mount sync', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    const { rerender } = renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          serial: {
            enabled: true,
            echo: true,
            baud: 115200,
            mode: 2,
            overrideConsoleSerialPort: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const serialDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Serial Module';
    });
    expect(serialDetails).toBeDefined();
    await user.click(serialDetails!.querySelector('summary')!);

    // Keep ToastProvider as the root so ModulePanel updates in place (sync path), not remount.
    rerender(
      <ToastProvider>
        <ModulePanel
          {...baseProps}
          moduleConfigs={{
            ...baseProps.moduleConfigs,
            serial: {
              enabled: true,
              echo: true,
              baud: 115200,
              mode: 4,
              overrideConsoleSerialPort: true,
            },
          }}
          onSetModuleConfig={onSetModuleConfig}
          onCommit={onCommit}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Apply Serial Module' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'serial',
          value: expect.objectContaining({
            enabled: true,
            echo: true,
            baud: 115200,
            mode: 4,
            overrideConsoleSerialPort: true,
          }),
        },
      });
    });
  });

  it('shows LOG unsupported note after serial mode 9 arrives post-mount', async () => {
    const user = userEvent.setup();

    const { rerender } = renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          serial: {
            enabled: true,
            echo: false,
            baud: 115200,
            mode: 4,
            overrideConsoleSerialPort: false,
          },
        }}
      />,
    );

    const serialDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Serial Module';
    });
    expect(serialDetails).toBeDefined();
    await user.click(serialDetails!.querySelector('summary')!);
    expect(
      screen.queryByText(/Meshtastic firmware currently does not emit serial output in this mode/i),
    ).not.toBeInTheDocument();

    // Keep ToastProvider as the root so ModulePanel updates in place (sync path), not remount.
    rerender(
      <ToastProvider>
        <ModulePanel
          {...baseProps}
          moduleConfigs={{
            ...baseProps.moduleConfigs,
            serial: {
              enabled: true,
              echo: false,
              baud: 115200,
              mode: 9,
              overrideConsoleSerialPort: false,
            },
          }}
        />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('note')).toHaveTextContent(
        /Meshtastic firmware currently does not emit serial output in this mode/i,
      );
    });
  });

  it('shows readable message for routing BAD_REQUEST from device', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockRejectedValue({ id: 1, error: 32 });

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          mqtt: { enabled: false, address: 'mqtt.example.com' },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );

    const mqttDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'MQTT Relay (Device-Side)';
    });
    expect(mqttDetails).toBeDefined();
    await user.click(mqttDetails!.querySelector('summary')!);
    await user.click(screen.getByRole('button', { name: 'Apply MQTT Relay (Device-Side)' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Failed: The device rejected this configuration (invalid or unsupported settings).',
        ),
      ).toBeInTheDocument();
    });
  });

  it("fills Liam's map uplink settings into the MQTT relay form and applies them", async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          mqtt: { enabled: false, address: '', jsonEnabled: true, tlsEnabled: true },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );
    const mqttDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'MQTT Relay (Device-Side)';
    });
    expect(mqttDetails).toBeDefined();
    await user.click(mqttDetails!.querySelector('summary')!);
    await user.click(
      screen.getByRole('button', { name: "Fill MQTT relay fields with Liam's map settings" }),
    );
    expect(onSetModuleConfig).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Apply MQTT Relay (Device-Side)' }));
    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'mqtt',
          value: expect.objectContaining({
            enabled: true,
            address: 'mqtt.meshtastic.liamcottle.net',
            username: 'uplink',
            password: 'uplink',
            encryptionEnabled: true,
            jsonEnabled: false,
            tlsEnabled: false,
          }),
        },
      });
    });
  });

  it('requires MQTT broker address when enabling relay', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn();

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          mqtt: { enabled: false, address: '' },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );

    const mqttDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'MQTT Relay (Device-Side)';
    });
    expect(mqttDetails).toBeDefined();
    await user.click(mqttDetails!.querySelector('summary')!);

    const enableSwitch = mqttDetails!.querySelector('[role="switch"]');
    expect(enableSwitch).toBeTruthy();
    await user.click(enableSwitch!);

    await user.click(screen.getByRole('button', { name: 'Apply MQTT Relay (Device-Side)' }));

    expect(onSetModuleConfig).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(
        screen.getByText('Enter an MQTT broker address before enabling device-side MQTT relay.'),
      ).toBeInTheDocument();
    });
  });

  it('renders Remote Hardware section when remoteHardware config is present', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          remoteHardware: {
            enabled: false,
            allowUndefinedPinAccess: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    // Section should be present when remoteHardware key exists
    const rhDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Remote Hardware';
    });
    expect(rhDetails).toBeDefined();
    await user.click(rhDetails!.querySelector('summary')!);

    // Enable toggle should be present
    const switches = rhDetails!.querySelectorAll('[role="switch"]');
    expect(switches.length).toBeGreaterThanOrEqual(1);

    // Apply button exists and is enabled
    const applyBtn = screen.getByRole('button', { name: 'Apply Remote Hardware' });
    expect(applyBtn).not.toBeDisabled();
  });

  it('applies Remote Hardware config with enabled + allowUndefinedPinAccess', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          remoteHardware: {
            enabled: false,
            allowUndefinedPinAccess: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
        onCommit={onCommit}
      />,
    );

    const rhDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Remote Hardware';
    });
    expect(rhDetails).toBeDefined();
    await user.click(rhDetails!.querySelector('summary')!);

    const switches = rhDetails!.querySelectorAll('[role="switch"]');
    await user.click(switches[0]);
    await user.click(screen.getByRole('button', { name: 'Enable' }));

    await user.click(screen.getByRole('button', { name: 'Apply Remote Hardware' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'remoteHardware',
          value: expect.objectContaining({
            enabled: true,
            allowUndefinedPinAccess: false,
          }),
        },
      });
      expect(onCommit).toHaveBeenCalled();
    });
  });

  it('does not render Remote Hardware section when remoteHardware config is absent', () => {
    renderWithToast(<ModulePanel {...baseProps} />);

    const rhDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Remote Hardware';
    });
    expect(rhDetails).toBeUndefined();
  });

  it('does not render Telemetry Module section when telemetry config is absent', () => {
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          mqtt: { enabled: false, address: '' },
        }}
      />,
    );

    const telDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Telemetry Module';
    });
    expect(telDetails).toBeUndefined();
  });

  it('applies allowUndefinedPinAccess when both remote hardware toggles are enabled', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          remoteHardware: {
            enabled: false,
            allowUndefinedPinAccess: false,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );

    const rhDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Remote Hardware';
    });
    expect(rhDetails).toBeDefined();
    await user.click(rhDetails!.querySelector('summary')!);

    const switches = rhDetails!.querySelectorAll('[role="switch"]');
    await user.click(switches[0]);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await user.click(switches[1]);
    await user.click(screen.getByRole('button', { name: 'Allow undefined pins' }));
    await user.click(screen.getByRole('button', { name: 'Apply Remote Hardware' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'remoteHardware',
          value: expect.objectContaining({
            enabled: true,
            allowUndefinedPinAccess: true,
          }),
        },
      });
    });
  });

  it('requires confirmation before enabling remote hardware module', async () => {
    const user = userEvent.setup();

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          remoteHardware: { enabled: false, allowUndefinedPinAccess: false },
        }}
      />,
    );

    const rhDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Remote Hardware';
    });
    await user.click(rhDetails!.querySelector('summary')!);
    await user.click(rhDetails!.querySelectorAll('[role="switch"]')[0]);

    expect(
      screen.getByRole('alertdialog', { name: 'Enable Remote Hardware?' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    expect(rhDetails!.querySelectorAll('[role="switch"]')[0]).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('clears allowUndefinedPinAccess in apply payload when module is disabled', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          remoteHardware: {
            enabled: true,
            allowUndefinedPinAccess: true,
          },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );

    const rhDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Remote Hardware';
    });
    expect(rhDetails).toBeDefined();
    await user.click(rhDetails!.querySelector('summary')!);

    const switches = rhDetails!.querySelectorAll('[role="switch"]');
    await user.click(switches[0]);
    await user.click(screen.getByRole('button', { name: 'Apply Remote Hardware' }));

    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'remoteHardware',
          value: expect.objectContaining({
            enabled: false,
            allowUndefinedPinAccess: false,
          }),
        },
      });
    });
  });

  it('disables local-only canned message and ringtone actions for a remote target', async () => {
    const user = userEvent.setup();

    renderWithToast(
      <ModulePanel
        {...baseProps}
        onSetRingtone={vi.fn().mockResolvedValue(undefined)}
        configTarget={{
          mode: 'remote',
          nodeNum: 0x12345678,
          isReady: true,
          isLoading: false,
        }}
      />,
    );

    const cannedDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Canned Messages';
    });
    expect(cannedDetails).toBeDefined();
    await user.click(cannedDetails!.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Apply Canned Messages' })).toBeDisabled();

    const ringtoneDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'RTTTL Ringtone';
    });
    expect(ringtoneDetails).toBeDefined();
    await user.click(ringtoneDetails!.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Apply RTTTL Ringtone' })).toBeDisabled();
  });

  it('blocks invalid RTTTL apply and shows error toast', async () => {
    const user = userEvent.setup();
    const onSetRingtone = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);

    renderWithToast(
      <ModulePanel {...baseProps} onSetRingtone={onSetRingtone} onCommit={onCommit} />,
    );

    const ringtoneDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'RTTTL Ringtone';
    });
    expect(ringtoneDetails).toBeDefined();
    await user.click(ringtoneDetails!.querySelector('summary')!);
    const textarea = screen.getByLabelText(/Ringtone string/i);
    await user.clear(textarea);
    await user.type(textarea, 'not-valid-rtttl');
    await user.click(screen.getByRole('button', { name: 'Apply RTTTL Ringtone' }));
    expect(onSetRingtone).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Invalid RTTTL/i).length).toBeGreaterThan(0);
  });

  it('locks all module Apply buttons while any section is applying', async () => {
    const user = userEvent.setup();
    let resolveModule!: () => void;
    const onSetModuleConfig = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveModule = resolve;
        }),
    );

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          telemetry: {
            deviceUpdateInterval: 1800,
            environmentUpdateInterval: 1800,
          },
          mqtt: { enabled: false },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );

    const telemetryDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Telemetry Module';
    });
    const mqttDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'MQTT Relay (Device-Side)';
    });
    expect(telemetryDetails).toBeDefined();
    expect(mqttDetails).toBeDefined();
    await user.click(telemetryDetails!.querySelector('summary')!);
    await user.click(screen.getByRole('button', { name: 'Apply Telemetry Module' }));

    await user.click(mqttDetails!.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Apply MQTT Relay (Device-Side)' })).toBeDisabled();

    expect(resolveModule).toBeDefined();
    resolveModule();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Apply MQTT Relay (Device-Side)' }),
      ).not.toBeDisabled();
    });
  });

  it('applies the Status Message module with a trimmed status', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{ ...baseProps.moduleConfigs, statusmessage: { nodeStatus: 'Old' } }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );
    await user.click(screen.getByText('Status Message Module'));
    const input = screen.getByRole('textbox', { name: 'Node status' });
    await user.clear(input);
    await user.type(input, '  At base  ');
    await user.click(screen.getByRole('button', { name: 'Apply Status Message Module' }));
    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: { case: 'statusmessage', value: { nodeStatus: 'At base' } },
      });
    });
  });

  it('applies Audio module config and keeps the pin fields', async () => {
    const user = userEvent.setup();
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          audio: { codec2Enabled: false, bitrate: 0, pttPin: 12, i2sSck: 5 },
        }}
        onSetModuleConfig={onSetModuleConfig}
      />,
    );
    await user.click(screen.getByText('Audio module'));
    await user.click(screen.getByRole('switch', { name: 'Codec2 voice enabled' }));
    await user.click(screen.getByRole('button', { name: 'Apply Audio module' }));
    await waitFor(() => {
      expect(onSetModuleConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'audio',
          value: expect.objectContaining({ codec2Enabled: true, pttPin: 12, i2sSck: 5 }),
        },
      });
    });
  });

  it('lists remote hardware pins read-only', () => {
    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          remoteHardware: {
            enabled: true,
            availablePins: [{ gpioPin: 4, name: 'Relay', type: 2 }],
          },
        }}
      />,
    );
    expect(screen.getByText('GPIO 4: Relay (Digital Write)')).toBeInTheDocument();
  });

  it('shows 2.8 module sections only when the radio reports them', () => {
    const { unmount } = renderWithToast(<ModulePanel {...baseProps} />);
    expect(screen.queryByText('Mesh Beacon Module')).toBeNull();
    expect(screen.queryByText('Status Message Module')).toBeNull();
    unmount();

    renderWithToast(
      <ModulePanel
        {...baseProps}
        moduleConfigs={{
          ...baseProps.moduleConfigs,
          meshBeacon: { flags: 1, broadcastIntervalSecs: 3600 },
          statusmessage: { nodeStatus: '' },
        }}
        meshBeacons={new Map()}
        onSetChannel={vi.fn().mockResolvedValue(undefined)}
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByText('Mesh Beacon Module')).toBeInTheDocument();
    expect(screen.getByText('Status Message Module')).toBeInTheDocument();
    expect(screen.getByText('Heard beacons')).toBeInTheDocument();
  });
});
