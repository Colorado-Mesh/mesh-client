/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rngitApiMock } = vi.hoisted(() => ({
  rngitApiMock: {
    status: vi.fn(),
    startDiscover: vi.fn(),
    stopDiscover: vi.fn(),
    nodes: vi.fn(),
    saveNode: vi.fn(),
    deleteNode: vi.fn(),
    refs: vi.fn(),
    releases: vi.fn(),
    releaseDetail: vi.fn(),
    workList: vi.fn(),
    workView: vi.fn(),
    workCreate: vi.fn(),
    workComment: vi.fn(),
    workMove: vi.fn(),
    workDelete: vi.fn(),
    perms: vi.fn(),
    repoMutation: vi.fn(),
    repos: vi.fn(),
    jobs: vi.fn(),
    job: vi.fn(),
    cancelJob: vi.fn(),
    localLog: vi.fn(),
    localCommit: vi.fn(),
    localTree: vi.fn(),
    localFile: vi.fn(),
    hostStatus: vi.fn(),
    setHostServing: vi.fn(),
    hostRepos: vi.fn(),
    hostCreateRepo: vi.fn(),
    hostFollow: vi.fn(),
    hostSync: vi.fn(),
    hostRename: vi.fn(),
    hostDeleteRepo: vi.fn(),
    hostRulesGet: vi.fn(),
    hostRulesSet: vi.fn(),
    hostReadable: vi.fn(),
    hostAccessCheck: vi.fn(),
    hostActivity: vi.fn(),
  },
}));

vi.mock('@/renderer/lib/rngit/rngitApi', () => ({ rngitApi: rngitApiMock }));

import { useRngitStore } from './rngitStore';

const JOB = {
  id: 'job-1',
  kind: 'update',
  state: 'succeeded',
  phase: 'done',
  label: 'rns://00112233445566778899aabbccddeeff/public/demo',
  created_at_ms: 100,
  updated_at_ms: 100,
  error: null,
  result: null,
};

describe('useRngitStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useRngitStore.setState({
      status: null,
      nodes: [],
      localRepos: [],
      recentRepos: [],
      jobs: [],
      lastError: null,
      statusError: null,
      operationError: null,
      completedJobIds: {},
    });
    rngitApiMock.status.mockResolvedValue({ ok: true, live: true });
    rngitApiMock.repos.mockResolvedValue({ ok: true, local: [], recent: [] });
    rngitApiMock.nodes.mockResolvedValue({ ok: true, nodes: [] });
    rngitApiMock.jobs.mockResolvedValue({ ok: true, jobs: [] });
  });

  it('keeps an operation error when a later status read succeeds', async () => {
    rngitApiMock.startDiscover.mockResolvedValue({ ok: false, error: 'not_live' });
    await useRngitStore.getState().startDiscover(30);
    expect(useRngitStore.getState().lastError).toBe('not_live');
    expect(useRngitStore.getState().statusError).toBeNull();
  });

  it('reconciles terminal jobs from HTTP and ignores stale snapshots without repeating effects', async () => {
    rngitApiMock.jobs.mockResolvedValue({ ok: true, jobs: [JOB] });
    await useRngitStore.getState().refreshJobs();
    expect(useRngitStore.getState().jobs[0]?.state).toBe('succeeded');
    expect(rngitApiMock.repos).toHaveBeenCalledTimes(1);
    expect(rngitApiMock.status).toHaveBeenCalledTimes(1);

    useRngitStore
      .getState()
      .applyJobEvent({ ...JOB, state: 'queued', phase: 'queued', updated_at_ms: 100 });
    expect(useRngitStore.getState().jobs[0]?.state).toBe('succeeded');
    expect(rngitApiMock.repos).toHaveBeenCalledTimes(1);
    expect(rngitApiMock.status).toHaveBeenCalledTimes(1);

    useRngitStore.getState().applyJobEvent({
      ...JOB,
      id: 'job-2',
      state: 'queued',
      phase: 'queued',
    });
    expect(useRngitStore.getState().jobs.some((job) => job.id === 'job-2')).toBe(true);
  });

  it('refreshes both nodes and status when discovery finishes', async () => {
    vi.useFakeTimers();
    try {
      rngitApiMock.startDiscover.mockResolvedValue({
        ok: true,
        discovering_until_ms: Date.now() + 1000,
      });
      await useRngitStore.getState().startDiscover(30);
      const statusCalls = rngitApiMock.status.mock.calls.length;
      const nodesCalls = rngitApiMock.nodes.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1600);
      expect(rngitApiMock.status.mock.calls.length).toBeGreaterThan(statusCalls);
      expect(rngitApiMock.nodes.mock.calls.length).toBeGreaterThan(nodesCalls);
    } finally {
      vi.useRealTimers();
    }
  });
});
