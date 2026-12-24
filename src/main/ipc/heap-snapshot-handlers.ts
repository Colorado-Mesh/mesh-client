import fs from 'node:fs';
import path from 'node:path';

import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';

import {
  HEAP_SNAPSHOT_CAPTURE_CHANNEL,
  HEAP_SNAPSHOT_REVEAL_CHANNEL,
  type HeapSnapshotFailureReason,
  type HeapSnapshotResult,
} from '../../shared/heapSnapshot';
import { sanitizeLogMessage } from '../sanitize-log-message';

/**
 * Renderer heap snapshot capture. Ships as sibling `heap-snapshot-handlers.js` (outside the
 * index.js budget). Uses the CDP `HeapProfiler` over `webContents.debugger`; the renderer is
 * paused for the duration, and the file contains renderer memory (message text, keys).
 */

const CDP_VERSION = '1.3';
/** Never start a capture with less free space than this (snapshots are roughly heap-sized). */
export const HEAP_SNAPSHOT_MIN_FREE_BYTES = 1024 * 1024 * 1024;
/** Abort when queued-but-unwritten chunks pass this (disk slower than the renderer). */
export const HEAP_SNAPSHOT_MAX_BUFFERED_BYTES = 512 * 1024 * 1024;
export const HEAP_SNAPSHOT_TIMEOUT_MS = 10 * 60 * 1000;
export const HEAP_SNAPSHOT_DIR_NAME = 'diagnostics';

export type SnapshotDebugger = Pick<
  WebContents['debugger'],
  'attach' | 'detach' | 'isAttached' | 'sendCommand' | 'on' | 'removeListener'
>;

export interface HeapSnapshotTarget {
  debugger: SnapshotDebugger;
  isDevToolsOpened: () => boolean;
  isDestroyed: () => boolean;
}

export interface CaptureHeapSnapshotOptions {
  target: HeapSnapshotTarget;
  /** Directory the snapshot is written into (created 0700 when missing). */
  directory: string;
  /** Renderer working set, used to size the free-space requirement. */
  estimatedBytes?: number;
  now?: () => Date;
  timeoutMs?: number;
  /** Test seam: free bytes on the volume holding `directory`; undefined = unknown (proceed). */
  getFreeBytes?: (directory: string) => Promise<number | undefined>;
  onFailure?: (reason: HeapSnapshotFailureReason, detail: string) => void;
}

let captureInFlight = false;
let lastSnapshotPath: string | null = null;

/** @internal */
export function resetHeapSnapshotStateForTests(): void {
  captureInFlight = false;
  lastSnapshotPath = null;
}

async function defaultFreeBytes(directory: string): Promise<number | undefined> {
  try {
    const stats = await fs.promises.statfs(directory);
    return stats.bavail * stats.bsize;
  } catch (err: unknown) {
    console.debug(
      '[main/ipc/heap-snapshot-handlers] statfs unavailable:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    return undefined;
  }
}

function snapshotFileName(now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return `renderer-${stamp}.heapsnapshot`;
}

function fail(
  opts: CaptureHeapSnapshotOptions,
  reason: HeapSnapshotFailureReason,
  detail: string,
): HeapSnapshotResult {
  opts.onFailure?.(reason, detail);
  return { ok: false, reason };
}

/** Capture one snapshot of `target` into `directory`. Never throws; failures are typed. */
export async function captureRendererHeapSnapshot(
  opts: CaptureHeapSnapshotOptions,
): Promise<HeapSnapshotResult> {
  if (captureInFlight) return fail(opts, 'busy', 'capture already running');
  captureInFlight = true;
  const dbg = opts.target.debugger;
  let attached = false;
  let filePath: string | null = null;
  let stream: fs.WriteStream | null = null;
  let bytes = 0;
  let writeError: Error | null = null;
  let overBuffered = false;
  const onMessage = (_event: unknown, method: string, params: unknown): void => {
    if (method !== 'HeapProfiler.addHeapSnapshotChunk' || !stream) return;
    const chunk = (params as { chunk?: unknown } | undefined)?.chunk;
    if (typeof chunk !== 'string') return;
    if (stream.writableLength > HEAP_SNAPSHOT_MAX_BUFFERED_BYTES) {
      overBuffered = true;
      return;
    }
    bytes += Buffer.byteLength(chunk);
    stream.write(chunk);
  };
  try {
    if (opts.target.isDestroyed()) return fail(opts, 'unavailable', 'webContents destroyed');
    if (opts.target.isDevToolsOpened() || dbg.isAttached()) {
      return fail(opts, 'debugger-attached', 'DevTools or another debugger is attached');
    }
    await fs.promises.mkdir(opts.directory, { recursive: true, mode: 0o700 });
    const free = await (opts.getFreeBytes ?? defaultFreeBytes)(opts.directory);
    const required = Math.max(HEAP_SNAPSHOT_MIN_FREE_BYTES, opts.estimatedBytes ?? 0);
    if (free !== undefined && free < required) {
      return fail(opts, 'insufficient-disk', `free=${free} required=${required}`);
    }

    filePath = path.join(opts.directory, snapshotFileName((opts.now ?? (() => new Date()))()));
    // 'wx': never clobber an existing file; 0600: snapshots hold message text and keys.
    stream = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
    const writing = stream;
    writing.on('error', (err: Error) => {
      writeError = err;
    });
    await new Promise<void>((resolve, reject) => {
      writing.once('open', () => {
        resolve();
      });
      writing.once('error', reject);
    });

    dbg.attach(CDP_VERSION);
    attached = true;
    dbg.on('message', onMessage);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('heap snapshot timed out'));
      }, opts.timeoutMs ?? HEAP_SNAPSHOT_TIMEOUT_MS);
    });
    try {
      await Promise.race([
        dbg.sendCommand('HeapProfiler.takeHeapSnapshot', { reportProgress: false }),
        timeout,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (overBuffered) throw new Error('disk too slow: write buffer limit exceeded');

    await new Promise<void>((resolve, reject) => {
      writing.once('error', reject);
      writing.end(() => {
        resolve();
      });
    });
    const failure = writeError as Error | null;
    if (failure) throw failure;
    lastSnapshotPath = filePath;
    return { ok: true, filePath, bytes };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    stream?.destroy();
    if (filePath) {
      await fs.promises.rm(filePath, { force: true }).catch((rmErr: unknown) => {
        console.debug(
          '[main/ipc/heap-snapshot-handlers] partial cleanup failed:',
          sanitizeLogMessage(rmErr instanceof Error ? rmErr.message : String(rmErr)),
        );
      });
    }
    return fail(opts, 'capture-failed', message);
  } finally {
    dbg.removeListener('message', onMessage);
    if (attached) {
      try {
        dbg.detach();
      } catch (err: unknown) {
        console.debug(
          '[main/ipc/heap-snapshot-handlers] detach failed:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
      }
    }
    captureInFlight = false;
  }
}

export interface HeapSnapshotIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  /** `app.getPath('userData')`. */
  getUserDataPath: () => string;
  /** Working set (bytes) of the requesting renderer, when known. */
  getRendererMemoryBytes: (webContents: WebContents) => number | undefined;
  showItemInFolder: (fullPath: string) => void;
  /** Called after a successful snapshot so callers can ignore its transient working-set spike. */
  onCaptureComplete?: (rendererPid: number) => void;
}

export function registerHeapSnapshotIpcHandlers(deps: HeapSnapshotIpcDeps): void {
  // Literal channel names so check-ipc-contract can pair them with the preload invokes.
  deps.ipcMain.handle('app:captureRendererHeapSnapshot', async (event) => {
    deps.assertIpcSender(event, HEAP_SNAPSHOT_CAPTURE_CHANNEL);
    const sender = event.sender;
    const result = await captureRendererHeapSnapshot({
      target: sender,
      directory: path.join(deps.getUserDataPath(), HEAP_SNAPSHOT_DIR_NAME),
      estimatedBytes: deps.getRendererMemoryBytes(sender),
      onFailure: (reason, detail) => {
        // Expected refusals (busy / debugger attached) are not errors.
        const log = reason === 'capture-failed' ? console.error : console.warn;
        log(
          `mcL1577 [IPC] ${HEAP_SNAPSHOT_CAPTURE_CHANNEL} ${reason}:`,
          sanitizeLogMessage(detail),
        );
      },
    });
    if (result.ok) deps.onCaptureComplete?.(sender.getOSProcessId());
    return result;
  });

  deps.ipcMain.handle('app:revealRendererHeapSnapshot', (event) => {
    deps.assertIpcSender(event, HEAP_SNAPSHOT_REVEAL_CHANNEL);
    // Only the file this process just wrote; the renderer never supplies a path.
    if (!lastSnapshotPath) return false;
    deps.showItemInFolder(lastSnapshotPath);
    return true;
  });
}
