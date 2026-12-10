import { randomUUID } from 'node:crypto';

import type { IpcMain } from 'electron';
import { dialog } from 'electron';

import {
  type BoundaryPackInspection,
  type BoundaryPackPickResult,
  type GeoLocatedPlace,
  parseGeoLocatePointRequest,
  parseImportBoundaryPackRequest,
} from '@/shared/geoPlace';
import { MS_PER_MINUTE } from '@/shared/timeConstants';

import {
  inspectBoundaryPack,
  installBoundaryPack,
  listBoundaryPacks,
  locatePoint,
  removeBoundaryPack,
} from '../geo/boundary-runtime';
import { sanitizeLogMessage } from '../log-service';

const PENDING_TTL_MS = 10 * MS_PER_MINUTE;
const PENDING_MAX = 4;

export interface GeoBoundaryHandlerDeps {
  ipcMain: IpcMain;
  assertIpcSender: (event: unknown, channel: string) => void;
  boundaryDir: string;
  nearest: (lat: number, lon: number) => GeoLocatedPlace | null;
}

/**
 * Boundary-pack IPC ships as the sibling `geo-boundary-handlers.js` so its parsing and SQLite
 * orchestration stay outside the measured main `index.js` budget.
 */
export function registerGeoBoundaryIpcHandlers(deps: GeoBoundaryHandlerDeps): void {
  const { ipcMain, assertIpcSender, boundaryDir, nearest } = deps;
  const pending = new Map<string, { filePath: string; createdAt: number }>();

  const prune = () => {
    const now = Date.now();
    for (const [id, entry] of pending) {
      if (now - entry.createdAt > PENDING_TTL_MS) pending.delete(id);
    }
    while (pending.size >= PENDING_MAX) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
  };

  ipcMain.handle('geo:locatePoint', async (event, raw: unknown) => {
    assertIpcSender(event, 'geo:locatePoint');
    const request = parseGeoLocatePointRequest(raw);
    if (!request) return null;
    try {
      const boundary = await locatePoint(boundaryDir, request.lat, request.lon);
      if (boundary) return boundary;
      return nearest(request.lat, request.lon);
    } catch (error: unknown) {
      console.warn(
        'mcL1607 [geo] locatePoint failed:',
        sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  });

  ipcMain.handle('geo:boundary-pack-list', async (event) => {
    assertIpcSender(event, 'geo:boundary-pack-list');
    return listBoundaryPacks(boundaryDir);
  });

  ipcMain.handle(
    'geo:boundary-pack-pick',
    async (
      event,
    ): Promise<BoundaryPackPickResult | { ok: false; code: 'cancelled' | 'invalid' | 'io' }> => {
      assertIpcSender(event, 'geo:boundary-pack-pick');
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Boundary pack (SQLite)', extensions: ['sqlite'] }],
      });
      const filePath = result.filePaths[0];
      if (result.canceled || !filePath) return { ok: false, code: 'cancelled' };
      try {
        const inspection: BoundaryPackInspection = await inspectBoundaryPack(boundaryDir, filePath);
        prune();
        const inspectId = randomUUID();
        pending.set(inspectId, { filePath, createdAt: Date.now() });
        return { ok: true, inspectId, ...inspection };
      } catch (error: unknown) {
        const code = (error as { code?: unknown })?.code;
        console.warn(
          'mcL1608 [geo] boundary pack inspect failed:',
          sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
        );
        return { ok: false, code: code === 'invalid' ? 'invalid' : 'io' };
      }
    },
  );

  ipcMain.handle('geo:boundary-pack-import', async (event, raw: unknown) => {
    assertIpcSender(event, 'geo:boundary-pack-import');
    const request = parseImportBoundaryPackRequest(raw);
    if (!request) throw new Error('Invalid boundary pack request');
    const entry = pending.get(request.inspectId);
    if (!request.confirmed || !entry || Date.now() - entry.createdAt > PENDING_TTL_MS) {
      pending.delete(request.inspectId);
      throw new Error('Boundary pack selection expired');
    }
    pending.delete(request.inspectId);
    return installBoundaryPack(boundaryDir, entry.filePath);
  });

  ipcMain.handle('geo:boundary-pack-remove', async (event, id: unknown) => {
    assertIpcSender(event, 'geo:boundary-pack-remove');
    if (typeof id !== 'string') throw new Error('Invalid boundary pack id');
    return { ok: await removeBoundaryPack(boundaryDir, id) };
  });
}
