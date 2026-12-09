import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AI_MAX_RESPONSE_BYTES } from '../../../shared/ai-types';
import { AiFailure } from '../errors';
import { OsAiHelper } from './osAiHelper';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
let temp: string;
let helper: OsAiHelper;
let child: EventEmitter & {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};
beforeEach(async () => {
  vi.clearAllMocks();
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-ai-helper-'));
  await fs.writeFile(path.join(temp, 'helper'), 'synthetic');
  child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  helper = new OsAiHelper(() => path.join(temp, 'helper'), 'darwin');
});
afterEach(async () => {
  helper.kill();
  await fs.rm(temp, { recursive: true, force: true });
  vi.useRealTimers();
});
describe('OS AI helper boundary', () => {
  it('does not spawn on construction or unsupported Linux and handles missing binary', async () => {
    expect(spawn).not.toHaveBeenCalled();
    const linux = new OsAiHelper(() => path.join(temp, 'helper'), 'linux');
    expect(await linux.probe()).toMatchObject({ available: false, reason: 'unsupported-platform' });
    const missing = new OsAiHelper(() => path.join(temp, 'missing'), 'win32');
    expect(await missing.probe()).toMatchObject({ available: false });
    expect(spawn).not.toHaveBeenCalled();
  });
  it('frames probes and reprobes explicit requests', async () => {
    const result = helper.probe();
    expect(child.stdin.read()?.toString()).toContain('"type":"probe"');
    child.stdout.write('{"type":"probe","available":true,"modelLabel":"Apple"}\n');
    expect(await result).toMatchObject({ available: true });
    const again = helper.probe(true);
    child.stdout.write('{"type":"probe","available":false}\n');
    expect(await again).toMatchObject({ available: false });
  });
  it('retries transient probe errors without caching them as disabled', async () => {
    const first = helper.probe();
    child.stdout.write('{"type":"error"}\n');
    expect(await first).toMatchObject({ available: false, reason: 'probe-failed' });
    child.stdin.read();
    const retry = helper.probe();
    expect(child.stdin.read()?.toString()).toContain('"type":"probe"');
    child.stdout.write('{"type":"probe","available":true}\n');
    expect(await retry).toMatchObject({ available: true });
  });
  it('rejects callback failures without throwing into readline and kills the helper', async () => {
    const running = helper.generate(
      { requestId: 'id', system: 'x', user: 'x', maxTokens: 1 },
      new AbortController().signal,
      () => {
        throw new AiFailure('tooLarge');
      },
    );
    const rejection = expect(running).rejects.toThrow('tooLarge');
    expect(() =>
      child.stdout.write('{"type":"delta","requestId":"id","text":"x"}\n'),
    ).not.toThrow();
    await rejection;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
  it('handles stdin EPIPE and unexpected exit with one terminal rejection', async () => {
    const running = helper.generate(
      { requestId: 'id', system: 'x', user: 'x', maxTokens: 1 },
      new AbortController().signal,
      vi.fn(),
    );
    const rejection = expect(running).rejects.toThrow();
    expect(() => child.stdin.emit('error', new Error('EPIPE'))).not.toThrow();
    child.emit('exit', 1);
    await rejection;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
  it('cancels promptly, ignores later done and terminates timed out or idle processes', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const running = helper.generate(
      { requestId: 'id', system: 'x', user: 'x', maxTokens: 1 },
      controller.signal,
      vi.fn(),
    );
    const rejected = expect(running).rejects.toThrow('cancelled');
    controller.abort();
    child.stdout.write('{"type":"done","requestId":"id"}\n');
    await rejected;
    expect(child.kill).toHaveBeenCalled();
  });
  it('ignores late malformed output from a cancelled helper after replacement', async () => {
    const old = child;
    const controller = new AbortController();
    const first = helper.generate(
      { requestId: 'old', system: 'x', user: 'x', maxTokens: 1 },
      controller.signal,
      vi.fn(),
    );
    const rejection = expect(first).rejects.toThrow('cancelled');
    controller.abort();
    await rejection;
    const next = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    vi.mocked(spawn).mockReturnValue(next as unknown as ReturnType<typeof spawn>);
    const running = helper.generate(
      { requestId: 'new', system: 'x', user: 'x', maxTokens: 1 },
      new AbortController().signal,
      vi.fn(),
    );
    old.stdout.write('not json\n');
    old.stdout.write('{"type":"probe","available":false}\n');
    expect(next.kill).not.toHaveBeenCalled();
    next.stdout.write('{"type":"done","requestId":"new"}\n');
    await running;
  });

  it('resets per-request stdout byte accounting across reused multi-pass calls while killing oversized single calls', async () => {
    const chunkText = 'a'.repeat(40_000);
    for (let index = 0; index < 10; index++) {
      const requestId = `pass-${index}`;
      const deltas: string[] = [];
      const running = helper.generate(
        { requestId, system: 'sys', user: 'user', maxTokens: 64 },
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
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(child.kill).not.toHaveBeenCalled();

    const oversized = helper.generate(
      { requestId: 'huge', system: 'sys', user: 'user', maxTokens: 64 },
      new AbortController().signal,
      vi.fn(),
    );
    const rejected = expect(oversized).rejects.toThrow();
    child.stdout.write('x'.repeat(AI_MAX_RESPONSE_BYTES + 1));
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('rejects and kills when a split response final chunk containing done crosses the byte cap', async () => {
    const running = helper.generate(
      { requestId: 'split', system: 'sys', user: 'user', maxTokens: 64 },
      new AbortController().signal,
      vi.fn(),
    );
    const rejected = expect(running).rejects.toThrow();
    const half = 'a'.repeat(Math.floor(AI_MAX_RESPONSE_BYTES / 2));
    child.stdout.write(`${JSON.stringify({ type: 'delta', requestId: 'split', text: half })}\n`);
    expect(child.kill).not.toHaveBeenCalled();
    const overflow = 'b'.repeat(Math.floor(AI_MAX_RESPONSE_BYTES / 2) + 512);
    child.stdout.write(
      `${JSON.stringify({ type: 'delta', requestId: 'split', text: overflow })}\n${JSON.stringify({ type: 'done', requestId: 'split' })}\n`,
    );
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('does not reset currentRequestBytes when probe(true) runs during an active generation', async () => {
    const running = helper.generate(
      { requestId: 'gen', system: 'sys', user: 'user', maxTokens: 64 },
      new AbortController().signal,
      vi.fn(),
    );
    const rejected = expect(running).rejects.toThrow();
    const part = 'a'.repeat(Math.floor(AI_MAX_RESPONSE_BYTES * 0.6));
    child.stdout.write(`${JSON.stringify({ type: 'delta', requestId: 'gen', text: part })}\n`);
    const status = await helper.probe(true);
    expect(status.available).toBe(true);
    child.stdout.write(
      `${JSON.stringify({ type: 'delta', requestId: 'gen', text: part })}\n${JSON.stringify({ type: 'done', requestId: 'gen' })}\n`,
    );
    await rejected;
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
});

it.each(['darwin', 'win32'])(
  'honors the configured native deadline beyond the legacy minute on %s',
  async (platform) => {
    vi.useFakeTimers();
    helper = new OsAiHelper(() => path.join(temp, 'helper'), platform as NodeJS.Platform);
    const running = helper.generate(
      { requestId: 'long', system: 'x', user: 'x', maxTokens: 1 },
      new AbortController().signal,
      vi.fn(),
      90000,
    );
    const rejection = expect(running).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(60001);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29999);
    await rejection;
    expect(child.kill).toHaveBeenCalledOnce();
  },
);
