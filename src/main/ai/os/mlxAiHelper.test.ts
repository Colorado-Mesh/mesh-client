import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

import { spawn } from 'node:child_process';

import { AI_MAX_RESPONSE_BYTES } from '../../../shared/ai-types';
import { MlxAiHelper } from './mlxAiHelper';

const mockedSpawn = vi.mocked(spawn);

describe('MlxAiHelper', () => {
  let temp: string;
  let binary: string;
  let helper: MlxAiHelper;
  let child: EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-mlx-helper-'));
    binary = path.join(temp, 'mesh-ai-mlx');
    fs.writeFileSync(binary, '#!/bin/sh\n');
    // Metallib bundle required next to the binary for availableOnHost().
    fs.mkdirSync(path.join(temp, 'mlx-swift_Cmlx.bundle'), { recursive: true });
    child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    mockedSpawn.mockReset();
    mockedSpawn.mockReturnValue(child as never);
  });

  afterEach(() => {
    helper?.kill();
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('is unavailable off Apple Silicon even when a binary exists', () => {
    helper = new MlxAiHelper(() => binary, 'linux', 'x64');
    expect(helper.availableOnHost()).toBe(false);
  });

  it('is unavailable on Intel Mac', () => {
    helper = new MlxAiHelper(() => binary, 'darwin', 'x64');
    expect(helper.availableOnHost()).toBe(false);
  });

  it('is unavailable when the metallib bundle is missing', () => {
    fs.rmSync(path.join(temp, 'mlx-swift_Cmlx.bundle'), { recursive: true, force: true });
    helper = new MlxAiHelper(() => binary, 'darwin', 'arm64');
    expect(helper.availableOnHost()).toBe(false);
  });

  it('probes and streams generate on Apple Silicon when the helper responds', async () => {
    helper = new MlxAiHelper(() => binary, 'darwin', 'arm64');
    expect(helper.availableOnHost()).toBe(true);

    const probe = helper.probe();
    expect(mockedSpawn).toHaveBeenCalledWith(binary, [], expect.objectContaining({ cwd: temp }));
    expect(child.stdin.read()?.toString()).toContain('"type":"probe"');
    child.stdout.write('{"type":"probe","available":true,"modelLabel":"MLX"}\n');
    await expect(probe).resolves.toBe(true);

    const deltas: string[] = [];
    const done = helper.generate(
      {
        requestId: 'r1',
        system: 'sys',
        user: 'user',
        maxTokens: 32,
        modelPath: '/tmp/model',
      },
      new AbortController().signal,
      (delta) => {
        deltas.push(delta);
      },
    );
    expect(child.stdin.read()?.toString()).toContain('"type":"generate"');
    child.stdout.write('{"type":"delta","requestId":"r1","text":"Hi"}\n');
    child.stdout.write('{"type":"done","requestId":"r1"}\n');
    await done;
    expect(deltas).toEqual(['Hi']);
  });

  it('resets per-request stdout byte accounting across reused multi-pass calls while killing oversized single calls', async () => {
    helper = new MlxAiHelper(() => binary, 'darwin', 'arm64');
    const chunkText = 'm'.repeat(40_000);
    for (let index = 0; index < 10; index++) {
      const requestId = `mlx-pass-${index}`;
      const deltas: string[] = [];
      const running = helper.generate(
        { requestId, system: 'sys', user: 'user', maxTokens: 64, modelPath: '/tmp/model' },
        new AbortController().signal,
        (delta) => {
          deltas.push(delta);
        },
      );
      child.stdout.write(
        `${JSON.stringify({ type: 'delta', requestId, text: chunkText })}\n${JSON.stringify({ type: 'done', requestId })}\n`,
      );
      await running;
      expect(deltas).toEqual([chunkText]);
    }
    expect(mockedSpawn).toHaveBeenCalledTimes(1);
    expect(child.kill).not.toHaveBeenCalled();

    const oversized = helper.generate(
      { requestId: 'huge', system: 'sys', user: 'user', maxTokens: 64, modelPath: '/tmp/model' },
      new AbortController().signal,
      vi.fn(),
    );
    const rejected = expect(oversized).rejects.toThrow();
    child.stdout.write('x'.repeat(AI_MAX_RESPONSE_BYTES + 1));
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('sanitizes stderr and redacts non-JSON stdout while killing the helper', async () => {
    helper = new MlxAiHelper(() => binary, 'darwin', 'arm64');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const running = helper.generate(
        {
          requestId: 'r-bad',
          system: 'sys',
          user: 'user',
          maxTokens: 32,
          modelPath: '/tmp/model',
        },
        new AbortController().signal,
        vi.fn(),
      );
      const rejected = expect(running).rejects.toThrow();
      child.stderr.write('stderr\r\nFAKE LOG\n');
      expect(warn).toHaveBeenCalledWith('mcL0006 [mesh-ai-mlx]', expect.any(String));
      const stderrLogged = String(warn.mock.calls[0]?.[1] ?? '');
      expect(stderrLogged).not.toMatch(/[\r\n]/);

      child.stdout.write('SECRET USER CONTENT\r\n');
      await rejected;
      const nonJsonCall = warn.mock.calls.find(
        ([tag]) => tag === 'mcL0007 [mesh-ai-mlx] non-JSON stdout',
      );
      expect(nonJsonCall).toBeDefined();
      expect(String(nonJsonCall?.[1] ?? '')).not.toContain('SECRET USER CONTENT');
      expect(child.kill).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects and kills when a split response final chunk containing done crosses the byte cap', async () => {
    helper = new MlxAiHelper(() => binary, 'darwin', 'arm64');
    const running = helper.generate(
      { requestId: 'split', system: 'sys', user: 'user', maxTokens: 64, modelPath: '/tmp/model' },
      new AbortController().signal,
      vi.fn(),
    );
    const rejected = expect(running).rejects.toThrow();
    const half = 'a'.repeat(Math.floor(AI_MAX_RESPONSE_BYTES / 2));
    child.stdout.write(`${JSON.stringify({ type: 'delta', requestId: 'split', text: half })}\n`);
    expect(child.kill).not.toHaveBeenCalled();
    // Final chunk pushes cumulative bytes past AI_MAX_RESPONSE_BYTES AND includes `done`.
    const overflow = 'b'.repeat(Math.floor(AI_MAX_RESPONSE_BYTES / 2) + 512);
    child.stdout.write(
      `${JSON.stringify({ type: 'delta', requestId: 'split', text: overflow })}\n${JSON.stringify({ type: 'done', requestId: 'split' })}\n`,
    );
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('does not reset currentRequestBytes when probe(true) runs during an active generation', async () => {
    helper = new MlxAiHelper(() => binary, 'darwin', 'arm64');
    const running = helper.generate(
      { requestId: 'gen', system: 'sys', user: 'user', maxTokens: 64, modelPath: '/tmp/model' },
      new AbortController().signal,
      vi.fn(),
    );
    const rejected = expect(running).rejects.toThrow();
    const part = 'a'.repeat(Math.floor(AI_MAX_RESPONSE_BYTES * 0.6));
    child.stdout.write(`${JSON.stringify({ type: 'delta', requestId: 'gen', text: part })}\n`);
    await expect(helper.probe(true)).resolves.toBe(true);
    // Second chunk crosses cumulative limit only if probe(true) preserved currentRequestBytes.
    child.stdout.write(
      `${JSON.stringify({ type: 'delta', requestId: 'gen', text: part })}\n${JSON.stringify({ type: 'done', requestId: 'gen' })}\n`,
    );
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
});
