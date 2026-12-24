import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { MeshcomDeviceCommandsActions } from '../hooks/meshcom/useMeshcomDeviceCommands';
import type { MeshcomDeviceSettingsSnapshot } from '../lib/meshcom/meshcomDeviceSettings';
import MeshComDeviceCommandsSection from './MeshComDeviceCommandsSection';

vi.mock('../lib/appSettingsStorage', () => ({
  getAppSettingsRaw: () => '{}',
  mergeAppSetting: vi.fn(),
}));

vi.mock('react-i18next', () => {
  const groupTitles: Record<string, string> = {
    'meshcomDeviceCommands.groups.clock': 'Clock',
    'meshcomDeviceCommands.groups.display': 'Display',
    'meshcomDeviceCommands.groups.position': 'Position & time',
    'meshcomDeviceCommands.groups.sensors': 'Sensors',
    'meshcomDeviceCommands.groups.identity': 'Identity & groups',
    'meshcomDeviceCommands.groups.network': 'Network & Wi-Fi',
    'meshcomDeviceCommands.groups.gateway': 'Gateway',
    'meshcomDeviceCommands.groups.bluetooth': 'Bluetooth',
    'meshcomDeviceCommands.groups.neighbors': 'Neighbors',
    'meshcomDeviceCommands.groups.mailbox': 'Mailbox',
    'meshcomDeviceCommands.groups.debug': 'Status & debug',
    'meshcomDeviceCommands.groups.power': 'Power & OTA',
    'meshcomDeviceCommands.groups.misc': 'KISS / misc',
    'meshcomDeviceCommands.groups.console': 'Console',
    'meshcomDeviceCommands.groups.advanced': 'Advanced console & filter',
  };
  return {
    useTranslation: () => ({
      i18n: { resolvedLanguage: 'en', language: 'en' },
      t: (key: string, opts?: Record<string, string>) => {
        if (key in groupTitles) return groupTitles[key];
        if (key === 'meshcomDeviceCommands.rmFirmwareRequired') {
          return `${opts?.command}:rm-required:${opts?.version}`;
        }
        if (key === 'meshcomDeviceCommands.rmFirmwareOnlyHint') {
          return 'rm-only-hint';
        }
        if (key === 'meshcomDeviceCommands.rmFirmwareUnknownVersion') {
          return 'stock-unknown';
        }
        if (key === 'meshcomDeviceCommands.consoleInput') {
          return 'console-input';
        }
        if (key === 'meshcomDeviceCommands.consoleSend') {
          return 'console-send';
        }
        if (key === 'meshcomDeviceCommands.runCommand') {
          return `run-${opts?.command ?? ''}`;
        }
        if (key === 'meshcomDeviceCommands.confirmDanger.message') {
          return `confirm:${opts?.command ?? ''}`;
        }
        if (key === 'meshcomDeviceCommands.sent') return 'sent';
        if (key === 'meshcomDeviceCommands.serialHeldByOtherProtocol') {
          return `held-by:${opts?.protocols ?? ''}`;
        }
        if (key === 'meshcomDeviceCommands.refreshSettings') {
          return 'refresh-settings';
        }
        if (key === 'connectionPanel.bleOwner.meshcore') {
          return 'MeshCore';
        }
        return key;
      },
    }),
  };
});

vi.mock('../lib/serialPortClaim', () => ({
  listInAppSerialHolders: vi.fn(() => []),
  peekLastSerialClaimPort: vi.fn(() => null),
}));

function snap(fw?: string): MeshcomDeviceSettingsSnapshot {
  return {
    valuesByCommandId: {},
    callsign: 'SP5DH-1',
    operatorName: '',
    countryCode: 'PL',
    firmwareVersion: fw,
    complete: true,
    updatedAt: 1,
  };
}

function actions(
  overrides: Partial<MeshcomDeviceCommandsActions> = {},
): MeshcomDeviceCommandsActions {
  return {
    available: true,
    transport: 'serial',
    settings: snap('4.40a'),
    run: vi.fn((command: string) => Promise.resolve({ command, transport: 'serial' as const })),
    refreshSettings: vi.fn(() => Promise.resolve(snap('4.40a'))),
    settimeNow: vi.fn(() =>
      Promise.resolve({ command: '--settime', transport: 'serial' as const }),
    ),
    ...overrides,
  };
}

async function sendConsole(user: ReturnType<typeof userEvent.setup>, line: string): Promise<void> {
  await user.click(screen.getByText('Advanced console & filter'));
  const consoleInput = await screen.findByLabelText('console-input');
  await user.clear(consoleInput);
  await user.type(consoleInput, line);
  await user.click(screen.getByRole('button', { name: 'console-send' }));
}

describe('MeshComDeviceCommandsSection RM gating', () => {
  it('blocks --battcal on known stock firmware and does not call run', async () => {
    const user = userEvent.setup();
    const run = vi.fn((command: string) =>
      Promise.resolve({ command, transport: 'serial' as const }),
    );
    const onToast = vi.fn();
    render(
      <MeshComDeviceCommandsSection
        commands={actions({ run, settings: snap('4.40a') })}
        disabled={false}
        onToast={onToast}
      />,
    );

    await sendConsole(user, '--battcal 4.1');

    await waitFor(() => {
      expect(onToast).toHaveBeenCalled();
    });
    expect(run).not.toHaveBeenCalled();
    expect(String(onToast.mock.calls[0]?.[0])).toContain('rm-required');
  });

  it('allows --battcal when firmware version is unknown (hint only)', async () => {
    const user = userEvent.setup();
    const run = vi.fn((command: string) =>
      Promise.resolve({ command, transport: 'serial' as const }),
    );
    render(
      <MeshComDeviceCommandsSection
        commands={actions({ run, settings: snap(undefined) })}
        disabled={false}
      />,
    );

    // RM-only rows still render the hint while collapsed details keep content in the DOM.
    expect(screen.getAllByText(/rm-only-hint/).length).toBeGreaterThan(0);

    await sendConsole(user, '--battcal 4.1');

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('--battcal 4.1');
    });
  });
});

describe('MeshComDeviceCommandsSection command gating and redaction', () => {
  function deferredRun() {
    let resolve!: (value: { command: string; transport: 'serial' }) => void;
    const promise = new Promise<{ command: string; transport: 'serial' }>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  it('shares one busy gate between descriptor and console commands', async () => {
    const user = userEvent.setup();
    const first = deferredRun();
    const run = vi.fn(() => first.promise);
    render(<MeshComDeviceCommandsSection commands={actions({ run })} disabled={false} />);
    await user.click(screen.getByText('Advanced console & filter'));
    const runOwnIp = screen.getByRole('button', { name: 'run---setownip' });
    const ownIp = runOwnIp.parentElement?.querySelector('input');
    expect(ownIp).not.toBeNull();
    await user.type(ownIp!, '1.2.3.4');
    await user.click(runOwnIp);
    await waitFor(() => {
      expect(run).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByLabelText('console-input')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'console-send' })).toBeDisabled();
    first.resolve({ command: '--setownip 1.2.3.4', transport: 'serial' });
    await waitFor(() => {
      expect(screen.getByLabelText('console-input')).toBeEnabled();
    });

    const second = deferredRun();
    run.mockImplementationOnce(() => second.promise);
    const consoleInput = screen.getByLabelText('console-input');
    await user.type(consoleInput, '--gps');
    await user.click(screen.getByRole('button', { name: 'console-send' }));
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('--gps');
    });
    expect(screen.getByRole('button', { name: 'run---setownip' })).toBeDisabled();
    expect(screen.getByLabelText('console-input')).toBeDisabled();
    second.resolve({ command: '--gps', transport: 'serial' });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'run---setownip' })).toBeEnabled();
    });
  });

  it('redacts sensitive arguments in the danger confirmation while sending the raw command', async () => {
    const user = userEvent.setup();
    const run = vi.fn((command: string) =>
      Promise.resolve({ command, transport: 'serial' as const }),
    );
    render(<MeshComDeviceCommandsSection commands={actions({ run })} disabled={false} />);
    const runPwd = screen.getByRole('button', { name: 'run---setpwd' });
    const input = runPwd.parentElement?.querySelector('input');
    expect(input).not.toBeNull();
    await user.type(input!, 'hunter2');
    await user.click(runPwd);
    expect(await screen.findByText('confirm:--setpwd [redacted]')).toBeInTheDocument();
    expect(screen.queryByText(/hunter2/)).toBeNull();
    await user.click(
      screen.getByRole('button', { name: 'meshcomDeviceCommands.confirmDanger.confirm' }),
    );
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('--setpwd hunter2');
    });
  });
});

describe('MeshComDeviceCommandsSection card order', () => {
  it('sorts command group cards alphabetically by translated title', () => {
    const { container } = render(
      <MeshComDeviceCommandsSection commands={actions()} disabled={false} />,
    );
    const groupTitles = Array.from(container.querySelectorAll('details > summary'))
      .map((s) => s.textContent?.trim() ?? '')
      .filter((text) => text !== 'Clock' && text !== 'Advanced console & filter');
    expect(groupTitles).toEqual([
      'Bluetooth',
      'Display',
      'Gateway',
      'Identity & groups',
      'KISS / misc',
      'Mailbox',
      'Neighbors',
      'Network & Wi-Fi',
      'Position & time',
      'Power & OTA',
      'Sensors',
      'Status & debug',
    ]);
  });
});

describe('MeshComDeviceCommandsSection settings / serial contention', () => {
  it('shows refresh when available but settings have not loaded', async () => {
    const user = userEvent.setup();
    const refreshSettings = vi.fn(() => Promise.resolve(null));
    render(
      <MeshComDeviceCommandsSection
        commands={actions({ available: true, settings: null, refreshSettings })}
        disabled={false}
      />,
    );
    expect(screen.getByText('meshcomDeviceCommands.settingsNotLoaded')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'refresh-settings' }));
    expect(refreshSettings).toHaveBeenCalled();
  });

  it('shows serial-held banner when another protocol owns USB and MeshCom has no console link', async () => {
    const serialPortClaim = await import('../lib/serialPortClaim');
    vi.mocked(serialPortClaim.listInAppSerialHolders).mockReturnValueOnce(['meshcore']);
    render(
      <MeshComDeviceCommandsSection
        commands={actions({ available: false, transport: 'udp', settings: null })}
        disabled={false}
      />,
    );
    expect(screen.getByText('meshcomDeviceCommands.requiresSerialBle')).toBeInTheDocument();
    expect(screen.getByText('held-by:MeshCore')).toBeInTheDocument();
  });
});
