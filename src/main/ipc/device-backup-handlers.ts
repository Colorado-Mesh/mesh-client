import type { IpcMain } from 'electron';

import type {
  DeviceBackupExportDialogResult,
  DeviceBackupImportDialogResult,
} from '../../shared/deviceBackupTypes';
import {
  showDeviceBackupExportDialog,
  showDeviceBackupImportDialog,
  validateDeviceBackupExportPayload,
} from '../device-backup-file';
import { assertIpcSender } from '../validate-ipc-sender';

export function registerDeviceBackupHandlers(ipcMain: IpcMain): void {
  ipcMain.handle(
    'deviceBackup:exportDialog',
    async (event, payload: unknown): Promise<DeviceBackupExportDialogResult> => {
      assertIpcSender(event, 'deviceBackup:exportDialog');
      const validated = validateDeviceBackupExportPayload(payload);
      if (!validated) {
        return { cancelled: true, error: 'invalid_payload' };
      }
      const rec = payload as Record<string, unknown>;
      const defaultFileName =
        typeof rec.defaultFileName === 'string' ? rec.defaultFileName : undefined;
      return showDeviceBackupExportDialog(validated.content, defaultFileName);
    },
  );

  ipcMain.handle(
    'deviceBackup:importDialog',
    async (event): Promise<DeviceBackupImportDialogResult> => {
      assertIpcSender(event, 'deviceBackup:importDialog');
      return showDeviceBackupImportDialog();
    },
  );
}
