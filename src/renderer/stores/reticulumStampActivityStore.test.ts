import { beforeEach, describe, expect, it } from 'vitest';

import {
  resetReticulumStampActivityStoreForTests,
  useReticulumStampActivityStore,
} from './reticulumStampActivityStore';

beforeEach(() => {
  resetReticulumStampActivityStoreForTests();
});

describe('reticulumStampActivityStore', () => {
  it('tracks active Reticulum stamp work until it finishes', () => {
    const store = useReticulumStampActivityStore.getState();
    store.apply({
      source: 'reticulum',
      category: 'link_request',
      phase: 'started',
      destination_hash: 'aa'.repeat(16),
      cost: 8,
    });
    expect(Object.keys(useReticulumStampActivityStore.getState().active)).toHaveLength(1);
    expect(useReticulumStampActivityStore.getState().recent).toHaveLength(0);

    store.apply({
      source: 'reticulum',
      category: 'link_request',
      phase: 'timed_out',
      destination_hash: 'aa'.repeat(16),
      cost: 8,
      elapsed_ms: 1500,
    });
    expect(Object.keys(useReticulumStampActivityStore.getState().active)).toHaveLength(0);
    expect(useReticulumStampActivityStore.getState().recent[0]).toMatchObject({
      phase: 'timed_out',
      elapsedMs: 1500,
    });
  });

  it('hydrates recent and active work from a diagnostics snapshot only when empty', () => {
    const store = useReticulumStampActivityStore.getState();
    store.applySnapshot([
      {
        source: 'reticulum',
        category: 'path_request',
        phase: 'started',
        destination_hash: 'cc'.repeat(16),
      },
      {
        source: 'reticulum',
        category: 'path_request',
        phase: 'generated',
        destination_hash: 'cc'.repeat(16),
        value: 12,
        elapsed_ms: 40,
      },
      {
        source: 'lxmf',
        category: 'lxmf',
        phase: 'started',
        work: { kind: 'message', id: 'dd'.repeat(32) },
        cost: 4,
      },
    ]);
    expect(Object.keys(useReticulumStampActivityStore.getState().active)).toHaveLength(1);
    expect(useReticulumStampActivityStore.getState().recent).toHaveLength(1);
    expect(useReticulumStampActivityStore.getState().recent[0]).toMatchObject({
      phase: 'generated',
      value: 12,
    });

    store.applySnapshot([
      {
        source: 'reticulum',
        category: 'destination',
        phase: 'failed',
        destination_hash: 'ee'.repeat(16),
      },
    ]);
    expect(useReticulumStampActivityStore.getState().recent).toHaveLength(1);
    expect(useReticulumStampActivityStore.getState().recent[0]?.category).toBe('path_request');
  });

  it('tracks LXMF stamp work keyed by work id', () => {
    const store = useReticulumStampActivityStore.getState();
    store.apply({
      source: 'lxmf',
      category: 'lxmf',
      phase: 'started',
      work: { kind: 'message', id: 'bb'.repeat(32) },
      cost: 4,
    });
    expect(Object.keys(useReticulumStampActivityStore.getState().active)).toHaveLength(1);
    store.apply({
      source: 'lxmf',
      category: 'lxmf',
      phase: 'finished',
      work: { kind: 'message', id: 'bb'.repeat(32) },
      cost: 4,
      stamp_value: 4.1,
      elapsed_ms: 120,
    });
    expect(Object.keys(useReticulumStampActivityStore.getState().active)).toHaveLength(0);
    expect(useReticulumStampActivityStore.getState().recent[0]).toMatchObject({
      workKind: 'message',
      workId: 'bb'.repeat(32),
      value: 4.1,
    });
  });
});
