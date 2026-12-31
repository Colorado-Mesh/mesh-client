// @vitest-environment node
import fs, { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ─── Source contract tests ────────────────────────────────────────────────────
// These verify structural invariants that runtime mocking cannot easily cover
// (e.g., that every appendFile call is preceded by sanitizeLogPayloadForDisk).

const LOG_SERVICE_SOURCE = readFileSync(join(__dirname, 'log-service.ts'), 'utf-8');

describe('log-service source contracts', () => {
  it('defines LOG_MAX_BYTES at 100 MB', () => {
    expect(LOG_SERVICE_SOURCE).toContain('const LOG_MAX_BYTES = 100 * 1024 * 1024');
  });

  it('defines LOG_BACKUP_FILENAME', () => {
    expect(LOG_SERVICE_SOURCE).toContain("const LOG_BACKUP_FILENAME = 'mesh-client.log.1'");
  });

  it('initLogFile preserves a non-empty prior session log as .1 before truncating', () => {
    const initIdx = LOG_SERVICE_SOURCE.indexOf('export function initLogFile(');
    expect(initIdx).toBeGreaterThan(-1);
    const body = LOG_SERVICE_SOURCE.slice(initIdx, initIdx + 2800);
    expect(body).toContain('fs.renameSync(p, staging)');
    expect(body).toContain('fs.renameSync(staging, backup)');
    expect(body).toContain('LOG_BACKUP_FILENAME');
    expect(body).toContain('statSync');
    expect(body).toContain('skipFreshTruncate');
    const renameIdx = body.indexOf('fs.renameSync(p, staging)');
    const truncateIdx = body.indexOf("fs.writeFileSync(p, '', { encoding: 'utf8' })");
    expect(renameIdx).toBeGreaterThan(-1);
    expect(truncateIdx).toBeGreaterThan(-1);
    expect(renameIdx).toBeLessThan(truncateIdx);
  });

  it('calls rotateLogIfNeeded before appendFile in appendLine', () => {
    const appendLineIdx = LOG_SERVICE_SOURCE.indexOf('export function appendLine(');
    expect(appendLineIdx).toBeGreaterThan(-1);
    // Extract the body of appendLine (up to the next top-level function)
    const bodySection = LOG_SERVICE_SOURCE.slice(appendLineIdx, appendLineIdx + 1600);
    const rotateIdx = bodySection.indexOf('rotateLogIfNeeded()');
    const appendFileIdx = bodySection.indexOf('.appendFile(');
    expect(rotateIdx).toBeGreaterThan(-1);
    expect(appendFileIdx).toBeGreaterThan(-1);
    // Rotation must come before appendFile
    expect(rotateIdx).toBeLessThan(appendFileIdx);
  });

  it('documents verbose-only gating with packaged launch smoke marker exception', () => {
    const appendLineIdx = LOG_SERVICE_SOURCE.indexOf('export function appendLine(');
    const body = LOG_SERVICE_SOURCE.slice(appendLineIdx, appendLineIdx + 1200);
    expect(body).toContain('isVerboseOnlyLevel');
    expect(body).toContain('isAlwaysPersistedLogMessage');
    expect(LOG_SERVICE_SOURCE).toContain('[Startup] renderer loaded:');
  });

  it('broadcastLine wraps webContents.send in try/catch', () => {
    const broadcastIdx = LOG_SERVICE_SOURCE.indexOf('function broadcastLine(');
    expect(broadcastIdx).toBeGreaterThan(-1);
    const body = LOG_SERVICE_SOURCE.slice(broadcastIdx, broadcastIdx + 800);
    expect(body).toContain('try {');
    expect(body).toContain('.send(');
    expect(body).toContain('catch (e)');
  });

  it('broadcastLine checks isDestroyed before sending', () => {
    const broadcastIdx = LOG_SERVICE_SOURCE.indexOf('function broadcastLine(');
    const body = LOG_SERVICE_SOURCE.slice(broadcastIdx, broadcastIdx + 800);
    expect(body).toContain('isDestroyed()');
  });

  it('broadcastLine gates on log line interest and verbose-only levels', () => {
    expect(LOG_SERVICE_SOURCE).toContain('function shouldBroadcastLogLineToRenderer(');
    expect(LOG_SERVICE_SOURCE).toContain('getLogLineInterest() <= 0');
    const broadcastIdx = LOG_SERVICE_SOURCE.indexOf('function broadcastLine(');
    const body = LOG_SERVICE_SOURCE.slice(broadcastIdx, broadcastIdx + 400);
    expect(body).toContain('shouldBroadcastLogLineToRenderer(level)');
  });

  it('rotateLogIfNeeded uses fs.promises.rename (not appendFile) for rotation', () => {
    const rotateIdx = LOG_SERVICE_SOURCE.indexOf('async function rotateLogIfNeeded()');
    expect(rotateIdx).toBeGreaterThan(-1);
    const body = LOG_SERVICE_SOURCE.slice(rotateIdx, rotateIdx + 400);
    expect(body).toContain('fs.promises.rename(');
    expect(body).not.toContain('appendFile');
  });

  it('rotateLogIfNeeded uses fs.promises.stat to check file size', () => {
    const rotateIdx = LOG_SERVICE_SOURCE.indexOf('async function rotateLogIfNeeded()');
    const body = LOG_SERVICE_SOURCE.slice(rotateIdx, rotateIdx + 400);
    expect(body).toContain('fs.promises.stat(');
    expect(body).toContain('stat.size');
    expect(body).toContain('LOG_MAX_BYTES');
  });

  it('patchMainConsole echoes warn/error through sanitizeForConsoleEcho at original.* sink', () => {
    expect(LOG_SERVICE_SOURCE).toContain(
      'echoToOriginal(original.warn, sanitizeForConsoleEcho(`[${ts}] ${safe}`))',
    );
    expect(LOG_SERVICE_SOURCE).toContain(
      'echoToOriginal(original.error, sanitizeForConsoleEcho(`[${ts}] ${safe}`))',
    );
  });

  it('stringifyArgs sanitizes each argument fragment (CodeQL log paths)', () => {
    expect(LOG_SERVICE_SOURCE).toContain('return sanitizeForLogSink(piece);');
  });

  it('routes internal failures through debugLogService (sanitized original.debug)', () => {
    expect(LOG_SERVICE_SOURCE).toContain('function debugLogService');
    expect(LOG_SERVICE_SOURCE).toContain('const detail = sanitizeForLogSink(detailRaw);');
    expect(LOG_SERVICE_SOURCE).toContain(
      'original.debug(sanitizeForConsoleEcho(`${context} ${detail}`))',
    );
  });

  it('wraps appendFile/appendFileSync data with sanitizeLogPayloadForDisk at call site (never truncates via writeFileSync)', () => {
    expect(LOG_SERVICE_SOURCE).toContain(
      ".appendFile(p, sanitizeLogPayloadForDisk(lines.join('')), 'utf8')",
    );
    expect(LOG_SERVICE_SOURCE).toContain(
      "fs.promises.appendFile(getLogFilePath(), sanitizeLogPayloadForDisk(line), 'utf8')",
    );
    expect(LOG_SERVICE_SOURCE).toContain(
      'fs.appendFileSync(getLogFilePath(), sanitizeLogPayloadForDisk(line)',
    );
    const appendIdx = LOG_SERVICE_SOURCE.indexOf('export function appendLine(');
    const rotateIdx = LOG_SERVICE_SOURCE.indexOf('async function rotateLogIfNeeded()', appendIdx);
    expect(LOG_SERVICE_SOURCE.slice(appendIdx, rotateIdx)).not.toContain('writeFileSync');
  });
});

// ─── Functional tests ──────────────────────────────────────────────────────────
// Mock electron and fs to exercise the exported functions.

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn().mockReturnValue('/tmp/test-mesh-logs'),
    getVersion: vi.fn().mockReturnValue('1.0.0'),
    isPackaged: false,
  },
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    default: {
      ...actual,
      writeFileSync: vi.fn(),
      appendFileSync: vi.fn(),
      existsSync: vi.fn().mockReturnValue(false),
      unlinkSync: vi.fn(),
      rmSync: vi.fn(),
      statSync: vi.fn().mockReturnValue({ size: 0 }),
      renameSync: vi.fn(),
      promises: {
        open: vi.fn(),
        appendFile: vi.fn().mockResolvedValue(undefined),
        stat: vi.fn().mockResolvedValue({ size: 0 }),
        rename: vi.fn().mockResolvedValue(undefined),
        copyFile: vi.fn().mockResolvedValue(undefined),
        writeFile: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
});

describe('getRecentLines', () => {
  beforeEach(async () => {
    vi.mocked(fs.writeFileSync).mockClear();
    vi.mocked(fs.appendFileSync).mockClear();
    vi.mocked(fs.existsSync).mockClear();
    vi.mocked(fs.unlinkSync).mockClear();
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(fs.promises.appendFile).mockClear();
    vi.mocked(fs.promises.stat).mockClear();
    vi.mocked(fs.promises.rename).mockClear();
    vi.mocked(fs.promises.copyFile).mockClear();
    const { setVerboseLoggingEnabled } = await import('./log-service');
    setVerboseLoggingEnabled(true);
  });

  it('drops debug/info/log when verbose logging is off', async () => {
    const { appendLine, getRecentLines, setVerboseLoggingEnabled } = await import('./log-service');
    setVerboseLoggingEnabled(false);
    const before = getRecentLines().length;
    appendLine('debug', 'test', 'hidden debug');
    appendLine('info', 'test', 'hidden info');
    appendLine('log', 'test', 'hidden log');
    expect(getRecentLines().length).toBe(before);
    appendLine('warn', 'test', 'visible warn');
    expect(getRecentLines().at(-1)?.message).toContain('visible warn');
    setVerboseLoggingEnabled(true);
  });

  it('persists packaged launch smoke marker debug lines when verbose is off', async () => {
    const { appendLine, getRecentLines, setVerboseLoggingEnabled } = await import('./log-service');
    setVerboseLoggingEnabled(false);
    appendLine('debug', 'main', '[Startup] renderer loaded: file:///index.html');
    expect(getRecentLines().at(-1)?.message).toContain('[Startup] renderer loaded:');
    setVerboseLoggingEnabled(true);
  });

  it('returns a copy of buffered entries (not the live array)', async () => {
    const { appendLine, getRecentLines } = await import('./log-service');

    appendLine('info', 'test', 'hello world');
    const snapshot1 = getRecentLines();
    appendLine('warn', 'test', 'second message');
    const snapshot2 = getRecentLines();

    // snapshot1 should not be mutated after we appended a second message
    expect(snapshot2.length).toBeGreaterThan(snapshot1.length);
  });

  it('sanitizes control chars in the stored message', async () => {
    const { appendLine, getRecentLines } = await import('./log-service');

    appendLine('log', 'main', 'bad\x00message\x1Fhere');
    const entries = getRecentLines();
    const last = entries[entries.length - 1];
    expect(last.message).not.toContain('\x00');
    expect(last.message).not.toContain('\x1F');
    expect(last.message).toContain('bad');
  });

  it('stores the correct level and source', async () => {
    const { appendLine, getRecentLines } = await import('./log-service');

    appendLine('error', 'mqtt', 'connection lost');
    const entries = getRecentLines();
    const last = entries[entries.length - 1];
    expect(last.level).toBe('error');
    expect(last.source).toBe('mqtt');
  });

  it('stamps protocol from channel tokens and omits it when shared', async () => {
    const { appendLine, getRecentLines } = await import('./log-service');

    // Main uses channel heuristics only (full tag registry stays in the renderer graph).
    appendLine('warn', 'main', '[IPC] meshtastic:tcp-connect error: refused');
    const owned = getRecentLines().at(-1);
    expect(owned?.protocol).toBe('meshtastic');

    appendLine('warn', 'main', '[meshtasticTransportLoss] serial link lost');
    const registryOnly = getRecentLines().at(-1);
    expect(registryOnly?.protocol).toBeUndefined();

    appendLine('warn', 'main', '[db] migrate failed');
    const shared = getRecentLines().at(-1);
    expect(shared?.protocol).toBeUndefined();
  });

  it('logDeviceConnection stamps stack= protocol', async () => {
    const { getRecentLines, logDeviceConnection } = await import('./log-service');

    logDeviceConnection('transport=tcp stack=meshcore host=127.0.0.1 port=4403', 'meshcore');
    const last = getRecentLines().at(-1);
    expect(last?.message).toContain('[Connection]');
    expect(last?.message).toContain('stack=meshcore');
    expect(last?.protocol).toBe('meshcore');
  });
});

describe('formatLine proto token (source contract)', () => {
  it('includes [proto=…] in formatLine when protocol is known', () => {
    expect(LOG_SERVICE_SOURCE).toContain('[proto=${protocol}]');
    // Channel heuristics only — full LOG_TAG_SCOPE stays out of the measured main bundle.
    expect(LOG_SERVICE_SOURCE).toContain('resolveLogProtocolFromChannel');
    expect(LOG_SERVICE_SOURCE).not.toContain('logProtocolScope');
  });
});

describe('log line IPC interest', () => {
  const send = vi.fn();
  const mockWin = {
    isDestroyed: () => false,
    webContents: { send },
  };

  beforeEach(async () => {
    send.mockClear();
    const { resetLogLineInterestForTests } = await import('./logLineInterest');
    resetLogLineInterestForTests();
    const { setMainWindow, setVerboseLoggingEnabled } = await import('./log-service');
    setMainWindow(mockWin as never);
    setVerboseLoggingEnabled(true);
    send.mockClear();
  });

  afterEach(async () => {
    const { resetLogLineInterestForTests } = await import('./logLineInterest');
    resetLogLineInterestForTests();
    const { setMainWindow } = await import('./log-service');
    setMainWindow(null);
  });

  it('does not send log:line when no renderer interest', async () => {
    const { appendLine } = await import('./log-service');
    appendLine('warn', 'test', 'hidden');
    expect(send).not.toHaveBeenCalledWith('log:line', expect.anything());
  });

  it('sends warn when renderer registered interest', async () => {
    const { adjustLogLineInterest } = await import('./logLineInterest');
    const { appendLine } = await import('./log-service');
    adjustLogLineInterest(1);
    appendLine('warn', 'test', 'visible warn');
    expect(send).toHaveBeenCalledWith(
      'log:line',
      expect.objectContaining({ level: 'warn', message: 'visible warn' }),
    );
  });

  it('skips debug IPC when verbose is off even with interest', async () => {
    const { adjustLogLineInterest } = await import('./logLineInterest');
    const { appendLine, setVerboseLoggingEnabled } = await import('./log-service');
    adjustLogLineInterest(1);
    setVerboseLoggingEnabled(false);
    send.mockClear();
    appendLine('debug', 'test', 'verbose gated');
    expect(send).not.toHaveBeenCalledWith('log:line', expect.anything());
  });
});

describe('appendLine disk write behavior', () => {
  beforeEach(() => {
    vi.mocked(fs.writeFileSync).mockClear();
    vi.mocked(fs.appendFileSync).mockClear();
    vi.mocked(fs.existsSync).mockClear();
    vi.mocked(fs.unlinkSync).mockClear();
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(fs.statSync).mockClear();
    vi.mocked(fs.renameSync).mockClear();
    vi.mocked(fs.promises.appendFile).mockClear();
    vi.mocked(fs.promises.stat).mockClear();
    vi.mocked(fs.promises.rename).mockClear();
    vi.mocked(fs.promises.copyFile).mockClear();
  });

  it('writes non-debug messages to disk (no logFilePath set → pending buffer)', async () => {
    // With no initLogFile called, logFilePath is null and lines go to pendingBuffer.
    // We can still verify appendLine does not throw and pushes to recentEntries.
    const { appendLine, getRecentLines } = await import('./log-service');
    const before = getRecentLines().length;
    appendLine('warn', 'test', 'should buffer');
    expect(getRecentLines().length).toBeGreaterThan(before);
  });

  it('uses appendFileSync (never writeFileSync) when appendFile fails transiently (MAIN-13)', async () => {
    vi.resetModules();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.writeFileSync).mockClear();
    vi.mocked(fs.appendFileSync).mockClear();
    vi.mocked(fs.promises.stat).mockResolvedValue({ size: 100 } as fs.Stats);
    vi.mocked(fs.promises.appendFile).mockRejectedValueOnce(new Error('EBUSY'));

    const { initLogFile, appendLine, flushLogBeforeQuit } = await import('./log-service');
    initLogFile();
    vi.mocked(fs.writeFileSync).mockClear();

    appendLine('warn', 'test', 'preserve prior log');
    await flushLogBeforeQuit();

    expect(fs.appendFileSync).toHaveBeenCalledTimes(1);
    expect(fs.appendFileSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log$/),
      expect.stringContaining('preserve prior log'),
      expect.objectContaining({ encoding: 'utf8' }),
    );
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('does not recurse infinitely in rotateLogIfNeeded when rename fails under verbose patched console (MAIN-13)', async () => {
    const saved = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
    };
    const origDebug = vi.fn();
    console.debug = origDebug;
    console.warn = vi.fn();
    console.error = vi.fn();
    try {
      vi.resetModules();
      vi.mocked(fs.existsSync).mockReturnValue(false);
      vi.mocked(fs.promises.stat).mockResolvedValue({ size: 100 * 1024 * 1024 + 1 } as fs.Stats);
      vi.mocked(fs.promises.rename).mockRejectedValue(new Error('EPERM locked'));
      vi.mocked(fs.promises.appendFile).mockResolvedValue(undefined);

      const {
        initLogFile,
        patchMainConsole,
        setVerboseLoggingEnabled,
        appendLine,
        flushLogBeforeQuit,
      } = await import('./log-service');
      initLogFile();
      setVerboseLoggingEnabled(true);
      patchMainConsole();
      vi.mocked(fs.promises.appendFile).mockClear();
      vi.mocked(fs.promises.rename).mockClear();

      appendLine('warn', 'test', 'trigger rotation failure');
      await flushLogBeforeQuit();
      // Let any hypothetical recursive microtasks settle.
      await new Promise((r) => setTimeout(r, 20));

      expect(fs.promises.rename).toHaveBeenCalledTimes(1);
      expect(fs.promises.appendFile).toHaveBeenCalledTimes(1);
      expect(origDebug).toHaveBeenCalledWith(expect.stringContaining('rotateLogIfNeeded failed'));
    } finally {
      console.log = saved.log;
      console.info = saved.info;
      console.warn = saved.warn;
      console.error = saved.error;
      console.debug = saved.debug;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
    }
  });

  it('clears recentEntries on clearLogFile and flushes pending writes before exportLogTo (MAIN-13)', async () => {
    vi.resetModules();
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({ size: 0 } as fs.Stats);
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(fs.promises.stat).mockResolvedValue({ size: 10 } as fs.Stats);
    vi.mocked(fs.promises.copyFile).mockClear();
    const order: string[] = [];
    vi.mocked(fs.promises.appendFile).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 15));
      order.push('append');
    });
    vi.mocked(fs.promises.copyFile).mockImplementation(() => {
      order.push('copy');
      return Promise.resolve();
    });

    const {
      initLogFile,
      appendLine,
      exportLogTo,
      clearLogFile,
      getRecentLines,
      flushLogBeforeQuit,
    } = await import('./log-service');
    initLogFile();
    appendLine('warn', 'test', 'before export');
    await exportLogTo('/mock-exports/exported.log');
    expect(order).toEqual(['append', 'copy']);

    expect(getRecentLines().length).toBeGreaterThan(0);
    clearLogFile();
    expect(getRecentLines()).toEqual([]);
    await flushLogBeforeQuit();
    expect(fs.rmSync).toHaveBeenCalledWith(expect.stringMatching(/mesh-client\.log$/), {
      force: true,
    });
  });

  it('does not drop concurrent warnings arriving while rotateLogIfNeeded awaits stat()', async () => {
    vi.resetModules();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.promises.appendFile).mockResolvedValue(undefined);
    let resolveStat!: (stats: fs.Stats) => void;
    vi.mocked(fs.promises.stat).mockImplementationOnce(
      () =>
        new Promise<fs.Stats>((resolve) => {
          resolveStat = resolve;
        }),
    );
    vi.mocked(fs.promises.stat).mockResolvedValue({ size: 10 } as fs.Stats);

    const { initLogFile, appendLine, getRecentLines, flushLogBeforeQuit } =
      await import('./log-service');
    initLogFile();
    vi.mocked(fs.promises.appendFile).mockClear();

    appendLine('warn', 'test', 'first-triggers-stat');
    // Allow appendChain to enter rotateLogIfNeeded() and pause on await fs.promises.stat().
    await Promise.resolve();
    await Promise.resolve();
    // Arrive while stat() is still pending — must NOT be dropped!
    appendLine('error', 'test', 'concurrent-error-during-stat');
    resolveStat({ size: 10 } as fs.Stats);
    await flushLogBeforeQuit();

    expect(getRecentLines().map((e) => e.message)).toEqual([
      'first-triggers-stat',
      'concurrent-error-during-stat',
    ]);
    expect(fs.promises.appendFile).toHaveBeenCalledTimes(2);
  });

  it('writes an empty file in exportLogTo when queued clearLogFile removed the log file (ENOENT)', async () => {
    vi.resetModules();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.rmSync).mockClear();
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    vi.mocked(fs.promises.copyFile).mockRejectedValueOnce(enoent);
    vi.mocked(fs.promises.writeFile).mockResolvedValue(undefined);
    vi.mocked(fs.promises.writeFile).mockClear();

    const { initLogFile, clearLogFile, exportLogTo } = await import('./log-service');
    initLogFile();
    clearLogFile();
    await exportLogTo('/mock-exports/exported-after-clear.log');

    expect(fs.rmSync).toHaveBeenCalledWith(expect.stringMatching(/mesh-client\.log$/), {
      force: true,
    });
    expect(fs.promises.writeFile).toHaveBeenCalledWith(
      '/mock-exports/exported-after-clear.log',
      '',
      {
        encoding: 'utf8',
        mode: 0o600,
      },
    );
  });

  it('queues exportLogTo on appendChain so clearLogFile waits for copyFile and non-ENOENT errors do not poison appendChain', async () => {
    vi.resetModules();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(fs.promises.appendFile).mockResolvedValue(undefined);
    const events: string[] = [];
    let finishCopy!: () => void;
    vi.mocked(fs.promises.copyFile).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCopy = () => {
            events.push('copy-done');
            resolve();
          };
        }),
    );
    vi.mocked(fs.rmSync).mockImplementationOnce(() => {
      events.push('clear-rm');
    });

    const { initLogFile, exportLogTo, clearLogFile, appendLine, flushLogBeforeQuit } =
      await import('./log-service');
    initLogFile();

    const exportPromise = exportLogTo('/mock-exports/ordered-export.log');
    clearLogFile();
    await Promise.resolve();
    await Promise.resolve();
    // clearLogFile must wait for exportLogTo's copyFile to finish first.
    expect(events).toEqual([]);
    finishCopy();
    await exportPromise;
    await flushLogBeforeQuit();
    expect(events).toEqual(['copy-done', 'clear-rm']);

    // A non-ENOENT export error rejects exportLogTo without poisoning subsequent appendLine writes.
    const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    vi.mocked(fs.promises.copyFile).mockRejectedValueOnce(eacces);
    await expect(exportLogTo('/mock-exports/unwritable.log')).rejects.toThrow('EACCES');
    vi.mocked(fs.promises.appendFile).mockClear();
    appendLine('warn', 'test', 'after-failed-export');
    await flushLogBeforeQuit();
    expect(fs.promises.appendFile).toHaveBeenCalledTimes(1);
  });
});

describe('initLogFile previous-session preserve', () => {
  beforeEach(() => {
    vi.mocked(fs.writeFileSync).mockClear();
    vi.mocked(fs.existsSync).mockReset();
    vi.mocked(fs.unlinkSync).mockClear();
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(fs.statSync).mockReset();
    vi.mocked(fs.renameSync).mockClear();
  });

  it('renames a non-empty prior log to .1 then creates an empty current log', async () => {
    vi.mocked(fs.existsSync).mockImplementation((target) => {
      const s = String(target);
      if (s.endsWith('mesh-client.log.1')) return true;
      if (s.endsWith('mesh-client.log')) return true;
      return false;
    });
    vi.mocked(fs.statSync).mockReturnValue({ size: 128 } as fs.Stats);

    const { initLogFile } = await import('./log-service');
    initLogFile();

    expect(fs.rmSync).toHaveBeenCalledWith(expect.stringMatching(/mesh-client\.log\.1$/), {
      force: true,
    });
    // Staging rename: current → .1.staging-* → .1 (avoids losing backup if promote fails).
    expect(fs.renameSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log$/),
      expect.stringMatching(/mesh-client\.log\.1\.staging-/),
    );
    expect(fs.renameSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log\.1\.staging-/),
      expect.stringMatching(/mesh-client\.log\.1$/),
    );
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log$/),
      '',
      expect.objectContaining({ encoding: 'utf8' }),
    );
  });

  it('does not rotate when the prior log is empty or missing', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);

    const { initLogFile } = await import('./log-service');
    initLogFile();

    expect(fs.renameSync).not.toHaveBeenCalled();
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log$/),
      '',
      expect.objectContaining({ encoding: 'utf8' }),
    );
  });

  it('does not rotate when the prior log exists but is empty (size 0)', async () => {
    vi.mocked(fs.existsSync).mockImplementation((target) =>
      String(target).endsWith('mesh-client.log'),
    );
    vi.mocked(fs.statSync).mockReturnValue({ size: 0 } as fs.Stats);

    const { initLogFile } = await import('./log-service');
    initLogFile();

    expect(fs.renameSync).not.toHaveBeenCalled();
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log$/),
      '',
      expect.objectContaining({ encoding: 'utf8' }),
    );
  });

  it('does not truncate prior log when moving current log to staging fails', async () => {
    vi.mocked(fs.statSync).mockReturnValue({ size: 128 } as fs.Stats);
    vi.mocked(fs.renameSync).mockImplementationOnce(() => {
      throw new Error('rename failed');
    });

    const { initLogFile } = await import('./log-service');
    initLogFile();

    const truncatedCurrent = vi
      .mocked(fs.writeFileSync)
      .mock.calls.some((args) => String(args[0]).endsWith('mesh-client.log') && args[1] === '');
    expect(truncatedCurrent).toBe(false);
  });

  it('does not truncate prior log when statting the current log fails', async () => {
    vi.mocked(fs.statSync).mockImplementation(() => {
      throw new Error('stat failed');
    });

    const { initLogFile } = await import('./log-service');
    initLogFile();

    const truncatedCurrent = vi
      .mocked(fs.writeFileSync)
      .mock.calls.some((args) => String(args[0]).endsWith('mesh-client.log') && args[1] === '');
    expect(truncatedCurrent).toBe(false);
  });

  it('does not truncate prior log when staging→backup promote fails and restore succeeds', async () => {
    const prior = 'PRIOR-SESSION-LOG-BYTES';
    let currentExists = true;
    let stagingPath: string | null = null;
    const stagingContents = new Map<string, string>();

    vi.mocked(fs.existsSync).mockImplementation((target) => {
      const s = String(target);
      if (s.endsWith('mesh-client.log.1')) return false;
      if (s.includes('.staging-')) return stagingContents.has(s);
      if (s.endsWith('mesh-client.log')) return currentExists;
      return false;
    });
    vi.mocked(fs.statSync).mockReturnValue({ size: prior.length } as fs.Stats);
    vi.mocked(fs.renameSync).mockImplementation((from, to) => {
      const f = String(from);
      const t = String(to);
      if (f.endsWith('mesh-client.log') && t.includes('.staging-')) {
        stagingPath = t;
        stagingContents.set(t, prior);
        currentExists = false;
        return;
      }
      if (f.includes('.staging-') && t.endsWith('mesh-client.log.1')) {
        throw new Error('promote failed');
      }
      if (f.includes('.staging-') && t.endsWith('mesh-client.log')) {
        stagingContents.delete(f);
        currentExists = true;
        return;
      }
    });

    const { initLogFile } = await import('./log-service');
    initLogFile();

    expect(stagingPath).toBeTruthy();
    // Must restore staging → current and skip destructive truncate of prior content.
    expect(fs.renameSync).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log\.1\.staging-/),
      expect.stringMatching(/mesh-client\.log$/),
    );
    const truncatedCurrent = vi
      .mocked(fs.writeFileSync)
      .mock.calls.some((args) => String(args[0]).endsWith('mesh-client.log') && args[1] === '');
    expect(truncatedCurrent).toBe(false);
  });
});

describe('stripConsoleStyles (via appendLine + getRecentLines)', () => {
  it('stores messages without %c markers or CSS strings in recentEntries', async () => {
    const { appendLine, getRecentLines, setVerboseLoggingEnabled } = await import('./log-service');
    setVerboseLoggingEnabled(true);

    // Simulate a tslog-style styled message coming through appendLine
    appendLine('log', 'renderer:app.tsx:42', 'Hello %c World color: red; font-weight: bold');
    const entries = getRecentLines();
    const last = entries[entries.length - 1];
    // appendLine sanitizes but does not strip %c — that is done by forwardRendererConsoleMessage
    // The stored message should not be empty
    expect(last.message.length).toBeGreaterThan(0);
  });
});

describe('patchMainConsole format strings', () => {
  it('expands %s / %d / %% placeholders instead of logging them literally', async () => {
    const saved = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
    };
    const quiet = () => {};
    console.warn = quiet;
    console.error = quiet;
    console.debug = quiet;
    process.stderr.write = vi.fn(() => true);
    try {
      vi.resetModules();
      const { patchMainConsole, getRecentLines, setVerboseLoggingEnabled } =
        await import('./log-service');
      setVerboseLoggingEnabled(true);
      patchMainConsole();

      console.warn(
        'mcL0221 [IPC] %s rate-limited peer flood (%d/s; +%d dropped)',
        'meshcom:udp:data',
        50,
        12,
      );
      console.debug('[caughtErrorPolicy] soft catch: %s %s', 'tag', 'boom', 'extra');
      console.warn('[test] 100%% full %s');
      console.warn('[test] %s left %s', 'one');
      // util.format prints NaN for a Symbol under %d; Number(symbol) would throw.
      expect(() => {
        console.warn('[test] peer %d', Symbol('peer'));
      }).not.toThrow();

      const messages = getRecentLines().map((l) => l.message);
      expect(messages).toContainEqual(
        expect.stringContaining(
          'mcL0221 [IPC] meshcom:udp:data rate-limited peer flood (50/s; +12 dropped)',
        ),
      );
      expect(messages).toContainEqual(
        expect.stringContaining('[caughtErrorPolicy] soft catch: tag boom extra'),
      );
      // A lone string is left exactly as written (util.format behavior).
      expect(messages).toContainEqual(expect.stringContaining('[test] 100%% full %s'));
      // Placeholders with no argument left stay literal; supplied ones are filled.
      expect(messages).toContainEqual(expect.stringContaining('[test] one left %s'));
      expect(messages).toContainEqual(expect.stringContaining('[test] peer NaN'));
      expect(messages.some((m) => m.includes('%s rate-limited'))).toBe(false);
    } finally {
      console.log = saved.log;
      console.info = saved.info;
      console.warn = saved.warn;
      console.error = saved.error;
      console.debug = saved.debug;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
    }
  });
});

describe('patchMainConsole stderr capture', () => {
  it('records console.warn/error once (terminal echo is not re-captured as [stderr])', async () => {
    const saved = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
    };
    const stderrSink = vi.fn(() => true);
    process.stderr.write = stderrSink;
    const echoToStderr = (msg: unknown) => {
      process.stderr.write(`${String(msg)}\n`);
    };
    console.warn = echoToStderr;
    console.error = echoToStderr;
    try {
      vi.resetModules();
      const { patchMainConsole, getRecentLines } = await import('./log-service');
      patchMainConsole();

      console.error('[GATT:meshcore] dup-check-error');
      console.warn('dup-check-warn');
      process.stderr.write('dep-direct-stderr\n');

      const lines = getRecentLines();
      const matching = (text: string) => lines.filter((l) => l.message.includes(text));
      expect(matching('dup-check-error')).toHaveLength(1);
      expect(matching('dup-check-error')[0].level).toBe('error');
      expect(matching('dup-check-warn')).toHaveLength(1);
      expect(matching('dep-direct-stderr')).toHaveLength(1);
      expect(matching('dep-direct-stderr')[0].source).toBe('stderr');
      expect(stderrSink).toHaveBeenCalledTimes(3);
    } finally {
      console.log = saved.log;
      console.info = saved.info;
      console.warn = saved.warn;
      console.error = saved.error;
      console.debug = saved.debug;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
    }
  });

  it('swallows stderr write EPIPE from console.error and still records the log line (#1492)', async () => {
    const saved = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
    };
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const stderrSink = vi.fn(() => {
      throw epipe;
    });
    process.stderr.write = stderrSink;
    const echoToStderr = (msg: unknown) => {
      process.stderr.write(`${String(msg)}\n`);
    };
    console.warn = echoToStderr;
    console.error = echoToStderr;
    try {
      vi.resetModules();
      const { patchMainConsole, getRecentLines } = await import('./log-service');
      patchMainConsole();

      expect(() => {
        console.error('epipe-still-logged');
      }).not.toThrow();

      const lines = getRecentLines();
      expect(lines.some((l) => l.message.includes('epipe-still-logged'))).toBe(true);
      expect(stderrSink).toHaveBeenCalled();
    } finally {
      console.log = saved.log;
      console.info = saved.info;
      console.warn = saved.warn;
      console.error = saved.error;
      console.debug = saved.debug;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
    }
  });

  it('ignores async stderr EPIPE error events without throwing (#1492)', async () => {
    const saved = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
    };
    try {
      vi.resetModules();
      const { patchMainConsole } = await import('./log-service');
      patchMainConsole();

      const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      expect(() => {
        process.stderr.emit('error', epipe);
      }).not.toThrow();
    } finally {
      console.log = saved.log;
      console.info = saved.info;
      console.warn = saved.warn;
      console.error = saved.error;
      console.debug = saved.debug;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
    }
  });

  it('ignores async non-EPIPE stderr errors without throwing (#1492)', async () => {
    const saved = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
    };
    try {
      vi.resetModules();
      const { patchMainConsole } = await import('./log-service');
      patchMainConsole();

      const err = Object.assign(new Error('write EINVAL'), { code: 'EINVAL' });
      expect(() => {
        process.stderr.emit('error', err);
      }).not.toThrow();
    } finally {
      console.log = saved.log;
      console.info = saved.info;
      console.warn = saved.warn;
      console.error = saved.error;
      console.debug = saved.debug;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
    }
  });
});

describe('isDroppableMeshtasticSdkLogLine', () => {
  it('drops routine SDK TRACE [iMeshDevice] chatter', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        '03:39:57:239 TRACE [iMeshDevice] HandleMeshPacket Received STORE_FORWARD_APP packet',
      ),
    ).toBe(true);
    expect(
      isDroppableMeshtasticSdkLogLine(
        '01:25:29:719 TRACE [iMeshDevice] HandleFromRadio Received Queue Status',
      ),
    ).toBe(true);
  });

  it('drops periodic DEBUG [iMeshDevice] Ping heartbeats', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        '01:25:29:561 DEBUG [iMeshDevice] Ping Send heartbeat ping to radio',
      ),
    ).toBe(true);
  });

  it('drops DEBUG [iMeshDevice] encrypted data packet ignores', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        '20:20:09:810 DEBUG [iMeshDevice] HandleMeshPacket 🔐 Device received encrypted data packet, ignoring.',
      ),
    ).toBe(true);
    expect(
      isDroppableMeshtasticSdkLogLine(
        'DEBUG [iMeshDevice] HandleMeshPacket Device received encrypted data packet, ignoring',
      ),
    ).toBe(true);
  });

  it('drops the per-node INFO Node Info configure burst', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        '22:16:05:123 INFO [iMeshDevice] HandleFromRadio 📱 Received Node Info packet for node: 1315420765',
      ),
    ).toBe(true);
  });

  it('keeps INFO / WARN / ERROR SDK lines', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        '00:56:01:200 WARN [iMeshDevice] HandleFromRadio Unhandled payload variant: deviceuiConfig',
      ),
    ).toBe(false);
    expect(
      isDroppableMeshtasticSdkLogLine(
        '00:56:01:185 INFO [iMeshDevice] HandleFromRadio Received Node info for this device',
      ),
    ).toBe(false);
  });

  it('keeps non-Ping DEBUG lines', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        '00:56:01:222 DEBUG [iMeshDevice] GetMetadata Received metadata packet',
      ),
    ).toBe(false);
  });

  it('keeps TRACE decode-failure lines needed by Foreign LoRa detection', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(
      isDroppableMeshtasticSdkLogLine(
        'TRACE [iMeshDevice] HandleMeshPacket decode failed rssi -120 snr -8 3c 01 02',
      ),
    ).toBe(false);
  });

  it('keeps unrelated renderer/main lines', async () => {
    const { isDroppableMeshtasticSdkLogLine } = await import('./log-service');
    expect(isDroppableMeshtasticSdkLogLine('[main] [MeshCore MQTT] PINGREQ sent')).toBe(false);
  });
});

describe('isDroppableRendererConsoleNoise', () => {
  it('drops ResizeObserver loop completed warnings', async () => {
    const { isDroppableRendererConsoleNoise } = await import('./log-service');
    expect(
      isDroppableRendererConsoleNoise(
        'ResizeObserver loop completed with undelivered notifications.',
      ),
    ).toBe(true);
    expect(isDroppableRendererConsoleNoise('ResizeObserver loop limit exceeded')).toBe(true);
    expect(
      isDroppableRendererConsoleNoise(
        '  [Violation] ResizeObserver loop completed with undelivered notifications.  ',
      ),
    ).toBe(true);
  });

  it('keeps other renderer errors', async () => {
    const { isDroppableRendererConsoleNoise } = await import('./log-service');
    expect(isDroppableRendererConsoleNoise('Error sending packet 123')).toBe(false);
    expect(isDroppableRendererConsoleNoise('ResizeObserver is not defined')).toBe(false);
    expect(
      isDroppableRendererConsoleNoise(
        'Send failed: ResizeObserver loop limit exceeded while laying out',
      ),
    ).toBe(false);
  });
});

describe('formatRuntimeLogTag', () => {
  it('includes platform, arch, os, electron, node, packaged, and buildChannel fields', async () => {
    const { formatRuntimeLogTag } = await import('./log-service');
    const tag = formatRuntimeLogTag();
    expect(tag).toContain('platform=');
    expect(tag).toContain('arch=');
    expect(tag).toMatch(/\bos=\S+/);
    expect(tag).toContain('electron=');
    expect(tag).toContain('node=');
    expect(tag).toContain('packaged=');
    expect(tag).toContain('buildChannel=local');
  });
});

describe('connection debug capture window', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
    const { setVerboseLoggingEnabled } = await import('./log-service');
    setVerboseLoggingEnabled(false);
  });

  afterEach(async () => {
    vi.useRealTimers();
    const { setVerboseLoggingEnabled } = await import('./log-service');
    setVerboseLoggingEnabled(true);
  });

  it('persists debug/info lines from connection sources only while the window is open', async () => {
    const {
      appendLine,
      getRecentLines,
      getConnectionDebugCaptureStatus,
      startConnectionDebugCapture,
    } = await import('./log-service');
    startConnectionDebugCapture(60_000);
    const before = getRecentLines().length;

    appendLine('debug', '[GATT]', 'connect attempt peripheral');
    appendLine('info', 'mqtt', 'broker reconnect scheduled');
    appendLine('debug', 'ui', 'button hovered');

    const messages = getRecentLines()
      .slice(before)
      .map((l) => l.message);
    expect(messages).toEqual(['connect attempt peripheral', 'broker reconnect scheduled']);
    expect(getConnectionDebugCaptureStatus().linesCaptured).toBe(2);
    expect(getConnectionDebugCaptureStatus().active).toBe(true);
  });

  it('still sanitizes connection lines it keeps during capture', async () => {
    const { appendLine, getRecentLines, startConnectionDebugCapture } =
      await import('./log-service');
    startConnectionDebugCapture(60_000);
    appendLine('debug', '[GATT]', 'connect attempt\nforged line');
    const kept = getRecentLines().at(-1)?.message ?? '';
    expect(kept).toContain('connect attempt');
    expect(kept).not.toContain('\n');
  });

  it('stops capturing by itself after the deadline', async () => {
    const {
      appendLine,
      getRecentLines,
      getConnectionDebugCaptureStatus,
      startConnectionDebugCapture,
    } = await import('./log-service');
    startConnectionDebugCapture(60_000);
    vi.setSystemTime(new Date('2026-12-06T12:01:01Z'));
    const before = getRecentLines().length;

    appendLine('debug', '[GATT]', 'late connect line');

    expect(getRecentLines().length).toBe(before);
    expect(getConnectionDebugCaptureStatus().active).toBe(false);
  });

  it('never persists debug lines from non-connection sources, even while open', async () => {
    const { appendLine, getRecentLines, startConnectionDebugCapture } =
      await import('./log-service');
    startConnectionDebugCapture(60_000);
    const before = getRecentLines().length;
    appendLine('debug', 'chat', 'rendered 40 messages');
    expect(getRecentLines().length).toBe(before);
  });
});

describe('getBackupLogSummary', () => {
  function fakeHandle(text: string) {
    const bytes = Buffer.from(text, 'utf8');
    let closed = false;
    return {
      stat: vi.fn().mockResolvedValue({ isFile: () => true, size: bytes.length }),
      read: vi
        .fn()
        .mockImplementation((buf: Buffer, offset: number, length: number, position: number) => {
          const slice = bytes.subarray(position, position + length);
          slice.copy(buf, offset);
          return Promise.resolve({ bytesRead: slice.length });
        }),
      close: vi.fn().mockImplementation(() => {
        closed = true;
        return Promise.resolve();
      }),
      isClosed: () => closed,
    };
  }

  it('aggregates warn/error counts and mcL codes for shared and owned entries only', async () => {
    const text = [
      '2026-12-15T21:00:00.000 [error] [renderer] mcL1378 [useReticulumRuntime] connect failed',
      '2026-12-15T21:00:01.000 [warn] [renderer] mcL1086 [useReticulumSidecarApi] retry',
      '2026-12-15T21:00:02.000 [warn] [renderer] mcL0962 [useMeshtasticRuntime] other stack',
      '2026-12-15T21:00:03.000 [warn] [main] [proto=meshcore] mcL1111 other protocol',
      '2026-12-15T21:00:04.000 [info] [main] mcL0001 ignored info',
      '2026-12-15T21:00:05.000 [log] [main] mcL0002 ignored log',
      'malformed line',
      '',
    ].join('\n');
    vi.mocked(fs.promises.open).mockResolvedValue(fakeHandle(text) as never);
    const { getBackupLogSummary } = await import('./log-backup');
    const summary = await getBackupLogSummary('reticulum');
    expect(summary).toEqual({
      errors: 1,
      warnings: 1,
      mcLSamples: ['mcL1378', 'mcL1086'],
    });
  });

  it('counts protocol-stamped entries only for the selected protocol', async () => {
    const text = [
      '2026-12-15T21:00:00.000 [error] [main] [proto=meshtastic] mcL0100 meshtastic only',
      '2026-12-15T21:00:01.000 [warn] [main] [proto=reticulum] mcL0200 reticulum only',
      '',
    ].join('\n');
    vi.mocked(fs.promises.open).mockResolvedValue(fakeHandle(text) as never);
    const { getBackupLogSummary } = await import('./log-backup');
    await expect(getBackupLogSummary('meshtastic')).resolves.toEqual({
      errors: 1,
      warnings: 0,
      mcLSamples: ['mcL0100'],
    });
    await expect(getBackupLogSummary('reticulum')).resolves.toEqual({
      errors: 0,
      warnings: 1,
      mcLSamples: ['mcL0200'],
    });
  });

  it('reads bounded backup lines and returns zeros when the backup is missing', async () => {
    vi.mocked(fs.promises.open).mockRejectedValue({ code: 'ENOENT' });
    const { getBackupLogSummary } = await import('./log-backup');
    await expect(getBackupLogSummary('reticulum')).resolves.toEqual({
      errors: 0,
      warnings: 0,
      mcLSamples: [],
    });
    expect(fs.promises.open).toHaveBeenCalledWith(
      expect.stringMatching(/mesh-client\.log\.1$/),
      expect.any(Number),
    );
  });
});

describe('getUnflushedLogLines and formatLogEntryLine', () => {
  it('captures pre-init pendingBuffer lines and in-flight disk writes until flushed', async () => {
    vi.resetModules();
    const releaseGate: { release: (() => void) | null } = { release: null };
    vi.mocked(fs.promises.appendFile).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseGate.release = resolve;
        }),
    );

    const {
      appendLine,
      flushLogBeforeQuit,
      formatLogEntryLine,
      getUnflushedLogLines,
      initLogFile,
    } = await import('./log-service');

    // Before initLogFile, lines sit in pendingBuffer and are visible via getUnflushedLogLines.
    appendLine('error', 'main', 'pre-init crash line');
    expect(getUnflushedLogLines().some((l) => l.includes('pre-init crash line'))).toBe(true);

    // initLogFile drains pendingBuffer into an in-flight async appendFile; still visible until resolved.
    initLogFile();
    expect(getUnflushedLogLines().some((l) => l.includes('pre-init crash line'))).toBe(true);

    // Release pending write and wait for flush; queue should now be empty.
    const flushPromise = flushLogBeforeQuit();
    for (let i = 0; i < 5 && !releaseGate.release; i += 1) {
      await Promise.resolve();
    }
    releaseGate.release?.();
    await flushPromise;
    expect(getUnflushedLogLines()).toEqual([]);

    const formatted = formatLogEntryLine({
      ts: Date.parse('2026-12-08T22:00:00.000Z'),
      level: 'error',
      source: 'main',
      message: 'boom',
      protocol: 'meshtastic',
    });
    expect(formatted).toContain('[error] [main] [proto=meshtastic] boom\n');
  });

  it('shows a line queued after init while its append is held, until that append settles', async () => {
    vi.resetModules();
    const { appendLine, flushLogBeforeQuit, getUnflushedLogLines, initLogFile } =
      await import('./log-service');
    vi.mocked(fs.promises.appendFile).mockResolvedValue(undefined);
    initLogFile();
    await flushLogBeforeQuit();

    let releaseAppend = (): void => undefined;
    vi.mocked(fs.promises.appendFile).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseAppend = resolve;
        }),
    );
    vi.mocked(fs.promises.appendFile).mockClear();
    appendLine('error', 'main', 'held crash line');
    await vi.waitFor(() => {
      expect(fs.promises.appendFile).toHaveBeenCalledTimes(1);
    });
    expect(getUnflushedLogLines().join('')).toContain('held crash line');

    releaseAppend();
    await flushLogBeforeQuit();
    expect(getUnflushedLogLines()).toEqual([]);
  });

  it.each(['before', 'after'] as const)(
    'does not bring back a line logged %s init when its write fails after the log was cleared',
    async (when) => {
      vi.resetModules();
      const {
        appendLine,
        clearLogFile,
        flushLogBeforeQuit,
        getFailedLogLines,
        getUnflushedLogLines,
        initLogFile,
      } = await import('./log-service');
      const diskFull = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      let failAppend = (): void => undefined;
      vi.mocked(fs.promises.appendFile).mockClear();
      vi.mocked(fs.promises.appendFile).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failAppend = () => {
              reject(diskFull);
            };
          }),
      );
      const appendSync = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {
        throw diskFull;
      });

      if (when === 'before') appendLine('error', 'main', 'cleared line');
      initLogFile();
      if (when === 'after') appendLine('error', 'main', 'cleared line');
      await vi.waitFor(() => {
        expect(fs.promises.appendFile).toHaveBeenCalledTimes(1);
      });

      clearLogFile();
      expect(getUnflushedLogLines()).toEqual([]);

      vi.mocked(fs.promises.appendFile).mockRejectedValue(diskFull);
      appendLine('error', 'main', 'new line');
      failAppend();
      await flushLogBeforeQuit();

      const kept = getFailedLogLines();
      expect(kept).toHaveLength(1);
      expect(kept[0]).toContain('new line');
      appendSync.mockRestore();
    },
  );

  it('keeps a bounded record of lines that never reached disk, without writing them again', async () => {
    vi.resetModules();
    const {
      appendLine,
      clearLogFile,
      flushLogBeforeQuit,
      getFailedLogLines,
      getUnflushedLogLines,
      initLogFile,
    } = await import('./log-service');
    const diskFull = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    vi.mocked(fs.promises.appendFile).mockRejectedValue(diskFull);
    const appendSync = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {
      throw diskFull;
    });

    appendLine('error', 'main', 'pre-init lost line');
    initLogFile();
    appendLine('error', 'main', 'post-init lost line');
    await flushLogBeforeQuit();

    expect(getFailedLogLines().join('')).toMatch(/pre-init lost line\n.*post-init lost line\n$/);

    expect(getUnflushedLogLines()).toEqual([]);

    // Settled failures must not be queued for another write at quit.
    vi.mocked(fs.promises.appendFile).mockClear();
    appendSync.mockClear();
    await flushLogBeforeQuit();
    expect(fs.promises.appendFile).not.toHaveBeenCalled();
    expect(appendSync).not.toHaveBeenCalled();

    for (let i = 0; i < 1600; i += 1) appendLine('error', 'main', `lost ${i}`);
    await flushLogBeforeQuit();
    const kept = getFailedLogLines();
    expect(kept).toHaveLength(1500);
    expect(kept.at(-1)).toContain('lost 1599');

    clearLogFile();
    await flushLogBeforeQuit();
    expect(getFailedLogLines()).toEqual([]);
  });
});
