// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { join } from 'node:path';

import type { BrowserWindow, ipcMain, IpcMainInvokeEvent } from 'electron';
import { app, dialog } from 'electron';

import { isQuantlinksRemoteInvitation } from '../../shared/quantlinks-types';
import { MS_PER_MINUTE } from '../../shared/timeConstants';
import { createIpcRateLimiter } from '../ipcRateLimit';
import { QuantlinksSidecarManager } from '../quantlinks-sidecar-manager';

export interface QuantlinksIpcDeps {
  ipcMain: typeof ipcMain;
  getMainWindow: () => BrowserWindow | null;
  /** Main-owned sender check (includes suspension fence). */
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

let quantlinksSidecarManager: QuantlinksSidecarManager | null = null;

function ensureManager(): Promise<QuantlinksSidecarManager> {
  quantlinksSidecarManager ??= new QuantlinksSidecarManager();
  return Promise.resolve(quantlinksSidecarManager);
}

/** Stops the sidecar if this integration module has been loaded. */
export async function stopQuantlinksSidecarManager(): Promise<void> {
  const manager = quantlinksSidecarManager;
  quantlinksSidecarManager = null;
  await manager?.stop();
}

const quantlinksIpcRateLimit = createIpcRateLimiter({
  max: 120,
  windowMs: MS_PER_MINUTE,
  label: 'quantlinks',
});

function requireString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new Error(`invalid quantlinks ${field}`);
  }
  return value;
}

function parseRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** Registers narrow quantlinks IPC. Keys and grants stay in the sidecar. */
export function registerQuantlinksIpcHandlers(deps: QuantlinksIpcDeps): void {
  let localNodeStateDir: string | null = null;
  const stateDir = () => join(app.getPath('userData'), 'quantlinks');
  const manager = async () => {
    const instance = await ensureManager();
    await instance.ensureStarted(stateDir());
    return instance;
  };

  deps.ipcMain.handle('quantlinks:status', async (event) => {
    deps.assertIpcSender(event, 'quantlinks:status');
    quantlinksIpcRateLimit.checkOrThrow();
    return (await manager()).call('status');
  });

  deps.ipcMain.handle('quantlinks:chooseNodeStateDir', async (event) => {
    deps.assertIpcSender(event, 'quantlinks:chooseNodeStateDir');
    quantlinksIpcRateLimit.checkOrThrow();
    const window = deps.getMainWindow();
    const result = window
      ? await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || result.filePaths.length === 0) return { selected: false };
    localNodeStateDir = result.filePaths[0] ?? null;
    return { selected: localNodeStateDir !== null };
  });

  deps.ipcMain.handle('quantlinks:pairingBegin', async (event, rawLabel: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:pairingBegin');
    quantlinksIpcRateLimit.checkOrThrow();
    if (!localNodeStateDir) throw new Error('select the quantlinks node state directory first');
    const label = typeof rawLabel === 'string' && rawLabel.length <= 80 ? rawLabel : 'mesh-client';
    return (await manager()).call('pairingBegin', { nodeStateDir: localNodeStateDir, label });
  });

  deps.ipcMain.handle('quantlinks:remotePairingBegin', async (event, rawInvitation: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:remotePairingBegin');
    quantlinksIpcRateLimit.checkOrThrow();
    if (!isQuantlinksRemoteInvitation(rawInvitation)) {
      throw new Error('invalid quantlinks invitation');
    }
    return (await manager()).call('remotePairingBegin', { invitation: rawInvitation });
  });

  deps.ipcMain.handle('quantlinks:pairingPoll', async (event) => {
    deps.assertIpcSender(event, 'quantlinks:pairingPoll');
    quantlinksIpcRateLimit.checkOrThrow();
    return (await manager()).call('pairingPoll');
  });

  deps.ipcMain.handle('quantlinks:listResources', async (event, rawKind: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:listResources');
    quantlinksIpcRateLimit.checkOrThrow();
    const kind = requireString(rawKind, 'resource kind', 32);
    return (await manager()).call('listResources', { kind });
  });

  deps.ipcMain.handle('quantlinks:applyChange', async (event, rawRequest: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:applyChange');
    quantlinksIpcRateLimit.checkOrThrow();
    const request = parseRecord(rawRequest);
    const resource = requireString(request.resource, 'resource', 128);
    return (await manager()).call('applyChange', {
      resource,
      expectedRevision: request.expectedRevision,
      set: parseRecord(request.set),
    });
  });

  deps.ipcMain.handle('quantlinks:listObjects', async (event, rawMailbox: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:listObjects');
    quantlinksIpcRateLimit.checkOrThrow();
    const mailbox = requireString(rawMailbox, 'mailbox', 256);
    return (await manager()).call('listObjects', { mailbox });
  });

  deps.ipcMain.handle('quantlinks:downloadSave', async (event, rawRequest: unknown) => {
    deps.assertIpcSender(event, 'quantlinks:downloadSave');
    quantlinksIpcRateLimit.checkOrThrow();
    const request = parseRecord(rawRequest);
    const mailbox = requireString(request.mailbox, 'mailbox', 256);
    if (!Array.isArray(request.objectId)) throw new Error('invalid quantlinks object id');
    const window = deps.getMainWindow();
    const dialogOptions = {
      defaultPath: join(app.getPath('downloads'), 'quantlinks-object'),
      title: 'Save quantlinks object',
    };
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions);
    if (result.canceled || !result.filePath) return { saved: false };
    const saved = await (
      await manager()
    ).call('downloadSave', {
      mailbox,
      objectId: request.objectId,
      destination: result.filePath,
    });
    return { saved: true, ...(typeof saved === 'object' && saved !== null ? saved : {}) };
  });
}
