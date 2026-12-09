import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';

const getStatus = vi.fn();
const proxyGet = vi.fn();
const proxyPost = vi.fn();
const fetchReticulumInterfaces = vi.fn();

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as object),
    fetchReticulumInterfaces: () => fetchReticulumInterfaces(),
  };
});

vi.stubGlobal('window', {
  electronAPI: {
    reticulum: {
      getStatus,
      proxyGet,
      proxyPost,
    },
  },
});

import {
  clearNomadImageCache,
  nomadImageCacheSizeForTests,
  setNomadImageCache,
} from '@/renderer/lib/nomad/nomadImageCache';
import {
  clearNomadPageCache,
  getNomadPageCache,
  setNomadPageCache,
} from '@/renderer/lib/nomad/nomadPageCache';

import { resetNomadEgressCacheForTests, useNomadNetworkStore } from './nomadNetworkStore';

describe('nomadNetworkStore', () => {
  beforeEach(() => {
    getStatus.mockReset();
    proxyGet.mockReset();
    proxyPost.mockReset();
    fetchReticulumInterfaces.mockReset();
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    resetNomadEgressCacheForTests();
    clearNomadImageCache();
    useNomadNetworkStore.setState({
      nodes: new Map(),
      lastRefreshAt: null,
      nomadApiAvailable: true,
    });
  });

  it('refreshFromSidecar maps nodes from sidecar', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyGet.mockResolvedValue({
      nodes: [
        {
          destination_hash: 'ABC',
          display_name: 'Forum',
          favorited: true,
        },
      ],
    });

    await useNomadNetworkStore.getState().refreshFromSidecar();

    const node = useNomadNetworkStore.getState().getNode('abc');
    expect(node?.display_name).toBe('Forum');
    expect(node?.favorited).toBe(true);
    expect(useNomadNetworkStore.getState().lastRefreshAt).not.toBeNull();
  });

  it('refreshFromSidecar skips proxy when sidecar is not running', async () => {
    getStatus.mockResolvedValue({ running: false, port: 0, pid: null });
    await useNomadNetworkStore.getState().refreshFromSidecar();
    expect(proxyGet).not.toHaveBeenCalled();
  });

  it('refreshFromSidecar marks nomad API unavailable on 404', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyGet.mockRejectedValue(new Error('sidecar GET /api/v1/nomadnetwork/nodes failed: 404'));
    await useNomadNetworkStore.getState().refreshFromSidecar();
    expect(useNomadNetworkStore.getState().nomadApiAvailable).toBe(false);
  });

  it('toggleFavorite posts and patches local state', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Forum',
            favorited: false,
          },
        ],
      ]),
    });
    proxyPost.mockResolvedValue({ ok: true });

    await useNomadNetworkStore.getState().toggleFavorite('abc', true);

    expect(proxyPost).toHaveBeenCalledWith('/api/v1/nomadnetwork/nodes/favorite', {
      destination_hash: 'abc',
      favorited: true,
    });
    expect(useNomadNetworkStore.getState().getNode('abc')?.favorited).toBe(true);
  });

  it('toggleFavorite inserts a placeholder row for an unknown node', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValue({ ok: true });

    const saved = await useNomadNetworkStore
      .getState()
      .toggleFavorite('53819F99223ED8A5676B5900D285EB3F', true);

    expect(saved).toBe(true);
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/nomadnetwork/nodes/favorite', {
      destination_hash: '53819f99223ed8a5676b5900d285eb3f',
      favorited: true,
    });
    const node = useNomadNetworkStore.getState().getNode('53819f99223ed8a5676b5900d285eb3f');
    expect(node).toMatchObject({
      destination_hash: '53819f99223ed8a5676b5900d285eb3f',
      display_name: null,
      favorited: true,
      identify: false,
      status: 'unknown',
    });
  });

  it('toggleFavorite reverts and returns false when the sidecar rejects', async () => {
    mockConsoleWarn();
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useNomadNetworkStore.setState({
      nodes: new Map([
        ['abc', { destination_hash: 'abc', display_name: 'Forum', favorited: false }],
      ]),
    });
    proxyPost.mockResolvedValue({ ok: false, error: 'disk_full' });

    expect(await useNomadNetworkStore.getState().toggleFavorite('abc', true)).toBe(false);
    expect(useNomadNetworkStore.getState().getNode('abc')?.favorited).toBe(false);

    expect(await useNomadNetworkStore.getState().toggleFavorite('def', true)).toBe(false);
    expect(useNomadNetworkStore.getState().getNode('def')).toBeUndefined();
  });

  it('toggleFavorite returns false without posting when the sidecar is stopped', async () => {
    mockConsoleWarn();
    getStatus.mockResolvedValue({ running: false, port: 0, pid: null });

    expect(await useNomadNetworkStore.getState().toggleFavorite('abc', true)).toBe(false);
    expect(proxyPost).not.toHaveBeenCalled();
    expect(useNomadNetworkStore.getState().getNode('abc')).toBeUndefined();
  });

  it('toggleFavorite off for an unknown node does not insert a row', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValue({ ok: true });

    expect(await useNomadNetworkStore.getState().toggleFavorite('abc', false)).toBe(true);
    expect(useNomadNetworkStore.getState().nodes.size).toBe(0);
  });

  it('setIdentify on an unknown node inserts a placeholder; failure removes it', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: true });

    expect(await useNomadNetworkStore.getState().setIdentify('abc', true)).toBe(true);
    expect(useNomadNetworkStore.getState().getNode('abc')).toMatchObject({
      identify: true,
      favorited: false,
    });

    mockConsoleWarn();
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'disk_full' });
    expect(await useNomadNetworkStore.getState().setIdentify('def', true)).toBe(false);
    expect(useNomadNetworkStore.getState().getNode('def')).toBeUndefined();
  });

  it('does not cache network egress when interfaces list is empty', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ type: 'rnode', enabled: true }]);
    proxyGet.mockResolvedValue({ ok: true, content: 'page body', content_type: 'micron' });

    await useNomadNetworkStore.getState().fetchNomadPage('abc', '/page/index.mu');
    await useNomadNetworkStore.getState().fetchNomadPage('abc', '/page/index.mu');

    expect(fetchReticulumInterfaces).toHaveBeenCalledTimes(2);
    expect(proxyGet).toHaveBeenLastCalledWith(
      '/api/v1/nomadnetwork/page/abc?path=%2Fpage%2Findex.mu',
    );
  });

  it('fetchNomadPage requests page path without unused hops/egress query params', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'rnode', enabled: true }]);
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Forum',
            favorited: false,
            hops: 3,
          },
        ],
      ]),
    });
    proxyGet.mockResolvedValue({ ok: true, content: 'page body', content_type: 'micron' });

    const res = await useNomadNetworkStore.getState().fetchNomadPage('abc', '/page/index.mu');

    expect(proxyGet).toHaveBeenCalledWith('/api/v1/nomadnetwork/page/abc?path=%2Fpage%2Findex.mu');
    expect(res).toEqual({ ok: true, content: 'page body', content_type: 'micron' });
  });

  it('fetchNomadPage includes force_path_refresh when requested', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    proxyGet.mockResolvedValue({ ok: true, content: 'page body', content_type: 'micron' });

    await useNomadNetworkStore
      .getState()
      .fetchNomadPage('abc', '/page/index.mu', undefined, { forcePathRefresh: true });

    expect(proxyGet).toHaveBeenCalledWith(
      '/api/v1/nomadnetwork/page/abc?path=%2Fpage%2Findex.mu&force_path_refresh=true',
    );
  });

  it('fetchNomadFile requests file path without unused hops/egress query params', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Forum',
            favorited: false,
            hops: 2,
          },
        ],
      ]),
    });
    proxyGet.mockResolvedValue({
      ok: true,
      file_name: 'readme.txt',
      content_base64: 'aGVsbG8=',
    });

    const res = await useNomadNetworkStore.getState().fetchNomadFile('abc', '/file/readme.txt');

    expect(proxyGet).toHaveBeenCalledWith(
      '/api/v1/nomadnetwork/file/abc?path=%2Ffile%2Freadme.txt',
    );
    expect(res).toEqual({ ok: true, file_name: 'readme.txt', content_base64: 'aGVsbG8=' });
  });

  it('fetchNomadMedia requests /media API with media path', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Forum',
            favorited: false,
            hops: 2,
          },
        ],
      ]),
    });
    proxyGet.mockResolvedValue({
      ok: true,
      file_name: 'demo.webp',
      content_base64: 'aGVsbG8=',
    });

    const res = await useNomadNetworkStore.getState().fetchNomadMedia('abc', '/media/demo.webp');

    expect(proxyGet).toHaveBeenCalledWith(
      '/api/v1/nomadnetwork/media/abc?path=%2Fmedia%2Fdemo.webp',
    );
    expect(res).toEqual({ ok: true, file_name: 'demo.webp', content_base64: 'aGVsbG8=' });
    expect(nomadImageCacheSizeForTests()).toBe(1);
  });

  it('fetchNomadMedia returns cached media without a second proxyGet', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    proxyGet.mockResolvedValue({
      ok: true,
      file_name: 'demo.webp',
      content_base64: 'aGVsbG8=',
    });

    const first = await useNomadNetworkStore.getState().fetchNomadMedia('abc', '/media/demo.webp');
    expect(first).toEqual({ ok: true, file_name: 'demo.webp', content_base64: 'aGVsbG8=' });
    expect(proxyGet).toHaveBeenCalledTimes(1);

    const second = await useNomadNetworkStore.getState().fetchNomadMedia('abc', '/media/demo.webp');
    expect(second).toEqual({ ok: true, file_name: 'demo.webp', content_base64: 'aGVsbG8=' });
    expect(proxyGet).toHaveBeenCalledTimes(1);
  });

  it('fetchNomadMedia bypasses image cache when forcePathRefresh is set', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    proxyGet.mockResolvedValue({
      ok: true,
      file_name: 'fresh.webp',
      content_base64: 'ZnJlc2g=',
    });

    setNomadImageCache(
      { hash: 'abc', mediaPath: '/media/demo.webp' },
      { content_base64: 'aGVsbG8=', file_name: 'demo.webp' },
    );

    const res = await useNomadNetworkStore
      .getState()
      .fetchNomadMedia('abc', '/media/demo.webp', { forcePathRefresh: true });

    expect(proxyGet).toHaveBeenCalledWith(
      '/api/v1/nomadnetwork/media/abc?path=%2Fmedia%2Fdemo.webp&force_path_refresh=true',
    );
    expect(res).toEqual({ ok: true, file_name: 'fresh.webp', content_base64: 'ZnJlc2g=' });
  });

  it('fetchNomadMedia hits the network again after clearNomadImageCache', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    proxyGet.mockResolvedValue({
      ok: true,
      file_name: 'demo.webp',
      content_base64: 'aGVsbG8=',
    });

    await useNomadNetworkStore.getState().fetchNomadMedia('abc', '/media/demo.webp');
    expect(proxyGet).toHaveBeenCalledTimes(1);

    clearNomadImageCache();
    expect(nomadImageCacheSizeForTests()).toBe(0);

    const res = await useNomadNetworkStore.getState().fetchNomadMedia('abc', '/media/demo.webp');
    expect(res).toEqual({ ok: true, file_name: 'demo.webp', content_base64: 'aGVsbG8=' });
    expect(proxyGet).toHaveBeenCalledTimes(2);
  });

  it('does not repopulate image cache when cleared during an in-flight fetch', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    let resolveProxy: ((value: unknown) => void) | undefined;
    proxyGet.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProxy = resolve;
        }),
    );

    const pending = useNomadNetworkStore.getState().fetchNomadMedia('abc', '/media/demo.webp');
    await vi.waitFor(() => {
      expect(proxyGet).toHaveBeenCalledTimes(1);
    });

    clearNomadImageCache();
    expect(nomadImageCacheSizeForTests()).toBe(0);

    resolveProxy?.({
      ok: true,
      file_name: 'demo.webp',
      content_base64: 'aGVsbG8=',
    });
    const res = await pending;
    expect(res).toEqual({ ok: true, file_name: 'demo.webp', content_base64: 'aGVsbG8=' });
    expect(nomadImageCacheSizeForTests()).toBe(0);
  });

  it('logs failure warning with link budget when page fetch returns ok:false', async () => {
    const { spy, restore } = mockConsoleWarn();
    try {
      getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
      fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
      proxyGet.mockResolvedValue({
        ok: false,
        error: 'link_timeout',
        egress: 'tcp',
        path_hops: 1,
        link_hops: 3,
        proof_budget_secs: 45,
        timeout_secs: 45,
        force_path_ok: true,
        path_ensure_kind: 'rediscovered',
        elapsed_ms: 18250,
        raw_error: 'timed out waiting for link proof',
        tried_interfaces: ['TTP_TCP', 'Local Transport Pi'],
        failover_rounds: 1,
        iface: 'Local Transport Pi',
      });

      const res = await useNomadNetworkStore
        .getState()
        .fetchNomadPage('abcdef12', '/page/index.mu');

      expect(res).toMatchObject({ ok: false, error: 'link_timeout', link_hops: 3 });
      const messages = spy.mock.calls
        .map((c) => c[0])
        .filter((m): m is string => typeof m === 'string');
      const failed = messages.find((m) => m.includes('[nomadNetworkStore] page fetch failed'));
      expect(failed).toBeTruthy();
      expect(failed).toContain('error=link_timeout');
      expect(failed).toContain('hash=abcdef12');
      expect(failed).toContain('link_hops=3');
      expect(failed).toContain('proof_budget_secs=45');
      expect(failed).toContain('timeout_secs=45');
      expect(failed).toContain('force_path_ok=true');
      expect(failed).toContain('path_ensure=rediscovered');
      expect(failed).toContain('elapsed_ms=18250');
      expect(failed).toContain('tried_interfaces=TTP_TCP,Local Transport Pi');
      expect(failed).toContain('failover_rounds=1');
      expect(failed).toContain('iface=Local Transport Pi');
      expect(failed).toContain('raw=timed out waiting for link proof');
    } finally {
      restore();
    }
  });

  it('sanitizes newlines in tried_interfaces and iface before logging', async () => {
    const { spy, restore } = mockConsoleWarn();
    try {
      getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
      fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
      proxyGet.mockResolvedValue({
        ok: false,
        error: 'link_timeout',
        tried_interfaces: ['TTP\nTCP', 'Local\r\nPi'],
        iface: 'Local\nPi',
      });

      await useNomadNetworkStore.getState().fetchNomadPage('abcdef12', '/page/index.mu');
      const messages = spy.mock.calls
        .map((c) => c[0])
        .filter((m): m is string => typeof m === 'string');
      const failed = messages.find((m) => m.includes('[nomadNetworkStore] page fetch failed'));
      expect(failed).toBeTruthy();
      expect(failed).toContain('tried_interfaces=TTP TCP,Local Pi');
      expect(failed).toContain('iface=Local Pi');
      expect(failed).not.toMatch(/tried_interfaces=[^\s]*\n/);
    } finally {
      restore();
    }
  });

  it('logs a warning when file fetch returns ok:false', async () => {
    const { spy, restore } = mockConsoleWarn();
    try {
      getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
      fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
      proxyGet.mockResolvedValue({ ok: false, error: 'path_timeout' });

      const res = await useNomadNetworkStore
        .getState()
        .fetchNomadFile('abcdef12', '/file/readme.txt');

      expect(res).toEqual({ ok: false, error: 'path_timeout' });
      const messages = spy.mock.calls
        .map((c) => c[0])
        .filter((m): m is string => typeof m === 'string');
      const failed = messages.find((m) => m.includes('[nomadNetworkStore] file fetch failed'));
      expect(failed).toBeTruthy();
      expect(failed).toContain('error=path_timeout');
    } finally {
      restore();
    }
  });

  describe('identify', () => {
    const HASH = 'abcdef0123456789abcdef0123456789';
    const OTHER = '0123456789abcdef0123456789abcdef';

    function seedNodes(identify: Record<string, boolean>): void {
      useNomadNetworkStore.setState({
        nodes: new Map(
          Object.entries(identify).map(([hash, on]) => [
            hash,
            { destination_hash: hash, display_name: hash.slice(0, 4), identify: on },
          ]),
        ),
      });
    }

    function lastProxyGetUrl(): string {
      return String(proxyGet.mock.calls.at(-1)?.[0] ?? '');
    }

    beforeEach(() => {
      getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
      proxyGet.mockResolvedValue({ ok: true, content: 'x', content_base64: 'eA==' });
      clearNomadPageCache();
    });

    it.each(['page', 'file', 'media'] as const)(
      'omits identify for anonymous %s fetches and sends it when the node identifies',
      async (kind) => {
        const store = useNomadNetworkStore.getState();
        const fetchKind = async (): Promise<unknown> => {
          if (kind === 'page') return store.fetchNomadPage(HASH, '/page/index.mu');
          if (kind === 'file') return store.fetchNomadFile(HASH, '/file/a.txt');
          clearNomadImageCache();
          return store.fetchNomadMedia(HASH, '/media/a.webp');
        };
        seedNodes({ [HASH]: false });
        await fetchKind();
        expect(lastProxyGetUrl()).toContain(`/api/v1/nomadnetwork/${kind}/`);
        expect(lastProxyGetUrl()).not.toContain('identify=');

        seedNodes({ [HASH]: true });
        await fetchKind();
        expect(lastProxyGetUrl()).toContain('identify=true');
      },
    );

    it('explicit identify option overrides the saved choice', async () => {
      seedNodes({ [HASH]: true });
      await useNomadNetworkStore
        .getState()
        .fetchNomadPage(HASH, '/page/index.mu', undefined, { identify: false });
      expect(lastProxyGetUrl()).not.toContain('identify=');
    });

    it('setIdentify updates first, clears only that node caches, and posts', async () => {
      seedNodes({ [HASH]: false, [OTHER]: false });
      setNomadPageCache({ hash: HASH, path: '/page/index.mu' }, { content: 'a' });
      setNomadPageCache({ hash: OTHER, path: '/page/index.mu' }, { content: 'b' });
      setNomadImageCache({ hash: HASH, mediaPath: '/media/a.webp' }, { content_base64: 'QQ==' });
      let resolvePost: (v: unknown) => void = () => {};
      proxyPost.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePost = resolve;
          }),
      );

      const pending = useNomadNetworkStore.getState().setIdentify(HASH.toUpperCase(), true);
      expect(useNomadNetworkStore.getState().getNode(HASH)?.identify).toBe(true);
      expect(getNomadPageCache({ hash: HASH, path: '/page/index.mu' })).toBeUndefined();
      expect(getNomadPageCache({ hash: OTHER, path: '/page/index.mu' })?.content).toBe('b');
      expect(nomadImageCacheSizeForTests()).toBe(0);

      await vi.waitFor(() => {
        expect(proxyPost).toHaveBeenCalledWith('/api/v1/nomadnetwork/nodes/identify', {
          destination_hash: HASH,
          identify: true,
        });
      });
      resolvePost({ ok: true });
      await expect(pending).resolves.toBe(true);
      expect(useNomadNetworkStore.getState().getNode(HASH)?.identify).toBe(true);
    });

    it('setIdentify reverts and warns when the sidecar rejects', async () => {
      const { spy, restore } = mockConsoleWarn();
      try {
        seedNodes({ [HASH]: false });
        proxyPost.mockResolvedValue({ ok: false, error: 'save_failed' });
        await expect(useNomadNetworkStore.getState().setIdentify(HASH, true)).resolves.toBe(false);
        expect(useNomadNetworkStore.getState().getNode(HASH)?.identify).toBe(false);
        expect(
          spy.mock.calls.some((c) => String(c[0]).includes('[nomadNetworkStore] identify')),
        ).toBe(true);
      } finally {
        restore();
      }
    });

    it('clearAllIdentify clears affected nodes only and refreshes', async () => {
      seedNodes({ [HASH]: true, [OTHER]: false });
      setNomadPageCache({ hash: HASH, path: '/page/index.mu' }, { content: 'a' });
      setNomadPageCache({ hash: OTHER, path: '/page/index.mu' }, { content: 'b' });
      proxyPost.mockResolvedValue({ ok: true, cleared: 1 });
      proxyGet.mockResolvedValue({
        nodes: [
          { destination_hash: HASH, identify: false },
          { destination_hash: OTHER, identify: false },
        ],
      });

      await expect(useNomadNetworkStore.getState().clearAllIdentify()).resolves.toBe(1);

      expect(proxyPost).toHaveBeenCalledWith('/api/v1/nomadnetwork/nodes/identify/clear', {});
      expect(useNomadNetworkStore.getState().getNode(HASH)?.identify).toBe(false);
      expect(getNomadPageCache({ hash: HASH, path: '/page/index.mu' })).toBeUndefined();
      expect(getNomadPageCache({ hash: OTHER, path: '/page/index.mu' })?.content).toBe('b');
    });

    it('clearAllIdentify reverts on failure', async () => {
      const { restore } = mockConsoleWarn();
      try {
        seedNodes({ [HASH]: true, [OTHER]: false });
        proxyPost.mockRejectedValue(new Error('boom'));
        await expect(useNomadNetworkStore.getState().clearAllIdentify()).resolves.toBeNull();
        expect(useNomadNetworkStore.getState().getNode(HASH)?.identify).toBe(true);
        expect(useNomadNetworkStore.getState().getNode(OTHER)?.identify).toBe(false);
      } finally {
        restore();
      }
    });
  });

  it('RET-37: UTF-8 encodes non-Latin1 and accented Unicode requestData without crashing btoa', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    fetchReticulumInterfaces.mockResolvedValue([{ type: 'tcp', enabled: true }]);
    proxyGet.mockResolvedValue({ ok: true, content: 'ok', content_type: 'micron' });

    const payload = {
      field_name: 'café',
      field_note: '日本語 🚀',
    };
    const res = await useNomadNetworkStore
      .getState()
      .fetchNomadPage('abc', '/page/form.mu', payload);

    expect(res.ok).toBe(true);
    const calledPath = proxyGet.mock.calls[0]?.[0] as string;
    const url = new URL(`http://localhost${calledPath}`);
    const dataB64 = url.searchParams.get('data');
    expect(dataB64).toBeTruthy();
    const decodedBytes = Uint8Array.from(atob(dataB64!), (c) => c.charCodeAt(0));
    const decodedJson = JSON.parse(new TextDecoder().decode(decodedBytes)) as Record<
      string,
      string
    >;
    expect(decodedJson).toEqual(payload);
  });
});
