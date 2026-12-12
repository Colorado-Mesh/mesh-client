import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getStatus = vi.fn();
const proxyGet = vi.fn();
const proxyPost = vi.fn();
const proxyPut = vi.fn();
const proxyDelete = vi.fn();

import { DEFAULT_PN_HOSTING_POLICY } from '@/shared/pnHostingPolicy';
import { RETICULUM_PROPAGATION_AUTO_SYNC_DEFAULT_SEC } from '@/shared/reticulumPropagationAutoSync';

vi.stubGlobal('window', {
  electronAPI: {
    reticulum: {
      getStatus,
      proxyGet,
      proxyPost,
      proxyPut,
      proxyDelete,
    },
  },
});

import {
  RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY,
  useReticulumPropagationStore,
} from './reticulumPropagationStore';

describe('reticulumPropagationStore', () => {
  beforeEach(() => {
    getStatus.mockReset();
    proxyGet.mockReset();
    proxyPost.mockReset();
    proxyPut.mockReset();
    proxyDelete.mockReset();
    useReticulumPropagationStore.setState({
      nodes: [],
      discovered: [],
      autoBlacklist: [],
      preferredId: null,
      autoSyncIntervalSec: RETICULUM_PROPAGATION_AUTO_SYNC_DEFAULT_SEC,
      hostingPolicy: { ...DEFAULT_PN_HOSTING_POLICY },
      sync: { active: false, progress: 0, message: null },
      lastSyncError: null,
      lastAddError: null,
      lastHostingPolicyError: null,
      lastRefreshedAt: null,
      lastPropagationSyncAt: null,
      lastPropagationSyncAttemptAt: null,
      activePropagationSyncAttemptAt: null,
      syncTargetId: null,
      chatNoticeDismissed: false,
    });
  });

  it('refreshFromSidecar sets nodes and preferred id', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyGet
      .mockResolvedValueOnce({
        propagation: [{ id: 'p1', name: 'Node', enabled: true, status: 'ok' }],
        propagation_auto_blacklist: ['AA'.repeat(16)],
        preferred_id: 'p1',
        auto_sync_interval_sec: 120,
      })
      .mockResolvedValueOnce({
        discovered: [
          {
            destination_hash: 'deadbeefbadfceeae39c1aceb911e205',
            display_name: 'Ratspeak',
            hops: 2,
            node_state: true,
            peering_cost: 18,
          },
        ],
      });

    await useReticulumPropagationStore.getState().refreshFromSidecar();

    expect(useReticulumPropagationStore.getState().nodes).toHaveLength(1);
    expect(useReticulumPropagationStore.getState().preferredId).toBe('p1');
    expect(useReticulumPropagationStore.getState().autoSyncIntervalSec).toBe(120);
    expect(useReticulumPropagationStore.getState().autoBlacklist).toEqual(['aa'.repeat(16)]);
    expect(useReticulumPropagationStore.getState().lastRefreshedAt).toBeTypeOf('number');
    expect(useReticulumPropagationStore.getState().discovered).toHaveLength(1);
  });

  it('addFromDiscovered promotes and optionally prefers', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({
      discovered: [
        {
          destination_hash: 'aabbccddeeff00112233445566778899',
          display_name: 'Heard PN',
          hops: 1,
          node_state: true,
          peering_cost: 0,
        },
      ],
    });
    proxyPost.mockResolvedValue({ ok: true });
    proxyGet.mockResolvedValue({
      propagation: [
        {
          id: 'pn-aabbccdd',
          name: 'Heard PN',
          enabled: true,
          status: 'known',
          destination_hash: 'aabbccddeeff00112233445566778899',
        },
      ],
      preferred_id: 'pn-aabbccdd',
    });

    await expect(
      useReticulumPropagationStore
        .getState()
        .addFromDiscovered('aabbccddeeff00112233445566778899', { prefer: true }),
    ).resolves.toBe(true);

    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/add', {
      destination_hash: 'aabbccddeeff00112233445566778899',
      name: 'Heard PN',
    });
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/pn-aabbccdd/preferred', {});
  });

  it('addFromDiscovered with prefer returns false when Preferred POST fails', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({
      discovered: [
        {
          destination_hash: 'aabbccddeeff00112233445566778899',
          display_name: 'Heard PN',
          hops: 1,
          node_state: true,
          peering_cost: 0,
        },
      ],
    });
    proxyPost
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'not_ready' });
    proxyGet.mockResolvedValue({
      propagation: [
        {
          id: 'pn-aabbccdd',
          name: 'Heard PN',
          enabled: true,
          status: 'known',
          destination_hash: 'aabbccddeeff00112233445566778899',
        },
      ],
      preferred_id: null,
    });

    await expect(
      useReticulumPropagationStore
        .getState()
        .addFromDiscovered('aabbccddeeff00112233445566778899', { prefer: true }),
    ).resolves.toBe(false);
  });

  it('refreshFromSidecar skips when sidecar is down', async () => {
    getStatus.mockResolvedValue({ running: false, port: 0, pid: null });
    await useReticulumPropagationStore.getState().refreshFromSidecar();
    expect(proxyGet).not.toHaveBeenCalled();
  });

  it('setAutoSyncIntervalOnSidecar persists interval', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: true });

    await expect(
      useReticulumPropagationStore.getState().setAutoSyncIntervalOnSidecar(1800),
    ).resolves.toBe(true);

    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/auto-sync-interval', {
      interval_sec: 1800,
    });
    expect(useReticulumPropagationStore.getState().autoSyncIntervalSec).toBe(1800);
  });

  it('setModeOnSidecar posts the propagation mode', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: true });

    await expect(useReticulumPropagationStore.getState().setModeOnSidecar('off')).resolves.toBe(
      true,
    );
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/mode', { mode: 'off' });
  });

  it('setModeOnSidecar reports failure without throwing', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockRejectedValueOnce(new Error('sidecar down'));

    await expect(useReticulumPropagationStore.getState().setModeOnSidecar('auto')).resolves.toBe(
      false,
    );
  });

  it('startSync and cancelSync update sync state', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({ preferredId: 'p1' });
    proxyPost.mockResolvedValueOnce({ ok: true });
    await expect(useReticulumPropagationStore.getState().startSync()).resolves.toBe('accepted');
    expect(useReticulumPropagationStore.getState().sync.active).toBe(true);
    expect(useReticulumPropagationStore.getState().lastPropagationSyncAttemptAt).toBeTypeOf(
      'number',
    );

    proxyPost.mockResolvedValueOnce({ ok: true });
    await expect(useReticulumPropagationStore.getState().cancelSync()).resolves.toBe(true);
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBe(
      'reticulumPropagation.syncCancelled',
    );
  });

  it('startSync records the target each attempt so progress and errors can name it', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_IDENTITY_UNKNOWN' });
    await expect(useReticulumPropagationStore.getState().startSync('pn-aabb')).resolves.toBe(
      'failed',
    );
    // Kept past the failure so the error can be attributed to the node it came from.
    expect(useReticulumPropagationStore.getState().syncTargetId).toBe('pn-aabb');

    proxyPost.mockResolvedValueOnce({ ok: true });
    await expect(useReticulumPropagationStore.getState().startSync('local-prop')).resolves.toBe(
      'accepted',
    );
    expect(useReticulumPropagationStore.getState().syncTargetId).toBe('local-prop');
  });

  it('cancelSync keeps a prior sidecar establish failure over timeout reason', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: true });
    useReticulumPropagationStore.setState({
      sync: { active: true, progress: 10, message: null },
      lastSyncError: 'reticulumPropagation.syncEstablishNoLinkProof',
    });
    await expect(
      useReticulumPropagationStore
        .getState()
        .cancelSync({ reasonKey: 'reticulumPropagation.syncTimedOut' }),
    ).resolves.toBe(true);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBe(
      'reticulumPropagation.syncEstablishNoLinkProof',
    );
  });

  it('cancelSync preserves sidecar cancel error payload', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_IDENTITY_UNKNOWN' });
    useReticulumPropagationStore.setState({
      sync: { active: true, progress: 40, message: null },
      lastSyncError: null,
      activePropagationSyncAttemptAt: 9_001,
    });
    await expect(useReticulumPropagationStore.getState().cancelSync()).resolves.toBe(false);
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBe(
      'reticulumPropagation.syncIdentityUnknown',
    );
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBeNull();
  });

  it('cancelSync clears active sync when proxyPost fails', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockRejectedValueOnce(new Error('proxy down'));
    useReticulumPropagationStore.setState({
      sync: { active: true, progress: 25, message: null },
      lastSyncError: null,
    });
    await expect(useReticulumPropagationStore.getState().cancelSync()).resolves.toBe(false);
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBe(
      'reticulumPropagation.syncCancelled',
    );
  });

  it('refreshFromSidecar clears phantom activePropagationSyncAttemptAt', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({
      activePropagationSyncAttemptAt: 12_345,
      lastPropagationSyncAttemptAt: 12_345,
    });
    proxyGet
      .mockResolvedValueOnce({
        propagation: [],
        preferred_id: null,
        last_propagation_sync_at: 1_700_000_000,
      })
      .mockResolvedValueOnce({ discovered: [] });

    await useReticulumPropagationStore.getState().refreshFromSidecar();

    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBeNull();
    expect(useReticulumPropagationStore.getState().lastPropagationSyncAt).toBe(
      1_700_000_000 * 1000,
    );
  });

  it('refreshFromSidecar clamps future last_propagation_sync_at to now', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    const before = Date.now();
    const futureSec = Math.floor(before / 1000) + 60 * 60 * 24 * 365;
    proxyGet
      .mockResolvedValueOnce({
        propagation: [],
        preferred_id: null,
        last_propagation_sync_at: futureSec,
      })
      .mockResolvedValueOnce({ discovered: [] });

    await useReticulumPropagationStore.getState().refreshFromSidecar();

    const at = useReticulumPropagationStore.getState().lastPropagationSyncAt;
    expect(at).toBeTypeOf('number');
    expect(at!).toBeLessThanOrEqual(Date.now());
    expect(at!).toBeGreaterThanOrEqual(before);
  });

  it('startSync settles local-prop in-process without a stall watchdog error', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: true });
    await expect(useReticulumPropagationStore.getState().startSync('local-prop')).resolves.toBe(
      'accepted',
    );
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/sync', {
      propagation_id: 'local-prop',
    });
    expect(useReticulumPropagationStore.getState().lastSyncError).toBeNull();
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(useReticulumPropagationStore.getState().lastPropagationSyncAt).toBeTypeOf('number');
    expect(useReticulumPropagationStore.getState().lastPropagationSyncAttemptAt).toBeNull();
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBeNull();
  });

  it('late local-prop success does not clobber a newer sync attempt', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    let resolveLocal!: (value: { ok: boolean }) => void;
    const localPost = new Promise<{ ok: boolean }>((resolve) => {
      resolveLocal = resolve;
    });
    // 1) local-prop sync (held) → 2) cancel from superseding start → 3) remote sync accept
    proxyPost
      .mockImplementationOnce(() => localPost)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    const localPromise = useReticulumPropagationStore.getState().startSync('local-prop');

    await expect(useReticulumPropagationStore.getState().startSync('pn-remote')).resolves.toBe(
      'accepted',
    );
    const remoteAttempt = useReticulumPropagationStore.getState().activePropagationSyncAttemptAt;
    expect(remoteAttempt).toBeTypeOf('number');
    expect(useReticulumPropagationStore.getState().syncTargetId).toBe('pn-remote');

    resolveLocal({ ok: true });
    await expect(localPromise).resolves.toBe('deferred');
    expect(useReticulumPropagationStore.getState().syncTargetId).toBe('pn-remote');
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBe(
      remoteAttempt,
    );
    expect(useReticulumPropagationStore.getState().sync.active).toBe(true);
  });

  it('stale remote success returns deferred without accepting for a superseded attempt', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    let resolveRemote!: (value: { ok: boolean }) => void;
    const remotePost = new Promise<{ ok: boolean }>((resolve) => {
      resolveRemote = resolve;
    });
    proxyPost
      .mockImplementationOnce(() => remotePost)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    const stalePromise = useReticulumPropagationStore.getState().startSync('pn-stale');

    await expect(useReticulumPropagationStore.getState().startSync('pn-new')).resolves.toBe(
      'accepted',
    );
    const newerAttempt = useReticulumPropagationStore.getState().activePropagationSyncAttemptAt;

    resolveRemote({ ok: true });
    await expect(stalePromise).resolves.toBe('deferred');
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBe(
      newerAttempt,
    );
    expect(useReticulumPropagationStore.getState().syncTargetId).toBe('pn-new');
    expect(useReticulumPropagationStore.getState().sync.active).toBe(true);
  });

  it('stale rejection returns deferred without clearing the newer attempt', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    let rejectRemote!: (reason?: unknown) => void;
    const remotePost = new Promise<{ ok: boolean }>((_resolve, reject) => {
      rejectRemote = reject;
    });
    proxyPost
      .mockImplementationOnce(() => remotePost)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    const stalePromise = useReticulumPropagationStore.getState().startSync('pn-stale');

    await expect(useReticulumPropagationStore.getState().startSync('pn-new')).resolves.toBe(
      'accepted',
    );
    const newerAttempt = useReticulumPropagationStore.getState().activePropagationSyncAttemptAt;

    rejectRemote(new Error('proxy down'));
    await expect(stalePromise).resolves.toBe('deferred');
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBe(
      newerAttempt,
    );
    expect(useReticulumPropagationStore.getState().sync.active).toBe(true);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBeNull();
  });

  it('startSync posts destination_hash for a 32-hex one-time sync', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: true });
    const hash = 'deadbeef'.repeat(4);
    await expect(useReticulumPropagationStore.getState().startSync(hash)).resolves.toBe('accepted');
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/sync', {
      destination_hash: hash,
    });
    expect(useReticulumPropagationStore.getState().sync.active).toBe(true);
  });

  it('older success completion does not clear a newer failed attempt stamp', () => {
    const olderAttempt = 1_000;
    const newerAttempt = 2_000;
    useReticulumPropagationStore.setState({
      lastPropagationSyncAttemptAt: newerAttempt,
      activePropagationSyncAttemptAt: null,
      lastPropagationSyncAt: null,
    });

    useReticulumPropagationStore.getState().setLastPropagationSyncAt(3_000, olderAttempt);

    expect(useReticulumPropagationStore.getState().lastPropagationSyncAt).toBe(3_000);
    expect(useReticulumPropagationStore.getState().lastPropagationSyncAttemptAt).toBe(newerAttempt);
  });

  it('matching success completion clears its own attempt stamp', () => {
    const attemptAt = 5_000;
    useReticulumPropagationStore.setState({
      lastPropagationSyncAttemptAt: attemptAt,
      activePropagationSyncAttemptAt: attemptAt,
      lastPropagationSyncAt: null,
    });

    useReticulumPropagationStore.getState().setLastPropagationSyncAt(6_000, attemptAt);

    expect(useReticulumPropagationStore.getState().lastPropagationSyncAt).toBe(6_000);
    expect(useReticulumPropagationStore.getState().lastPropagationSyncAttemptAt).toBeNull();
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBeNull();
  });

  it('startSync maps sidecar identity errors to i18n keys', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({ preferredId: 'pn-vegas' });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_IDENTITY_UNKNOWN' });
    await expect(useReticulumPropagationStore.getState().startSync()).resolves.toBe('failed');
    expect(useReticulumPropagationStore.getState().lastSyncError).toBe(
      'reticulumPropagation.syncIdentityUnknown',
    );
  });

  it('startSync maps non-PN destination errors to i18n keys', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({ preferredId: 'pn-vegas' });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_TARGET_NOT_PN' });
    await expect(useReticulumPropagationStore.getState().startSync()).resolves.toBe('failed');
    expect(useReticulumPropagationStore.getState().lastSyncError).toBe(
      'reticulumPropagation.syncTargetNotPropagationNode',
    );
  });

  it('startSync soft-defers OUTBOUND_BUSY without a lastSyncError', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({ preferredId: 'pn-vegas' });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_SYNC_OUTBOUND_BUSY' });
    await expect(useReticulumPropagationStore.getState().startSync()).resolves.toBe('deferred');
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBeNull();
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBeNull();
  });

  it.each([
    'PROPAGATION_STACK_NOT_LIVE',
    'RNS stack not live',
    'PROPAGATION_RETRIEVE_BUSY',
  ] as const)('startSync soft-defers %s without a lastSyncError', async (error) => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({ preferredId: 'pn-vegas' });
    proxyPost.mockResolvedValueOnce({ ok: false, error });
    await expect(useReticulumPropagationStore.getState().startSync()).resolves.toBe('deferred');
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(useReticulumPropagationStore.getState().lastSyncError).toBeNull();
    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBeNull();
  });

  it('startSync soft-defers a local Sync while the local store loads and marks the row loading', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    useReticulumPropagationStore.setState({
      preferredId: 'local-prop',
      nodes: [{ id: 'local-prop', name: 'Local', enabled: true, status: 'active' }],
    });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'PROPAGATION_LOCAL_STORE_LOADING' });
    await expect(useReticulumPropagationStore.getState().startSync('local-prop')).resolves.toBe(
      'deferred',
    );
    const state = useReticulumPropagationStore.getState();
    expect(state.sync.active).toBe(false);
    expect(state.lastSyncError).toBeNull();
    expect(state.activePropagationSyncAttemptAt).toBeNull();
    expect(state.nodes.find((n) => n.id === 'local-prop')?.status).toBe('loading');
  });

  it('addAutoBlacklist posts then refreshes', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    const hash = 'aa'.repeat(16);
    proxyPost.mockResolvedValueOnce({ ok: true });
    proxyGet
      .mockResolvedValueOnce({
        propagation: [],
        propagation_auto_blacklist: [hash],
      })
      .mockResolvedValueOnce({ discovered: [] });
    await expect(useReticulumPropagationStore.getState().addAutoBlacklist(hash)).resolves.toBe(
      true,
    );
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/auto-blacklist', {
      destination_hash: hash,
    });
    expect(useReticulumPropagationStore.getState().autoBlacklist).toEqual([hash]);
  });

  it('addAutoBlacklist returns false without throw on proxy reject', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'propagation Auto blacklist is full' });
    await expect(
      useReticulumPropagationStore.getState().addAutoBlacklist('bb'.repeat(16)),
    ).resolves.toBe(false);
  });

  it('removeAutoBlacklist deletes then refreshes', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    const hash = 'cc'.repeat(16);
    useReticulumPropagationStore.setState({ autoBlacklist: [hash] });
    proxyDelete.mockResolvedValueOnce({ ok: true });
    proxyGet
      .mockResolvedValueOnce({
        propagation: [],
        propagation_auto_blacklist: [],
      })
      .mockResolvedValueOnce({ discovered: [] });
    await expect(useReticulumPropagationStore.getState().removeAutoBlacklist(hash)).resolves.toBe(
      true,
    );
    expect(proxyDelete).toHaveBeenCalledWith(`/api/v1/propagation/auto-blacklist/${hash}`);
    expect(useReticulumPropagationStore.getState().autoBlacklist).toEqual([]);
  });

  it('removePropagationNode deletes then refreshes', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyDelete.mockResolvedValueOnce({ ok: true });
    proxyGet.mockResolvedValueOnce({
      propagation: [{ id: 'local-prop', name: 'Local', enabled: true, status: 'ok' }],
      preferred_id: null,
    });

    await expect(
      useReticulumPropagationStore.getState().removePropagationNode('pn-aabb'),
    ).resolves.toBe(true);

    expect(proxyDelete).toHaveBeenCalledWith('/api/v1/propagation/pn-aabb');
    expect(useReticulumPropagationStore.getState().nodes).toHaveLength(1);
  });

  it('removePropagationNode returns false when proxy rejects', async () => {
    proxyDelete.mockResolvedValueOnce({ ok: false });
    await expect(
      useReticulumPropagationStore.getState().removePropagationNode('pn-aabb'),
    ).resolves.toBe(false);
    expect(proxyGet).not.toHaveBeenCalled();
  });

  it('renamePropagationNode renames then refreshes', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyPut.mockResolvedValueOnce({ ok: true });
    proxyGet.mockResolvedValueOnce({
      propagation: [{ id: 'pn-aabb', name: 'Renamed hub', enabled: true, status: 'known' }],
      preferred_id: null,
    });

    await expect(
      useReticulumPropagationStore.getState().renamePropagationNode('pn-aabb', 'Renamed hub'),
    ).resolves.toBe(true);

    expect(proxyPut).toHaveBeenCalledWith('/api/v1/propagation/pn-aabb', {
      name: 'Renamed hub',
    });
    expect(useReticulumPropagationStore.getState().nodes[0]?.name).toBe('Renamed hub');
  });

  it('renamePropagationNode returns false when proxy rejects', async () => {
    proxyPut.mockResolvedValueOnce({ ok: false });
    await expect(
      useReticulumPropagationStore.getState().renamePropagationNode('pn-aabb', 'Nope'),
    ).resolves.toBe(false);
    expect(proxyGet).not.toHaveBeenCalled();
  });

  it('setHostingPolicyOnSidecar posts valid policy and updates state', async () => {
    const policy = {
      ...DEFAULT_PN_HOSTING_POLICY,
      peering_cost: 12,
      max_peering_cost: 26,
    };
    proxyPost.mockResolvedValueOnce({ ok: true });

    await expect(
      useReticulumPropagationStore.getState().setHostingPolicyOnSidecar(policy),
    ).resolves.toBe(true);

    expect(proxyPost).toHaveBeenCalledWith('/api/v1/propagation/hosting-policy', policy);
    expect(useReticulumPropagationStore.getState().hostingPolicy.peering_cost).toBe(12);
    expect(useReticulumPropagationStore.getState().lastHostingPolicyError).toBeNull();
    expect(useReticulumPropagationStore.getState().lastAddError).toBeNull();
  });

  it('setHostingPolicyOnSidecar rejects peering_cost > max without proxyPost', async () => {
    const policy = {
      ...DEFAULT_PN_HOSTING_POLICY,
      peering_cost: 30,
      max_peering_cost: 26,
    };

    await expect(
      useReticulumPropagationStore.getState().setHostingPolicyOnSidecar(policy),
    ).resolves.toBe(false);

    expect(proxyPost).not.toHaveBeenCalled();
    expect(useReticulumPropagationStore.getState().lastHostingPolicyError).toBe(
      'networkPanel.reticulumPnHosting.error.peeringCostExceedsMax',
    );
    expect(useReticulumPropagationStore.getState().lastAddError).toBeNull();
  });

  it('setHostingPolicyOnSidecar maps API ok:false to lastHostingPolicyError', async () => {
    proxyPost.mockResolvedValueOnce({ ok: false, error: 'static_peers_too_many' });

    await expect(
      useReticulumPropagationStore
        .getState()
        .setHostingPolicyOnSidecar({ ...DEFAULT_PN_HOSTING_POLICY }),
    ).resolves.toBe(false);

    expect(useReticulumPropagationStore.getState().lastHostingPolicyError).toBe(
      'networkPanel.reticulumPnHosting.error.staticPeersTooMany',
    );
    expect(useReticulumPropagationStore.getState().lastAddError).toBeNull();
  });

  it('refreshFromSidecar applies pn_hosting_policy from body', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    proxyGet
      .mockResolvedValueOnce({
        propagation: [],
        preferred_id: null,
        pn_hosting_policy: {
          ...DEFAULT_PN_HOSTING_POLICY,
          peering_cost: 14,
        },
      })
      .mockResolvedValueOnce({ discovered: [] });

    await useReticulumPropagationStore.getState().refreshFromSidecar();

    expect(useReticulumPropagationStore.getState().hostingPolicy.peering_cost).toBe(14);
  });

  it('refreshFromSidecar preserves activePropagationSyncAttemptAt mid-sync', async () => {
    getStatus.mockResolvedValue({ running: true, port: 1, pid: 1 });
    const attemptAt = 99_001;
    useReticulumPropagationStore.setState({
      sync: { active: true, progress: 25, message: null },
      activePropagationSyncAttemptAt: attemptAt,
      lastPropagationSyncAttemptAt: attemptAt,
    });
    proxyGet
      .mockResolvedValueOnce({
        propagation: [],
        preferred_id: null,
      })
      .mockResolvedValueOnce({ discovered: [] });

    await useReticulumPropagationStore.getState().refreshFromSidecar();

    expect(useReticulumPropagationStore.getState().activePropagationSyncAttemptAt).toBe(attemptAt);
  });
});

describe('chat notice dismissal', () => {
  // renderer-logic runs in node (no jsdom); provide a minimal localStorage stub.
  function stubLocalStorage(initial?: Record<string, string>): Map<string, string> {
    const store = new Map<string, string>(Object.entries(initial ?? {}));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
    return store;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('window', {
      electronAPI: { reticulum: { getStatus, proxyGet, proxyPost, proxyPut, proxyDelete } },
    });
  });

  it('setChatNoticeDismissed round-trips through localStorage', () => {
    const store = stubLocalStorage();
    useReticulumPropagationStore.getState().setChatNoticeDismissed(true);
    expect(store.get(RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY)).toBe('1');
    expect(useReticulumPropagationStore.getState().chatNoticeDismissed).toBe(true);

    useReticulumPropagationStore.getState().setChatNoticeDismissed(false);
    expect(store.has(RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY)).toBe(false);
    expect(useReticulumPropagationStore.getState().chatNoticeDismissed).toBe(false);
  });

  it('hydrates the dismissal from a previous session', async () => {
    stubLocalStorage({ [RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY]: '1' });
    vi.resetModules();
    const fresh = await import('./reticulumPropagationStore');
    expect(fresh.useReticulumPropagationStore.getState().chatNoticeDismissed).toBe(true);
  });
});
