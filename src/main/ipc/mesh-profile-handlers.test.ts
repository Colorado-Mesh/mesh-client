// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listMeshProfiles = vi.hoisted(() => vi.fn());
const createMeshProfile = vi.hoisted(() => vi.fn());
const renameMeshProfile = vi.hoisted(() => vi.fn());
const archiveMeshProfile = vi.hoisted(() => vi.fn());
const setActiveMeshProfile = vi.hoisted(() => vi.fn());
vi.mock('../mesh-profile-store', () => ({
  listMeshProfiles,
  createMeshProfile,
  renameMeshProfile,
  archiveMeshProfile,
  setActiveMeshProfile,
}));

import { registerMeshProfileHandlers } from './mesh-profile-handlers';

function harness() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  };
  const assertIpcSender = vi.fn();
  const finishDbIpcHandler = vi.fn();
  const db = { fake: true };
  registerMeshProfileHandlers({
    ipcMain: ipcMain as never,
    assertIpcSender,
    getDatabase: () => db as never,
    finishDbIpcHandler,
  });
  const event = { sender: { id: 1 } };
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  return { assertIpcSender, finishDbIpcHandler, db, invoke };
}

beforeEach(() => {
  vi.clearAllMocks();
  listMeshProfiles.mockReturnValue([{ id: 'p1' }]);
  createMeshProfile.mockReturnValue({ id: 'p1', name: 'Home' });
  renameMeshProfile.mockReturnValue({ id: 'p1', name: 'Renamed' });
  setActiveMeshProfile.mockReturnValue(undefined);
});

describe('mesh profile IPC handlers', () => {
  it('validates senders and delegates list/create/rename/archive/setActive', () => {
    const { invoke, assertIpcSender, db } = harness();
    expect(invoke('meshProfile:list')).toEqual([{ id: 'p1' }]);
    expect(assertIpcSender).toHaveBeenCalledWith(expect.anything(), 'meshProfile:list');

    expect(invoke('meshProfile:create', 'Home', 'notes')).toEqual({ id: 'p1', name: 'Home' });
    expect(createMeshProfile).toHaveBeenCalledWith(db, 'Home', 'notes');
    expect(invoke('meshProfile:create', 'Home', 42)).toEqual({ id: 'p1', name: 'Home' });
    expect(createMeshProfile).toHaveBeenLastCalledWith(db, 'Home', undefined);

    expect(invoke('meshProfile:rename', 'p1', 'Renamed')).toEqual({
      id: 'p1',
      name: 'Renamed',
    });
    expect(renameMeshProfile).toHaveBeenCalledWith(db, 'p1', 'Renamed');
    expect(invoke('meshProfile:archive', 'p1')).toBeUndefined();
    expect(archiveMeshProfile).toHaveBeenCalledWith(db, 'p1');
    expect(invoke('meshProfile:setActive', 'p1')).toBeUndefined();
    expect(setActiveMeshProfile).toHaveBeenCalledWith(db, 'p1');
    expect(invoke('meshProfile:setActive', null)).toBeUndefined();
    expect(setActiveMeshProfile).toHaveBeenLastCalledWith(db, null);
  });

  it('finishes DB error reporting and rethrows validation and store failures', () => {
    const { invoke, finishDbIpcHandler } = harness();
    expect(() => invoke('meshProfile:create', '   ')).toThrow('name required');
    expect(finishDbIpcHandler).toHaveBeenLastCalledWith('meshProfile:create', expect.any(Error));

    expect(() => invoke('meshProfile:rename', 'p1', '')).toThrow('name required');
    expect(finishDbIpcHandler).toHaveBeenLastCalledWith('meshProfile:rename', expect.any(Error));

    expect(() => invoke('meshProfile:rename', null, 'Name')).toThrow('id required');
    expect(() => invoke('meshProfile:archive', '')).toThrow('id required');

    expect(() => invoke('meshProfile:setActive', 4)).toThrow('id must be string or null');
    expect(finishDbIpcHandler).toHaveBeenLastCalledWith('meshProfile:setActive', expect.any(Error));

    listMeshProfiles.mockImplementationOnce(() => {
      throw new Error('db closed');
    });
    expect(() => invoke('meshProfile:list')).toThrow('db closed');
    expect(finishDbIpcHandler).toHaveBeenLastCalledWith('meshProfile:list', expect.any(Error));
  });
});
