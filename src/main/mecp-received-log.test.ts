import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
  },
}));

describe('mecp-received-log', () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mecp-log-'));
    vi.resetModules();
  });

  afterEach(async () => {
    try {
      await fs.promises.rm(workDir, { recursive: true, force: true });
    } catch {
      // catch-no-log-ok cleanup
    }
  });

  it('appends sanitized JSONL and exports content', async () => {
    const mod = await import('./mecp-received-log');
    const logPath = path.join(workDir, 'mecp-received.log');
    mod.setMecpReceivedLogPathForTests(logPath);

    await mod.appendMecpReceivedLog({
      protocol: 'meshtastic',
      severity: 0,
      drill: false,
      from: '!\x00bad',
      payload: 'MECP/0/M01',
      decoded: 'Injury',
    });

    const text = await mod.readMecpReceivedLogForExport();
    expect(text).toContain('MECP/0/M01');
    expect(text).toContain('"severity":0');
    const line = JSON.parse(text.trim().split('\n').pop()!) as { from?: string };
    expect(line.from).not.toContain('\x00');
  });

  it('validates append payloads', async () => {
    const { isValidMecpAppendPayload } = await import('./mecp-received-log');
    expect(
      isValidMecpAppendPayload({
        protocol: 'meshcore',
        severity: 1,
        drill: true,
        payload: 'MECP/1/D01',
      }),
    ).toBe(true);
    expect(isValidMecpAppendPayload({ protocol: 'x', drill: false })).toBe(false);
    expect(
      isValidMecpAppendPayload({
        protocol: 'meshtastic',
        severity: 9,
        drill: false,
        payload: 'MECP/0/M01',
      }),
    ).toBe(false);
    expect(
      isValidMecpAppendPayload({
        protocol: 'meshtastic',
        severity: 0,
        drill: false,
        payload: 'MECP/0/M01',
        blocked: 'yes',
      }),
    ).toBe(false);
  });

  it('clears the current log and rotated backup, and later appends recreate the log', async () => {
    const mod = await import('./mecp-received-log');
    const logPath = path.join(workDir, 'mecp-received.log');
    const backupPath = path.join(workDir, 'mecp-received.log.1');
    mod.setMecpReceivedLogPathForTests(logPath);
    await mod.appendMecpReceivedLog({
      protocol: 'meshtastic',
      severity: 0,
      drill: false,
      payload: 'MECP/0/M01',
    });
    fs.writeFileSync(backupPath, 'old backup');
    const expectedLogBytes = Buffer.byteLength(fs.readFileSync(logPath, 'utf8'));
    const expectedBackupBytes = fs.statSync(backupPath).size;
    const result = await mod.clearMecpReceivedLog();
    expect(result).toEqual({
      bytesFreed: expectedLogBytes + expectedBackupBytes,
      itemsRemoved: 2,
      failedCount: 0,
    });
    expect(fs.existsSync(logPath)).toBe(false);
    expect(fs.existsSync(backupPath)).toBe(false);
    await mod.appendMecpReceivedLog({
      protocol: 'meshtastic',
      severity: 0,
      drill: false,
      payload: 'MECP/0/M02',
    });
    expect(await mod.readMecpReceivedLogForExport()).toContain('MECP/0/M02');
  });

  it('keeps partial clear progress when removing one path fails', async () => {
    const mod = await import('./mecp-received-log');
    const logPath = path.join(workDir, 'mecp-received.log');
    const backupPath = path.join(workDir, 'mecp-received.log.1');
    mod.setMecpReceivedLogPathForTests(logPath);
    fs.writeFileSync(backupPath, 'old backup');
    fs.mkdirSync(logPath);
    const result = await mod.clearMecpReceivedLog();
    expect(result).toEqual({
      bytesFreed: Buffer.byteLength('old backup'),
      itemsRemoved: 1,
      failedCount: 1,
    });
    expect(fs.existsSync(backupPath)).toBe(false);
  });

  it('records the blocked flag only when the sender is blocked', async () => {
    const { formatMecpReceivedLogLine } = await import('./mecp-received-log');
    const base = { protocol: 'meshtastic', severity: 0, drill: false, payload: 'MECP/0/M01' };
    const blocked = JSON.parse(formatMecpReceivedLogLine({ ...base, blocked: true })) as {
      blocked?: boolean;
    };
    const normal = JSON.parse(formatMecpReceivedLogLine(base)) as { blocked?: boolean };
    expect(blocked.blocked).toBe(true);
    expect(normal.blocked).toBeUndefined();
  });
});
