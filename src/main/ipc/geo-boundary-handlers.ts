import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';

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
  sha256BoundaryPackFile,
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

interface PendingPack {
  filePath: string;
  createdAt: number;
  /** Identity of the file the preview described; confirmation must see the same file. */
  identity: { dev: number; ino: number; size: number; mtimeMs: number };
  sha256: string;
  installing: boolean;
}

async function fileIdentity(filePath: string): Promise<PendingPack['identity'] | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    // catch-no-log-ok missing/replaced selection is reported to the renderer
    return null;
  }
}

function sameFile(left: PendingPack['identity'], right: PendingPack['identity']): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

/**
 * Boundary-pack IPC ships as the sibling `geo-boundary-handlers.js` so its parsing and SQLite
 * orchestration stay outside the measured main `index.js` budget.
 */
export function registerGeoBoundaryIpcHandlers(deps: GeoBoundaryHandlerDeps): void {
  const { ipcMain, assertIpcSender, boundaryDir, nearest } = deps;
  const pending = new Map<string, PendingPack>();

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
      // Boundary packs are an enhancement; a broken registry must not hide the gazetteer fallback.
      return nearest(request.lat, request.lon);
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
        const sha256Before = await sha256BoundaryPackFile(filePath);
        const inspection: BoundaryPackInspection = await inspectBoundaryPack(boundaryDir, filePath);
        const sha256 = await sha256BoundaryPackFile(filePath);
        if (sha256 !== sha256Before) throw new Error('Selected pack changed during preview');
        const identity = await fileIdentity(filePath);
        if (!identity) throw new Error('Selected pack is unavailable');
        prune();
        const inspectId = randomUUID();
        pending.set(inspectId, {
          filePath,
          createdAt: Date.now(),
          identity,
          sha256,
          installing: false,
        });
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
    if (entry.installing) throw new Error('Boundary pack installation already in progress');
    entry.installing = true;
    try {
      // The preview described one file; refuse to install a replacement under the same path.
      const identity = await fileIdentity(entry.filePath);
      if (!identity || !sameFile(identity, entry.identity)) {
        throw new Error('Boundary pack changed since preview; select it again');
      }
      const currentSha = await sha256BoundaryPackFile(entry.filePath);
      if (currentSha !== entry.sha256) {
        throw new Error('Boundary pack changed since preview; select it again');
      }
      const installed = await installBoundaryPack(boundaryDir, entry.filePath, entry.sha256);
      pending.delete(request.inspectId);
      return installed;
    } catch (error: unknown) {
      // Keep the selection retryable after a failed install.
      entry.installing = false;
      throw error;
    }
  });

  ipcMain.handle('geo:boundary-pack-remove', async (event, id: unknown) => {
    assertIpcSender(event, 'geo:boundary-pack-remove');
    if (typeof id !== 'string') throw new Error('Invalid boundary pack id');
    return { ok: await removeBoundaryPack(boundaryDir, id) };
  });
}
