// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import type {
  BrowserWindow,
  ipcMain,
  IpcMainInvokeEvent,
  OpenDialogOptions,
  SaveDialogOptions,
} from 'electron';
import { app, dialog } from 'electron';

import { joinUnderRoot } from '../../shared/pathUnderRoot';
import { MS_PER_MINUTE } from '../../shared/timeConstants';
import { logCaughtDebug } from '../caughtDebugLog';
import { createIpcRateLimiter } from '../ipcRateLimit';
import { createQuantlinksRpc } from '../quantlinks-rpc';
import {
  quantlinksSidecarCandidates,
  QuantlinksSidecarManager,
} from '../quantlinks-sidecar-manager';

export interface QuantlinksIpcDeps {
  ipcMain: typeof ipcMain;
  getMainWindow: () => BrowserWindow | null;
  /** Main-owned sender check (includes suspension fence). */
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

let sidecar: QuantlinksSidecarManager | null = null;

/** Stops the sidecar if this integration module has been loaded. */
export async function stopQuantlinksSidecarManager(): Promise<void> {
  await sidecar?.stop();
}

const controlLimit = createIpcRateLimiter({
  max: 240,
  windowMs: MS_PER_MINUTE,
  label: 'quantlinks',
});
const mediaLimit = createIpcRateLimiter({
  max: 900,
  windowMs: MS_PER_MINUTE,
  label: 'quantlinks-media',
});

/** Registers narrow quantlinks IPC. Keys and grants stay in the sidecar. */
export function registerQuantlinksIpcHandlers(deps: QuantlinksIpcDeps): void {
  const manager = new QuantlinksSidecarManager(
    () =>
      quantlinksSidecarCandidates({
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        platform: process.platform,
        override: process.env.MESH_CLIENT_QUANTLINKS_SIDECAR,
      }),
    (event) => {
      const window = deps.getMainWindow();
      if (window && !window.isDestroyed()) window.webContents.send('quantlinks:event', event);
    },
  );
  sidecar = manager;

  const rpc = createQuantlinksRpc({
    call: async (method, params) =>
      manager.start(joinUnderRoot(app.getPath('userData'), 'quantlinks'))
        ? manager.call(method, params)
        : { ok: false, code: 'missing' },
    openPath: async (kind) => {
      const window = deps.getMainWindow();
      const options: OpenDialogOptions =
        kind === 'directory'
          ? { properties: ['openDirectory', 'showHiddenFiles'] }
          : { properties: ['openFile', 'showHiddenFiles'] };
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    savePath: async (suggested) => {
      const window = deps.getMainWindow();
      const options: SaveDialogOptions = {
        defaultPath: joinUnderRoot(app.getPath('downloads'), suggested),
      };
      const result = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? null : result.filePath;
    },
  });

  deps.ipcMain.handle('quantlinks:call', async (event, method: unknown, params: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:call');
    (method === 'mediaRead' ? mediaLimit : controlLimit).checkOrThrow();
    try {
      return await rpc(method, params);
    } catch (err) {
      logCaughtDebug('quantlinks', err);
      return { ok: false, code: 'internal' };
    }
  });
}
