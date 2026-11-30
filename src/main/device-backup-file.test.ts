import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showSaveDialog = vi.fn();

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: { showSaveDialog: (...args: unknown[]) => showSaveDialog(...args) },
}));

import { showDeviceBackupExportDialog } from './device-backup-file';

// OS-specific: POSIX mode bits do not exist on Windows; the write itself is shared.
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('device backup export file mode', () => {
  let dir: string;
  let target: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-device-backup-'));
    target = path.join(dir, 'radio.mesh-backup.json');
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes a new backup readable by the owner only', async () => {
    const result = await showDeviceBackupExportDialog('{"secret":"x"}');
    expect(result).toEqual({ cancelled: false, path: target });
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(target, 'utf8')).toBe('{"secret":"x"}');
  });

  it('tightens an existing backup file before writing over it', async () => {
    fs.writeFileSync(target, 'old contents', { mode: 0o644 });
    fs.chmodSync(target, 0o644);
    await showDeviceBackupExportDialog('{"secret":"y"}');
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(target, 'utf8')).toBe('{"secret":"y"}');
  });
});
