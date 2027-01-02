import { Mesh } from '@meshtastic/protobufs';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
} from '@/renderer/lib/radio/BaseRadioProvider';
import { registerMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';

import AdminPanel from './AdminPanel';
import { ToastProvider } from './Toast';

const baseProps = {
  isConnected: true,
  onReboot: vi.fn().mockResolvedValue(undefined),
  onShutdown: vi.fn().mockResolvedValue(undefined),
  onFactoryReset: vi.fn().mockResolvedValue(undefined),
  onResetNodeDb: vi.fn().mockResolvedValue(undefined),
};

const fullCapabilities = {
  hasNodeDbReset: true,
  hasFactoryReset: true,
  hasShutdown: true,
} as Parameters<typeof AdminPanel>[0]['capabilities'];

function renderAdmin(overrides: Partial<Parameters<typeof AdminPanel>[0]> = {}) {
  return render(
    <ToastProvider>
      <AdminPanel {...baseProps} capabilities={fullCapabilities} {...overrides} />
    </ToastProvider>,
  );
}

describe('AdminPanel', () => {
  afterEach(() => {
    registerMeshtasticSession(null);
  });

  it('puts backup/admin sections above amber device commands and red danger zone', () => {
    renderAdmin({
      onSetConfig: vi.fn().mockResolvedValue(undefined),
      onCommit: vi.fn().mockResolvedValue(undefined),
      onExportDeviceBackup: vi.fn(),
      onImportDeviceBackup: vi.fn(),
      capabilities: MESHTASTIC_CAPABILITIES,
      securityConfig: {
        publicKey: new Uint8Array(32).fill(1),
        privateKey: new Uint8Array(32).fill(2),
        adminKey: [],
        isManaged: false,
        adminChannelEnabled: false,
        debugLogApiEnabled: false,
        serialEnabled: false,
      },
      protocol: 'meshtastic',
      localNodeNum: 0x100,
      localNodeLabel: 'Test',
    });

    const panel = document.querySelector('[data-panel-anchor="Admin"]');
    expect(panel).toBeTruthy();
    const headings = [...panel!.querySelectorAll('h3')].map((h) => h.textContent?.trim() ?? '');
    const adminKeys = headings.indexOf('Admin Keys');
    const deviceBackup = headings.indexOf('Full device backup');
    const keyBackup = headings.indexOf('Key Backup / Restore');
    const deviceCommands = headings.indexOf('Device Commands');
    const dangerZone = headings.indexOf('Danger Zone');
    expect(adminKeys).toBeGreaterThanOrEqual(0);
    expect(deviceBackup).toBeGreaterThan(adminKeys);
    expect(keyBackup).toBeGreaterThan(deviceBackup);
    expect(deviceCommands).toBeGreaterThan(keyBackup);
    expect(dangerZone).toBeGreaterThan(deviceCommands);
  });

  it('renders Device Commands section when connected', () => {
    renderAdmin();

    const headings = [...document.querySelectorAll('h3')];
    expect(headings.find((h) => h.textContent?.trim() === 'Device Commands')).toBeDefined();
  });

  it('renders Danger Zone section when hasFactoryReset is true', () => {
    renderAdmin();

    const headings = [...document.querySelectorAll('h3')];
    expect(headings.find((h) => h.textContent?.trim() === 'Danger Zone')).toBeDefined();
  });

  it('does not render Danger Zone when hasFactoryReset is false', () => {
    renderAdmin({
      capabilities: {
        ...fullCapabilities,
        hasFactoryReset: false,
      } as Parameters<typeof AdminPanel>[0]['capabilities'],
    });

    const headings = [...document.querySelectorAll('h3')];
    expect(headings.find((h) => h.textContent?.trim() === 'Danger Zone')).toBeUndefined();
  });

  it('shows connect banner when disconnected', () => {
    renderAdmin({ isConnected: false });

    expect(screen.getByText('Connect to a device to modify configuration.')).toBeInTheDocument();
  });

  it('renders Reboot and Shutdown buttons when connected with capabilities', () => {
    renderAdmin();

    expect(screen.getByRole('button', { name: /reboot$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /shutdown/i })).toBeInTheDocument();
  });

  it('hides local-only Enter DFU and Reboot OTA when configure target is remote', () => {
    renderAdmin({
      onEnterDfu: vi.fn().mockResolvedValue(undefined),
      onRebootOta: vi.fn().mockResolvedValue(undefined),
      configTarget: {
        mode: 'remote',
        nodeNum: 0x12345678,
        isReady: true,
        isLoading: false,
      },
    });

    expect(screen.queryByRole('button', { name: /enter dfu/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reboot to ota/i })).not.toBeInTheDocument();
  });

  it('passes preserve-favorites flag on remote NodeDB reset confirm', async () => {
    const user = userEvent.setup();
    const onResetNodeDb = vi.fn().mockResolvedValue(undefined);

    renderAdmin({
      onResetNodeDb,
      configTarget: {
        mode: 'remote',
        nodeNum: 0x12345678,
        isReady: true,
        isLoading: false,
      },
    });

    await user.click(screen.getByRole('button', { name: /^reset nodedb$/i }));
    const preserveCheckbox = screen.getByRole('checkbox', {
      name: /preserve favorite nodes/i,
    });
    await user.click(preserveCheckbox);
    const resetButtons = screen.getAllByRole('button', { name: /^reset nodedb$/i });
    expect(resetButtons.length).toBeGreaterThanOrEqual(2);
    await user.click(resetButtons[1]);

    await waitFor(() => {
      expect(onResetNodeDb).toHaveBeenCalledWith(true);
    });
  });

  it('shows error toast when reboot fails', async () => {
    const user = userEvent.setup();
    const onReboot = vi.fn().mockRejectedValue(new Error('reboot failed'));

    renderAdmin({ onReboot });

    await user.click(screen.getByRole('button', { name: /^reboot$/i }));
    const rebootButtons = screen.getAllByRole('button', { name: /^reboot$/i });
    expect(rebootButtons.length).toBeGreaterThanOrEqual(2);
    await user.click(rebootButtons[1]);

    await waitFor(() => {
      expect(screen.getByText('Failed: reboot failed')).toBeInTheDocument();
    });
  });

  it.each([
    { link: 'closed', hasRadio: false, toasts: 0 },
    { link: 'still open', hasRadio: true, toasts: 1 },
  ])(
    'shows $toasts error toasts for a reboot without an answer when the link is $link',
    async ({ hasRadio, toasts }) => {
      registerMeshtasticSession({ hasRadio: () => hasRadio } as never);
      const user = userEvent.setup();
      const unanswered = { id: 1, error: Mesh.Routing_Error.TIMEOUT };
      renderAdmin({ onReboot: vi.fn().mockRejectedValue(unanswered) });

      await user.click(screen.getByRole('button', { name: /^reboot$/i }));
      await user.click(screen.getAllByRole('button', { name: /^reboot$/i })[1]);

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(screen.queryAllByText('Failed: Reboot')).toHaveLength(toasts);
    },
  );

  it('explains unavailable MeshCore admin actions', () => {
    renderAdmin({ capabilities: MESHCORE_CAPABILITIES });

    const notes = screen
      .getAllByRole('note')
      .map((n) => n.getAttribute('data-capability-unavailable'));
    expect(notes).toEqual(
      expect.arrayContaining(['nodeDbReset', 'shutdown', 'enterDfu', 'rebootOta', 'factoryReset']),
    );
    expect(screen.queryByRole('button', { name: /shutdown/i })).toBeNull();
    expect(screen.getByRole('button', { name: /reboot to ota/i })).toHaveAttribute(
      'aria-describedby',
      'admin-unavailable-rebootOta',
    );
  });

  it('shows no unavailable notes for fully-capable Meshtastic with handlers wired', () => {
    renderAdmin({
      capabilities: MESHTASTIC_CAPABILITIES,
      onRebootOta: vi.fn().mockResolvedValue(undefined),
      onEnterDfu: vi.fn().mockResolvedValue(undefined),
      onFactoryResetConfig: vi.fn().mockResolvedValue(undefined),
    });

    expect(screen.queryAllByRole('note')).toHaveLength(0);
  });
  describe('device firmware flasher', () => {
    const mtDevice = {
      protocol: 'meshtastic' as const,
      isConnected: true,
      connectionType: 'ble',
      meshtasticHwModel: '43',
    };

    it('renders the collapsible flasher for local Meshtastic and MeshCore targets', () => {
      renderAdmin({ capabilities: MESHTASTIC_CAPABILITIES, firmwareFlashDevice: mtDevice });
      const details = screen.getByTestId('admin-firmware-flash');
      expect(details.tagName).toBe('DETAILS');
      expect(screen.getByLabelText('Board to flash')).toHaveValue('meshtastic:heltec-v3');
    });

    it('supports MeshCore through the same section', () => {
      renderAdmin({
        capabilities: MESHCORE_CAPABILITIES,
        firmwareFlashDevice: {
          protocol: 'meshcore',
          isConnected: true,
          connectionType: 'ble',
          meshcoreManufacturerModel: 'RAK 4631',
        },
      });
      expect(screen.getByLabelText('Board to flash')).toHaveValue('meshcore:rak4631');
    });

    it('hides the flasher for remote admin targets (USB only)', () => {
      renderAdmin({
        capabilities: MESHTASTIC_CAPABILITIES,
        firmwareFlashDevice: mtDevice,
        configTarget: {
          mode: 'remote',
          nodeNum: 1,
          isReady: true,
          isLoading: false,
        },
      });
      expect(screen.queryByTestId('admin-firmware-flash')).toBeNull();
    });

    it('explains why flashing is unavailable when the capability is off', () => {
      renderAdmin({
        capabilities: {
          ...MESHTASTIC_CAPABILITIES,
          hasDeviceFirmwareFlash: false,
        },
      });
      expect(screen.queryByTestId('admin-firmware-flash')).toBeNull();
      expect(
        screen
          .getAllByRole('note')
          .some((n) => n.getAttribute('data-capability-unavailable') === 'firmwareFlash'),
      ).toBe(true);
    });
  });
});
