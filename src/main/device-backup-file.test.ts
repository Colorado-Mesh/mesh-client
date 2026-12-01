import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showSaveDialog = vi.fn();
const showOpenDialog = vi.fn();

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: {
    showSaveDialog: (...args: unknown[]) => showSaveDialog(...args),
    showOpenDialog: (...args: unknown[]) => showOpenDialog(...args),
  },
}));

import { showDeviceBackupExportDialog, showDeviceBackupImportDialog } from './device-backup-file';

// OS-specific: POSIX mode bits do not exist on Windows; the write itself is shared.
const describePosix = process.platform === 'win32' ? describe.skip : describe;

/** Read mode and contents through one descriptor, so both describe the same file. */
function readModeAndContents(file: string): { mode: number; contents: string } {
  const fd = fs.openSync(file, 'r');
  try {
    return { mode: fs.fstatSync(fd).mode & 0o777, contents: fs.readFileSync(fd, 'utf8') };
  } finally {
    fs.closeSync(fd);
  }
}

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
    expect(readModeAndContents(target)).toEqual({ mode: 0o600, contents: '{"secret":"x"}' });
  });

  it('tightens an existing backup file before writing over it', async () => {
    fs.writeFileSync(target, 'old contents', { mode: 0o644 });
    fs.chmodSync(target, 0o644);
    await showDeviceBackupExportDialog('{"secret":"y"}');
    expect(readModeAndContents(target)).toEqual({ mode: 0o600, contents: '{"secret":"y"}' });
  });
});

describe('device backup import file', () => {
  let dir: string;
  let target: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-device-backup-import-'));
    target = path.join(dir, 'radio.mesh-backup.json');
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [target] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('returns parse_failed for a file that is not valid JSON', async () => {
    fs.writeFileSync(target, '{ not json', 'utf8');
    await expect(showDeviceBackupImportDialog()).resolves.toEqual({
      cancelled: true,
      error: 'parse_failed',
    });
  });

  it('returns the content of a valid backup file', async () => {
    fs.writeFileSync(target, '{"format":"mesh-backup"}', 'utf8');
    await expect(showDeviceBackupImportDialog()).resolves.toEqual({
      cancelled: false,
      path: target,
      content: '{"format":"mesh-backup"}',
    });
  });
});
