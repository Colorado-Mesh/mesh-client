// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildCrashReportUrlFromPrepared,
  CRASH_BUNDLE_PREFIX,
  CRASH_REPORTS_DIR_NAME,
  createCrashReportBundleSync,
  extractErrorInfo,
  extractRecentLogExcerpt,
  listRecentCrashDumpsSync,
  MAX_RETAINED_CRASH_BUNDLES,
  mergeDiskAndUnflushedLog,
  readFileTailSyncOrEmpty,
} from './crash-report-bundle';
import type { CrashReportBundleInputs, CrashRuntimeSnapshot } from './crash-report-types';

let tempRoot = '';

function makeRuntime(overrides: Partial<CrashRuntimeSnapshot> = {}): CrashRuntimeSnapshot {
  return {
    appVersion: '6.15.0',
    buildInfo: {
      buildChannel: 'test',
      workflow: 'Build Binaries',
      runNumber: 412,
      runId: '987654321',
      runUrl: 'https://github.com/Colorado-Mesh/mesh-client/actions/runs/987654321',
      sha: 'abcdef1234567890abcdef1234567890abcdef12',
    },
    packaged: true,
    platform: 'linux',
    arch: 'x64',
    osObservation: { tag: '6.8.0-45-generic', ubr: null },
    flatpakId: null,
    versions: {
      electron: '45.6.1',
      chrome: '138.0.0.0',
      node: '24.22.0',
      v8: '13.8.0',
    },
    uptimeSec: 345,
    processMemory: {
      rss: 210 * 1024 * 1024,
      heapTotal: 96 * 1024 * 1024,
      heapUsed: 64 * 1024 * 1024,
      external: 12 * 1024 * 1024,
      arrayBuffers: 4 * 1024 * 1024,
    },
    systemMemory: {
      totalBytes: 16 * 1024 * 1024 * 1024,
      freeBytes: 8 * 1024 * 1024 * 1024,
    },
    cpuCount: 8,
    mainLiveness: {
      mainUptimeSec: 345,
      lastRendererHeartbeatAgeMs: 1200,
      rendererUnresponsiveSeen: false,
    },
    rendererMemoryDurable: {
      count: 2,
      firstAt: 1700000000000,
      lastAt: 1700007200000,
      minBytes: 120_000_000,
      maxBytes: 240_000_000,
      spanMs: 7_200_000,
      samples: [],
    },
    ...overrides,
  };
}

function makeInputs(
  userDataDir: string,
  overrides: Partial<CrashReportBundleInputs> = {},
): CrashReportBundleInputs {
  return {
    ctx: { source: 'uncaughtException', error: new Error('boom') },
    runtime: makeRuntime(),
    userDataDir,
    logPath: path.join(userDataDir, 'mesh-client.log'),
    crashDumpsDir: null,
    unflushedLogLines: [],
    recentLogEntries: [],
    verboseLogging: false,
    connectionDebugCapture: { active: false, startedAtMs: null, untilMs: null, linesCaptured: 0 },
    capturedAt: new Date('2026-12-08T22:05:00.000Z'),
    ...overrides,
  };
}

function openZip(zipPath: string) {
  const bytes = fs.readFileSync(zipPath);
  const files = unzipSync(new Uint8Array(bytes));
  return {
    names: Object.keys(files).sort(),
    text: (name: string): string => strFromU8(files[name] ?? new Uint8Array()),
  };
}

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-crash-bundle-test-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = '';
  }
});

describe('extractErrorInfo', () => {
  it('captures errno metadata and recursive cause chain without cycling', () => {
    const rootCause = Object.assign(new Error('failed for /Users/alice/secret.key'), {
      code: 'ENOENT',
    });
    const top = Object.assign(new Error('open failed with token=topsecret', { cause: rootCause }), {
      code: 'EACCES',
      errno: -13,
      syscall: 'open',
    });
    // Introduce a cycle to verify WeakSet cycle guard.
    (rootCause as Error & { cause?: unknown }).cause = top;

    const info = extractErrorInfo({ source: 'uncaughtException', error: top });
    expect(info.name).toBe('Error');
    expect(info.message).toBe('open failed with token=<redacted>');
    expect(info.code).toBe('EACCES');
    expect(info.errno).toBe(-13);
    expect(info.syscall).toBe('open');
    expect(info.causes).toHaveLength(1);
    expect(info.causes[0]?.message).toBe('failed for /Users/<user>/secret.key');
    expect(info.causes[0]?.code).toBe('ENOENT');
  });

  it('redacts credentials that wrap onto the next stack line and keeps the frames', () => {
    const err = new Error('request failed');
    err.stack = [
      'Error: request failed',
      'Authorization: Bearer',
      '    eyJwrapped.secret',
      'Proxy-Authorization:',
      '    Basic d3JhcHBlZA==',
      '{ "token":',
      '    "wrapped token" }',
      'password=',
      'wrappedpass',
      'Invalid token:',
      '    at parse (/app/index.js:1:1)',
      '    at run (/app/index.js:2:2)',
    ].join('\n');
    const cause = new Error('inner');
    cause.stack = 'Error: inner\nBearer\n  causesecret\n    at inner (/app/index.js:3:3)';
    err.cause = cause;

    const info = extractErrorInfo({ source: 'uncaughtException', error: err });
    for (const secret of ['eyJwrapped', 'd3JhcHBlZA', 'wrapped token', 'wrappedpass']) {
      expect(info.stack).not.toContain(secret);
    }
    const lines = info.stack?.split('\n') ?? [];
    expect(lines).toHaveLength(12);
    expect(lines[9]).toBe('Invalid token:');
    expect(lines.slice(-2)).toEqual(['at parse (/app/index.js:1:1)', 'at run (/app/index.js:2:2)']);
    expect(info.causes[0]?.stack).not.toContain('causesecret');
    expect(info.causes[0]?.stack?.split('\n').at(-1)).toBe('at inner (/app/index.js:3:3)');
  });

  it('handles string errors cleanly', () => {
    const info = extractErrorInfo({
      source: 'unhandledRejection',
      error: 'mqtt://alice:hunter2@broker.local:1883 failed',
    });
    expect(info.name).toBe('StringError');
    expect(info.message).toBe('mqtt://<redacted>@broker.local:1883 failed');
    expect(info.stack).toBeNull();
  });
});

describe('mergeDiskAndUnflushedLog', () => {
  it('merges disjoint disk and unflushed lines in chronological order', () => {
    const disk = 'line1\nline2\n';
    const merged = mergeDiskAndUnflushedLog(disk, ['line3\n', 'line4\n'], 1024);
    expect(merged).toBe('line1\nline2\nline3\nline4\n');
  });

  it('deduplicates leading unflushed lines already present on disk', () => {
    const disk = 'line1\nline2\nline3\n';
    const merged = mergeDiskAndUnflushedLog(disk, ['line2\n', 'line3\n', 'line4\n'], 1024);
    expect(merged).toBe('line1\nline2\nline3\nline4\n');
  });

  it('deduplicates a flushed pre-init batch larger than 64 lines', () => {
    const batch = Array.from(
      { length: 1500 },
      (_, i) =>
        `2026-12-08T22:00:00.${String(i % 1000).padStart(3, '0')} [info] [main] line ${i}\n`,
    );
    const next = '2026-12-08T22:00:05.000 [error] [main] crash\n';
    const merged = mergeDiskAndUnflushedLog(`prior\n${batch.join('')}`, [...batch, next]);
    expect(merged).toBe(`prior\n${batch.join('')}${next}`);
  });

  const at = (sec: number, text: string): string =>
    `2026-12-08T22:00:0${sec}.000 [error] [main] ${text}\n`;

  it('puts a line whose write failed back in time order, not after the crash line', () => {
    const merged = mergeDiskAndUnflushedLog(
      [at(1, 'first'), at(3, 'third'), at(4, 'crash')].join(''),
      [at(4, 'crash'), at(5, 'in flight')],
      1024,
      [at(2, 'write failed'), at(3, 'third')],
    );
    expect(merged).toBe(
      [
        at(1, 'first'),
        at(2, 'write failed'),
        at(3, 'third'),
        at(4, 'crash'),
        at(5, 'in flight'),
      ].join(''),
    );
  });

  it('keeps a queued crash line last when the clock stepped back', () => {
    const disk = [at(7, 'before the step'), at(8, 'before the step')].join('');
    expect(mergeDiskAndUnflushedLog(disk, [at(1, 'crash')], 1024)).toBe(disk + at(1, 'crash'));
  });

  it('keeps a repeated identical line that has not reached disk yet', () => {
    expect(mergeDiskAndUnflushedLog('a\n', ['a\n', 'a\n'], 1024)).toBe('a\na\n');
  });

  it('drops partial first line when capping tail bytes', () => {
    const merged = mergeDiskAndUnflushedLog('aaaa\nbbbb\ncccc\n', ['dddd\n'], 11);
    expect(merged).toBe('cccc\ndddd\n');
  });
});

describe('readFileTailSyncOrEmpty', () => {
  it('reads tail aligned on line boundary for oversized files', () => {
    const logFile = path.join(tempRoot, 'sample.log');
    fs.writeFileSync(logFile, 'first-line\nsecond-line\nthird-line\n', 'utf8');
    const tail = readFileTailSyncOrEmpty(logFile, 16).toString('utf8');
    expect(tail).toBe('third-line\n');
  });

  it('returns empty buffer for missing files', () => {
    expect(readFileTailSyncOrEmpty(path.join(tempRoot, 'missing.log'), 1024).length).toBe(0);
  });
});

describe('listRecentCrashDumpsSync', () => {
  it('returns metadata only for .dmp files across root and Breakpad/Crashpad subdirs', () => {
    const dumpsDir = path.join(tempRoot, 'crashDumps');
    const completedDir = path.join(dumpsDir, 'completed');
    fs.mkdirSync(completedDir, { recursive: true });
    fs.writeFileSync(path.join(dumpsDir, 'ignore.txt'), 'secret-notes');
    fs.writeFileSync(path.join(dumpsDir, 'old.dmp'), 'AAAA');
    fs.writeFileSync(path.join(completedDir, 'recent.dmp'), 'BBBBBBBB');

    const olderTime = new Date('2026-12-01T00:00:00Z');
    const newerTime = new Date('2026-12-08T12:00:00Z');
    fs.utimesSync(path.join(dumpsDir, 'old.dmp'), olderTime, olderTime);
    fs.utimesSync(path.join(completedDir, 'recent.dmp'), newerTime, newerTime);

    const list = listRecentCrashDumpsSync(dumpsDir);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      name: 'completed/recent.dmp',
      bytes: 8,
      mtimeIso: '2026-12-08T12:00:00.000Z',
    });
    expect(list[1]).toEqual({
      name: 'old.dmp',
      bytes: 4,
      mtimeIso: '2026-12-01T00:00:00.000Z',
    });
  });

  it('returns empty list when directory is null or missing', () => {
    expect(listRecentCrashDumpsSync(null)).toEqual([]);
    expect(listRecentCrashDumpsSync(path.join(tempRoot, 'nope'))).toEqual([]);
  });
});

describe('extractRecentLogExcerpt', () => {
  it('compacts timestamps and trims overly long lines from the tail', () => {
    const log = [
      '2026-12-08T22:01:00.000Z [warn] [main] first warning',
      `2026-12-08T22:02:00.500Z [error] [main] ${'Z'.repeat(250)}`,
    ].join('\n');
    const lines = extractRecentLogExcerpt(log, 5, 80, true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('22:01:00.000Z [warn] [main] first warning');
    expect(lines[1]?.length).toBeLessThanOrEqual(80);
    expect(lines[1]?.endsWith('…')).toBe(true);
  });
});

describe('createCrashReportBundleSync', () => {
  it.each(['linux', 'darwin', 'win32'] as const)(
    'creates a public-safe redacted crash zip on %s without private artifacts',
    (platform) => {
      const userDataDir = path.join(tempRoot, `ud-${platform}`);
      const dumpsDir = path.join(userDataDir, 'Crashpad');
      fs.mkdirSync(dumpsDir, { recursive: true });

      const logPath = path.join(userDataDir, 'mesh-client.log');
      const backupLogPath = path.join(userDataDir, 'mesh-client.log.1');
      fs.writeFileSync(
        logPath,
        [
          '2026-12-08T22:00:00.000Z [warn] [main] opening /Users/alex/file.txt with set wifi.pwd supersecret',
          '2026-12-08T22:00:01.000Z [error] [main] meshcom --passwd mypass failed at C:\\Users\\Bob\\cfg',
        ].join('\n') + '\n',
        'utf8',
      );
      fs.writeFileSync(
        backupLogPath,
        '2026-12-07T10:00:00.000Z [error] [main] prior crash token=oldtok 862ccee13d81d8fdbcbc74ea44c26707\n',
        'utf8',
      );
      // Private files present in userData must NEVER enter the crash zip.
      fs.writeFileSync(path.join(userDataDir, 'mesh-client.db'), 'PRIVATE_DB_CONTENT');
      fs.writeFileSync(path.join(userDataDir, 'mecp-received.log'), 'PRIVATE_MECP_EMERGENCY');
      fs.writeFileSync(path.join(dumpsDir, 'native.dmp'), 'PRIVATE_RAW_MEMORY_DUMP');

      const err = new Error('crash in /home/alex/app.js Authorization: Bearer eyJsecret');
      const inputs: CrashReportBundleInputs = {
        ctx: {
          source: 'uncaughtException',
          error: err,
          details: { component: 'serial' },
        },
        runtime: makeRuntime({
          platform,
          osObservation:
            platform === 'win32'
              ? { tag: '10.0.26200.9974', ubr: 9974 }
              : { tag: '24.6.0', ubr: null },
          flatpakId: platform === 'linux' ? 'org.coloradomesh.MeshClient' : null,
        }),
        userDataDir,
        logPath,
        crashDumpsDir: dumpsDir,
        unflushedLogLines: [
          '2026-12-08T22:00:02.000Z [error] [main] mcL0044 Uncaught exception: mqtt://u:p@host:1883\n',
        ],
        recentLogEntries: [],
        verboseLogging: true,
        connectionDebugCapture: {
          active: false,
          startedAtMs: null,
          untilMs: null,
          linesCaptured: 0,
        },
        capturedAt: new Date('2026-12-08T22:05:00.000Z'),
      };

      const result = createCrashReportBundleSync(inputs);
      expect(result.fileName).toBe(`${CRASH_BUNDLE_PREFIX}2026-12-08T22-05-00-000Z.zip`);
      expect(path.dirname(result.zipPath)).toBe(path.join(userDataDir, CRASH_REPORTS_DIR_NAME));
      expect(fs.existsSync(result.zipPath)).toBe(true);
      expect(result.hasBackupLog).toBe(true);
      expect(result.recentLogLines.length).toBeGreaterThanOrEqual(3);

      const zip = openZip(result.zipPath);
      expect(zip.names).toEqual([
        'README.txt',
        'crash-report.json',
        'crash-report.md',
        'manifest.json',
        'mesh-client.log',
        'mesh-client.log.1',
      ]);

      // Verify private files and raw dump contents never appear anywhere in the zip.
      for (const name of zip.names) {
        const content = zip.text(name);
        expect(content).not.toContain('PRIVATE_DB_CONTENT');
        expect(content).not.toContain('PRIVATE_MECP_EMERGENCY');
        expect(content).not.toContain('PRIVATE_RAW_MEMORY_DUMP');
        expect(content).not.toContain('supersecret');
        expect(content).not.toContain('mypass');
        expect(content).not.toContain('eyJsecret');
        expect(content).not.toContain('oldtok');
        expect(content).not.toContain('862ccee13d81d8fdbcbc74ea44c26707');
        expect(content).not.toContain('/Users/alex');
        expect(content).not.toContain('/home/alex');
        expect(content).not.toContain('C:\\Users\\Bob');
        expect(content).not.toContain('u:p@host');
      }

      // Verify unflushed crash line landed in mesh-client.log inside the zip.
      const currentLog = zip.text('mesh-client.log');
      expect(currentLog).toContain('mcL0044 Uncaught exception: mqtt://<redacted>@host:1883');
      expect(currentLog).toContain('set wifi.pwd [redacted]');
      expect(currentLog).toContain('--passwd [redacted]');
      expect(currentLog).toContain('/Users/<user>/file.txt');
      expect(currentLog).toContain('C:\\Users\\<user>\\cfg');

      // Verify manifest.json and crash-report.json structure.
      const manifest = JSON.parse(zip.text('manifest.json')) as Record<string, unknown>;
      expect(manifest.kind).toBe('mesh-client-crash-report');
      expect(manifest.buildChannel).toBe('test');
      expect(manifest.crashSource).toBe('uncaughtException');
      if (platform === 'win32') {
        expect(manifest.osUpdateRevision).toBe(9974);
      }
      if (platform === 'linux') {
        expect(manifest.flatpakId).toBe('org.coloradomesh.MeshClient');
      }

      const report = JSON.parse(zip.text('crash-report.json')) as {
        source: string;
        details: Record<string, unknown>;
        nativeCrashDumps: { name: string; bytes: number }[];
        mainLiveness: { lastRendererHeartbeatAgeMs: number };
        rendererMemoryDurable: { count: number };
      };
      expect(report.source).toBe('uncaughtException');
      expect(report.details).toEqual({ component: 'serial' });
      expect(report.nativeCrashDumps).toHaveLength(1);
      expect(report.nativeCrashDumps[0]?.name).toBe('native.dmp');
      expect(report.mainLiveness.lastRendererHeartbeatAgeMs).toBe(1200);
      expect(report.rendererMemoryDurable.count).toBe(2);

      // Verify crash-report.md contains full untruncated details and recent logs.
      const md = zip.text('crash-report.md');
      expect(md).toContain('**Crash source:** `uncaughtException`');
      expect(md).toContain('6.15.0 (test, run #412, abcdef12)');
      expect(md).toContain('native.dmp');
      expect(md).toContain('mcL0044 Uncaught exception');
    },
  );

  it('falls back to in-memory recentLogEntries when the disk log file does not exist', () => {
    const userDataDir = path.join(tempRoot, 'ud-mem-fallback');
    const result = createCrashReportBundleSync({
      ctx: { source: 'uncaughtException', error: new Error('early crash') },
      runtime: makeRuntime(),
      userDataDir,
      logPath: path.join(userDataDir, 'missing.log'),
      crashDumpsDir: null,
      unflushedLogLines: [],
      recentLogEntries: [
        {
          ts: Date.parse('2026-12-08T22:00:00.000Z'),
          level: 'error',
          source: 'main',
          message: 'mcL0044 early error at /home/alice/x',
          protocol: 'meshcore',
        },
      ],
      verboseLogging: false,
      connectionDebugCapture: {
        active: false,
        startedAtMs: null,
        untilMs: null,
        linesCaptured: 0,
      },
    });

    const zip = openZip(result.zipPath);
    expect(zip.text('mesh-client.log')).toContain(
      '[proto=meshcore] mcL0044 early error at /home/<user>/x',
    );
    expect(result.recentLogLines[0]).toContain('[proto=meshcore]');
  });

  it('prunes old crash bundles beyond MAX_RETAINED_CRASH_BUNDLES', () => {
    const userDataDir = path.join(tempRoot, 'ud-prune');
    const crashDir = path.join(userDataDir, CRASH_REPORTS_DIR_NAME);
    fs.mkdirSync(crashDir, { recursive: true });

    // Pre-seed MAX_RETAINED_CRASH_BUNDLES + 2 older bundles.
    for (let i = 0; i < MAX_RETAINED_CRASH_BUNDLES + 2; i += 1) {
      const name = `${CRASH_BUNDLE_PREFIX}2026-11-${String(i + 1).padStart(2, '0')}T00-00-00-000Z.zip`;
      const full = path.join(crashDir, name);
      fs.writeFileSync(full, 'old-zip');
      const t = new Date(Date.UTC(2026, 10, i + 1));
      fs.utimesSync(full, t, t);
    }

    createCrashReportBundleSync({
      ctx: { source: 'uncaughtException', error: new Error('boom') },
      runtime: makeRuntime(),
      userDataDir,
      logPath: path.join(userDataDir, 'mesh-client.log'),
      crashDumpsDir: null,
      unflushedLogLines: [],
      recentLogEntries: [],
      verboseLogging: false,
      connectionDebugCapture: {
        active: false,
        startedAtMs: null,
        untilMs: null,
        linesCaptured: 0,
      },
      capturedAt: new Date('2026-12-08T22:05:00.000Z'),
    });

    const remaining = fs
      .readdirSync(crashDir)
      .filter((n) => n.startsWith(CRASH_BUNDLE_PREFIX) && n.endsWith('.zip'));
    expect(remaining).toHaveLength(MAX_RETAINED_CRASH_BUNDLES);
    expect(remaining).toContain(`${CRASH_BUNDLE_PREFIX}2026-12-08T22-05-00-000Z.zip`);
  });
});

describe('createCrashReportBundleSync edge cases', () => {
  it.each(['linux', 'darwin', 'win32'] as const)(
    'removes the partial temp zip and rethrows when the write fails on %s',
    (platform) => {
      const userDataDir = path.join(tempRoot, `ud-enospc-${platform}`);
      const realWrite = fs.writeFileSync.bind(fs);
      vi.spyOn(fs, 'writeFileSync').mockImplementation((file) => {
        realWrite(file, 'partial');
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      });

      expect(() =>
        createCrashReportBundleSync(
          makeInputs(userDataDir, { runtime: makeRuntime({ platform }) }),
        ),
      ).toThrow('no space left on device');
      expect(fs.readdirSync(path.join(userDataDir, CRASH_REPORTS_DIR_NAME))).toEqual([]);
    },
  );

  it('never prunes the bundle it just saved, even when older ones have later timestamps', () => {
    const userDataDir = path.join(tempRoot, 'ud-clock');
    const crashDir = path.join(userDataDir, CRASH_REPORTS_DIR_NAME);
    fs.mkdirSync(crashDir, { recursive: true });
    const future = new Date(Date.now() + 86_400_000);
    for (let i = 0; i < MAX_RETAINED_CRASH_BUNDLES; i += 1) {
      const full = path.join(crashDir, `${CRASH_BUNDLE_PREFIX}2027-01-${10 + i}.zip`);
      fs.writeFileSync(full, 'old-zip');
      fs.utimesSync(full, future, future);
    }

    const result = createCrashReportBundleSync(makeInputs(userDataDir));

    expect(fs.existsSync(result.zipPath)).toBe(true);
    expect(fs.readdirSync(crashDir)).toHaveLength(MAX_RETAINED_CRASH_BUNDLES);
  });

  it('counts severity from the record header, not from message text', () => {
    const userDataDir = path.join(tempRoot, 'ud-severity');
    fs.mkdirSync(userDataDir, { recursive: true });
    const inputs = makeInputs(userDataDir);
    fs.writeFileSync(
      inputs.logPath,
      [
        '2026-12-08T22:00:00.000 [warn] [main] peer said [error] twice [error] ok',
        '2026-12-08T22:00:01.000 [error] [main] real [debug] error',
        '2026-12-08T22:00:02.000 [debug] [main] quoted [warn] text',
        '',
      ].join('\n'),
    );

    const zip = openZip(createCrashReportBundleSync(inputs).zipPath);
    const report = JSON.parse(zip.text('crash-report.json')) as {
      logging: Record<string, unknown>;
    };
    expect(report.logging).toMatchObject({
      recentErrorCount: 1,
      recentWarnCount: 1,
      logTailDebugInfoLines: 1,
    });
  });

  it('includes lines whose disk write failed in the bundled log', () => {
    const line = '2026-12-08T22:00:00.000 [error] [main] never written token=abc\n';
    const result = createCrashReportBundleSync(
      makeInputs(path.join(tempRoot, 'ud-failed'), { failedLogLines: [line] }),
    );
    expect(openZip(result.zipPath).text('mesh-client.log')).toBe(
      line.replace('token=abc', 'token=<redacted>'),
    );
  });

  it('removes TAK account names from the current and rotated logs', () => {
    const userDataDir = path.join(tempRoot, 'ud-tak');
    fs.mkdirSync(userDataDir, { recursive: true });
    const inputs = makeInputs(userDataDir);
    const lines =
      '2026-12-08T22:00:00.000 [debug] [main] [TakEnroll] Enrolling Jane Doe at tak.example:8446\n' +
      '2026-12-08T22:00:01.000 [debug] [main] [TakEnroll] Enrolled Jane Doe; 2 CA certificate(s)\n';
    fs.writeFileSync(inputs.logPath, lines);
    fs.writeFileSync(`${inputs.logPath}.1`, lines);

    const zip = openZip(createCrashReportBundleSync(inputs).zipPath);
    expect(zip.names).toContain('mesh-client.log.1');
    for (const name of zip.names) {
      expect(zip.text(name)).not.toMatch(/Jane|Doe/);
    }
    expect(zip.text('mesh-client.log')).toContain('at tak.example:8446');
  });
});

describe('buildCrashReportUrlFromPrepared', () => {
  it('keeps the zip filename when the body has to be cut to fit the URL', () => {
    const bundleFileName = 'mesh-client-crash-report-2026-12-08T22-05-00-000Z.zip';
    const url = buildCrashReportUrlFromPrepared({
      ctx: {
        source: 'caught:приложение',
        error: new Error('接続に失敗しました'.repeat(60)),
        details: { reason: '接続に失敗しました'.repeat(20) },
      },
      runtime: makeRuntime(),
      recentLogLines: [],
      bundleFileName,
    });

    expect(url.length).toBeLessThanOrEqual(2000);
    const body = new URL(url).searchParams.get('body') ?? '';
    expect(body).toContain(bundleFileName);
    expect((body.match(/^```$/gm) ?? []).length % 2).toBe(0);
  });

  it('redacts sensitive values in both title and body and includes logs + bundle name', () => {
    const err = new Error('boom at /Users/alex/key token=secret123');
    const url = buildCrashReportUrlFromPrepared({
      ctx: { source: 'uncaughtException', error: err },
      runtime: makeRuntime(),
      recentLogLines: [
        '22:00:01.000Z [warn] [main] serial port busy',
        '22:00:02.000Z [error] [main] mcL0044 Uncaught exception',
      ],
      bundleFileName: 'mesh-client-crash-report-2026-12-08T22-05-00-000Z.zip',
    });

    expect(url.length).toBeLessThanOrEqual(2000);
    const params = new URL(url).searchParams;
    const title = params.get('title') ?? '';
    const body = params.get('body') ?? '';

    expect(title).toContain('/Users/<user>/key');
    expect(title).toContain('token=<redacted>');
    expect(title).not.toContain('alex');
    expect(title).not.toContain('secret123');

    expect(body).toContain('6.15.0 (test, run #412, abcdef12)');
    expect(body).toContain('Electron 45.6.1 / Node 24.22.0');
    expect(body).toContain('**Recent logs:**');
    expect(body).toContain('mcL0044 Uncaught exception');
    expect(body).toContain('mesh-client-crash-report-2026-12-08T22-05-00-000Z.zip');
  });

  it('omits synthetic handler stack for render-process-gone and prioritizes recent logs', () => {
    const err = new Error('Renderer process gone: reason=oom exit=137');
    const url = buildCrashReportUrlFromPrepared({
      ctx: {
        source: 'render-process-gone',
        error: err,
        details: { reason: 'oom', exitCode: 137 },
        omitSyntheticStack: true,
      },
      runtime: makeRuntime({
        mainLiveness: {
          mainUptimeSec: 1200,
          lastRendererHeartbeatAgeMs: 45_000,
          rendererUnresponsiveSeen: true,
        },
      }),
      recentLogLines: [
        '22:00:01.000Z [warn] [renderer] heap climbing 1.8 GB',
        '22:00:02.000Z [error] [main] mcL0065 Renderer process gone: reason=oom exit=137',
      ],
      bundleFileName: 'mesh-client-crash-report-oom.zip',
    });

    expect(url.length).toBeLessThanOrEqual(2000);
    const body = new URL(url).searchParams.get('body') ?? '';
    expect(body).not.toContain('**Stack trace:**');
    expect(body).toContain('reason=oom, exitCode=137');
    expect(body).toContain('unresponsive');
    expect(body).toContain('heap climbing 1.8 GB');
    expect(body).toContain('mesh-client-crash-report-oom.zip');
  });

  it('keeps Markdown fences balanced and bundle prompt intact when truncating huge payloads', () => {
    const err = new Error(`boom \`\`\`injected\`\`\` ${'X'.repeat(5000)}`);
    err.stack = `Error: boom\n${'    at frame (/app/index.js:1:1)\n'.repeat(100)}`;
    const url = buildCrashReportUrlFromPrepared({
      ctx: { source: 'uncaughtException', error: err },
      runtime: makeRuntime(),
      recentLogLines: Array.from(
        { length: 12 },
        (_, i) =>
          `22:00:${String(i).padStart(2, '0')}.000Z [error] [main] line ${i} ${'Y'.repeat(120)}`,
      ),
      bundleFileName: 'mesh-client-crash-report-huge.zip',
    });

    expect(url.length).toBeLessThanOrEqual(2000);
    const body = new URL(url).searchParams.get('body') ?? '';
    expect(body).toContain('truncated');
    expect(body).toContain('mesh-client-crash-report-huge.zip');
    // Every fenced code block must be cleanly opened and closed (even count of ```).
    const fenceCount = (body.match(/^```$/gm) ?? []).length;
    expect(fenceCount % 2).toBe(0);
    expect(body).not.toContain('```injected```');
  });
});
