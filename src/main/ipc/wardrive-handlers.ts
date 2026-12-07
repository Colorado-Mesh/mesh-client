import fs from 'node:fs';

import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { dialog } from 'electron';
import { strToU8 } from 'fflate';

import { WARDRIVE_IPC, type WardriveSessionSummary } from '../../shared/hobbyistGapsContracts';
import { isMeshProtocol } from '../../shared/meshProtocol';
import {
  isValidWardriveLatLon,
  type WardriveExportFormat,
  type WardriveRecordPacketInput,
  type WardriveRecordPointInput,
  type WardriveStartOptions,
} from '../../shared/wardriveTypes';
import { logCaughtDebug } from '../caughtErrorPolicy';
import type { NodeSqliteDB } from '../db-compat';
import { sanitizeLogMessage } from '../sanitize-log-message';
import {
  clearAllWardriveData,
  endOpenWardriveSessions,
  getActiveWardriveSession,
  getWardriveSession,
  listWardriveSessions,
  listWardriveSnifferEvents,
  listWardriveTrackPoints,
  recordWardrivePacket,
  recordWardrivePoint,
  startWardriveSession,
  stopWardriveSession,
} from '../wardrive-db';
import {
  wardriveSessionsToCsv,
  wardriveToGeoJson,
  wardriveTrackToCsv,
  wardriveTrackToGpx,
} from '../wardrive-export';
import { zipEntriesToBuffer } from '../zip-async';

export interface WardriveHandlerDeps {
  getDatabase: () => NodeSqliteDB;
  getMainWindow: () => BrowserWindow | null;
  /**
   * Main's sender guard. This module ships as its own bundle, so importing
   * `validate-ipc-sender` here would give it a separate suspended-sender set that the
   * `session:clearData` fence (`suspendIpcSender` in index.ts) never reaches.
   */
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

function parseStartOptions(raw: unknown): WardriveStartOptions {
  if (raw == null || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 120) : undefined;
  const identityId =
    typeof rec.identityId === 'string' ? rec.identityId.trim().slice(0, 128) : undefined;
  return { label, identityId };
}

function parseRecordPoint(raw: unknown): WardriveRecordPointInput | null {
  if (raw == null || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId : '';
  const pointRaw = rec.point;
  if (!sessionId || pointRaw == null || typeof pointRaw !== 'object') return null;
  const p = pointRaw as Record<string, unknown>;
  // No coercion: Number(null), Number('') and Number([]) are 0, a real position.
  const lat = p.lat;
  const lon = p.lon;
  const recordedAt =
    typeof p.recordedAt === 'number'
      ? p.recordedAt
      : typeof rec.recordedAt === 'number'
        ? rec.recordedAt
        : Date.now();
  if (typeof lat !== 'number' || typeof lon !== 'number' || !isValidWardriveLatLon(lat, lon)) {
    return null;
  }
  return {
    sessionId,
    point: {
      recordedAt,
      lat,
      lon,
      altM: typeof p.altM === 'number' ? p.altM : null,
      accuracyM: typeof p.accuracyM === 'number' ? p.accuracyM : null,
    },
  };
}

function parseRecordPacket(raw: unknown): WardriveRecordPacketInput | null {
  if (raw == null || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId : '';
  const protocol = typeof rec.protocol === 'string' ? rec.protocol : '';
  const source = rec.source === 'mqtt' ? 'mqtt' : rec.source === 'rf' ? 'rf' : null;
  const recordedAt = typeof rec.recordedAt === 'number' ? rec.recordedAt : Date.now();
  if (!sessionId || !isMeshProtocol(protocol) || !source) return null;
  const hasPosition = isValidWardriveLatLon(rec.lat, rec.lon);
  return {
    sessionId,
    recordedAt,
    protocol,
    source,
    lat: hasPosition ? (rec.lat as number) : null,
    lon: hasPosition ? (rec.lon as number) : null,
    portLabel: typeof rec.portLabel === 'string' ? rec.portLabel.slice(0, 64) : undefined,
    fromNodeId: typeof rec.fromNodeId === 'number' ? rec.fromNodeId : null,
    snr: typeof rec.snr === 'number' ? rec.snr : null,
    rssi: typeof rec.rssi === 'number' ? rec.rssi : null,
    packetId: typeof rec.packetId === 'number' ? rec.packetId : null,
    hopsAway: typeof rec.hopsAway === 'number' ? rec.hopsAway : null,
    payloadPreview: typeof rec.payloadPreview === 'string' ? rec.payloadPreview : undefined,
  };
}

const EXPORT_EXT: Record<WardriveExportFormat, string> = {
  gpx: 'gpx',
  geojson: 'geojson',
  csv: 'csv',
  zip: 'zip',
};

function isExportFormat(raw: unknown): raw is WardriveExportFormat {
  return typeof raw === 'string' && Object.hasOwn(EXPORT_EXT, raw);
}

export function registerWardriveHandlers(ipcMain: IpcMain, deps: WardriveHandlerDeps): void {
  const { assertIpcSender } = deps;
  // Sessions still open from an earlier run end on this process's first database use, so a
  // relaunch never resumes logging without a new Start. Renderer reloads (including the
  // Clear All Local Data reload) stay in this process and keep an active session.
  let openSessionsEnded = false;
  const db = (): NodeSqliteDB => {
    const database = deps.getDatabase();
    if (!openSessionsEnded) {
      openSessionsEnded = true;
      try {
        const ended = endOpenWardriveSessions(database);
        if (ended > 0) {
          console.debug(`[wardrive] ended ${ended} session(s) left open`); // log-filter-ok wardrive spans every protocol, so the App log panel shows it for all
        }
      } catch (err) {
        console.warn(
          'mcL1551 [wardrive] could not end sessions left open by an earlier run:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
      }
    }
    return database;
  };

  ipcMain.handle('wardrive:clearAll', (event): { ok: true } => {
    assertIpcSender(event, WARDRIVE_IPC.clearAll);
    clearAllWardriveData(db());
    return { ok: true };
  });

  ipcMain.handle('wardrive:start', (event, raw: unknown): WardriveSessionSummary => {
    assertIpcSender(event, WARDRIVE_IPC.start);
    const opts = parseStartOptions(raw);
    const label = opts.label?.length ? opts.label : 'Wardrive';
    const identityId = opts.identityId?.length ? opts.identityId : '';
    return startWardriveSession(db(), identityId, label);
  });

  ipcMain.handle('wardrive:stop', (event): WardriveSessionSummary | null => {
    assertIpcSender(event, WARDRIVE_IPC.stop);
    const active = getActiveWardriveSession(db());
    if (!active) return null;
    return stopWardriveSession(db(), active.id);
  });

  ipcMain.handle('wardrive:list', (event): WardriveSessionSummary[] => {
    assertIpcSender(event, WARDRIVE_IPC.list);
    return listWardriveSessions(db());
  });

  ipcMain.handle('wardrive:getActive', (event): WardriveSessionSummary | null => {
    assertIpcSender(event, WARDRIVE_IPC.getActive);
    return getActiveWardriveSession(db());
  });

  ipcMain.handle(
    'wardrive:getTrack',
    (event, sessionIdRaw: unknown): { points: WardriveRecordPointInput['point'][] } => {
      assertIpcSender(event, WARDRIVE_IPC.getTrack);
      const sessionId = typeof sessionIdRaw === 'string' ? sessionIdRaw : '';
      if (!sessionId) return { points: [] };
      return { points: listWardriveTrackPoints(db(), sessionId) };
    },
  );

  ipcMain.handle('wardrive:recordPoint', (event, raw: unknown): { ok: boolean } => {
    assertIpcSender(event, WARDRIVE_IPC.recordPoint);
    const input = parseRecordPoint(raw);
    if (!input) return { ok: false };
    return { ok: recordWardrivePoint(db(), input) };
  });

  ipcMain.handle('wardrive:recordPacket', (event, raw: unknown): { ok: boolean } => {
    assertIpcSender(event, WARDRIVE_IPC.recordPacket);
    const input = parseRecordPacket(raw);
    if (!input) return { ok: false };
    return { ok: recordWardrivePacket(db(), input) };
  });

  ipcMain.handle(
    'wardrive:export',
    async (
      event,
      sessionIdRaw: unknown,
      formatRaw: unknown,
    ): Promise<{ cancelled: boolean; path?: string }> => {
      assertIpcSender(event, WARDRIVE_IPC.export);
      const sessionId = typeof sessionIdRaw === 'string' ? sessionIdRaw : '';
      if (!sessionId || !isExportFormat(formatRaw)) {
        return { cancelled: true };
      }
      const format = formatRaw;
      const session = getWardriveSession(db(), sessionId);
      if (!session) return { cancelled: true };
      const points = listWardriveTrackPoints(db(), sessionId);
      const packets = listWardriveSnifferEvents(db(), sessionId);
      const parent = deps.getMainWindow();
      const stamp = new Date(session.startedAt).toISOString().slice(0, 10);
      const base = `wardrive-${stamp}-${sessionId.slice(0, 8)}`;
      const save = await (parent
        ? dialog.showSaveDialog(parent, {
            title: 'Export wardrive session',
            defaultPath: `${base}.${EXPORT_EXT[format]}`,
            filters: [{ name: format.toUpperCase(), extensions: [EXPORT_EXT[format]] }],
          })
        : dialog.showSaveDialog({
            title: 'Export wardrive session',
            defaultPath: `${base}.${EXPORT_EXT[format]}`,
            filters: [{ name: format.toUpperCase(), extensions: [EXPORT_EXT[format]] }],
          }));
      if (save.canceled || !save.filePath) return { cancelled: true };
      try {
        if (format === 'gpx') {
          await fs.promises.writeFile(save.filePath, wardriveTrackToGpx(session, points), 'utf8');
        } else if (format === 'geojson') {
          await fs.promises.writeFile(
            save.filePath,
            wardriveToGeoJson(session, points, packets),
            'utf8',
          );
        } else if (format === 'csv') {
          const body =
            `${wardriveSessionsToCsv([session])}\n` + `# track\n${wardriveTrackToCsv(points)}\n`;
          await fs.promises.writeFile(save.filePath, body, 'utf8');
        } else {
          const buf = await zipEntriesToBuffer({
            [`${base}.gpx`]: strToU8(wardriveTrackToGpx(session, points)),
            [`${base}.geojson`]: strToU8(wardriveToGeoJson(session, points, packets)),
            [`${base}-sessions.csv`]: strToU8(wardriveSessionsToCsv([session])),
            [`${base}-track.csv`]: strToU8(wardriveTrackToCsv(points)),
          });
          await fs.promises.writeFile(save.filePath, buf);
        }
        return { cancelled: false, path: save.filePath };
      } catch (err) {
        logCaughtDebug('wardrive-export', err);
        console.warn(
          'mcL1530 [wardrive] export failed:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
        throw err;
      }
    },
  );
}
