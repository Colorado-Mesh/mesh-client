import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { saveMeshtasticDmKeyBackup } from '../lib/meshtasticDmKeyBackupStorage';
import { resetSecureSecretCacheForTests } from '../lib/secureSecretStorage';
import { DeviceBackupRestoreWizard } from './DeviceBackupRestoreWizard';

describe('DeviceBackupRestoreWizard', () => {
  const addToast = vi.fn();
  const onClose = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
    addToast.mockClear();
    onClose.mockClear();
    vi.mocked(window.electronAPI.deviceBackup.exportDialog).mockReset();
    vi.mocked(window.electronAPI.deviceBackup.importDialog).mockReset();
  });

  it('walks backup overview → keys → export → done', async () => {
    const user = userEvent.setup();
    const publicKey = new Uint8Array(32).fill(1);
    const privateKey = new Uint8Array(32).fill(2);
    const onExport = vi.fn().mockResolvedValue('{"ok":true}');
    vi.mocked(window.electronAPI.deviceBackup.exportDialog).mockResolvedValue({
      cancelled: false,
      path: '/tmp/backup.mesh-backup.json',
    });

    const { container } = render(
      <DeviceBackupRestoreWizard
        mode="backup"
        protocol="meshtastic"
        disabled={false}
        safeStorageAvailable
        localNodeKey={0x42}
        localNodeLabel="Test Node"
        canBackup
        defaultFileName="backup.mesh-backup.json"
        onMeshtasticBackup={vi.fn().mockResolvedValue({ publicKey, privateKey })}
        onMeshcoreBackup={vi.fn()}
        onMeshtasticRestore={vi.fn()}
        onMeshcoreRestore={vi.fn()}
        onExportDeviceBackup={onExport}
        onImportDeviceBackup={vi.fn()}
        addToast={addToast}
        onClose={onClose}
      />,
    );

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    expect(screen.getByRole('dialog', { name: 'Backup this radio' })).toBeInTheDocument();
    expect(screen.getByText(/two parts/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Backup Keys' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('Keys backed up for Test Node.', 'success');
    });

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Export device backup…' }));
    await waitFor(() => {
      expect(onExport).toHaveBeenCalled();
    });
    expect(screen.getByText(/Identity keys archived/i)).toBeInTheDocument();
    expect(screen.getByText(/Device backup file saved/i)).toBeInTheDocument();
  });

  it('requires confirm before skipping backup keys', async () => {
    const user = userEvent.setup();
    render(
      <DeviceBackupRestoreWizard
        mode="backup"
        protocol="meshtastic"
        disabled={false}
        safeStorageAvailable
        localNodeKey={0x42}
        localNodeLabel="Test Node"
        canBackup
        defaultFileName="backup.mesh-backup.json"
        onMeshtasticBackup={vi.fn()}
        onMeshcoreBackup={vi.fn()}
        onMeshtasticRestore={vi.fn()}
        onMeshcoreRestore={vi.fn()}
        onExportDeviceBackup={vi.fn()}
        onImportDeviceBackup={vi.fn()}
        addToast={addToast}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Skip keys' }));
    const skipDialog = screen.getByRole('alertdialog');
    expect(skipDialog).toHaveTextContent(/cannot restore/i);
    const skipConfirm = screen.getAllByRole('button', { name: 'Skip keys' });
    await user.click(skipConfirm[skipConfirm.length - 1]);
    expect(screen.getByText(/Export channels, contacts/i)).toBeInTheDocument();
  });

  it('restores keys then imports device config', async () => {
    const user = userEvent.setup();
    const pub = new Uint8Array(32).fill(3);
    const priv = new Uint8Array(32).fill(4);
    await saveMeshtasticDmKeyBackup({
      nodeNum: 0x42,
      publicKey: pub,
      privateKey: priv,
      nodeLabel: 'Test Node',
    });
    const onRestore = vi.fn().mockResolvedValue(true);
    const onImport = vi.fn().mockResolvedValue({
      channelsApplied: 1,
      contactsApplied: 0,
      radioApplied: false,
      ownerApplied: false,
      advertApplied: false,
      keysApplied: false,
      skipped: 0,
    });
    vi.mocked(window.electronAPI.deviceBackup.importDialog).mockResolvedValue({
      cancelled: false,
      content: JSON.stringify({ contacts: [], channels: [], radio_settings: {} }),
    });

    render(
      <DeviceBackupRestoreWizard
        mode="restore"
        protocol="meshtastic"
        disabled={false}
        safeStorageAvailable
        localNodeKey={0x42}
        localNodeLabel="Test Node"
        canBackup
        defaultFileName="backup.mesh-backup.json"
        onMeshtasticBackup={vi.fn()}
        onMeshcoreBackup={vi.fn()}
        onMeshtasticRestore={onRestore}
        onMeshcoreRestore={vi.fn()}
        onExportDeviceBackup={vi.fn()}
        onImportDeviceBackup={onImport}
        addToast={addToast}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Restore Keys' }));
    const confirmRestore = screen.getAllByRole('button', { name: 'Restore Keys' });
    await user.click(confirmRestore[confirmRestore.length - 1]);
    await waitFor(() => {
      expect(onRestore).toHaveBeenCalledWith(pub, priv);
    });

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Import device backup…' }));
    await user.click(screen.getByRole('button', { name: 'Apply backup' }));
    await waitFor(() => {
      expect(onImport).toHaveBeenCalled();
    });
    expect(screen.getByText(/Identity keys restored/i)).toBeInTheDocument();
  });

  it('keeps wizard open and traps Tab inside nested ConfirmModal on Escape/Tab', async () => {
    const user = userEvent.setup();
    render(
      <DeviceBackupRestoreWizard
        mode="backup"
        protocol="meshtastic"
        disabled={false}
        safeStorageAvailable
        localNodeKey={0x42}
        localNodeLabel="Test Node"
        canBackup
        defaultFileName="backup.mesh-backup.json"
        onMeshtasticBackup={vi.fn()}
        onMeshcoreBackup={vi.fn()}
        onMeshtasticRestore={vi.fn()}
        onMeshcoreRestore={vi.fn()}
        onExportDeviceBackup={vi.fn()}
        onImportDeviceBackup={vi.fn()}
        addToast={addToast}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Skip keys' }));
    const confirmDialog = screen.getByRole('alertdialog');
    expect(confirmDialog).toBeInTheDocument();

    // Tab stays inside nested ConfirmModal instead of jumping back into wizard controls underneath.
    await user.tab();
    expect(confirmDialog.contains(document.activeElement)).toBe(true);

    // Escape closes ONLY the nested ConfirmModal, never the parent wizard.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Backup this radio' })).toBeInTheDocument();
  });
});
