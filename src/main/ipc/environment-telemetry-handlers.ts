import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import {
  ENVIRONMENT_TELEMETRY_MAX_NODES,
  ENVIRONMENT_TELEMETRY_MAX_PER_NODE,
  ENVIRONMENT_TELEMETRY_RETENTION_MS,
  isEnvironmentTelemetrySource,
  sanitizeEnvironmentReading,
} from '../../shared/environmentTelemetry';
import { isMeshProtocol } from '../../shared/meshProtocol';
import {
  isLinkTestIntervalMs,
  LINK_TEST_MAX_SAMPLES,
  sanitizeLinkTestSamples,
  sanitizeRadioHealthSample,
} from '../../shared/radioHealth';
import type { NodeSqliteDB } from '../db-compat';
import {
  claimLegacyEnvironmentTelemetryIdentityOn,
  ensureEnvironmentTelemetryNodeTimeIndexOn,
  insertEnvironmentTelemetryOn,
  pruneEnvironmentTelemetryOn,
  selectEnvironmentTelemetrySinceOn,
} from '../environment-telemetry-db';
import {
  clearLinkTestRunsOn,
  clearRadioHealthOn,
  insertLinkTestRunOn,
  insertRadioHealthSampleOn,
  pruneRadioHealthOn,
  selectLinkTestRunsOn,
  selectRadioHealthSamplesOn,
} from '../radio-health-db';
import { sanitizeLogMessage } from '../sanitize-log-message';
import {
  clearWadameshConsoleSession,
  registerWadameshConsoleIpcHandlers,
} from '../wadamesh-console';
import {
  closeWadameshWebSettingsSession,
  registerWadameshWebSettingsHandlers,
} from '../wadamesh-web-settings';

export interface EnvironmentTelemetryIpcHandles {
  clearWadameshSessions: () => Promise<void>;
  closeWadameshSessionsForQuit: () => void;
}

export interface EnvironmentTelemetryIpcDeps {
  ipcMain: IpcMain;
  /** Main-owned sender check (includes suspension fence) — do not import validate-ipc-sender here. */
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  /** Main-owned DB lifecycle — sibling must not bundle its own SQLite handle / dbClosed state. */
  getDbForIpc: (channel: string) => NodeSqliteDB | null;
  finishDbIpcHandler: (channel: string, err: unknown) => void;
  finishDbIpcReadHandler: <T>(channel: string, err: unknown, fallback: T) => T;
}

function safeNodeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffffffff
    ? value
    : null;
}

function safeIdentityId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null;
}

function saveLinkTestRunForIpc(
  input: unknown,
  channel: string,
  getDbForIpc: (channel: string) => NodeSqliteDB | null,
): { id: number | null } {
  if (typeof input !== 'object' || input === null) return { id: null };
  const raw = input as Record<string, unknown>;
  if (typeof raw.protocol !== 'string' || !isMeshProtocol(raw.protocol)) return { id: null };
  const identityId = safeIdentityId(raw.identityId);
  const radioId = safeNodeId(raw.radioId);
  const targetId = safeNodeId(raw.targetId);
  const startedAt =
    typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt)
      ? Math.floor(raw.startedAt)
      : null;
  const finishedAt =
    typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)
      ? Math.floor(raw.finishedAt)
      : null;
  if (
    identityId == null ||
    radioId == null ||
    targetId == null ||
    startedAt == null ||
    finishedAt == null ||
    finishedAt < startedAt ||
    !isLinkTestIntervalMs(raw.intervalMs) ||
    typeof raw.maxSamples !== 'number' ||
    !Number.isInteger(raw.maxSamples) ||
    raw.maxSamples < 1 ||
    raw.maxSamples > LINK_TEST_MAX_SAMPLES ||
    (raw.status !== 'completed' && raw.status !== 'cancelled')
  ) {
    return { id: null };
  }
  const samples = sanitizeLinkTestSamples(raw.samples, raw.maxSamples);
  if (!samples) return { id: null };
  const db = getDbForIpc(channel);
  if (!db) return { id: null };
  return {
    id: insertLinkTestRunOn(db, {
      protocol: raw.protocol,
      identityId,
      radioId,
      targetId,
      startedAt,
      finishedAt,
      intervalMs: raw.intervalMs,
      maxSamples: raw.maxSamples,
      status: raw.status,
      samples,
    }),
  };
}

/** Register `db:*EnvironmentTelemetry` handlers (per-node sensor history). */
export function registerEnvironmentTelemetryIpcHandlers({
  ipcMain,
  assertIpcSender,
  getDbForIpc,
  finishDbIpcHandler,
  finishDbIpcReadHandler,
}: EnvironmentTelemetryIpcDeps): EnvironmentTelemetryIpcHandles {
  const dbForIndex = getDbForIpc('db:ensureEnvironmentTelemetryNodeTimeIndex');
  if (dbForIndex) ensureEnvironmentTelemetryNodeTimeIndexOn(dbForIndex);

  ipcMain.handle(
    'db:saveEnvironmentTelemetry',
    (
      event,
      protocol: unknown,
      identityId: unknown,
      nodeId: unknown,
      recordedAt: unknown,
      reading: unknown,
      source: unknown,
    ) => {
      try {
        assertIpcSender(event, 'db:saveEnvironmentTelemetry');
        if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) return { changes: 0 };
        const identity = safeIdentityId(identityId);
        const id = safeNodeId(nodeId);
        const sanitized = sanitizeEnvironmentReading(reading);
        if (
          identity === null ||
          id === null ||
          sanitized === null ||
          typeof recordedAt !== 'number' ||
          !Number.isFinite(recordedAt) ||
          !isEnvironmentTelemetrySource(source)
        ) {
          return { changes: 0 };
        }
        const db = getDbForIpc('db:saveEnvironmentTelemetry');
        if (!db) return { changes: 0 };
        insertEnvironmentTelemetryOn(
          db,
          protocol,
          identity,
          id,
          Math.floor(recordedAt),
          sanitized,
          source,
        );
        return { changes: 1 };
      } catch (err) {
        finishDbIpcHandler('db:saveEnvironmentTelemetry', err);
      }
    },
  );

  ipcMain.handle('db:getEnvironmentTelemetry', (event, sinceMs: unknown) => {
    try {
      assertIpcSender(event, 'db:getEnvironmentTelemetry');
      const db = getDbForIpc('db:getEnvironmentTelemetry');
      if (!db) return [];
      const since = typeof sinceMs === 'number' && Number.isFinite(sinceMs) ? sinceMs : 0;
      return selectEnvironmentTelemetrySinceOn(
        db,
        since,
        ENVIRONMENT_TELEMETRY_MAX_PER_NODE,
        ENVIRONMENT_TELEMETRY_MAX_NODES,
      );
    } catch (err) {
      return finishDbIpcReadHandler('db:getEnvironmentTelemetry', err, []);
    }
  });

  ipcMain.handle(
    'db:claimLegacyEnvironmentTelemetryIdentity',
    (event, protocol: unknown, identityId: unknown) => {
      try {
        assertIpcSender(event, 'db:claimLegacyEnvironmentTelemetryIdentity');
        if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) return { changes: 0 };
        const identity = safeIdentityId(identityId);
        if (identity === null) return { changes: 0 };
        const db = getDbForIpc('db:claimLegacyEnvironmentTelemetryIdentity');
        if (!db) return { changes: 0 };
        const changes = claimLegacyEnvironmentTelemetryIdentityOn(db, protocol, identity);
        return { changes };
      } catch (err) {
        finishDbIpcHandler('db:claimLegacyEnvironmentTelemetryIdentity', err);
      }
    },
  );

  ipcMain.handle('db:clearEnvironmentTelemetry', (event) => {
    try {
      assertIpcSender(event, 'db:clearEnvironmentTelemetry');
      const db = getDbForIpc('db:clearEnvironmentTelemetry');
      if (!db) return { changes: 0 };
      const result = db.prepareOnce('DELETE FROM node_environment_telemetry').run();
      return { changes: Number(result.changes) };
    } catch (err) {
      finishDbIpcHandler('db:clearEnvironmentTelemetry', err);
    }
  });

  ipcMain.handle('db:pruneEnvironmentTelemetry', (event) => {
    try {
      assertIpcSender(event, 'db:pruneEnvironmentTelemetry');
      const db = getDbForIpc('db:pruneEnvironmentTelemetry');
      if (!db) return 0;
      const changes = pruneEnvironmentTelemetryOn(
        db,
        ENVIRONMENT_TELEMETRY_RETENTION_MS,
        ENVIRONMENT_TELEMETRY_MAX_PER_NODE,
      );
      if (changes > 0) {
        console.debug(`[IPC] db:pruneEnvironmentTelemetry: pruned ${changes} rows`);
      }
      return changes;
    } catch (err) {
      finishDbIpcHandler('db:pruneEnvironmentTelemetry', err);
    }
  });

  ipcMain.handle('db:saveRadioHealthSample', (event, sample: unknown) => {
    try {
      assertIpcSender(event, 'db:saveRadioHealthSample');
      const sanitized = sanitizeRadioHealthSample(sample);
      if (!sanitized) return { changes: 0 };
      const db = getDbForIpc('db:saveRadioHealthSample');
      if (!db) return { changes: 0 };
      return { changes: insertRadioHealthSampleOn(db, sanitized) ? 1 : 0 };
    } catch (err) {
      finishDbIpcHandler('db:saveRadioHealthSample', err);
    }
  });

  ipcMain.handle(
    'db:getRadioHealthSamples',
    (event, protocol: unknown, identityId: unknown, radioId: unknown, sinceMs: unknown) => {
      try {
        assertIpcSender(event, 'db:getRadioHealthSamples');
        const db = getDbForIpc('db:getRadioHealthSamples');
        if (!db) return [];
        if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) return [];
        const identity = safeIdentityId(identityId);
        const id = safeNodeId(radioId);
        if (identity == null || id == null) return [];
        const since =
          typeof sinceMs === 'number' && Number.isFinite(sinceMs) ? Math.floor(sinceMs) : 0;
        return selectRadioHealthSamplesOn(db, protocol, identity, id, since);
      } catch (err) {
        return finishDbIpcReadHandler('db:getRadioHealthSamples', err, []);
      }
    },
  );

  ipcMain.handle('db:clearRadioHealth', (event) => {
    try {
      assertIpcSender(event, 'db:clearRadioHealth');
      const db = getDbForIpc('db:clearRadioHealth');
      if (!db) return { changes: 0 };
      return { changes: clearRadioHealthOn(db) };
    } catch (err) {
      finishDbIpcHandler('db:clearRadioHealth', err);
    }
  });

  ipcMain.handle('db:pruneRadioHealth', (event) => {
    try {
      assertIpcSender(event, 'db:pruneRadioHealth');
      const db = getDbForIpc('db:pruneRadioHealth');
      if (!db) return 0;
      return pruneRadioHealthOn(db);
    } catch (err) {
      finishDbIpcHandler('db:pruneRadioHealth', err);
    }
  });

  ipcMain.handle('db:saveLinkTestRun', (event, input: unknown) => {
    try {
      assertIpcSender(event, 'db:saveLinkTestRun');
      return saveLinkTestRunForIpc(input, 'db:saveLinkTestRun', getDbForIpc);
    } catch (err) {
      finishDbIpcHandler('db:saveLinkTestRun', err);
    }
  });

  /** Sync unload drain for an active Link Test run before the window/database closes. */
  ipcMain.on('db:saveLinkTestRunSync', (event, input: unknown) => {
    let response: { id: number | null } = { id: null };
    try {
      assertIpcSender(event, 'db:saveLinkTestRunSync');
      response = saveLinkTestRunForIpc(input, 'db:saveLinkTestRunSync', getDbForIpc);
    } catch (err) {
      console.warn(
        'mcL1642 [db:saveLinkTestRunSync] failed ' +
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
    }
    event.returnValue = response;
  });

  ipcMain.handle(
    'db:getLinkTestRuns',
    (event, protocol: unknown, identityId: unknown, targetId: unknown) => {
      try {
        assertIpcSender(event, 'db:getLinkTestRuns');
        const db = getDbForIpc('db:getLinkTestRuns');
        if (!db) return [];
        if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) return [];
        const identity = safeIdentityId(identityId);
        if (identity == null) return [];
        const target = targetId == null ? null : safeNodeId(targetId);
        if (targetId != null && target == null) return [];
        return selectLinkTestRunsOn(db, protocol, identity, target);
      } catch (err) {
        return finishDbIpcReadHandler('db:getLinkTestRuns', err, []);
      }
    },
  );

  registerWadameshConsoleIpcHandlers(ipcMain, assertIpcSender);
  registerWadameshWebSettingsHandlers(ipcMain, assertIpcSender);

  ipcMain.handle('db:clearLinkTestRuns', (event) => {
    try {
      assertIpcSender(event, 'db:clearLinkTestRuns');
      const db = getDbForIpc('db:clearLinkTestRuns');
      if (!db) return { changes: 0 };
      return { changes: clearLinkTestRunsOn(db) };
    } catch (err) {
      finishDbIpcHandler('db:clearLinkTestRuns', err);
    }
  });

  return {
    clearWadameshSessions: async () => {
      closeWadameshWebSettingsSession();
      await clearWadameshConsoleSession();
    },
    closeWadameshSessionsForQuit: () => {
      closeWadameshWebSettingsSession();
    },
  };
}
