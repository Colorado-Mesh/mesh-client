// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { WARDRIVE_IPC } from '../../shared/hobbyistGapsContracts';

const { getDatabase } = vi.hoisted(() => ({
  getDatabase: vi.fn(),
}));

vi.mock('electron', () => ({
  dialog: { showSaveDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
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
  getActiveWardriveSession: vi.fn(),
  listWardriveSessions: vi.fn(() => []),
  listWardriveTrackPoints: vi.fn(() => []),
  listWardriveSnifferEvents: vi.fn(() => []),
  recordWardrivePoint: vi.fn(() => true),
  recordWardrivePacket: vi.fn(() => true),
  getWardriveSession: vi.fn(),
}));

import { ipcMain } from 'electron';

import { assertIpcSender } from '../validate-ipc-sender';
import { registerWardriveHandlers } from './wardrive-handlers';

describe('wardrive-handlers', () => {
  it('registers WARDRIVE_IPC channels', () => {
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerWardriveHandlers(ipcMain, {
      getDatabase: getDatabase as never,
      getMainWindow: () => null,
    });
    const channels = handle.mock.calls.map((c) => c[0]);
    expect(channels).toEqual(
      expect.arrayContaining([
        WARDRIVE_IPC.start,
        WARDRIVE_IPC.stop,
        WARDRIVE_IPC.list,
        WARDRIVE_IPC.export,
        WARDRIVE_IPC.recordPoint,
        WARDRIVE_IPC.recordPacket,
      ]),
    );
  });

  it('asserts sender on start', async () => {
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerWardriveHandlers(ipcMain, {
      getDatabase: getDatabase as never,
      getMainWindow: () => null,
    });
    const startHandler = handle.mock.calls.find((c) => c[0] === WARDRIVE_IPC.start)?.[1] as (
      event: unknown,
      raw: unknown,
    ) => unknown;
    const event = {};
    await startHandler(event, { identityId: 'a', label: 'trip' });
    expect(assertIpcSender).toHaveBeenCalledWith(event, WARDRIVE_IPC.start);
  });
});
