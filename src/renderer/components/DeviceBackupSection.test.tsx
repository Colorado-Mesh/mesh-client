import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import type { DeviceBackupApplySummary } from '@/shared/deviceBackupTypes';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { DeviceBackupSection } from './DeviceBackupSection';

const VALID_FILE = JSON.stringify({ contacts: [], channels: [], radio_settings: {} });

function summary(overrides: Partial<DeviceBackupApplySummary> = {}): DeviceBackupApplySummary {
  return {
    channelsApplied: 0,
    contactsApplied: 0,
    radioApplied: false,
    ownerApplied: false,
    advertApplied: false,
    keysApplied: false,
    skipped: 0,
    ...overrides,
  };
}

async function importWith(
  onImport: (
    raw: string,
    mode: 'merge' | 'replace',
  ) => Promise<DeviceBackupApplySummary | undefined>,
  mode: 'merge' | 'replace' = 'merge',
) {
  const user = userEvent.setup();
  const addToast = vi.fn();
  vi.mocked(window.electronAPI.deviceBackup.importDialog).mockResolvedValueOnce({
    cancelled: false,
    content: VALID_FILE,
  });
  render(
    <DeviceBackupSection
      description="Saves things."
      defaultFileName="backup.mesh-backup.json"
      disabled={false}
      onExport={() => Promise.resolve(null)}
      onImport={onImport}
      addToast={addToast}
    />,
  );
  if (mode === 'replace') await user.click(screen.getByLabelText('Replace (overwrite lists)'));
  await user.click(screen.getByRole('button', { name: 'Import full device backup from file' }));
  const dialog = await screen.findByRole('alertdialog');
  return { user, addToast, dialog };
}

describe('DeviceBackupSection', () => {
  it('says that the file holds channel keys', async () => {
    const { container } = render(
      <DeviceBackupSection
        description="Saves things."
        defaultFileName="backup.mesh-backup.json"
        disabled={false}
        onExport={() => Promise.resolve(null)}
        onImport={() => Promise.resolve(undefined)}
        addToast={vi.fn()}
      />,
    );
    expect(screen.getByText(/holds your channel keys in plain text/)).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('describes Merge as keeping the radio name and settings', async () => {
    const { dialog } = await importWith(() => Promise.resolve(summary()));
    expect(dialog).toHaveTextContent('The radio keeps its own name and radio settings.');
  });

  it('describes Replace as overwriting channels and contacts', async () => {
    const { dialog } = await importWith(() => Promise.resolve(summary()), 'replace');
    expect(dialog).toHaveTextContent('Replace overwrites the channels and contacts');
  });

  it('reports what the restore wrote', async () => {
    const { user, addToast } = await importWith(() =>
      Promise.resolve(summary({ channelsApplied: 2, contactsApplied: 5, skipped: 1 })),
    );
    await user.click(screen.getByRole('button', { name: 'Apply backup' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        'Backup applied. Channels written: 2. Contacts written: 5. Skipped: 1.',
        'success',
      );
    });
  });

  it('does not say nothing was written when only the name was applied', async () => {
    const { user, addToast } = await importWith(
      () => Promise.resolve(summary({ ownerApplied: true })),
      'replace',
    );
    await user.click(screen.getByRole('button', { name: 'Apply backup' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        'Backup applied. Channels written: 0. Contacts written: 0. Skipped: 0.',
        'success',
      );
    });
  });

  it('warns when the restore wrote nothing', async () => {
    const { user, addToast } = await importWith(() => Promise.resolve(summary({ skipped: 3 })));
    await user.click(screen.getByRole('button', { name: 'Apply backup' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        expect.stringMatching(/^Nothing was written/),
        'warning',
      );
    });
  });

  it('shows the refusal message when the file has bad entries', async () => {
    const { user, addToast } = await importWith(() =>
      Promise.reject(new Error('deviceBackup.invalidContents')),
    );
    await user.click(screen.getByRole('button', { name: 'Apply backup' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        'The backup file has entries that are not valid. Nothing was changed.',
        'error',
      );
    });
  });

  it('nudges Backup this radio when exporting without a key archive', async () => {
    const user = userEvent.setup();
    const onOpenBackupWizard = vi.fn();
    const onExport = vi.fn().mockResolvedValue('{"ok":true}');
    render(
      <DeviceBackupSection
        description="Saves things."
        defaultFileName="backup.mesh-backup.json"
        disabled={false}
        onExport={onExport}
        onImport={() => Promise.resolve(undefined)}
        addToast={vi.fn()}
        keyBackupProtocol="meshtastic"
        localNodeKey={0x11}
        hasLocalKeyArchive={false}
        onOpenBackupWizard={onOpenBackupWizard}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Export full device backup to file' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/Private keys are not in this file/i);
    await user.click(screen.getByRole('button', { name: 'Open Backup this radio' }));
    expect(onOpenBackupWizard).toHaveBeenCalled();
    expect(onExport).not.toHaveBeenCalled();
  });

  it('offers restore keys after import when a local archive exists', async () => {
    const user = userEvent.setup();
    const onRestoreLocalKeys = vi.fn().mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.deviceBackup.importDialog).mockResolvedValueOnce({
      cancelled: false,
      content: VALID_FILE,
    });
    render(
      <DeviceBackupSection
        description="Saves things."
        defaultFileName="backup.mesh-backup.json"
        disabled={false}
        onExport={() => Promise.resolve(null)}
        onImport={() => Promise.resolve(summary({ channelsApplied: 1 }))}
        addToast={vi.fn()}
        keyBackupProtocol="meshtastic"
        localNodeKey={0x11}
        hasLocalKeyArchive
        onRestoreLocalKeys={onRestoreLocalKeys}
        onOpenRestoreWizard={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Import full device backup from file' }));
    await user.click(screen.getByRole('button', { name: 'Apply backup' }));
    const nudge = await screen.findByRole('alertdialog');
    expect(nudge).toHaveTextContent(/Restore identity keys next/i);
    await user.click(screen.getByRole('button', { name: 'Restore keys' }));
    expect(onRestoreLocalKeys).toHaveBeenCalled();
  });
});
