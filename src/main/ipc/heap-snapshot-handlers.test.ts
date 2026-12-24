import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  captureRendererHeapSnapshot,
  type HeapSnapshotTarget,
  registerHeapSnapshotIpcHandlers,
  resetHeapSnapshotStateForTests,
} from './heap-snapshot-handlers';

type MessageListener = (event: unknown, method: string, params: unknown) => void;

function makeTarget(opts?: {
  chunks?: string[];
  devToolsOpened?: boolean;
  attached?: boolean;
  destroyed?: boolean;
  sendCommand?: (emit: MessageListener) => Promise<unknown>;
}) {
  const emitter = new EventEmitter();
  const state = { attached: opts?.attached ?? false, detachCalls: 0 };
  const emit: MessageListener = (e, m, p) => emitter.emit('message', e, m, p);
  const dbg = {
    attach: vi.fn(() => {
      state.attached = true;
    }),
    detach: vi.fn(() => {
      state.attached = false;
      state.detachCalls += 1;
    }),
    isAttached: vi.fn(() => state.attached),
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => emitter.on(event, cb)),
    removeListener: vi.fn((event: string, cb: (...args: unknown[]) => void) =>
      emitter.removeListener(event, cb),
    ),
    sendCommand: vi.fn(async () => {
      if (opts?.sendCommand) return opts.sendCommand(emit);
      for (const chunk of opts?.chunks ?? ['{"snap', 'shot":1}']) {
        emit({}, 'HeapProfiler.addHeapSnapshotChunk', { chunk });
      }
      return {};
    }),
  };
  const target = {
    debugger: dbg,
    isDevToolsOpened: () => opts?.devToolsOpened ?? false,
    isDestroyed: () => opts?.destroyed ?? false,
    getOSProcessId: () => 42,
  } as unknown as HeapSnapshotTarget;
  return { target, dbg, state, emitter };
}

describe('captureRendererHeapSnapshot', () => {
  let dir: string;
  beforeEach(() => {
    resetHeapSnapshotStateForTests();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-heap-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('streams chunks to a timestamped file and detaches', async () => {
    const { target, dbg, state, emitter } = makeTarget();
    const result = await captureRendererHeapSnapshot({
      target,
      directory: path.join(dir, 'diagnostics'),
      now: () => new Date('2026-12-06T10:11:12.345Z'),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(path.basename(result.filePath)).toBe('renderer-2026-12-06T10-11-12-345Z.heapsnapshot');
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe('{"snapshot":1}');
    expect(result.bytes).toBe(14);
    expect(dbg.sendCommand).toHaveBeenCalledWith('HeapProfiler.takeHeapSnapshot', {
      reportProgress: false,
    });
    expect(state.detachCalls).toBe(1);
    expect(emitter.listenerCount('message')).toBe(0);
  });

  it.each([
    ['DevTools open', { devToolsOpened: true }],
    ['debugger already attached', { attached: true }],
  ])('refuses when %s, without attaching or detaching', async (_label, flags) => {
    const { target, dbg } = makeTarget(flags);
    const onFailure = vi.fn();
    const result = await captureRendererHeapSnapshot({ target, directory: dir, onFailure });
    expect(result).toEqual({ ok: false, reason: 'debugger-attached' });
    expect(dbg.attach).not.toHaveBeenCalled();
    expect(dbg.detach).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledWith('debugger-attached', expect.any(String));
  });

  it('refuses a destroyed webContents', async () => {
    const { target } = makeTarget({ destroyed: true });
    expect(await captureRendererHeapSnapshot({ target, directory: dir })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('refuses when free disk is below the minimum, before writing anything', async () => {
    const { target, dbg } = makeTarget();
    const outDir = path.join(dir, 'diag');
    const result = await captureRendererHeapSnapshot({
      target,
      directory: outDir,
      getFreeBytes: () => Promise.resolve(10),
    });
    expect(result).toEqual({ ok: false, reason: 'insufficient-disk' });
    expect(dbg.attach).not.toHaveBeenCalled();
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('scales the free-space requirement with the renderer working set', async () => {
    const { target } = makeTarget();
    const free = 2 * 1024 * 1024 * 1024;
    const result = await captureRendererHeapSnapshot({
      target,
      directory: dir,
      estimatedBytes: 3 * 1024 * 1024 * 1024,
      getFreeBytes: () => Promise.resolve(free),
    });
    expect(result).toEqual({ ok: false, reason: 'insufficient-disk' });
  });

  it('proceeds when free space is unknown', async () => {
    const { target } = makeTarget();
    const result = await captureRendererHeapSnapshot({
      target,
      directory: dir,
      getFreeBytes: () => Promise.resolve(undefined),
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a concurrent capture as busy', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = makeTarget({ sendCommand: async () => gate });
    const firstRun = captureRendererHeapSnapshot({ target: first.target, directory: dir });
    await vi.waitFor(() => {
      expect(first.dbg.sendCommand).toHaveBeenCalled();
    });
    const second = makeTarget();
    expect(await captureRendererHeapSnapshot({ target: second.target, directory: dir })).toEqual({
      ok: false,
      reason: 'busy',
    });
    release();
    expect((await firstRun).ok).toBe(true);
  });

  it('removes the partial file, detaches, and reports capture-failed on CDP error', async () => {
    const { target, state, emitter } = makeTarget({
      sendCommand: (emit) => {
        emit({}, 'HeapProfiler.addHeapSnapshotChunk', { chunk: 'partial' });
        return Promise.reject(new Error('renderer crashed'));
      },
    });
    const onFailure = vi.fn();
    const result = await captureRendererHeapSnapshot({ target, directory: dir, onFailure });
    expect(result).toEqual({ ok: false, reason: 'capture-failed' });
    expect(onFailure).toHaveBeenCalledWith('capture-failed', 'renderer crashed');
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(state.detachCalls).toBe(1);
    expect(emitter.listenerCount('message')).toBe(0);
  });

  it('times out a hung capture and cleans up', async () => {
    const { target, state } = makeTarget({ sendCommand: () => new Promise(() => {}) });
    const result = await captureRendererHeapSnapshot({ target, directory: dir, timeoutMs: 20 });
    expect(result).toEqual({ ok: false, reason: 'capture-failed' });
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(state.detachCalls).toBe(1);
  });

  it('ignores unrelated messages and non-string chunks', async () => {
    const { target } = makeTarget({
      sendCommand: (emit) => {
        emit({}, 'Other.event', { chunk: 'nope' });
        emit({}, 'HeapProfiler.addHeapSnapshotChunk', { chunk: 42 });
        emit({}, 'HeapProfiler.addHeapSnapshotChunk', { chunk: 'ok' });
        return Promise.resolve({});
      },
    });
    const result = await captureRendererHeapSnapshot({ target, directory: dir });
    expect(result.ok && fs.readFileSync(result.filePath, 'utf8')).toBe('ok');
  });

  it('allows a new capture after a failure', async () => {
    const bad = makeTarget({ sendCommand: async () => Promise.reject(new Error('x')) });
    expect((await captureRendererHeapSnapshot({ target: bad.target, directory: dir })).ok).toBe(
      false,
    );
    const good = makeTarget();
    expect((await captureRendererHeapSnapshot({ target: good.target, directory: dir })).ok).toBe(
      true,
    );
  });
});

describe('registerHeapSnapshotIpcHandlers', () => {
  beforeEach(() => {
    resetHeapSnapshotStateForTests();
  });

  it('registers capture + reveal, asserts the sender, and reveals only the last written file', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-heap-ud-'));
    try {
      const handlers = new Map<string, (event: unknown) => unknown>();
      const assertIpcSender = vi.fn();
      const showItemInFolder = vi.fn();
      const onCaptureComplete = vi.fn();
      registerHeapSnapshotIpcHandlers({
        ipcMain: {
          handle: (channel: string, fn: (event: never) => unknown) =>
            handlers.set(channel, fn as never),
        },
        assertIpcSender,
        getUserDataPath: () => userData,
        getRendererMemoryBytes: () => undefined,
        showItemInFolder,
        onCaptureComplete,
      });
      const reveal = handlers.get('app:revealRendererHeapSnapshot');
      const capture = handlers.get('app:captureRendererHeapSnapshot');
      expect(reveal).toBeDefined();
      expect(capture).toBeDefined();

      expect(reveal?.({ sender: {} })).toBe(false);
      expect(showItemInFolder).not.toHaveBeenCalled();

      const { target } = makeTarget();
      const result = (await capture?.({ sender: target })) as { ok: boolean; filePath?: string };
      expect(result.ok).toBe(true);
      expect(onCaptureComplete).toHaveBeenCalledWith(42);
      expect(assertIpcSender).toHaveBeenCalledWith(
        expect.anything(),
        'app:captureRendererHeapSnapshot',
      );
      expect(result.filePath?.startsWith(path.join(userData, 'diagnostics'))).toBe(true);

      expect(reveal?.({ sender: {} })).toBe(true);
      expect(showItemInFolder).toHaveBeenCalledWith(result.filePath);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  it('logs capture failures with the registered id and sanitized detail', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const handlers = new Map<string, (event: unknown) => unknown>();
      registerHeapSnapshotIpcHandlers({
        ipcMain: {
          handle: (c: string, fn: (event: never) => unknown) => handlers.set(c, fn as never),
        },
        assertIpcSender: vi.fn(),
        getUserDataPath: () => os.tmpdir(),
        getRendererMemoryBytes: () => undefined,
        showItemInFolder: vi.fn(),
      });
      const { target } = makeTarget({ devToolsOpened: true });
      await handlers.get('app:captureRendererHeapSnapshot')?.({ sender: target });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('mcL1577'), expect.any(String));
      expect(error).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
