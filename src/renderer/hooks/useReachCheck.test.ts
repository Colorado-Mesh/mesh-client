import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex, hexToBytesExactOrThrow } from '@/shared/hexBytes';
import type {
  ReachCheckApi,
  ReachCheckResult,
  ReachCheckServerInfo,
  ReachCheckSession,
} from '@/shared/reachCheck';

import type { MeshcoreChatChannelSource } from '../lib/meshcoreConfiguredChatChannels';
import type * as MeshcoreUtilsModule from '../lib/meshcoreUtils';
import { meshcoreDeriveChannelKeyHexFromName } from '../lib/meshcoreUtils';
import { useReachCheckStore } from '../lib/reachCheck/reachCheckStore';
import type { IdentityId } from '../lib/types';
import { addMessage, updateMessageStatus, useMessageStore } from '../stores/messageStore';
import {
  REACH_CHECK_CHANNEL_WAIT_MS,
  useReachCheck,
  type UseReachCheckDeps,
} from './useReachCheck';

/** Lets a test hold the hashtag key derivation (the one wait inside channel planning). */
const deriveGate = vi.hoisted(() => ({ hold: null as Promise<void> | null, calls: 0 }));

vi.mock('../lib/meshcoreUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof MeshcoreUtilsModule>();
  return {
    ...actual,
    meshcoreDeriveChannelKeyHexFromName: async (name: string) => {
      deriveGate.calls += 1;
      if (deriveGate.hold) await deriveGate.hold;
      return actual.meshcoreDeriveChannelKeyHexFromName(name);
    },
  };
});

const ID = 'meshcore:aa' as IdentityId;
const ORIGIN = 'https://rangecheck.example.org';
const PUBLIC: MeshcoreChatChannelSource = {
  index: 0,
  name: 'Public',
  secret: new Uint8Array(16).fill(0x8b),
};

function info(overrides: Partial<ReachCheckServerInfo> = {}): ReachCheckServerInfo {
  return {
    origin: ORIGIN,
    channelName: 'cm-reach',
    channelHash: 'd6',
    turnstileRequired: false,
    version: '1.3.8',
    ...overrides,
  };
}

function session(): ReachCheckSession {
  return {
    id: 'sess-1',
    code: 'MHC-1A2B3C',
    status: 'waiting',
    expiresAt: Date.now() + 600_000,
    observedCount: 0,
    expectedCount: 10,
    repeaterCount: 0,
    distanceText: '',
    sharePath: '/share/sess-1',
  };
}

async function hashtagSource(index: number, name: string): Promise<MeshcoreChatChannelSource> {
  return {
    index,
    name,
    secret: hexToBytesExactOrThrow(await meshcoreDeriveChannelKeyHexFromName(name), 16),
  };
}

function makeDeps(overrides: Partial<UseReachCheckDeps> = {}): UseReachCheckDeps {
  const api: ReachCheckApi = {
    bootstrap: vi.fn<ReachCheckApi['bootstrap']>(() =>
      Promise.resolve({ ok: true, value: info() }),
    ),
    createSession: vi.fn<ReachCheckApi['createSession']>(() =>
      Promise.resolve({ ok: true, value: session() }),
    ),
    getSession: vi.fn<ReachCheckApi['getSession']>(() =>
      Promise.resolve({ ok: false, error: 'network' }),
    ),
  };
  return {
    identityId: ID,
    active: true,
    channels: [PUBLIC],
    channelIndexes: [0],
    setChannel: vi.fn(() => Promise.resolve()),
    selectChannel: vi.fn(),
    sendOnChannel: vi.fn(() => Promise.resolve('out:1700000000000:abc')),
    api,
    getServerOrigin: () => ORIGIN,
    saveServerOrigin: vi.fn(),
    startPolling: vi.fn(),
    ...overrides,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  useReachCheckStore.setState({ entries: {} });
});

afterEach(() => {
  vi.useRealTimers();
  deriveGate.hold = null;
});

describe('useReachCheck', () => {
  it('asks for a server first, then runs with the saved origin', async () => {
    let saved = '';
    const deps = makeDeps({
      getServerOrigin: () => saved,
      saveServerOrigin: vi.fn((origin: string) => {
        saved = origin;
      }),
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'setup' });
    });
    act(() => {
      result.current.answer({ kind: 'save-server', url: 'http://rangecheck.example.org' });
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'setup', error: 'invalid_url' });
    });
    expect(deps.saveServerOrigin).not.toHaveBeenCalled();
    act(() => {
      result.current.answer({ kind: 'save-server', url: `${ORIGIN}/app` });
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalledWith('MHC-1A2B3C', 1, expect.any(Function));
    });
    expect(deps.saveServerOrigin).toHaveBeenCalledWith(ORIGIN);
    expect(deps.api.bootstrap).toHaveBeenCalledWith(ORIGIN);
  });

  it('runs straight through when the channel is already on the radio', async () => {
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(3, '#cm-reach')],
      channelIndexes: [0, 3],
    });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
    expect(deps.setChannel).not.toHaveBeenCalled();
    expect(deps.selectChannel).toHaveBeenCalledWith(3);
    expect(deps.sendOnChannel).toHaveBeenCalledWith('MHC-1A2B3C', 3, expect.any(Function));
    expect(useReachCheckStore.getState().entryFor(ID, 'out:1700000000000:abc')).toMatchObject({
      origin: ORIGIN,
      sessionId: 'sess-1',
      code: 'MHC-1A2B3C',
      state: 'polling',
    });
    expect(deps.startPolling).toHaveBeenCalledWith('sess-1');
  });

  it('adds a missing hashtag channel after confirmation, in order, and waits for it', async () => {
    const calls: string[] = [];
    const deps = makeDeps();
    vi.mocked(deps.api.bootstrap).mockImplementation(() => {
      calls.push('bootstrap');
      return Promise.resolve({ ok: true, value: info() });
    });
    vi.mocked(deps.setChannel).mockImplementation(() => {
      calls.push('setChannel');
      return Promise.resolve();
    });
    vi.mocked(deps.api.createSession).mockImplementation(() => {
      calls.push('createSession');
      return Promise.resolve({ ok: true, value: session() });
    });
    vi.mocked(deps.sendOnChannel).mockImplementation(() => {
      calls.push('send');
      return Promise.resolve('out:2');
    });
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'confirm-add', name: '#cm-reach', index: 1 });
    });
    act(() => {
      result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(deps.setChannel).toHaveBeenCalledTimes(1);
    });
    const [index, name, secret] = vi.mocked(deps.setChannel).mock.calls[0];
    expect([index, name]).toEqual([1, '#cm-reach']);
    expect(bytesToHex(secret)).toBe(await meshcoreDeriveChannelKeyHexFromName('#cm-reach'));
    expect(deps.selectChannel).not.toHaveBeenCalled();
    // The runtime lists the saved channel, key included, in the same update that shows it in Chat.
    rerender({
      ...deps,
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalledWith('MHC-1A2B3C', 1, expect.any(Function));
    });
    expect(deps.selectChannel).toHaveBeenCalledWith(1);
    expect(calls).toEqual(['bootstrap', 'setChannel', 'createSession', 'send']);
  });

  it('adds nothing when the add is cancelled', async () => {
    const deps = makeDeps();
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    act(() => {
      result.current.answer({ kind: 'cancel' });
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
    expect(deps.setChannel).not.toHaveBeenCalled();
    expect(deps.api.createSession).not.toHaveBeenCalled();
  });

  it('asks for the key of a private-key channel and checks it against the hash', async () => {
    const goodKey = await meshcoreDeriveChannelKeyHexFromName('#cm-reach');
    const deps = makeDeps();
    vi.mocked(deps.api.bootstrap).mockResolvedValue({
      ok: true,
      value: info({ channelName: 'ukmeshtest', channelHash: 'd6' }),
    });
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'paste-key', name: 'ukmeshtest' });
    });
    act(() => {
      result.current.answer({ kind: 'paste-key', hex: '11'.repeat(16) });
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({
        kind: 'paste-key',
        name: 'ukmeshtest',
        error: 'hash',
      });
    });
    act(() => {
      result.current.answer({ kind: 'paste-key', hex: goodKey });
    });
    await waitFor(() => {
      expect(deps.setChannel).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(deps.setChannel).mock.calls[0].slice(0, 2)).toEqual([1, 'ukmeshtest']);
    rerender({
      ...deps,
      channels: [
        PUBLIC,
        { index: 1, name: 'ukmeshtest', secret: hexToBytesExactOrThrow(goodKey, 16) },
      ],
      channelIndexes: [0, 1],
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalledWith('MHC-1A2B3C', 1, expect.any(Function));
    });
  });

  it('prepares the channel and offers the website on a server with a browser check', async () => {
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(2, '#cm-reach')],
      channelIndexes: [0, 2],
    });
    vi.mocked(deps.api.bootstrap).mockResolvedValue({
      ok: true,
      value: info({ turnstileRequired: true }),
    });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({
        kind: 'turnstile',
        origin: ORIGIN,
        host: 'rangecheck.example.org',
      });
    });
    expect(deps.selectChannel).toHaveBeenCalledWith(2);
    expect(deps.api.createSession).not.toHaveBeenCalled();
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
  });

  it.each([
    ['key-mismatch', [PUBLIC, { index: 4, name: '#cm-reach', secret: new Uint8Array(16).fill(7) }]],
    [
      'slots-full',
      Array.from({ length: 40 }, (_, i) => ({
        index: i,
        name: `ch${i}`,
        secret: new Uint8Array(16).fill(i + 1),
      })),
    ],
  ])('stops with %s without adding or sending', async (error, channels) => {
    const deps = makeDeps({ channels, channelIndexes: channels.map((c) => c.index) });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toMatchObject({ kind: 'error', error });
    });
    expect(deps.setChannel).not.toHaveBeenCalled();
    expect(deps.api.createSession).not.toHaveBeenCalled();
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
  });

  it('shows the wait time when the server is rate limiting', async () => {
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    const limited: ReachCheckResult<ReachCheckSession> = {
      ok: false,
      error: 'rate_limited',
      retryAfterSeconds: 120,
    };
    vi.mocked(deps.api.createSession).mockResolvedValue(limited);
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({
        kind: 'error',
        error: 'rate_limited',
        retryAfterSeconds: 120,
      });
    });
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
  });

  it('reports a server error from the first request', async () => {
    const deps = makeDeps();
    vi.mocked(deps.api.bootstrap).mockResolvedValue({ ok: false, error: 'network' });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'network' });
    });
    act(() => {
      result.current.answer({ kind: 'cancel' });
    });
    expect(result.current.dialog).toBeNull();
    expect(result.current.busy).toBe(false);
  });

  it.each([
    ['returns no id', () => Promise.resolve(undefined)],
    ['rejects', () => Promise.reject(new Error('radio gone'))],
  ])('leaves no results line when the send %s', async (_label, send) => {
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
      sendOnChannel: vi.fn(send),
    });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'send-failed' });
    });
    expect(result.current.busy).toBe(false);
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
    expect(deps.startPolling).not.toHaveBeenCalled();
  });

  it('leaves no results line when the message failed before the send returned', async () => {
    // With a saved flood scope the send awaits the scope restore after the radio's answer, so a
    // refused send can already be failed in the message store when its id comes back.
    useMessageStore.setState({ messages: {} });
    const failedId = 'out:1700000000000:refused';
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
      sendOnChannel: vi.fn(() => {
        addMessage(ID, {
          id: failedId,
          from: 7,
          to: 0,
          payload: 'MHC-1A2B3C',
          channelIndex: 1,
          timestamp: Date.now(),
          status: 'sending',
        });
        updateMessageStatus(ID, failedId, 'failed', 'radio refused');
        return Promise.resolve(failedId);
      }),
    });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'send-failed' });
    });
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
    expect(deps.startPolling).not.toHaveBeenCalled();
  });

  it('ignores a second click while a check is starting', async () => {
    const deps = makeDeps();
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    expect(result.current.busy).toBe(true);
    expect(deps.api.bootstrap).toHaveBeenCalledTimes(1);
  });

  it('gives up when the added channel never appears', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const deps = makeDeps();
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    act(() => {
      result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(deps.setChannel).toHaveBeenCalled();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REACH_CHECK_CHANNEL_WAIT_MS + 50);
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'channel-timeout' });
    });
    expect(deps.api.createSession).not.toHaveBeenCalled();
  });

  it('reports a failed channel add', async () => {
    const deps = makeDeps({ setChannel: vi.fn(() => Promise.reject(new Error('timeout'))) });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    act(() => {
      result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({
        kind: 'error',
        error: 'add-failed',
        name: '#cm-reach',
      });
    });
  });
});

describe('useReachCheck when the panel or the radio changes mid-flow', () => {
  it('ends quietly, with no dialog, when the panel is left while the server answers', async () => {
    const boot = deferred<ReachCheckResult<ReachCheckServerInfo>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.bootstrap).mockReturnValue(boot.promise);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    rerender({ ...deps, active: false });
    await act(async () => {
      boot.resolve({ ok: false, error: 'network' });
      await boot.promise;
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
    expect(deps.api.createSession).not.toHaveBeenCalled();
  });

  it('sends nothing when the panel is left during the session request', async () => {
    const created = deferred<ReachCheckResult<ReachCheckSession>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.createSession).mockReturnValue(created.promise);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.api.createSession).toHaveBeenCalled();
    });
    rerender({ ...deps, active: false });
    await act(async () => {
      created.resolve({ ok: true, value: session() });
      await created.promise;
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
    expect(result.current.dialog).toBeNull();
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });

  it('shows no rate-limit message in a panel that was left during the session request', async () => {
    const created = deferred<ReachCheckResult<ReachCheckSession>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.createSession).mockReturnValue(created.promise);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.api.createSession).toHaveBeenCalled();
    });
    rerender({ ...deps, active: false });
    await act(async () => {
      created.resolve({ ok: false, error: 'rate_limited', retryAfterSeconds: 60 });
      await created.promise;
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
  });

  it('creates no session when the panel is left while the added channel is awaited', async () => {
    const deps = makeDeps();
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    act(() => {
      result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(deps.setChannel).toHaveBeenCalled();
    });
    rerender({ ...deps, active: false });
    rerender({
      ...deps,
      active: false,
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(deps.api.createSession).not.toHaveBeenCalled();
    expect(deps.selectChannel).not.toHaveBeenCalled();
    expect(result.current.dialog).toBeNull();
  });

  it('shows no failed-add message in a panel that was left during the add', async () => {
    const save = deferred<undefined>();
    const deps = makeDeps({
      setChannel: vi.fn(() => save.promise.then(() => Promise.reject(new Error('timeout')))),
    });
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    act(() => {
      result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(deps.setChannel).toHaveBeenCalled();
    });
    rerender({ ...deps, active: false });
    await act(async () => {
      save.resolve(undefined);
      await save.promise;
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
  });

  it('closes an open step without adding anything when the panel is left', async () => {
    const deps = makeDeps();
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('confirm-add');
    });
    rerender({ ...deps, active: false });
    await waitFor(() => {
      expect(result.current.dialog).toBeNull();
    });
    expect(result.current.busy).toBe(false);
    expect(deps.setChannel).not.toHaveBeenCalled();
  });

  it('closes a final message when the panel is left', async () => {
    const deps = makeDeps();
    vi.mocked(deps.api.bootstrap).mockResolvedValue({ ok: false, error: 'network' });
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog?.kind).toBe('error');
    });
    rerender({ ...deps, active: false });
    await waitFor(() => {
      expect(result.current.dialog).toBeNull();
    });
  });

  it('refuses to write a slot the radio filled while the add was being confirmed', async () => {
    const deps = makeDeps();
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'confirm-add', name: '#cm-reach', index: 1 });
    });
    rerender({
      ...deps,
      channels: [PUBLIC, { index: 1, name: 'Ops', secret: new Uint8Array(16).fill(9) }],
      channelIndexes: [0, 1],
    });
    act(() => {
      result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'changed' });
    });
    expect(deps.setChannel).not.toHaveBeenCalled();
    expect(deps.api.createSession).not.toHaveBeenCalled();
  });

  it('refuses to send when the test channel changed during the session request', async () => {
    const created = deferred<ReachCheckResult<ReachCheckSession>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.createSession).mockReturnValue(created.promise);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.api.createSession).toHaveBeenCalled();
    });
    rerender({
      ...deps,
      channels: [PUBLIC, { index: 1, name: '#cm-reach', secret: new Uint8Array(16).fill(7) }],
    });
    await act(async () => {
      created.resolve({ ok: true, value: session() });
      await created.promise;
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'changed' });
    });
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
  });

  it('refuses to send when another radio connected during the session request', async () => {
    const created = deferred<ReachCheckResult<ReachCheckSession>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.createSession).mockReturnValue(created.promise);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.api.createSession).toHaveBeenCalled();
    });
    rerender({ ...deps, identityId: 'meshcore:bb' });
    await act(async () => {
      created.resolve({ ok: true, value: session() });
      await created.promise;
    });
    await waitFor(() => {
      expect(result.current.dialog).toEqual({ kind: 'error', error: 'changed' });
    });
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });

  it('sends nothing after the panel unmounts', async () => {
    const created = deferred<ReachCheckResult<ReachCheckSession>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.createSession).mockReturnValue(created.promise);
    const { result, unmount } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.api.createSession).toHaveBeenCalled();
    });
    unmount();
    await act(async () => {
      created.resolve({ ok: true, value: session() });
      await created.promise;
    });
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });
});

describe('useReachCheck while the send waits on the flood scope', () => {
  /** Runs a check up to the send, which then waits (as ChatPanel does for the flood scope). */
  async function runToWaitingSend() {
    const wait = deferred<undefined>();
    const answers: (boolean | undefined)[] = [];
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
      sendOnChannel: vi.fn(
        async (_text: string, _index: number, stillWanted?: () => Promise<boolean>) => {
          await wait.promise;
          const wanted = stillWanted ? await stillWanted() : undefined;
          answers.push(wanted);
          return wanted ? 'out:1700000000000:abc' : undefined;
        },
      ),
    });
    const view = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalled();
    });
    const release = async () => {
      await act(async () => {
        wait.resolve(undefined);
        await wait.promise;
      });
    };
    return { deps, view, answers, release };
  }

  it('sends nothing when the panel is left during the wait', async () => {
    const { deps, view, answers, release } = await runToWaitingSend();
    view.rerender({ ...deps, active: false });
    await release();
    await waitFor(() => {
      expect(view.result.current.busy).toBe(false);
    });
    expect(answers).toEqual([false]);
    expect(view.result.current.dialog).toBeNull();
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });

  it('stops with the changed message when the test channel changes during the wait', async () => {
    const { deps, view, answers, release } = await runToWaitingSend();
    view.rerender({
      ...deps,
      channels: [PUBLIC, { index: 1, name: '#cm-reach', secret: new Uint8Array(16).fill(7) }],
    });
    await release();
    await waitFor(() => {
      expect(view.result.current.dialog).toEqual({ kind: 'error', error: 'changed' });
    });
    expect(answers).toEqual([false]);
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });

  it('sends and records the code when nothing changes during the wait', async () => {
    const { answers, release, view } = await runToWaitingSend();
    await release();
    await waitFor(() => {
      expect(view.result.current.busy).toBe(false);
    });
    expect(answers).toEqual([true]);
    expect(view.result.current.dialog).toBeNull();
    expect(useReachCheckStore.getState().entryFor(ID, 'out:1700000000000:abc')).toMatchObject({
      sessionId: 'sess-1',
      state: 'polling',
    });
  });

  it('sends nothing when the panel is left and shown again during the wait', async () => {
    const { deps, view, answers, release } = await runToWaitingSend();
    view.rerender({ ...deps, active: false });
    view.rerender({ ...deps, active: true });
    await release();
    await waitFor(() => {
      expect(view.result.current.busy).toBe(false);
    });
    expect(answers).toEqual([false]);
    expect(view.result.current.dialog).toBeNull();
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });
});

describe('useReachCheck when the panel is left and shown again mid-flow', () => {
  async function leaveAndReturnDuringSession() {
    const created = deferred<ReachCheckResult<ReachCheckSession>>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
    });
    vi.mocked(deps.api.createSession).mockReturnValue(created.promise);
    const view = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => {
      expect(deps.api.createSession).toHaveBeenCalled();
    });
    view.rerender({ ...deps, active: false });
    view.rerender({ ...deps, active: true });
    await act(async () => {
      created.resolve({ ok: true, value: session() });
      await created.promise;
    });
    await waitFor(() => {
      expect(view.result.current.busy).toBe(false);
    });
    return { deps, view };
  }

  it('sends nothing when the panel comes back before the session answer', async () => {
    const { deps, view } = await leaveAndReturnDuringSession();
    expect(deps.sendOnChannel).not.toHaveBeenCalled();
    expect(view.result.current.dialog).toBeNull();
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });

  it('runs a new check normally after one was cancelled by leaving', async () => {
    const { deps, view } = await leaveAndReturnDuringSession();
    vi.mocked(deps.api.createSession).mockResolvedValue({ ok: true, value: session() });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalledWith('MHC-1A2B3C', 1, expect.any(Function));
    });
  });

  it('shows no message when the panel comes back before the server refuses', async () => {
    const boot = deferred<ReachCheckResult<ReachCheckServerInfo>>();
    const deps = makeDeps();
    vi.mocked(deps.api.bootstrap).mockReturnValue(boot.promise);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    rerender({ ...deps, active: false });
    rerender({ ...deps, active: true });
    await act(async () => {
      boot.resolve({ ok: false, error: 'network' });
      await boot.promise;
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
  });

  it('shows no message when the panel comes back before a request fails outright', async () => {
    let fail: (error: Error) => void = () => undefined;
    const pending = new Promise<ReachCheckResult<ReachCheckServerInfo>>((_resolve, reject) => {
      fail = reject;
    });
    const deps = makeDeps();
    vi.mocked(deps.api.bootstrap).mockReturnValue(pending);
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    rerender({ ...deps, active: false });
    rerender({ ...deps, active: true });
    await act(async () => {
      fail(new Error('ipc gone'));
      await pending.catch(() => undefined);
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
  });
});

describe('useReachCheck checks right before it writes a slot or sends', () => {
  async function runToConfirm(overrides: Partial<UseReachCheckDeps> = {}) {
    const deps = makeDeps(overrides);
    const view = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => {
      expect(view.result.current.dialog).toEqual({
        kind: 'confirm-add',
        name: '#cm-reach',
        index: 1,
      });
    });
    return { deps, view };
  }

  it('writes the confirmed slot without waiting on another key derivation', async () => {
    const { deps, view } = await runToConfirm();
    deriveGate.hold = new Promise<void>(() => undefined);
    act(() => {
      view.result.current.answer({ kind: 'confirm' });
    });
    await waitFor(() => {
      expect(deps.setChannel).toHaveBeenCalledWith(1, '#cm-reach', expect.any(Uint8Array));
    });
  });

  it('writes nothing when the panel is left right after the add is confirmed', async () => {
    const { deps, view } = await runToConfirm();
    act(() => {
      view.result.current.answer({ kind: 'confirm' });
    });
    view.rerender({ ...deps, active: false });
    await waitFor(() => {
      expect(view.result.current.busy).toBe(false);
    });
    expect(deps.setChannel).not.toHaveBeenCalled();
    expect(view.result.current.dialog).toBeNull();
  });

  it('opens no prompt when the panel is left while the first plan is worked out', async () => {
    let release: () => void = () => undefined;
    deriveGate.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deps = makeDeps();
    const callsBefore = deriveGate.calls;
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deriveGate.calls).toBeGreaterThan(callsBefore);
    });
    rerender({ ...deps, active: false });
    rerender({ ...deps, active: true });
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
    expect(deps.setChannel).not.toHaveBeenCalled();
  });

  it.each([
    // The other radio holds the right channel at the slot, so only its identity can refuse it.
    ['another radio connected', { identityId: 'meshcore:bb' }, true],
    ['the slot appeared with another key', {}, false],
  ])(
    'neither selects nor creates a session when %s while the added channel was awaited',
    async (_label, change, matchingKey) => {
      const { deps, view } = await runToConfirm();
      act(() => {
        view.result.current.answer({ kind: 'confirm' });
      });
      await waitFor(() => {
        expect(deps.setChannel).toHaveBeenCalled();
      });
      const slot = matchingKey
        ? await hashtagSource(1, '#cm-reach')
        : { index: 1, name: '#cm-reach', secret: new Uint8Array(16).fill(7) };
      view.rerender({
        ...deps,
        ...change,
        channels: [PUBLIC, slot],
        channelIndexes: [0, 1],
      });
      await waitFor(() => {
        expect(view.result.current.dialog).toEqual({ kind: 'error', error: 'changed' });
      });
      expect(deps.selectChannel).not.toHaveBeenCalled();
      expect(deps.api.createSession).not.toHaveBeenCalled();
    },
  );

  it('shows no failed send when the panel is left before the send fails', async () => {
    const failing = deferred<undefined>();
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
      sendOnChannel: vi.fn(
        async (_text: string, _index: number, stillWanted: () => Promise<boolean>) => {
          if (!(await stillWanted())) return undefined;
          return failing.promise;
        },
      ),
    });
    const { result, rerender } = renderHook((props: UseReachCheckDeps) => useReachCheck(props), {
      initialProps: deps,
    });
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalled();
    });
    rerender({ ...deps, active: false });
    rerender({ ...deps, active: true });
    await act(async () => {
      failing.resolve(undefined);
      await failing.promise;
    });
    await waitFor(() => {
      expect(result.current.busy).toBe(false);
    });
    expect(result.current.dialog).toBeNull();
  });

  it('sends nothing when the session expired during the send wait', async () => {
    const wait = deferred<undefined>();
    const answers: boolean[] = [];
    const deps = makeDeps({
      channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
      channelIndexes: [0, 1],
      sendOnChannel: vi.fn(
        async (_text: string, _index: number, stillWanted: () => Promise<boolean>) => {
          await wait.promise;
          const wanted = await stillWanted();
          answers.push(wanted);
          return wanted ? 'out:1700000000000:abc' : undefined;
        },
      ),
    });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    await waitFor(() => {
      expect(deps.sendOnChannel).toHaveBeenCalled();
    });
    const later = Date.now() + 700_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await act(async () => {
        wait.resolve(undefined);
        await wait.promise;
      });
      await waitFor(() => {
        expect(result.current.dialog).toEqual({ kind: 'error', error: 'send-failed' });
      });
    } finally {
      clock.mockRestore();
    }
    expect(answers).toEqual([false]);
    expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
  });

  it.each(['expired', 'exhausted'] as const)(
    'sends nothing for a session the server reports %s, even before its deadline',
    async (status) => {
      const answers: boolean[] = [];
      const deps = makeDeps({
        channels: [PUBLIC, await hashtagSource(1, '#cm-reach')],
        channelIndexes: [0, 1],
        sendOnChannel: vi.fn(
          async (_text: string, _index: number, stillWanted: () => Promise<boolean>) => {
            const wanted = await stillWanted();
            answers.push(wanted);
            return wanted ? 'out:1700000000000:abc' : undefined;
          },
        ),
      });
      vi.mocked(deps.api.createSession).mockResolvedValue({
        ok: true,
        value: { ...session(), status, expiresAt: Date.now() + 600_000 },
      });
      const { result } = renderHook(() => useReachCheck(deps));
      act(() => {
        result.current.run();
      });
      await waitFor(() => {
        expect(result.current.dialog).toEqual({ kind: 'error', error: 'send-failed' });
      });
      expect(answers).toEqual([false]);
      expect(Object.keys(useReachCheckStore.getState().entries)).toEqual([]);
    },
  );

  it('does not start while the panel is inactive', () => {
    const deps = makeDeps({ active: false, getServerOrigin: () => '' });
    const { result } = renderHook(() => useReachCheck(deps));
    act(() => {
      result.current.run();
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.dialog).toBeNull();
    expect(deps.api.bootstrap).not.toHaveBeenCalled();
  });
});
