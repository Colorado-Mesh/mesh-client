import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  hydrateRrcHubNicks,
  resetRrcNickCacheHydrationForTests,
} from '@/renderer/lib/rrcNickCacheHydrate';
import { MAX_RRC_NICK_HUBS } from '@/renderer/lib/sessionMemoryCaps';
import { selectRrcFocusedHubNicks, useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';

const HUB = 'a'.repeat(32);

describe('hydrateRrcHubNicks', () => {
  beforeEach(() => {
    resetRrcNickCacheHydrationForTests();
    useRrcSessionStore.getState().clearSession();
    useRrcSessionStore.setState({ nicksByHub: new Map(), focusedHubHash: HUB });
    vi.mocked(window.electronAPI.db.listRrcNicks).mockReset();
    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValue([]);
  });

  it('seeds the store once per hub and skips malformed rows', async () => {
    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValue([
      { identity_hash: 'C'.repeat(32), nickname: 'Alice', last_seen: 2 },
      { identity_hash: 'nick:bob', nickname: 'Bob', last_seen: 1 },
      { identity_hash: 'd'.repeat(32), nickname: '  ', last_seen: 1 },
    ]);

    await hydrateRrcHubNicks(HUB);
    expect(selectRrcFocusedHubNicks(useRrcSessionStore.getState())).toEqual([
      { hash: 'c'.repeat(32), nickname: 'Alice' },
    ]);

    await hydrateRrcHubNicks(HUB);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(1);
  });

  it('keeps a live sighting when the cached row disagrees', async () => {
    const peer = 'c'.repeat(32);
    useRrcSessionStore.getState().learnHubNicks(HUB, [{ hash: peer, nickname: 'NewNick' }]);
    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValue([
      { identity_hash: peer, nickname: 'OldNick', last_seen: 1 },
    ]);

    await hydrateRrcHubNicks(HUB);
    expect(selectRrcFocusedHubNicks(useRrcSessionStore.getState())).toEqual([
      { hash: peer, nickname: 'NewNick' },
    ]);
  });

  it('allows a retry after a failed load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(window.electronAPI.db.listRrcNicks).mockRejectedValueOnce(new Error('db down'));
    await hydrateRrcHubNicks(HUB);
    await hydrateRrcHubNicks(HUB);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(2);
  });

  it('reloads nick caches for hubs revisited after clearSession', async () => {
    await hydrateRrcHubNicks(HUB);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(1);
    useRrcSessionStore.getState().clearSession();
    await hydrateRrcHubNicks(HUB);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(2);
  });

  it('ignores a load resolving after clearSession and allows fresh hydration', async () => {
    type Rows = Awaited<ReturnType<typeof window.electronAPI.db.listRrcNicks>>;
    let resolveStale!: (rows: Rows) => void;
    vi.mocked(window.electronAPI.db.listRrcNicks).mockImplementationOnce(
      () =>
        new Promise<Rows>((resolve) => {
          resolveStale = resolve;
        }),
    );
    const staleLoad = hydrateRrcHubNicks(HUB);
    useRrcSessionStore.getState().clearSession();
    resolveStale([{ identity_hash: 'c'.repeat(32), nickname: 'Stale', last_seen: 1 }]);
    await staleLoad;
    expect(useRrcSessionStore.getState().nicksByHub.has(HUB)).toBe(false);

    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValueOnce([
      { identity_hash: 'd'.repeat(32), nickname: 'Fresh', last_seen: 2 },
    ]);
    await hydrateRrcHubNicks(HUB);
    expect(useRrcSessionStore.getState().nicksByHub.get(HUB)).toEqual([
      { hash: 'd'.repeat(32), nickname: 'Fresh' },
    ]);
  });

  it('does not let a stale failure clear a newer in-flight hydration marker', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    type Rows = Awaited<ReturnType<typeof window.electronAPI.db.listRrcNicks>>;
    let rejectStale!: (reason?: unknown) => void;
    let resolveFresh!: (rows: Rows) => void;
    vi.mocked(window.electronAPI.db.listRrcNicks)
      .mockImplementationOnce(
        () =>
          new Promise<Rows>((_resolve, reject) => {
            rejectStale = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Rows>((resolve) => {
            resolveFresh = resolve;
          }),
      );
    const first = hydrateRrcHubNicks(HUB);
    useRrcSessionStore.getState().clearSession();
    const second = hydrateRrcHubNicks(HUB);
    rejectStale(new Error('old failure'));
    await first;
    await hydrateRrcHubNicks(HUB);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(2);

    resolveFresh([{ identity_hash: 'e'.repeat(32), nickname: 'New', last_seen: 3 }]);
    await second;
    expect(useRrcSessionStore.getState().nicksByHub.get(HUB)).toEqual([
      { hash: 'e'.repeat(32), nickname: 'New' },
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('reloads a hub after its nicklist cache bucket is evicted', async () => {
    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValue([
      { identity_hash: 'c'.repeat(32), nickname: 'Alice', last_seen: 1 },
    ]);
    const evictedHub = 'b'.repeat(32);
    await hydrateRrcHubNicks(evictedHub);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(1);
    for (let i = 0; i < MAX_RRC_NICK_HUBS; i += 1) {
      const hub = (i + 1).toString(16).padStart(32, 'a');
      useRrcSessionStore
        .getState()
        .learnHubNicks(hub, [{ hash: 'd'.repeat(32), nickname: `nick${i}` }]);
    }
    expect(useRrcSessionStore.getState().nicksByHub.has(evictedHub)).toBe(false);
    await hydrateRrcHubNicks(evictedHub);
    expect(window.electronAPI.db.listRrcNicks).toHaveBeenCalledTimes(2);
  });
});

describe('learnHubNicks', () => {
  beforeEach(() => {
    useRrcSessionStore.getState().clearSession();
    useRrcSessionStore.setState({ nicksByHub: new Map(), focusedHubHash: HUB });
    vi.mocked(window.electronAPI.db.upsertRrcNick).mockClear();
  });

  it('persists new sightings and ignores placeholders and synthetic keys', () => {
    const peer = 'c'.repeat(32);
    useRrcSessionStore.getState().learnHubNicks(HUB, [
      { hash: peer, nickname: 'Alice' },
      { hash: 'nick:bob', nickname: 'Bob' },
      { hash: 'd'.repeat(32), nickname: 'anonymous' },
    ]);
    expect(selectRrcFocusedHubNicks(useRrcSessionStore.getState())).toEqual([
      { hash: peer, nickname: 'Alice' },
    ]);
    expect(window.electronAPI.db.upsertRrcNick).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.upsertRrcNick).toHaveBeenCalledWith(
      expect.objectContaining({ hub_hash: HUB, identity_hash: peer, nickname: 'Alice' }),
    );
  });

  it('does not re-persist an unchanged nick', () => {
    const peer = 'c'.repeat(32);
    const nicks = [{ hash: peer, nickname: 'Alice' }];
    useRrcSessionStore.getState().learnHubNicks(HUB, nicks);
    useRrcSessionStore.getState().learnHubNicks(HUB, nicks);
    expect(window.electronAPI.db.upsertRrcNick).toHaveBeenCalledTimes(1);
  });

  it('records nicks seen in a roster snapshot', () => {
    const peer = 'c'.repeat(32);
    useRrcSessionStore.getState().applyStatus('active', HUB, 'Hub');
    useRrcSessionStore.getState().roomJoined('general', [
      { identity_hash: peer, nickname: 'Alice' },
      { identity_hash: 'd'.repeat(32), nickname: null },
    ]);
    expect(selectRrcFocusedHubNicks(useRrcSessionStore.getState())).toEqual([
      { hash: peer, nickname: 'Alice' },
    ]);
  });
});
