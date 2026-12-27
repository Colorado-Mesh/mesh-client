// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showOpenDialog = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  dialog: { showOpenDialog },
}));
vi.mock('../log-service', () => ({
  sanitizeLogMessage: (value: unknown) => String(value),
}));

const inspectBoundaryPack = vi.hoisted(() => vi.fn());
const installBoundaryPack = vi.hoisted(() => vi.fn());
const listBoundaryPacks = vi.hoisted(() => vi.fn());
const locatePoint = vi.hoisted(() => vi.fn());
const removeBoundaryPack = vi.hoisted(() => vi.fn());
const sha256BoundaryPackFile = vi.hoisted(() => vi.fn());
vi.mock('../geo/boundary-runtime', () => ({
  inspectBoundaryPack,
  installBoundaryPack,
  listBoundaryPacks,
  locatePoint,
  removeBoundaryPack,
  sha256BoundaryPackFile,
}));

import { registerGeoBoundaryIpcHandlers } from './geo-boundary-handlers';

const tempDirs: string[] = [];

function tempFile(contents = 'sqlite') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-geo-boundary-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'pack.sqlite');
  writeFileSync(file, contents);
  return file;
}

function harness() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  };
  const assertIpcSender = vi.fn();
  const nearest = vi.fn(() => ({ name: 'Gazetteer fallback' }));
  registerGeoBoundaryIpcHandlers({
    ipcMain,
    assertIpcSender,
    boundaryDir: '/boundary',
    nearest,
  } as never);
  const event = { sender: { id: 1 } };
  const invoke = (channel: string, arg?: unknown) => handlers.get(channel)!(event, arg);
  return { ipcMain, assertIpcSender, nearest, invoke, event };
}

beforeEach(() => {
  vi.clearAllMocks();
  inspectBoundaryPack.mockResolvedValue({
    name: 'Colorado',
    featureCount: 64,
    fileBytes: 6,
  });
  installBoundaryPack.mockResolvedValue({ id: 'pack-1', name: 'Colorado' });
  listBoundaryPacks.mockResolvedValue([{ id: 'pack-1', name: 'Colorado' }]);
  locatePoint.mockResolvedValue({ name: 'Boundary result' });
  removeBoundaryPack.mockResolvedValue(true);
  sha256BoundaryPackFile.mockResolvedValue('a'.repeat(64));
});

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('geo boundary IPC handlers', () => {
  it('locates a point with boundary result, nearest fallback, and parse/catch paths', async () => {
    const { invoke, assertIpcSender, nearest } = harness();
    await expect(invoke('geo:locatePoint', { lat: 40, lon: -105 })).resolves.toEqual({
      name: 'Boundary result',
    });
    expect(assertIpcSender).toHaveBeenCalledWith(expect.anything(), 'geo:locatePoint');

    locatePoint.mockResolvedValueOnce(null);
    await expect(invoke('geo:locatePoint', { lat: 40, lon: -105 })).resolves.toEqual({
      name: 'Gazetteer fallback',
    });
    expect(nearest).toHaveBeenCalledWith(40, -105);

    await expect(invoke('geo:locatePoint', { lat: 999, lon: 0 })).resolves.toBeNull();
    locatePoint.mockRejectedValueOnce(new Error('db broken'));
    await expect(invoke('geo:locatePoint', { lat: 1, lon: 2 })).resolves.toEqual({
      name: 'Gazetteer fallback',
    });
  });

  it('lists, removes, and validates boundary pack ids', async () => {
    const { invoke } = harness();
    await expect(invoke('geo:boundary-pack-list')).resolves.toEqual([
      { id: 'pack-1', name: 'Colorado' },
    ]);
    await expect(invoke('geo:boundary-pack-remove', 'pack-1')).resolves.toEqual({ ok: true });
    await expect(invoke('geo:boundary-pack-remove', 123)).rejects.toThrow(
      'Invalid boundary pack id',
    );
  });

  it('previews a picked pack and installs only the unchanged confirmed file', async () => {
    const file = tempFile();
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
    const { invoke } = harness();
    const picked = (await invoke('geo:boundary-pack-pick')) as {
      ok: true;
      inspectId: string;
      name: string;
    };
    expect(picked).toMatchObject({ ok: true, name: 'Colorado' });
    expect(sha256BoundaryPackFile).toHaveBeenCalledTimes(2);
    expect(inspectBoundaryPack).toHaveBeenCalledWith('/boundary', file);

    await expect(
      invoke('geo:boundary-pack-import', { inspectId: picked.inspectId, confirmed: true }),
    ).resolves.toEqual({ id: 'pack-1', name: 'Colorado' });
    expect(installBoundaryPack).toHaveBeenCalledWith('/boundary', file, 'a'.repeat(64));

    // The selection was consumed after a successful install.
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: picked.inspectId, confirmed: true }),
    ).rejects.toThrow('Boundary pack selection expired');
  });

  it('handles cancelled/invalid picks and reports inspection errors', async () => {
    const { invoke } = harness();
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(invoke('geo:boundary-pack-pick')).resolves.toEqual({
      ok: false,
      code: 'cancelled',
    });
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [''] });
    await expect(invoke('geo:boundary-pack-pick')).resolves.toEqual({
      ok: false,
      code: 'cancelled',
    });

    const file = tempFile();
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
    sha256BoundaryPackFile
      .mockResolvedValueOnce('a'.repeat(64))
      .mockResolvedValueOnce('b'.repeat(64));
    await expect(invoke('geo:boundary-pack-pick')).resolves.toEqual({
      ok: false,
      code: 'io',
    });

    sha256BoundaryPackFile.mockResolvedValue('a'.repeat(64));
    inspectBoundaryPack.mockRejectedValueOnce(Object.assign(new Error('bad'), { code: 'invalid' }));
    await expect(invoke('geo:boundary-pack-pick')).resolves.toEqual({
      ok: false,
      code: 'invalid',
    });
    inspectBoundaryPack.mockRejectedValueOnce(new Error('fs error'));
    await expect(invoke('geo:boundary-pack-pick')).resolves.toEqual({
      ok: false,
      code: 'io',
    });
  });

  it('rejects expired, unconfirmed, changed, and already-installing selections', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const file = tempFile();
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] });
    const { invoke } = harness();

    await expect(invoke('geo:boundary-pack-import', null)).rejects.toThrow(
      'Invalid boundary pack request',
    );
    const first = (await invoke('geo:boundary-pack-pick')) as { inspectId: string };
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: first.inspectId, confirmed: false }),
    ).rejects.toThrow('Boundary pack selection expired');

    const second = (await invoke('geo:boundary-pack-pick')) as { inspectId: string };
    sha256BoundaryPackFile
      .mockResolvedValueOnce('a'.repeat(64))
      .mockResolvedValueOnce('a'.repeat(64));
    // Change the file after preview so identity/digest checks reject installation.
    writeFileSync(file, 'changed-size');
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: second.inspectId, confirmed: true }),
    ).rejects.toThrow('Boundary pack changed since preview');

    const third = (await invoke('geo:boundary-pack-pick')) as { inspectId: string };
    sha256BoundaryPackFile
      .mockResolvedValueOnce('a'.repeat(64))
      .mockResolvedValueOnce('a'.repeat(64));
    installBoundaryPack.mockRejectedValueOnce(new Error('install failed'));
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: third.inspectId, confirmed: true }),
    ).rejects.toThrow('install failed');

    // Failed install released entry.installing, so a retry can install.
    installBoundaryPack.mockResolvedValueOnce({ id: 'pack-1', name: 'Colorado' });
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: third.inspectId, confirmed: true }),
    ).resolves.toEqual({ id: 'pack-1', name: 'Colorado' });

    const fourth = (await invoke('geo:boundary-pack-pick')) as { inspectId: string };
    let releaseInstall!: () => void;
    let startedInstall!: () => void;
    const installStarted = new Promise<void>((resolve) => {
      startedInstall = resolve;
    });
    installBoundaryPack.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseInstall = () => {
            resolve({ id: 'pack-1', name: 'Colorado' });
          };
          startedInstall();
        }),
    );
    const installing = invoke('geo:boundary-pack-import', {
      inspectId: fourth.inspectId,
      confirmed: true,
    });
    await installStarted;
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: fourth.inspectId, confirmed: true }),
    ).rejects.toThrow('Boundary pack installation already in progress');
    releaseInstall();
    await expect(installing).resolves.toEqual({ id: 'pack-1', name: 'Colorado' });

    const fifth = (await invoke('geo:boundary-pack-pick')) as { inspectId: string };
    vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
    await expect(
      invoke('geo:boundary-pack-import', { inspectId: fifth.inspectId, confirmed: true }),
    ).rejects.toThrow('Boundary pack selection expired');
  });
});
