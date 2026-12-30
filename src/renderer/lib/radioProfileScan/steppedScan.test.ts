import { describe, expect, it, vi } from 'vitest';

import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import { runSteppedProfileScan } from './steppedScan';

function profile(id: string): RegionalRadioProfile {
  return {
    id,
    protocol: 'meshcore',
    label: id,
    frequencyHz: 915_000_000,
    bandwidthHz: 250_000,
    spreadingFactor: 10,
    codingRate: 5,
  };
}

const sleepNow = () => Promise.resolve();

describe('runSteppedProfileScan', () => {
  it('applies selected profiles in order, collects hits, and always restores', async () => {
    const calls: string[] = [];
    const onProgress = vi.fn();
    const scan = await runSteppedProfileScan({
      profiles: [profile('a'), profile('b')],
      dwellMs: 1000,
      sleep: sleepNow,
      now: () => 123,
      onProgress,
      driver: {
        prepare: () => {
          calls.push('prepare');
        },
        applyProfile: (p) => {
          calls.push(`apply:${p.id}`);
        },
        collectHits: (p) => [{ id: `${p.id}-node`, name: `Node ${p.id}` }],
        restore: () => {
          calls.push('restore');
        },
      },
    });

    expect(calls).toEqual(['prepare', 'apply:a', 'apply:b', 'restore']);
    expect(scan.cancelled).toBe(false);
    expect(scan.stoppedOnError).toBe(false);
    expect(scan.restoreError).toBeUndefined();
    expect(scan.results).toEqual([
      { profile: profile('a'), hits: [{ id: 'a-node', name: 'Node a' }] },
      { profile: profile('b'), hits: [{ id: 'b-node', name: 'Node b' }] },
    ]);
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'applying', index: 1, total: 2 }),
    );
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'restoring' }));
  });

  it('restores after a profile failure and stops further tuning', async () => {
    const calls: string[] = [];
    const scan = await runSteppedProfileScan({
      profiles: [profile('a'), profile('b')],
      dwellMs: 1000,
      sleep: sleepNow,
      driver: {
        applyProfile: (p) => {
          calls.push(`apply:${p.id}`);
          if (p.id === 'a') throw new Error('tune rejected');
        },
        collectHits: () => [],
        restore: () => {
          calls.push('restore');
        },
      },
    });
    expect(calls).toEqual(['apply:a', 'restore']);
    expect(scan.stoppedOnError).toBe(true);
    expect(scan.results).toHaveLength(1);
    expect(scan.results[0]?.error).toBe('tune rejected');
    expect(scan.restoreError).toBeUndefined();
  });

  it('stops on abort, keeps partial hits, and restores', async () => {
    const controller = new AbortController();
    const restore = vi.fn().mockResolvedValue(undefined);
    const scan = await runSteppedProfileScan({
      profiles: [profile('a'), profile('b')],
      dwellMs: 1000,
      signal: controller.signal,
      sleep: () => {
        controller.abort();
        return Promise.resolve();
      },
      driver: {
        applyProfile: () => undefined,
        collectHits: () => [{ id: 'n', name: 'Node' }],
        restore,
      },
    });
    expect(scan.cancelled).toBe(true);
    expect(scan.results).toHaveLength(1);
    expect(scan.results[0]?.hits).toHaveLength(1);
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('surfaces a restore failure without hiding scan errors', async () => {
    const scan = await runSteppedProfileScan({
      profiles: [profile('a')],
      dwellMs: 1000,
      sleep: sleepNow,
      driver: {
        applyProfile: () => {
          throw new Error('apply failed');
        },
        collectHits: () => [],
        restore: () => {
          throw new Error('restore failed');
        },
      },
    });
    expect(scan.results[0]?.error).toBe('apply failed');
    expect(scan.restoreError).toBe('restore failed');
  });

  it('does not restore when prepare fails', async () => {
    const restore = vi.fn();
    await expect(
      runSteppedProfileScan({
        profiles: [profile('a')],
        dwellMs: 1000,
        sleep: sleepNow,
        driver: {
          prepare: () => {
            throw new Error('not connected');
          },
          applyProfile: () => undefined,
          collectHits: () => [],
          restore,
        },
      }),
    ).rejects.toThrow('not connected');
    expect(restore).not.toHaveBeenCalled();
  });
});
