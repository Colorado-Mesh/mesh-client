// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WARDRIVE_IPC } from '../../shared/hobbyistGapsContracts';

const { getDatabase } = vi.hoisted(() => ({
  getDatabase: vi.fn(() => ({})),
}));

vi.mock('electron', () => ({
  dialog: { showSaveDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../wardrive-db', () => ({
  startWardriveSession: vi.fn(() => ({
    id: 's1',
    identityId: 'id',
    label: 'X',
    startedAt: 1,
    endedAt: null,
    packetCount: 0,
    nodeCount: 0,
    rfCount: 0,
    mqttCount: 0,
  })),
  stopWardriveSession: vi.fn(),
  getActiveWardriveSession: vi.fn(() => null),
  listWardriveSessions: vi.fn(() => []),
  listWardriveTrackPoints: vi.fn(() => []),
  listWardriveSnifferEvents: vi.fn(() => []),
  recordWardrivePoint: vi.fn(() => true),
  recordWardrivePacket: vi.fn(() => true),
  getWardriveSession: vi.fn(),
  endOpenWardriveSessions: vi.fn(() => 0),
  clearAllWardriveData: vi.fn(),
}));

import { dialog, ipcMain } from 'electron';

import {
  clearAllWardriveData,
  endOpenWardriveSessions,
  getWardriveSession,
  recordWardrivePacket,
  recordWardrivePoint,
} from '../wardrive-db';
import { registerWardriveHandlers } from './wardrive-handlers';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function register(assertIpcSender = vi.fn()): Map<string, Handler> {
  const handle = vi.mocked(ipcMain.handle);
  handle.mockClear();
  registerWardriveHandlers(ipcMain, {
    getDatabase: getDatabase as never,
    getMainWindow: () => null,
    assertIpcSender,
  });
  return new Map(handle.mock.calls.map((c) => [c[0], c[1] as Handler]));
}

describe('wardrive-handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDatabase.mockImplementation(() => ({}));
  });

  it('registers every WARDRIVE_IPC channel', () => {
    const handlers = register();
    expect([...handlers.keys()].sort()).toEqual(Object.values(WARDRIVE_IPC).sort());
  });

  it('guards every channel with the sender check passed in by main', async () => {
    const guard = vi.fn(() => {
      throw new Error('IPC sender validation failed');
    });
    const handlers = register(guard);
    for (const [channel, handler] of handlers) {
      await expect(Promise.resolve().then(() => handler({}, 's1', 'gpx'))).rejects.toThrow(
        'IPC sender validation failed',
      );
      expect(guard).toHaveBeenLastCalledWith({}, channel);
    }
  });

  it('does not bundle its own copy of the sender guard', () => {
    const source = fs.readFileSync(path.join(__dirname, 'wardrive-handlers.ts'), 'utf8');
    expect(source).not.toMatch(/from '\.\.\/validate-ipc-sender'/);
  });

  it.each(['toString', '__proto__', 'constructor', 'hasOwnProperty', 42])(
    'refuses the export format %s',
    async (format) => {
      const handlers = register();
      const result = await handlers.get(WARDRIVE_IPC.export)?.({}, 's1', format);
      expect(result).toEqual({ cancelled: true });
      expect(getWardriveSession).not.toHaveBeenCalled();
      expect(dialog.showSaveDialog).not.toHaveBeenCalled();
    },
  );

  it.each([
    [91, 0],
    [-90.5, 0],
    [0, 180.5],
    [0, -181],
    [null, 0],
    ['', 10],
    [[], []],
    ['39.7', '-104.9'],
  ])('refuses a track point at lat %j lon %j', async (lat, lon) => {
    const handlers = register();
    const result = await handlers.get(WARDRIVE_IPC.recordPoint)?.(
      {},
      {
        sessionId: 's1',
        point: { recordedAt: 1, lat, lon },
      },
    );
    expect(result).toEqual({ ok: false });
    expect(recordWardrivePoint).not.toHaveBeenCalled();
  });

  it('records a packet with an out-of-range position as no position', async () => {
    const handlers = register();
    await handlers.get(WARDRIVE_IPC.recordPacket)?.(
      {},
      {
        sessionId: 's1',
        recordedAt: 1,
        protocol: 'meshtastic',
        source: 'rf',
        lat: 95,
        lon: 10,
      },
    );
    expect(recordWardrivePacket).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ lat: null, lon: null }),
    );
  });

  it('ends sessions left open by an earlier run once, on the first database use', async () => {
    const handlers = register();
    expect(endOpenWardriveSessions).not.toHaveBeenCalled();
    await handlers.get(WARDRIVE_IPC.getActive)?.({});
    await handlers.get(WARDRIVE_IPC.getActive)?.({});
    await handlers.get(WARDRIVE_IPC.list)?.({});
    expect(endOpenWardriveSessions).toHaveBeenCalledTimes(1);
  });

  it('retries the startup sweep when the database was not ready yet', async () => {
    const handlers = register();
    getDatabase.mockImplementationOnce(() => {
      throw new Error('Database not ready');
    });
    await expect(
      Promise.resolve().then(() => handlers.get(WARDRIVE_IPC.getActive)?.({})),
    ).rejects.toThrow('Database not ready');
    expect(endOpenWardriveSessions).not.toHaveBeenCalled();
    await handlers.get(WARDRIVE_IPC.getActive)?.({});
    expect(endOpenWardriveSessions).toHaveBeenCalledTimes(1);
  });

  it('keeps serving when the startup sweep fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(endOpenWardriveSessions).mockImplementationOnce(() => {
      throw new Error('disk I/O error');
    });
    const handlers = register();
    expect(handlers.get(WARDRIVE_IPC.getActive)?.({})).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/^mcL\d{4} \[wardrive\] /),
      expect.any(String),
    );
    warn.mockRestore();
  });

  it('clearAll deletes every wardrive session', async () => {
    const handlers = register();
    await handlers.get(WARDRIVE_IPC.clearAll)?.({});
    expect(clearAllWardriveData).toHaveBeenCalledTimes(1);
  });
});
