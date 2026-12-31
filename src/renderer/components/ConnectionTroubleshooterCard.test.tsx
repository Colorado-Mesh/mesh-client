import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { axe } from 'vitest-axe';

import type {
  ConnectionPreflightReport,
  ConnectionPreflightResult,
} from '@/shared/connectionPreflight';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { registerTroubleshooterActions } from '../lib/connectionTroubleshooterActions';
import {
  recordGattIssue,
  resetProtocolConnectionDiagnostics,
  setReconnectProgress,
} from '../stores/connectionDiagnosticsStore';
import { ConnectionTroubleshooterCard } from './ConnectionTroubleshooterCard';

const CHECKED: ConnectionPreflightReport = {
  platform: 'linux',
  checkedAt: 1,
  checks: [
    { id: 'serial_device_access', status: 'warn', code: 'no_serial_devices' },
    { id: 'tcp_port', status: 'skipped', code: 'not_applicable' },
  ],
};

function installPreflight(result: ConnectionPreflightResult): Mock {
  const runPreflight = vi.fn().mockResolvedValue(result);
  window.electronAPI = {
    connectionPreflight: { runPreflight },
    getPlatform: () => 'linux',
    bleCoexistence: { getState: vi.fn().mockResolvedValue({ scanOwner: null }) },
    reticulum: {
      detectSystemInstance: vi.fn().mockResolvedValue({ running: false, serialPorts: [] }),
      getStatus: vi.fn().mockResolvedValue({ running: false, port: 0, pid: null }),
    },
    log: {
      getRecentLines: vi.fn().mockResolvedValue([]),
      getBackupLogSummary: vi.fn().mockResolvedValue({ errors: 0, warnings: 0, mcLSamples: [] }),
      getConnectionDebugCaptureStatus: vi.fn().mockResolvedValue({
        active: false,
        startedAtMs: null,
        untilMs: null,
        linesCaptured: 0,
      }),
    },
    clearGattBondRecoveryExclusive: vi.fn().mockResolvedValue(undefined),
  } as unknown as typeof window.electronAPI;
  return runPreflight;
}

describe('ConnectionTroubleshooterCard', () => {
  beforeEach(() => {
    for (const p of REGISTERED_MESH_PROTOCOLS) resetProtocolConnectionDiagnostics(p);
    installPreflight({ ok: true, report: CHECKED });
  });

  afterEach(() => {
    // Unmount before resetting the store so the card does not re-render mid-reset.
    cleanup();
    for (const p of REGISTERED_MESH_PROTOCOLS) resetProtocolConnectionDiagnostics(p);
    vi.restoreAllMocks();
  });

  it.each(REGISTERED_MESH_PROTOCOLS)(
    'shows the Connection Troubleshooter card when %s is connected with no causes',
    (protocol) => {
      render(<ConnectionTroubleshooterCard protocol={protocol} connected target={null} />);
      expect(
        screen.getByRole('heading', { name: 'Connection Troubleshooter' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Open connection troubleshooter' }),
      ).toBeInTheDocument();
      // General Troubleshoot lives in the window header, not on this card.
      expect(screen.queryByRole('button', { name: 'Open in Troubleshoot' })).toBeNull();
    },
  );

  it.each(REGISTERED_MESH_PROTOCOLS)('offers the checks while %s is disconnected', (protocol) => {
    render(<ConnectionTroubleshooterCard protocol={protocol} connected={false} target={null} />);
    expect(screen.getByRole('heading', { name: 'Having trouble connecting?' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Open connection troubleshooter' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open in Troubleshoot' })).toBeNull();
  });

  it.each(REGISTERED_MESH_PROTOCOLS)('shows the top cause from the trace for %s', (protocol) => {
    recordGattIssue(protocol, 'pairing_required', 'bond needed');
    render(<ConnectionTroubleshooterCard protocol={protocol} connected={false} target={null} />);
    expect(
      screen.getByRole('heading', { name: 'The radio needs to be paired first' }),
    ).toBeInTheDocument();
  });

  it('shows attempt X of N while the shared reconnect runner is retrying', () => {
    setReconnectProgress('meshtastic', {
      attempt: 2,
      maxAttempts: 5,
      nextRetryAtMs: null,
      exhaustedReason: null,
    });
    render(<ConnectionTroubleshooterCard protocol="meshtastic" connected={false} target={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting: attempt 2 of 5');
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'hides leftover reconnect progress once %s is connected',
    (protocol) => {
      setReconnectProgress(protocol, {
        attempt: 1,
        maxAttempts: 5,
        nextRetryAtMs: null,
        exhaustedReason: null,
      });
      render(<ConnectionTroubleshooterCard protocol={protocol} connected target={null} />);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByText(/Reconnecting: attempt/)).toBeNull();
    },
  );

  it('does not show a stale trace cause while connected', () => {
    recordGattIssue('meshcore', 'pairing_required', 'bond needed');
    render(<ConnectionTroubleshooterCard protocol="meshcore" connected target={null} />);
    expect(screen.getByRole('heading', { name: 'Connection Troubleshooter' })).toBeInTheDocument();
    expect(screen.queryByText('The radio needs to be paired first')).toBeNull();
  });

  it('keeps the trace isolated per protocol', () => {
    recordGattIssue('meshtastic', 'scan_busy', 'busy');
    const { container } = render(
      <ConnectionTroubleshooterCard protocol="reticulum" connected={false} target={null} />,
    );
    expect(screen.queryByText('Another Bluetooth scan is still running')).toBeNull();
    expect(container).not.toBeEmptyDOMElement();
  });

  it('opens the modal, runs read-only checks, and copies a summary', async () => {
    const runPreflight = installPreflight({ ok: true, report: CHECKED });
    const writeText = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.clipboard = {
      writeText,
      readText: vi.fn().mockResolvedValue(''),
    };
    recordGattIssue('meshcom', 'connect_timeout', 'no answer');

    render(
      <ConnectionTroubleshooterCard
        protocol="meshcom"
        connected={false}
        target={{ transport: 'udp' }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));

    const dialog = await screen.findByRole('dialog', { name: 'Connection troubleshooter' });
    expect(dialog).toBeInTheDocument();
    await waitFor(() => {
      expect(runPreflight).toHaveBeenCalledTimes(1);
    });
    expect(runPreflight).toHaveBeenCalledWith({
      protocol: 'meshcom',
      transport: 'udp',
      host: undefined,
      port: undefined,
    });
    expect(await screen.findByText('USB serial access: Warning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy connection summary for support' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copied = String(writeText.mock.calls[0]?.[0]);
    expect(copied).toContain('Connection summary (meshcom)');
    expect(copied).toContain('- connect_timeout');
    expect(await screen.findByText(/Summary copied/)).toBeInTheDocument();
  });

  it('starts a time-boxed connection debug capture from the modal', async () => {
    const idle = { active: false, startedAtMs: null, untilMs: null, linesCaptured: 0 };
    const active = {
      active: true,
      startedAtMs: Date.now(),
      untilMs: Date.now() + 600_000,
      linesCaptured: 0,
    };
    const startConnectionDebugCapture = vi.fn().mockResolvedValue(active);
    window.electronAPI = {
      getPlatform: () => 'linux',
      connectionPreflight: {
        runPreflight: vi.fn().mockResolvedValue({ ok: true, report: CHECKED }),
      },
      log: {
        getConnectionDebugCaptureStatus: vi.fn().mockResolvedValue(idle),
        startConnectionDebugCapture,
      },
    } as unknown as typeof window.electronAPI;

    render(<ConnectionTroubleshooterCard protocol="meshcore" connected={false} target={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
    await screen.findByRole('dialog');
    expect(
      await screen.findByText(/only connection details go to the log file/i),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Start 10 minute connection debug capture' }),
    );
    await waitFor(() => {
      expect(startConnectionDebugCapture).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/Connection debug capture is on until/)).toBeInTheDocument();
  });

  it('explains when there is no connection target yet', () => {
    const runPreflight = installPreflight({ ok: true, report: CHECKED });
    render(<ConnectionTroubleshooterCard protocol="meshtastic" connected={false} target={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
    expect(
      screen.getByText('Connect to this radio once so the checks know where to look.'),
    ).toBeInTheDocument();
    expect(runPreflight).not.toHaveBeenCalled();
  });

  it('shows the unavailable message when the preflight IPC fails', async () => {
    installPreflight({ ok: false, error: 'failed' });
    render(
      <ConnectionTroubleshooterCard
        protocol="meshtastic"
        connected={false}
        target={{ transport: 'tcp', host: '10.0.0.5', port: 4403 }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
    expect(await screen.findByText('Host checks are unavailable right now.')).toBeInTheDocument();
  });

  it('closes the modal on Escape', async () => {
    render(<ConnectionTroubleshooterCard protocol="meshcore" connected={false} target={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText('Checking...')).toBeNull();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('has no axe violations in the card or the open modal', async () => {
    recordGattIssue('reticulum', 'connect_timeout', 'no answer');
    const { container } = render(
      <ConnectionTroubleshooterCard protocol="reticulum" connected={false} target={null} />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
    await screen.findByRole('dialog');
    await waitFor(() => {
      expect(screen.queryByText('Checking...')).toBeNull();
    });
    hydrateAxeThemeColors(document.body);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('offers the one-click fix only when its handler is registered, and runs it', async () => {
    recordGattIssue('meshcore', 'pairing_required', 'bond needed');
    render(<ConnectionTroubleshooterCard protocol="meshcore" connected={false} target={null} />);
    expect(screen.queryByRole('button', { name: 'Remove and re-pair this radio' })).toBeNull();
    cleanup();

    const repair = vi.fn();
    const off = registerTroubleshooterActions('meshcore', { repair_device: repair });
    try {
      render(<ConnectionTroubleshooterCard protocol="meshcore" connected={false} target={null} />);
      fireEvent.click(screen.getByRole('button', { name: 'Remove and re-pair this radio' }));
      await waitFor(() => {
        expect(repair).toHaveBeenCalledTimes(1);
      });
    } finally {
      off();
    }
  });

  it.each(['the card', 'the dialog'])(
    'repairs the radio that was checked, also when another one is saved since: %s',
    async (via) => {
      const gattPairState = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, paired: false })
        .mockResolvedValueOnce({ ok: true, paired: false })
        .mockReturnValue(new Promise(() => {}));
      window.electronAPI = {
        ...window.electronAPI,
        getPlatform: () => 'win32',
        gattPairState,
      };
      recordGattIssue('meshcore', 'connect_timeout', 'no answer');
      const repair = vi.fn();
      const off = registerTroubleshooterActions('meshcore', { repair_device: repair });
      const card = (peripheralId: string) => (
        <ConnectionTroubleshooterCard
          protocol="meshcore"
          connected={false}
          target={{ transport: 'ble', peripheralId }}
        />
      );
      try {
        const { rerender } = render(card('id of Radio A'));
        const name = 'Remove and re-pair this radio';
        await screen.findByRole('button', { name });
        if (via === 'the dialog') {
          fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
          const dialog = await screen.findByRole('dialog', { name: 'Connection troubleshooter' });
          await within(dialog).findByRole('button', { name });
        }
        rerender(card('id of Radio B'));

        const shown = via === 'the dialog' ? within(screen.getByRole('dialog')) : screen;
        fireEvent.click(shown.getByRole('button', { name }));

        await waitFor(() => {
          expect(repair.mock.calls).toEqual([['unpaired', 'id of Radio A']]);
        });
        expect(gattPairState).toHaveBeenLastCalledWith('id of Radio B');
      } finally {
        off();
      }
    },
  );

  it.each(['the card', 'the dialog'])(
    'forgets the radio that was checked for another protocol: %s',
    async (via) => {
      window.electronAPI = {
        ...window.electronAPI,
        getPlatform: () => 'win32',
        gattPairState: vi
          .fn()
          .mockResolvedValueOnce({ ok: true, paired: false })
          .mockResolvedValueOnce({ ok: true, paired: false })
          .mockReturnValue(new Promise(() => {})),
      };
      recordGattIssue('meshtastic', 'connect_timeout', 'no answer');
      const repair = vi.fn();
      const offs = (['meshtastic', 'meshcore'] as const).map((protocol) =>
        registerTroubleshooterActions(protocol, { repair_device: repair }),
      );
      const name = 'Remove and re-pair this radio';
      try {
        const { rerender } = render(
          <ConnectionTroubleshooterCard
            protocol="meshtastic"
            connected={false}
            target={{ transport: 'ble', peripheralId: 'id of Radio A' }}
          />,
        );
        await screen.findByRole('button', { name });
        if (via === 'the dialog') {
          fireEvent.click(screen.getByRole('button', { name: 'Open connection troubleshooter' }));
          await within(await screen.findByRole('dialog')).findByRole('button', { name });
        }

        rerender(
          <ConnectionTroubleshooterCard
            protocol="meshcore"
            connected={false}
            target={{ transport: 'ble', peripheralId: 'id of Radio B' }}
          />,
        );

        const shown = via === 'the dialog' ? within(screen.getByRole('dialog')) : screen;
        expect(shown.queryByRole('button', { name })).not.toBeInTheDocument();
      } finally {
        offs.forEach((off) => {
          off();
        });
      }
    },
  );

  it('tells the user when a one-click fix throws', async () => {
    recordGattIssue('meshcore', 'pairing_required', 'bond needed');
    const off = registerTroubleshooterActions('meshcore', {
      repair_device: () => {
        throw new Error('nope');
      },
    });
    try {
      render(<ConnectionTroubleshooterCard protocol="meshcore" connected={false} target={null} />);
      fireEvent.click(screen.getByRole('button', { name: 'Remove and re-pair this radio' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('That fix did not work');
    } finally {
      off();
    }
  });

  it('names the protocol holding the serial port from host facts', async () => {
    const holders = await import('../lib/serialPortClaim');
    vi.spyOn(holders, 'listAnyInAppSerialHolders').mockReturnValue(['meshtastic']);
    render(
      <ConnectionTroubleshooterCard
        protocol="meshcore"
        connected={false}
        target={{ transport: 'serial' }}
      />,
    );
    expect(
      await screen.findByRole('heading', { name: 'meshtastic is using the USB serial port' }),
    ).toBeInTheDocument();
  });

  it('does not touch the BLE adapter for host facts until a failure or reconnect exists', async () => {
    const getState = vi.fn().mockResolvedValue({ scanOwner: null });
    window.electronAPI = {
      ...window.electronAPI,
      bleCoexistence: { getState },
    } as unknown as typeof window.electronAPI;
    const { rerender } = render(
      <ConnectionTroubleshooterCard
        protocol="meshtastic"
        connected={false}
        target={{ transport: 'ble' }}
      />,
    );
    await Promise.resolve();
    expect(getState).not.toHaveBeenCalled();

    setReconnectProgress('meshtastic', {
      attempt: 1,
      maxAttempts: 8,
      nextRetryAtMs: null,
      exhaustedReason: null,
    });
    rerender(
      <ConnectionTroubleshooterCard
        protocol="meshtastic"
        connected={false}
        target={{ transport: 'ble' }}
      />,
    );
    await waitFor(() => {
      expect(getState).toHaveBeenCalled();
    });
  });
});
