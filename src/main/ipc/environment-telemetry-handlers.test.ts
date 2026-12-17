// @vitest-environment node
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MS_PER_DAY } from '../../shared/timeConstants';
import { NodeSqliteDB } from '../db-compat';
import { runSchemaUpgrade } from '../db-schema-sync';
import {
  ensureEnvironmentTelemetryNodeTimeIndexOn,
  insertEnvironmentTelemetryOn,
  pruneEnvironmentTelemetryOn,
  selectEnvironmentTelemetrySinceOn,
} from '../environment-telemetry-db';
import { registerEnvironmentTelemetryIpcHandlers } from './environment-telemetry-handlers';

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

const ID_MT = 'id-mt';
const ID_MC = 'id-mc';

const getDbForIpcMock = vi.fn<(_channel: string) => NodeSqliteDB | null>(() => null);
const finishDbIpcHandlerMock = vi.fn((_channel: string, err: unknown): never => {
  throw err;
});
const finishDbIpcReadHandlerMock = vi.fn((_channel: string, err: unknown): never => {
  throw err;
});
const assertIpcSender = vi.fn();

describe('environment-telemetry-handlers', { timeout: 30_000 }, () => {
  const handlers = new Map<string, IpcHandler>();
  const syncHandlers = new Map<string, IpcHandler>();
  const event = {} as IpcMainInvokeEvent;
  let db: NodeSqliteDB;

  const call = (channel: string, ...args: unknown[]) => {
    const fn = handlers.get(channel);
    if (!fn) throw new Error(`missing handler ${channel}`);
    return fn(event, ...args);
  };

  beforeAll(() => {
    registerEnvironmentTelemetryIpcHandlers({
      ipcMain: {
        handle(channel: string, fn: IpcHandler) {
          handlers.set(channel, fn);
        },
        on(channel: string, fn: IpcHandler) {
          syncHandlers.set(channel, fn);
        },
      } as unknown as IpcMain,
      assertIpcSender,
      getDbForIpc: getDbForIpcMock,
      finishDbIpcHandler: finishDbIpcHandlerMock,
      finishDbIpcReadHandler: finishDbIpcReadHandlerMock,
    });
  });

  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    getDbForIpcMock.mockReturnValue(db);
  });

  afterEach(() => {
    db.close();
  });

  it('registers the expected channels', () => {
    expect([...handlers.keys()].sort()).toEqual([
      'db:claimLegacyEnvironmentTelemetryIdentity',
      'db:clearEnvironmentTelemetry',
      'db:clearLinkTestRuns',
      'db:clearRadioHealth',
      'db:getEnvironmentTelemetry',
      'db:getLinkTestRuns',
      'db:getRadioHealthSamples',
      'db:pruneEnvironmentTelemetry',
      'db:pruneRadioHealth',
      'db:saveEnvironmentTelemetry',
      'db:saveLinkTestRun',
      'db:saveRadioHealthSample',
      'wadamesh:openConsole',
      'wadamesh:probeConsole',
      'wadamesh:webSettingsCode',
      'wadamesh:webSettingsConnect',
      'wadamesh:webSettingsRequest',
    ]);
  });

  it('validates and stores radio health samples and Link Test runs', () => {
    const now = Date.now();
    expect(
      call('db:saveRadioHealthSample', {
        protocol: 'meshcore',
        identityId: ID_MC,
        radioId: 9,
        recordedAt: now,
        rxAirSecs: 12,
        txAirSecs: 4,
        recvPackets: 100,
        recvErrors: 3,
        noiseFloorDbm: -108,
      }),
    ).toEqual({ changes: 1 });
    expect(call('db:saveRadioHealthSample', { protocol: 'meshcore', radioId: 9 })).toEqual({
      changes: 0,
    });
    expect(call('db:getRadioHealthSamples', 'meshcore', ID_MC, 9, now - 1)).toHaveLength(1);

    const saved = call('db:saveLinkTestRun', {
      protocol: 'meshcore',
      identityId: ID_MC,
      radioId: 9,
      targetId: 42,
      startedAt: now,
      finishedAt: now + 1000,
      intervalMs: 60_000,
      maxSamples: 5,
      status: 'cancelled',
      samples: [{ at: now + 500, ok: true, rttMs: null, forwardSnr: 4, returnSnr: 2 }],
    }) as { id: number | null };
    expect(saved.id).toBeGreaterThan(0);
    expect(call('db:getLinkTestRuns', 'meshcore', ID_MC, 42)).toHaveLength(1);
    expect(
      call('db:saveLinkTestRun', {
        protocol: 'meshcore',
        identityId: ID_MC,
        radioId: 9,
        targetId: 42,
        startedAt: now,
        finishedAt: now + 1000,
        intervalMs: 1,
        maxSamples: 5,
        status: 'completed',
        samples: [],
      }),
    ).toEqual({ id: null });
    expect(call('db:clearLinkTestRuns')).toEqual({ changes: 1 });

    const syncEvent = { returnValue: undefined } as unknown as IpcMainInvokeEvent;
    syncHandlers.get('db:saveLinkTestRunSync')?.(syncEvent, {
      protocol: 'meshcore',
      identityId: ID_MC,
      radioId: 9,
      targetId: 42,
      startedAt: now,
      finishedAt: now + 2000,
      intervalMs: 60_000,
      maxSamples: 5,
      status: 'cancelled',
      samples: [],
    });
    expect(
      (syncEvent as unknown as { returnValue: { id: number | null } }).returnValue.id,
    ).toBeGreaterThan(0);
    expect(call('db:getLinkTestRuns', 'meshcore', ID_MC, 42)).toHaveLength(1);
  });

  it('saves a sanitized reading and reads it back', () => {
    const now = Date.now();
    expect(
      call(
        'db:saveEnvironmentTelemetry',
        'meshtastic',
        ID_MT,
        1234,
        now,
        {
          temperature: 21.5,
          relativeHumidity: 40,
          bogus: 'x',
          lux: Number.NaN,
          adcVoltages: [3.3, undefined, 1.1],
        },
        'mqtt',
      ),
    ).toEqual({ changes: 1 });
    const rows = call('db:getEnvironmentTelemetry', now - 1000) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      protocol: 'meshtastic',
      identity_id: ID_MT,
      node_id: 1234,
      recorded_at: now,
      source: 'mqtt',
      temperature: 21.5,
      relative_humidity: 40,
      lux: null,
      adc_voltages_json: JSON.stringify([3.3, null, 1.1]),
    });
  });

  it.each([
    ['unknown protocol', ['bogus', ID_MT, 1, Date.now(), { temperature: 1 }, 'rf']],
    ['invalid identity', ['meshtastic', '', 1, Date.now(), { temperature: 1 }, 'rf']],
    ['invalid node id', ['meshtastic', ID_MT, -1, Date.now(), { temperature: 1 }, 'rf']],
    ['empty reading', ['meshtastic', ID_MT, 1, Date.now(), { temperature: 'hot' }, 'rf']],
    ['invalid source', ['meshtastic', ID_MT, 1, Date.now(), { temperature: 1 }, 'satellite']],
    [
      'non-finite time',
      ['meshtastic', ID_MT, 1, Number.POSITIVE_INFINITY, { temperature: 1 }, 'rf'],
    ],
  ])('rejects %s without writing', (_label, args) => {
    expect(call('db:saveEnvironmentTelemetry', ...args)).toEqual({ changes: 0 });
    expect(call('db:getEnvironmentTelemetry', 0)).toEqual([]);
  });

  it('claims legacy rows for an identity', () => {
    const now = Date.now();
    insertEnvironmentTelemetryOn(db, 'meshtastic', '', 5, now, { temperature: 1 }, 'rf');
    expect(call('db:claimLegacyEnvironmentTelemetryIdentity', 'meshtastic', ID_MT)).toEqual({
      changes: 1,
    });
    const rows = call('db:getEnvironmentTelemetry', 0) as {
      identity_id: string;
      node_id: number;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].identity_id).toBe(ID_MT);
    expect(rows[0].node_id).toBe(5);
  });

  it('returns empty results while the database is closed', () => {
    getDbForIpcMock.mockReturnValue(null);
    expect(
      call(
        'db:saveEnvironmentTelemetry',
        'meshtastic',
        ID_MT,
        1,
        Date.now(),
        { temperature: 1 },
        'rf',
      ),
    ).toEqual({ changes: 0 });
    expect(call('db:getEnvironmentTelemetry', 0)).toEqual([]);
    expect(call('db:pruneEnvironmentTelemetry')).toBe(0);
  });

  it('clears all rows', () => {
    call(
      'db:saveEnvironmentTelemetry',
      'meshcore',
      ID_MC,
      9,
      Date.now(),
      { temperature: 1 },
      'rpc',
    );
    expect(call('db:clearEnvironmentTelemetry')).toEqual({ changes: 1 });
    expect(call('db:getEnvironmentTelemetry', 0)).toEqual([]);
  });

  it('prunes by age and caps rows per protocol and node', () => {
    const now = Date.now();
    call(
      'db:saveEnvironmentTelemetry',
      'meshtastic',
      ID_MT,
      1,
      now - 10 * MS_PER_DAY,
      { co2: 1 },
      'rf',
    );
    for (let i = 0; i < 5; i++) {
      call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 2, now - i * 1000, { co2: i }, 'rf');
    }
    // Same node id under another protocol is capped independently.
    call('db:saveEnvironmentTelemetry', 'meshcore', ID_MC, 2, now, { co2: 99 }, 'rpc');

    expect(pruneEnvironmentTelemetryOn(db, 7 * MS_PER_DAY, 3)).toBe(3);
    const rows = call('db:getEnvironmentTelemetry', 0) as { protocol: string; co2: number }[];
    expect(rows.filter((r) => r.protocol === 'meshtastic').map((r) => r.co2)).toEqual([2, 1, 0]);
    expect(rows.filter((r) => r.protocol === 'meshcore')).toHaveLength(1);
  });

  it('returns only the newest rows per node', () => {
    const now = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) {
      call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 7, now + i, { co2: i }, 'rf');
    }
    call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 8, now, { co2: 1 }, 'rf');
    call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 8, now, { co2: 2 }, 'rf');
    const rows = selectEnvironmentTelemetrySinceOn(db, 0, 2, 10) as {
      node_id: number;
      co2: number;
    }[];
    expect(rows.filter((r) => r.node_id === 7).map((r) => r.co2)).toEqual([2, 3]);
    const newest = selectEnvironmentTelemetrySinceOn(db, 0, 1, 10) as {
      node_id: number;
      co2: number;
    }[];
    expect(newest.filter((r) => r.node_id === 8).map((r) => r.co2)).toEqual([2]);
    expect(newest.filter((r) => r.node_id === 7).map((r) => r.co2)).toEqual([3]);
  });

  it('returns only the newest nodes per protocol', () => {
    const now = 1_700_000_000_000;
    call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 1, now, { co2: 1 }, 'rf');
    call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 2, now + 10, { co2: 2 }, 'rf');
    call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 3, now + 5, { co2: 3 }, 'rf');
    call('db:saveEnvironmentTelemetry', 'meshtastic', ID_MT, 4, now + 5, { co2: 4 }, 'rf');
    call('db:saveEnvironmentTelemetry', 'meshcore', ID_MC, 9, now, { co2: 9 }, 'rpc');
    const rows = selectEnvironmentTelemetrySinceOn(db, 0, 10, 2) as {
      protocol: string;
      node_id: number;
    }[];
    expect(rows.filter((r) => r.protocol === 'meshtastic').map((r) => r.node_id)).toEqual([2, 3]);
    expect(rows.filter((r) => r.protocol === 'meshcore')).toHaveLength(1);
  });

  it('rebuilds idx_node_env_telemetry_node_time when the legacy definition lacks identity_id', () => {
    db.execScript('DROP INDEX IF EXISTS idx_node_env_telemetry_node_time');
    db.execScript(
      'CREATE INDEX idx_node_env_telemetry_node_time ON node_environment_telemetry(protocol, node_id, recorded_at)',
    );
    const before = (
      db.prepareOnce(`PRAGMA index_info('idx_node_env_telemetry_node_time')`).all() as {
        name: string;
      }[]
    ).map((c) => c.name);
    expect(before).not.toContain('identity_id');
    ensureEnvironmentTelemetryNodeTimeIndexOn(db);
    const after = (
      db.prepareOnce(`PRAGMA index_info('idx_node_env_telemetry_node_time')`).all() as {
        name: string;
      }[]
    ).map((c) => c.name);
    expect(after).toEqual(
      expect.arrayContaining(['protocol', 'identity_id', 'node_id', 'recorded_at']),
    );
  });
});
