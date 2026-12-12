// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolvePnpmInvocation } from './pnpm-cli.mjs';

describe('resolvePnpmInvocation', () => {
  it('prefers the project-local pnpm CLI', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    const cli = path.join(root, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
    mkdirSync(path.dirname(cli), { recursive: true });
    writeFileSync(cli, '');
    const other = path.join(root, 'other-pnpm.cjs');
    writeFileSync(other, '');
    expect(resolvePnpmInvocation(root, { npm_execpath: other })).toEqual({
      command: process.execPath,
      argsPrefix: [cli],
    });
  });

  it('uses npm_execpath when the project-local CLI is absent', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    const execpath = path.join(root, 'pnpm.cjs');
    writeFileSync(execpath, '');
    expect(resolvePnpmInvocation(root, { npm_execpath: execpath })).toEqual({
      command: process.execPath,
      argsPrefix: [execpath],
    });
  });

  it('uses a node shebang pnpm on PATH when no local CLI is installed', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    const bin = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-bin-'));
    const shim = path.join(bin, 'pnpm');
    writeFileSync(shim, '#!/usr/bin/env node\n');
    expect(resolvePnpmInvocation(root, { PATH: bin })).toEqual({
      command: process.execPath,
      argsPrefix: [shim],
    });
  });

  it('spawns a native pnpm binary on PATH directly', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    const bin = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-bin-'));
    const exe = path.join(bin, process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
    writeFileSync(exe, 'native-pnpm-binary\n');
    expect(resolvePnpmInvocation(root, { PATH: bin })).toEqual({
      command: exe,
      argsPrefix: [],
    });
  });

  it('spawns a native npm_execpath directly', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    const exe = path.join(root, process.platform === 'win32' ? 'pnpm.exe' : 'pnpm');
    writeFileSync(exe, 'native-pnpm-binary\n');
    expect(resolvePnpmInvocation(root, { npm_execpath: exe })).toEqual({
      command: exe,
      argsPrefix: [],
    });
  });

  it('does not spawn pnpm.cmd', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    const bin = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-bin-'));
    const cmd = path.join(bin, 'pnpm.cmd');
    writeFileSync(cmd, '@echo off\r\n');
    expect(() => resolvePnpmInvocation(root, { PATH: bin, npm_execpath: cmd })).toThrow(
      /pnpm CLI not found/,
    );
  });

  it('throws when neither CLI exists', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-pnpm-cli-'));
    expect(() => resolvePnpmInvocation(root, {})).toThrow(/pnpm CLI not found/);
  });
});
