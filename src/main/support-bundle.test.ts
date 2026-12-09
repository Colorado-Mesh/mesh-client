// @vitest-environment node
import { strFromU8, unzipSync } from 'fflate';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { flushLogBeforeQuit, getLogPath, exportDatabase } = vi.hoisted(() => ({
  flushLogBeforeQuit: vi.fn().mockResolvedValue(undefined),
  getLogPath: vi.fn(),
  exportDatabase: vi.fn(),
}));

/** Unique default temp/userData roots for Electron path mocks (no fixed tmpdir names). */
let defaultPathsRoot = '';

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((key: string) => {
      // beforeAll may not have run yet during module init — fall back to process tmpdir.
      const root = defaultPathsRoot || os.tmpdir();
      if (key === 'temp') return path.join(root, 'temp');
      if (key === 'userData') return path.join(root, 'userdata');
      return path.join(root, 'userdata');
    }),
    getVersion: vi.fn(() => '9.9.9-test'),
    isPackaged: false,
  },
}));

vi.mock('./log-service', () => ({
  flushLogBeforeQuit,
  getLogPath,
  isVerboseLoggingEnabled: () => false,
  getConnectionDebugCaptureStatus: () => ({
    active: false,
    startedAtMs: null,
    untilMs: null,
    linesCaptured: 0,
  }),
}));

vi.mock('./database', () => ({
  exportDatabase,
}));

import { app } from 'electron';

import {
  buildSupportBundleZip,
  countDebugInfoLogLines,
  defaultSupportBundleFilename,
  extractLxmfOutboundLogSlice,
  isSupportBundleMode,
  readReticulumDeveloperArtifacts,
  redactMnemonicFromStackJson,
  validateDebugSnapshotJson,
} from './support-bundle';

function mockDefaultAppPaths(): void {
  vi.mocked(app.getPath).mockImplementation((key: string) => {
    if (key === 'temp') return path.join(defaultPathsRoot, 'temp');
    if (key === 'userData') return path.join(defaultPathsRoot, 'userdata');
    return path.join(defaultPathsRoot, 'userdata');
  });
}

beforeAll(() => {
  defaultPathsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-client-support-default-'));
  fs.mkdirSync(path.join(defaultPathsRoot, 'temp'), { recursive: true });
  fs.mkdirSync(path.join(defaultPathsRoot, 'userdata'), { recursive: true });
  mockDefaultAppPaths();
});

afterAll(() => {
  if (defaultPathsRoot) {
    fs.rmSync(defaultPathsRoot, { recursive: true, force: true });
  }
});

function openZip(buf: Uint8Array) {
  const files = unzipSync(new Uint8Array(buf));
  return {
    names: Object.keys(files),
    text: (name: string): string => strFromU8(files[name] ?? new Uint8Array()),
    bytes: (name: string): Buffer => Buffer.from(files[name] ?? new Uint8Array()),
  };
}

describe('validateDebugSnapshotJson', () => {
  it('accepts a JSON object', () => {
    expect(validateDebugSnapshotJson('{"capturedAt":"x"}')).toEqual({ capturedAt: 'x' });
  });

  it('rejects invalid JSON', () => {
    expect(() => validateDebugSnapshotJson('not-json')).toThrow(/valid JSON/);
  });

  it('rejects arrays', () => {
    expect(() => validateDebugSnapshotJson('[]')).toThrow(/object/);
  });
});

describe('isSupportBundleMode', () => {
  it('accepts github and developer', () => {
    expect(isSupportBundleMode('github')).toBe(true);
    expect(isSupportBundleMode('developer')).toBe(true);
    expect(isSupportBundleMode('other')).toBe(false);
  });
});

describe('defaultSupportBundleFilename', () => {
  it('uses mode-specific prefixes', () => {
    expect(defaultSupportBundleFilename('github')).toMatch(/^mesh-client-github-report-/);
    expect(defaultSupportBundleFilename('developer')).toMatch(/^mesh-client-developer-bundle-/);
  });
});

describe('extractLxmfOutboundLogSlice', () => {
  it('keeps LXMF outbound / PN cascade lines and drops unrelated noise', () => {
    const chunk = Buffer.from(
      [
        'info hello world',
        'info target=lxmf-outbound LXMF advancing PN cascade',
        'warn DeliverPropagated: deferring — PN link busy',
        'debug peer refresh ok',
        'info target=propagation-deposit outbound PN deposit Completes',
        'info target=propagation-retrieve sync transfer progress',
        'info target=propagation-sync propagation sync aborted — no path to PN',
        'warn propagation establish failed: NoLinkProof',
        'warn propagation establish failed: LrproofIdentityMissing',
        'error PROPAGATION_PATH_UNKNOWN',
      ].join('\n'),
      'utf8',
    );
    const slice = extractLxmfOutboundLogSlice(chunk).toString('utf8');
    expect(slice).toContain('LXMF advancing PN cascade');
    expect(slice).toContain('DeliverPropagated');
    expect(slice).toContain('propagation-deposit');
    expect(slice).toContain('propagation-retrieve');
    expect(slice).toContain('propagation-sync');
    expect(slice).toContain('propagation establish');
    expect(slice).toContain('LrproofIdentityMissing');
    expect(slice).toContain('PROPAGATION_PATH_UNKNOWN');
    expect(slice).not.toContain('hello world');
    expect(slice).not.toContain('peer refresh ok');
  });

  it('keeps Direct Completes and delivery Failed/Rejected lines', () => {
    const chunk = Buffer.from(
      [
        'info target=lxmf-outbound message_hash=abcd outbound Direct Completes',
        'warn target=lxmf-outbound dest=deadbeef LXMF delivery Failed',
        'warn target=lxmf-outbound dest=cafebabe LXMF delivery Rejected',
        'debug unrelated',
      ].join('\n'),
      'utf8',
    );
    const slice = extractLxmfOutboundLogSlice(chunk).toString('utf8');
    expect(slice).toContain('outbound Direct Completes');
    expect(slice).toContain('LXMF delivery Failed');
    expect(slice).toContain('LXMF delivery Rejected');
    expect(slice).not.toContain('unrelated');
  });

  it('truncates long hex ids in kept lines', () => {
    const dest = 'ab'.repeat(16);
    const chunk = Buffer.from(
      `info target=lxmf-outbound dest=${dest} LXMF advancing PN cascade\n`,
      'utf8',
    );
    const slice = extractLxmfOutboundLogSlice(chunk).toString('utf8');
    expect(slice).toContain('dest=abababab…');
    expect(slice).not.toContain(dest);
  });

  it('keeps PN island diagnosis lines (deposit/preferred/sync_target/HaveAll)', () => {
    const chunk = Buffer.from(
      [
        'info deposit_pn=aabb preferred_pn=ccdd sync_target=eeff',
        'info pn_island mismatch detected',
        'info HaveAll empty_offer completed',
        'info unrelated chat toast',
      ].join('\n'),
      'utf8',
    );
    const slice = extractLxmfOutboundLogSlice(chunk).toString('utf8');
    expect(slice).toContain('deposit_pn');
    expect(slice).toContain('preferred_pn');
    expect(slice).toContain('sync_target');
    expect(slice).toContain('pn_island');
    expect(slice).toContain('HaveAll');
    expect(slice).not.toContain('unrelated chat toast');
  });
});

describe('redactMnemonicFromStackJson', () => {
  it('removes identity.mnemonic from stack JSON', () => {
    const raw = JSON.stringify({
      identity: { configured: true, mnemonic: 'secret words', identity_hash: 'aa' },
    });
    const redacted = JSON.parse(redactMnemonicFromStackJson(raw)) as {
      identity: { mnemonic?: string; identity_hash: string };
    };
    expect(redacted.identity.mnemonic).toBeUndefined();
    expect(redacted.identity.identity_hash).toBe('aa');
  });

  it('fails closed on invalid JSON instead of returning raw stack text', () => {
    const redacted = JSON.parse(redactMnemonicFromStackJson('{"identity":{"mnemonic":"leak"')) as {
      error?: string;
      identity?: { mnemonic?: string };
    };
    expect(redacted.error).toBe('stack_json_redaction_failed');
    expect(redacted.identity?.mnemonic).toBeUndefined();
  });
});

describe('readReticulumDeveloperArtifacts', () => {
  let userDataDir: string;

  beforeEach(async () => {
    userDataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mesh-reticulum-artifacts-'));
    vi.mocked(app.getPath).mockImplementation((key: string) => {
      if (key === 'userData') return userDataDir;
      if (key === 'temp') return path.join(userDataDir, 'temp');
      return userDataDir;
    });
  });

  afterEach(async () => {
    await fs.promises.rm(userDataDir, { recursive: true, force: true });
    mockDefaultAppPaths();
  });

  it('reads config and redacted stack state when present', async () => {
    const configPath = path.join(userDataDir, 'reticulum', 'config', 'config');
    const stackPath = path.join(userDataDir, 'reticulum', 'storage', 'mesh_client_stack.json');
    await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
    await fs.promises.mkdir(path.dirname(stackPath), { recursive: true });
    await fs.promises.writeFile(configPath, '[interfaces]\n[[TCPClientInterface]]\n', 'utf8');
    await fs.promises.writeFile(
      stackPath,
      JSON.stringify({ identity: { mnemonic: 'never export', configured: true } }),
      'utf8',
    );

    const artifacts = readReticulumDeveloperArtifacts();

    expect(artifacts.config?.toString('utf8')).toContain('TCPClientInterface');
    const stack = JSON.parse(artifacts.stackJson?.toString('utf8') ?? '{}') as {
      identity: { mnemonic?: string };
    };
    expect(stack.identity.mnemonic).toBeUndefined();
  });

  it('logs and skips unreadable config / stack without throwing', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const configPath = path.join(userDataDir, 'reticulum', 'config', 'config');
      const stackPath = path.join(userDataDir, 'reticulum', 'storage', 'mesh_client_stack.json');
      await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
      await fs.promises.mkdir(path.dirname(stackPath), { recursive: true });
      // Directory where a file is expected → EISDIR / read failure
      await fs.promises.rm(configPath, { force: true });
      await fs.promises.mkdir(configPath, { recursive: true });
      await fs.promises.rm(stackPath, { force: true });
      await fs.promises.mkdir(stackPath, { recursive: true });

      const artifacts = readReticulumDeveloperArtifacts();

      expect(artifacts.config).toBeUndefined();
      expect(artifacts.stackJson).toBeUndefined();
      expect(debugSpy.mock.calls.some((c) => String(c[0]).includes('skip rnsd config'))).toBe(true);
      expect(debugSpy.mock.calls.some((c) => String(c[0]).includes('skip stack state'))).toBe(true);
    } finally {
      debugSpy.mockRestore();
    }
  });
});

describe('buildSupportBundleZip', () => {
  let workDir: string;
  let logPath: string;

  beforeEach(async () => {
    workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mesh-support-bundle-'));
    logPath = path.join(workDir, 'mesh-client.log');
    getLogPath.mockReturnValue(logPath);
    flushLogBeforeQuit.mockClear();
    exportDatabase.mockReset();
    await fs.promises.writeFile(logPath, 'line-one\n', 'utf8');
    mockDefaultAppPaths();
  });

  afterEach(async () => {
    await fs.promises.rm(workDir, { recursive: true, force: true });
    mockDefaultAppPaths();
  });

  async function zipEntryNames(zipPath: string): Promise<string[]> {
    const buf = await fs.promises.readFile(zipPath);
    return openZip(buf).names;
  }

  it('github bundle includes snapshot and log but not db', async () => {
    const mecpSentinel = 'MECP/0/M01 private-location sender-123';
    await fs.promises.writeFile(path.join(workDir, 'mecp-received.log'), mecpSentinel, 'utf8');
    await fs.promises.writeFile(
      path.join(workDir, 'mecp-received.log.1'),
      `${mecpSentinel}-rotated`,
      'utf8',
    );
    const dest = path.join(workDir, 'github.zip');
    const snapshot = JSON.stringify({ capturedAt: '2026-01-01T00:00:00.000Z' }, null, 2);

    await buildSupportBundleZip(dest, 'github', snapshot);

    const names = await zipEntryNames(dest);
    expect(names.sort()).toEqual(
      ['README.txt', 'debug-snapshot.json', 'manifest.json', 'mesh-client.log'].sort(),
    );
    expect(names).toContain('debug-snapshot.json');
    expect(names).toContain('mesh-client.log');
    expect(names).toContain('manifest.json');
    expect(names).toContain('README.txt');
    expect(names).not.toContain('mesh-client.db');
    expect(names).not.toContain('mecp-received.log');
    expect(names).not.toContain('mecp-received.log.1');
    expect(exportDatabase).not.toHaveBeenCalled();

    const zip = openZip(await fs.promises.readFile(dest));
    const publicContents = names.map((name) => zip.text(name));
    expect(publicContents.join('\n')).not.toContain(mecpSentinel);
    const githubReadme = zip.text('README.txt');
    expect(githubReadme).not.toContain('mecp-received.log');
    expect(githubReadme).toMatch(/MeshCom/);
  });

  it('developer bundle includes db after exportDatabase', async () => {
    const mecpCurrent = 'MECP/0/M01 private current emergency';
    const mecpRotated = 'MECP/1/H01 private rotated emergency';
    await fs.promises.writeFile(path.join(workDir, 'mecp-received.log'), mecpCurrent, 'utf8');
    await fs.promises.writeFile(path.join(workDir, 'mecp-received.log.1'), mecpRotated, 'utf8');
    const dest = path.join(workDir, 'developer.zip');
    const snapshot = JSON.stringify({ capturedAt: '2026-01-01T00:00:00.000Z' }, null, 2);
    exportDatabase.mockImplementation((destPath: string) => {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, 'sqlite-bytes');
    });

    await buildSupportBundleZip(dest, 'developer', snapshot);

    const names = await zipEntryNames(dest);
    expect(names).toContain('mesh-client.db');
    expect(names).toContain('mecp-received.log');
    expect(names).toContain('mecp-received.log.1');
    expect(exportDatabase).toHaveBeenCalledOnce();

    const buf = await fs.promises.readFile(dest);
    const zip = openZip(buf);
    const dbBytes = zip.bytes('mesh-client.db');
    expect(dbBytes.toString('utf8')).toBe('sqlite-bytes');
    expect(zip.text('mecp-received.log')).toBe(mecpCurrent);
    expect(zip.text('mecp-received.log.1')).toBe(mecpRotated);
    const readme = zip.text('README.txt');
    expect(readme).toContain('PRIVATE USE ONLY');
    expect(readme).toContain('MECP audit logs may contain emergency message text');
  });

  it('developer bundle includes reticulum artifacts when present on disk', async () => {
    const userDataDir = path.join(workDir, 'userdata');
    vi.mocked(app.getPath).mockImplementation((key: string) => {
      if (key === 'userData') return userDataDir;
      if (key === 'temp') return path.join(workDir, 'temp');
      return userDataDir;
    });
    const configPath = path.join(userDataDir, 'reticulum', 'config', 'config');
    await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
    await fs.promises.writeFile(configPath, 'reticulum ini', 'utf8');

    const dest = path.join(workDir, 'developer-reticulum.zip');
    exportDatabase.mockImplementation((destPath: string) => {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, 'sqlite-bytes');
    });
    await buildSupportBundleZip(dest, 'developer', '{"ok":true}');

    const names = await zipEntryNames(dest);
    expect(names).toContain('reticulum/config');
  });

  it('developer bundle always includes stack json and lxmf-outbound slice with placeholders', async () => {
    const userDataDir = path.join(workDir, 'userdata-empty');
    vi.mocked(app.getPath).mockImplementation((key: string) => {
      if (key === 'userData') return userDataDir;
      if (key === 'temp') return path.join(workDir, 'temp');
      return userDataDir;
    });
    // No reticulum artifacts and no matching log lines on disk.
    const dest = path.join(workDir, 'developer-placeholders.zip');
    exportDatabase.mockImplementation((destPath: string) => {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, 'sqlite-bytes');
    });

    await buildSupportBundleZip(dest, 'developer', '{"ok":true}');

    const names = await zipEntryNames(dest);
    expect(names).toContain('reticulum/mesh_client_stack.json');
    expect(names).toContain('reticulum/lxmf-outbound.log');

    const buf = await fs.promises.readFile(dest);
    const zip = openZip(buf);
    const stack = JSON.parse(zip.text('reticulum/mesh_client_stack.json')) as { note?: string };
    expect(stack.note).toMatch(/not found or unreadable/);
    const slice = zip.text('reticulum/lxmf-outbound.log');
    expect(slice).toMatch(/No LXMF outbound \/ PN cascade lines matched/);
  });

  it('includes rotated log backup when present', async () => {
    await fs.promises.writeFile(path.join(workDir, 'mesh-client.log.1'), 'rotated\n', 'utf8');
    const dest = path.join(workDir, 'github-with-backup.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const names = await zipEntryNames(dest);
    expect(names).toContain('mesh-client.log.1');
    const buf = await fs.promises.readFile(dest);
    const zip = openZip(buf);
    const backup = zip.text('mesh-client.log.1');
    expect(backup).toBe('rotated\n');
  });

  it('scrubs MeshCore CLI secrets from both logs and the debug snapshot', async () => {
    await fs.promises.writeFile(
      logPath,
      '[INFO] [useMeshcoreCompanionCli] set wifi.pwd hunter2 -> OK\n[INFO] password admin-secret\n[INFO] password now: admin-secret\nkeep me\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(workDir, 'mesh-client.log.1'),
      '[DEBUG] cli a1|set pin 123456\n[DEBUG] reply wifi.pwd: hunter2\n',
      'utf8',
    );
    const snapshot = JSON.stringify(
      {
        meshcore: {
          cliHistory: ['get wifi.pwd -> hunter2', 'password admin-secret', 'ver'],
          wifi: { 'wifi.pwd': 'hunter2' },
        },
      },
      null,
      2,
    );
    const dest = path.join(workDir, 'github-secrets.zip');
    await buildSupportBundleZip(dest, 'github', snapshot);

    const zip = openZip(await fs.promises.readFile(dest));
    const log = zip.text('mesh-client.log');
    const backup = zip.text('mesh-client.log.1');
    const snap = zip.text('debug-snapshot.json');
    for (const text of [log, backup, snap]) {
      expect(text).not.toContain('hunter2');
      expect(text).not.toContain('123456');
      expect(text).not.toContain('admin-secret');
    }
    expect(log).toBe(
      '[INFO] [useMeshcoreCompanionCli] set wifi.pwd [redacted]\n[INFO] password [redacted]\n[INFO] password now: [redacted]\nkeep me\n',
    );
    expect(backup).toContain('a1|set pin [redacted]');
    expect(JSON.parse(snap)).toEqual({
      meshcore: {
        cliHistory: ['get wifi.pwd [redacted]', 'password [redacted]', 'ver'],
        wifi: { 'wifi.pwd': '[redacted]' },
      },
    });
  });

  it('scrubs MeshCom --passwd from support-bundle logs', async () => {
    await fs.promises.writeFile(
      logPath,
      '[DEBUG] [useMeshcomDeviceCommands] sent --passwd node-secret\n' +
        'mcL0699 [useMeshcomDeviceCommands] --passwd node-secret failed: ETIMEDOUT\n' +
        'keep --volt on\n',
      'utf8',
    );
    const dest = path.join(workDir, 'github-meshcom-passwd.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');

    const zip = openZip(await fs.promises.readFile(dest));
    const log = zip.text('mesh-client.log');
    expect(log).not.toContain('node-secret');
    expect(log).toBe(
      '[DEBUG] [useMeshcomDeviceCommands] sent --passwd [redacted]\n' +
        'mcL0699 [useMeshcomDeviceCommands] --passwd [redacted] failed: ETIMEDOUT\n' +
        'keep --volt on\n',
    );
  });

  it('keeps the debug snapshot byte-for-byte when there is nothing to scrub', async () => {
    const snapshot = '{"ok":true}';
    const dest = path.join(workDir, 'github-clean.zip');
    await buildSupportBundleZip(dest, 'github', snapshot);
    const zip = openZip(await fs.promises.readFile(dest));
    expect(zip.text('debug-snapshot.json')).toBe(snapshot);
  });

  it('tail-caps oversized backup log and drops the partial first line', async () => {
    const twoMiB = 2 * 1024 * 1024;
    // Start mid-line so a byte-window would otherwise keep a partial command for redaction.
    const head = Buffer.from('PARTIAL-SECRET-PREFIX');
    const completeTail = 'COMPLETE-LINE keep\nTAIL-MARKER-END\n';
    const mid = Buffer.alloc(twoMiB + 2048 - head.length - 1 - completeTail.length, 0x61);
    const oversized = Buffer.concat([head, mid, Buffer.from('\n' + completeTail)]);
    await fs.promises.writeFile(path.join(workDir, 'mesh-client.log.1'), oversized);
    const dest = path.join(workDir, 'github-backup-tail.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const buf = await fs.promises.readFile(dest);
    const zip = openZip(buf);
    const entry = zip.bytes('mesh-client.log.1');
    expect(entry.byteLength).toBeLessThanOrEqual(twoMiB);
    expect(entry.toString('utf8')).not.toContain('PARTIAL-SECRET-PREFIX');
    expect(entry.toString('utf8')).toBe(completeTail);
  });

  it('preserves a truncated window that already begins on a line boundary', async () => {
    const twoMiB = 2 * 1024 * 1024;
    const prefix = Buffer.from('OLD-LINE\n');
    const startLine = Buffer.from('BOUNDARY-START-LINE\n');
    const rest = Buffer.alloc(twoMiB - startLine.length, 0x62);
    rest.write('TAIL-OK\n', rest.length - 8);
    const kept = Buffer.concat([startLine, rest]);
    expect(kept.byteLength).toBe(twoMiB);
    const oversized = Buffer.concat([prefix, kept]);
    await fs.promises.writeFile(path.join(workDir, 'mesh-client.log.1'), oversized);
    const dest = path.join(workDir, 'github-backup-boundary.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const zip = openZip(await fs.promises.readFile(dest));
    const entry = zip.bytes('mesh-client.log.1');
    expect(entry.equals(kept)).toBe(true);
  });

  it('returns no log tail when a truncated window has no newline', async () => {
    const twoMiB = 2 * 1024 * 1024;
    const oversized = Buffer.alloc(twoMiB + 4096, 0x61);
    await fs.promises.writeFile(path.join(workDir, 'mesh-client.log.1'), oversized);
    const dest = path.join(workDir, 'github-backup-tail-no-nl.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const zip = openZip(await fs.promises.readFile(dest));
    const entry = zip.bytes('mesh-client.log.1');
    expect(entry.byteLength).toBe(0);
  });

  it('re-compacts pretty-printed debug snapshots in the zip', async () => {
    const dest = path.join(workDir, 'github-compact-snap.zip');
    await buildSupportBundleZip(dest, 'github', '{\n  "ok": true\n}');
    const zip = openZip(await fs.promises.readFile(dest));
    expect(zip.text('debug-snapshot.json')).toBe('{"ok":true}');
  });

  it('manifest records github kind, buildChannel, and os release tag', async () => {
    const dest = path.join(workDir, 'manifest.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const buf = await fs.promises.readFile(dest);
    const zip = openZip(buf);
    const manifestRaw = zip.text('manifest.json');
    const manifest = JSON.parse(manifestRaw) as {
      kind: string;
      appVersion: string;
      buildChannel: string;
      os: string;
      osUpdateRevision?: number;
    };
    expect(manifest.kind).toBe('mesh-client-github-report');
    expect(manifest.appVersion).toBe('9.9.9-test');
    expect(manifest.buildChannel).toBe('local');
    expect(typeof manifest.os).toBe('string');
    expect(manifest.os.length).toBeGreaterThan(0);
    if (process.platform === 'win32') {
      // UBR is best-effort; when present it must also appear in the os tag.
      if (typeof manifest.osUpdateRevision === 'number') {
        expect(manifest.os.endsWith(`.${manifest.osUpdateRevision}`)).toBe(true);
      }
    } else {
      expect(manifest.osUpdateRevision).toBeUndefined();
    }

    const readme = zip.text('README.txt');
    expect(readme).toContain('Build channel: local');
  });

  it('manifest records capture status, verbose logging, and debug/info lines in the log tail', async () => {
    const logPath = path.join(workDir, 'capture.log');
    await fs.promises.writeFile(
      logPath,
      [
        '2026-12-06 11:00:00 [warn] [main] mcL0001 problem',
        '2026-12-06 11:00:01 [debug] [Connection] stage=scanning',
        '2026-12-06 11:00:02 [info] [GATT] connect',
        '',
      ].join('\n'),
    );
    getLogPath.mockReturnValue(logPath);
    const dest = path.join(workDir, 'capture.zip');
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const zip = openZip(await fs.promises.readFile(dest));
    const manifest = JSON.parse(zip.text('manifest.json')) as {
      connectionDebugCapture: {
        active: boolean;
        startedAtMs: number | null;
        linesCaptured: number;
      };
      verboseLogging: boolean;
      logTailDebugInfoLines: number;
    };
    expect(manifest.connectionDebugCapture).toEqual({
      active: false,
      startedAtMs: null,
      untilMs: null,
      linesCaptured: 0,
    });
    expect(manifest.verboseLogging).toBe(false);
    expect(manifest.logTailDebugInfoLines).toBe(2);
  });

  it('counts only debug and info lines', () => {
    expect(
      countDebugInfoLogLines(
        Buffer.from('a [debug] x\nb [info] y\nc [warn] z\nd [error] w\n[debug]nospace\n'),
      ),
    ).toBe(2);
  });

  it('writes developer bundle with 0o600 permissions on POSIX and tail-caps oversized mecp-received.log (MAIN-14)', async () => {
    const logPath = path.join(workDir, 'mesh-client.log');
    await fs.promises.writeFile(logPath, '2026-12-06 11:00:00 [warn] [main] ok\n');
    const mecpLogPath = path.join(workDir, 'mecp-received.log');
    const line = '2026-12-06T11:00:00.000Z MECP/0/R01 test payload line\n';
    const oversized = line.repeat(Math.ceil((2 * 1024 * 1024 + 50_000) / line.length));
    await fs.promises.writeFile(mecpLogPath, oversized, 'utf8');
    getLogPath.mockReturnValue(logPath);
    exportDatabase.mockImplementation((tempDbPath: string) => {
      fs.writeFileSync(tempDbPath, 'sqlite-bytes');
    });

    const dest = path.join(workDir, 'dev-bundle.zip');
    await buildSupportBundleZip(dest, 'developer', '{"ok":true}');

    if (process.platform !== 'win32') {
      const st = await fs.promises.stat(dest);
      expect(st.mode & 0o777).toBe(0o600);
    }
    const zip = openZip(await fs.promises.readFile(dest));
    const mecpBytes = zip.bytes('mecp-received.log');
    expect(mecpBytes.length).toBeGreaterThan(0);
    expect(mecpBytes.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it('supports long destination filenames via short temp basename without ENAMETOOLONG', async () => {
    const dest = path.join(workDir, `${'b'.repeat(220)}.zip`);
    await buildSupportBundleZip(dest, 'github', '{"ok":true}');
    const zip = openZip(await fs.promises.readFile(dest));
    expect(zip.text('debug-snapshot.json')).toBe('{"ok":true}');
  });
});
