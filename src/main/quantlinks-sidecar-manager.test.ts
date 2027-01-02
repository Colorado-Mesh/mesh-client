// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createQuantlinksRpc, type QuantlinksHost } from './quantlinks-rpc';
import {
  parseQuantlinksLine,
  quantlinksSidecarCandidates,
  QuantlinksSidecarManager,
} from './quantlinks-sidecar-manager';

const OBJECT = { objectId: 'A'.repeat(64), mailbox: 'home' };

describe('quantlinks sidecar protocol', () => {
  it('parses replies and known events', () => {
    expect(parseQuantlinksLine('{"id":1,"ok":true,"result":7}')).toEqual({
      kind: 'reply',
      id: 1,
      result: { ok: true, value: 7 },
    });
    expect(parseQuantlinksLine('{"id":2,"ok":false,"code":"revoked","error":"x"}')).toEqual({
      kind: 'reply',
      id: 2,
      result: { ok: false, code: 'revoked' },
    });
    expect(parseQuantlinksLine('{"event":"revoked","data":{"epoch":3}}')).toEqual({
      kind: 'event',
      event: { event: 'revoked', data: { epoch: 3 } },
    });
  });

  it('rejects malformed, oversized, and unknown lines', () => {
    for (const line of [
      'not json',
      '[]',
      '{"id":1,"ok":true,"error":"bad"}',
      '{"event":"stopped","data":{}}',
      `{"id":1,"ok":true,"result":"${'x'.repeat(6 * 1024 * 1024)}"}`,
    ]) {
      expect(() => parseQuantlinksLine(line)).toThrow();
    }
  });

  it.each(['linux', 'darwin', 'win32'] as const)('ignores overrides when packaged on %s', (p) => {
    const where = {
      resourcesPath: path.resolve('res'),
      appPath: path.resolve('app'),
      platform: p,
      override: path.resolve('elsewhere'),
    };
    const packaged = quantlinksSidecarCandidates({ ...where, packaged: true });
    expect(packaged).toHaveLength(1);
    expect(packaged[0]).toContain('quantlinks-sidecar');
    expect(quantlinksSidecarCandidates({ ...where, packaged: false })[0]).toBe(where.override);
  });

  it('reports a missing binary and settles calls after stop', async () => {
    const manager = new QuantlinksSidecarManager(
      () => [],
      () => {},
    );
    expect(manager.start('state')).toBe(false);
    await manager.stop();
    expect(await manager.call('status')).toEqual({ ok: false, code: 'stopped' });
  });

  // OS-specific: the fixture is a shebang script.
  it.skipIf(process.platform === 'win32')(
    'routes replies and events, then reports exit',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'mesh-quantlinks-'));
      try {
        const script = path.join(dir, 'fake');
        writeFileSync(
          script,
          `#!${process.execPath}
require('readline').createInterface({input:process.stdin}).on('line',(l)=>{
const {id,method}=JSON.parse(l);
if(method==='die')process.exit(1);
const out=JSON.stringify({event:'revoked',data:{epoch:1}})+'\\n'+JSON.stringify({id,ok:true,result:method})+'\\n';
process.stdout.write(out.slice(0,5));setTimeout(()=>process.stdout.write(out.slice(5)),5);});
`,
        );
        chmodSync(script, 0o755);
        const notify = vi.fn();
        const manager = new QuantlinksSidecarManager(() => [script], notify);
        expect(manager.start(dir)).toBe(true);
        expect(await manager.call('status')).toEqual({ ok: true, value: 'status' });
        expect(notify).toHaveBeenCalledWith({ event: 'revoked', data: { epoch: 1 } });
        expect(await manager.call('die')).toEqual({ ok: false, code: 'stopped' });
        expect(notify).toHaveBeenLastCalledWith({ event: 'stopped', data: {} });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('quantlinks rpc', () => {
  function setup(picked: string | null = '/picked') {
    const host = {
      call: vi.fn<QuantlinksHost['call']>(() => Promise.resolve({ ok: true, value: {} })),
      openPath: vi.fn(() => Promise.resolve(picked)),
      savePath: vi.fn(() => Promise.resolve(picked)),
    };
    return { host, rpc: createQuantlinksRpc(host) };
  }

  it('refuses unknown methods, renderer paths, and bad values', async () => {
    const { host, rpc } = setup();
    const bad: [unknown, unknown][] = [
      ['toString', {}],
      ['nope', {}],
      ['status', null],
      ['pairRemote', { path: '/etc/passwd' }],
      ['download', { ...OBJECT, destination: '/tmp/x' }],
      ['download', { ...OBJECT, objectId: [1, 2] }],
      ['mediaRead', { handle: 1, offset: -1, length: 5 }],
      ['mediaRead', { handle: 1, offset: 0, length: 3 * 1024 * 1024 }],
      ['applyChange', { resource: 'a', revision: 1, set: { nested: {} } }],
      ['send', { target: 'home' }],
    ];
    for (const [method, params] of bad) {
      expect(await rpc(method, params)).toEqual({ ok: false, code: 'invalid' });
    }
    expect(host.call).not.toHaveBeenCalled();
    expect(host.openPath).not.toHaveBeenCalled();
  });

  it('attaches dialog paths and decodes media', async () => {
    const { host, rpc } = setup();
    host.call.mockResolvedValueOnce({ ok: true, value: { filename: 'a.wav' } });
    await rpc('download', OBJECT);
    expect(host.savePath).toHaveBeenCalledWith('a.wav');
    expect(host.call).toHaveBeenLastCalledWith('download', { ...OBJECT, destination: '/picked' });
    await rpc('sendToService', {});
    expect(host.call).toHaveBeenLastCalledWith('send', { service: '/picked', path: '/picked' });
    host.call.mockResolvedValueOnce({
      ok: true,
      value: { offset: 0, fetched: 2, data: 'AQI=' },
    });
    expect(await rpc('mediaRead', { handle: 1, offset: 0, length: 2 })).toEqual({
      ok: true,
      value: { offset: 0, fetched: 2, bytes: new Uint8Array([1, 2]) },
    });
    host.call.mockResolvedValueOnce({ ok: false, code: 'denied' });
    expect(await rpc('download', OBJECT)).toEqual({ ok: false, code: 'denied' });
  });

  it('stops quietly when a dialog is dismissed', async () => {
    const { host, rpc } = setup(null);
    expect(await rpc('pairLocal', {})).toEqual({ ok: false, code: 'dismissed' });
    expect(host.call).not.toHaveBeenCalled();
  });
});
