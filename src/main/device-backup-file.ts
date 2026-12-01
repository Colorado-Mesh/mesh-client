import { BrowserWindow, dialog } from 'electron';
import fs from 'fs';

import {
  DEVICE_BACKUP_FILE_EXTENSION,
  DEVICE_BACKUP_MAX_BYTES,
  type DeviceBackupExportDialogResult,
  type DeviceBackupImportDialogResult,
} from '../shared/deviceBackupTypes';
import { logCaughtDebug } from './caughtErrorPolicy';
import { readFileUpTo } from './readFileUpTo';
import { sanitizeLogMessage } from './sanitize-log-message';

function dialogParent(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined;
}

function defaultExportName(): string {
  return `mesh-client-device-backup-${new Date().toISOString().slice(0, 10)}.json`;
}

function validateExportContent(content: unknown): string | null {
  if (typeof content !== 'string') return null;
  if (Buffer.byteLength(content, 'utf8') > DEVICE_BACKUP_MAX_BYTES) return null;
  return content;
}

/** Backups hold channel secrets in plain text; same mode as the identity vault. */
const BACKUP_FILE_MODE = 0o600;

/**
 * Write `content` readable by the owner only. `open` applies the mode only when it creates the
 * file, so an existing file is truncated, then narrowed with chmod, then written: the secrets
 * never sit in a wider-mode file. A chmod refusal (FAT volumes, Windows ACLs) does not stop the
 * export; the file keeps whatever the volume allows.
 */
async function writeOwnerOnlyFile(filePath: string, content: string): Promise<void> {
  const handle = await fs.promises.open(filePath, 'w', BACKUP_FILE_MODE);
  try {
    try {
      await handle.chmod(BACKUP_FILE_MODE);
    } catch (e: unknown) {
      logCaughtDebug('device-backup-file:chmod', e);
    }
    await handle.writeFile(content, 'utf8');
  } finally {
    await handle.close();
  }
}

export async function showDeviceBackupExportDialog(
  content: string,
  defaultFileName?: string,
): Promise<DeviceBackupExportDialogResult> {
  if (Buffer.byteLength(content, 'utf8') > DEVICE_BACKUP_MAX_BYTES) {
    return { cancelled: true, error: 'payload_too_large' };
  }
  const parent = dialogParent();
  const options = {
    title: 'Export device backup',
    defaultPath: defaultFileName ?? defaultExportName(),
    filters: [
      {
        name: 'Mesh device backup',
        extensions: ['json', DEVICE_BACKUP_FILE_EXTENSION.replace(/\.json$/, '')],
      },
    ],
  };
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) {
    return { cancelled: true };
  }
  try {
    await writeOwnerOnlyFile(result.filePath, content);
    return { cancelled: false, path: result.filePath };
  } catch (e: unknown) {
    console.warn(
      'mcL1522 [device-backup-file] export write failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return { cancelled: true, error: 'write_failed' };
  }
}

export async function showDeviceBackupImportDialog(): Promise<DeviceBackupImportDialogResult> {
  const parent = dialogParent();
  const options = {
    title: 'Import device backup',
    filters: [
      {
        name: 'Mesh device backup',
        extensions: ['json', DEVICE_BACKUP_FILE_EXTENSION.replace(/\.json$/, '')],
      },
      { name: 'JSON', extensions: ['json'] },
    ],
    properties: ['openFile' as const],
  };
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) {
    return { cancelled: true };
  }
  const filePath = result.filePaths[0];
  try {
    const buffer = await readFileUpTo(filePath, DEVICE_BACKUP_MAX_BYTES);
    const content = buffer.toString('utf8');
    try {
      JSON.parse(content);
    } catch (parseErr) {
      console.warn(
        'mcL1556 [device-backup-file] import JSON parse failed:',
        sanitizeLogMessage(parseErr instanceof Error ? parseErr.message : String(parseErr)),
      );
      return { cancelled: true, error: 'parse_failed' };
    }
    return { cancelled: false, path: filePath, content };
  } catch (err) {
    const tooLarge = err instanceof Error && err.message === 'File too large';
    console.warn(
      'mcL1523 [device-backup-file] import read failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    return {
      cancelled: true,
      error: tooLarge ? 'file_too_large' : 'read_failed',
    };
  }
}

export function validateDeviceBackupExportPayload(payload: unknown): { content: string } | null {
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as Record<string, unknown>;
  const content = validateExportContent(rec.content);
  if (!content) return null;
  return { content };
}
