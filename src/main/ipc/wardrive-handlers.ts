import fs from 'node:fs';

import type { BrowserWindow, IpcMain } from 'electron';
import { dialog } from 'electron';
import JSZip from 'jszip';

import { WARDRIVE_IPC, type WardriveSessionSummary } from '../../shared/hobbyistGapsContracts';
import { isMeshProtocol } from '../../shared/meshProtocol';
import type {
  WardriveExportFormat,
  WardriveRecordPacketInput,
  WardriveRecordPointInput,
  WardriveStartOptions,
} from '../../shared/wardriveTypes';
import { logCaughtDebug } from '../caughtErrorPolicy';
import type { NodeSqliteDB } from '../db-compat';
import { sanitizeLogMessage } from '../log-service';
import { assertIpcSender } from '../validate-ipc-sender';
import {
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

export interface WardriveHandlerDeps {
  getDatabase: () => NodeSqliteDB;
  getMainWindow: () => BrowserWindow | null;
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
  const lat = typeof p.lat === 'number' ? p.lat : Number(p.lat);
  const lon = typeof p.lon === 'number' ? p.lon : Number(p.lon);
  const recordedAt =
    typeof p.recordedAt === 'number'
      ? p.recordedAt
      : typeof rec.recordedAt === 'number'
        ? rec.recordedAt
        : Date.now();
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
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
  return {
    sessionId,
    recordedAt,
    protocol,
    source,
    lat: typeof rec.lat === 'number' ? rec.lat : null,
    lon: typeof rec.lon === 'number' ? rec.lon : null,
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

export function registerWardriveHandlers(ipcMain: IpcMain, deps: WardriveHandlerDeps): void {
  const db = (): NodeSqliteDB => deps.getDatabase();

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
      const format = formatRaw as WardriveExportFormat;
      if (!sessionId || !(format in EXPORT_EXT)) {
        return { cancelled: true };
      }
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
          const zip = new JSZip();
          zip.file(`${base}.gpx`, wardriveTrackToGpx(session, points));
          zip.file(`${base}.geojson`, wardriveToGeoJson(session, points, packets));
          zip.file(`${base}-sessions.csv`, wardriveSessionsToCsv([session]));
          zip.file(`${base}-track.csv`, wardriveTrackToCsv(points));
          const buf = await zip.generateAsync({ type: 'nodebuffer' });
          await fs.promises.writeFile(save.filePath, buf);
        }
        return { cancelled: false, path: save.filePath };
      } catch (err) {
        logCaughtDebug('wardrive-export', err);
        console.warn(
          'mcL1524 [wardrive] export failed:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
        throw err;
      }
    },
  );
}
