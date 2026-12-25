import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { upsertNodeRecord, useNodeStore } from '../stores/nodeStore';
import {
  favoriteNodeIdsFromBucket,
  useFavoriteNodeIds,
  useIdentityNodeViews,
} from './useIdentityNodeViews';

const IDENTITY = 'id-node-views-test';

beforeEach(() => {
  useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
});

describe('useIdentityNodeViews', () => {
  it('keeps a stable bucket ref while exposing updated UI nodes', () => {
    const { result } = renderHook(() => useIdentityNodeViews(IDENTITY));
    expect(result.current.uiNodes.size).toBe(0);
    const latestBucketRef = result.current.latestBucketRef;

    act(() => {
      upsertNodeRecord(IDENTITY, { nodeId: 1, longName: 'Alpha', favorited: true });
    });
    expect(result.current.latestBucketRef).toBe(latestBucketRef);
    expect(result.current.latestBucketRef.current?.[1]?.longName).toBe('Alpha');
    const firstMap = result.current.uiNodes;
    expect(firstMap.get(1)?.long_name).toBe('Alpha');

    act(() => {
      upsertNodeRecord(IDENTITY, { nodeId: 1, longName: 'Alpha 2' });
    });
    expect(result.current.uiNodes).not.toBe(firstMap);
    expect(result.current.uiNodes.get(1)?.long_name).toBe('Alpha 2');
  });

  it('returns empty views when no identity is selected', () => {
    const { result } = renderHook(() => useIdentityNodeViews(null));
    expect(result.current.uiNodes.size).toBe(0);
    expect(result.current.latestBucketRef.current).toBeUndefined();
  });
});

describe('useFavoriteNodeIds', () => {
  it('derives favorite node ids from node bucket updates', () => {
    const { result } = renderHook(() => useFavoriteNodeIds(IDENTITY));
    expect(result.current).toEqual(new Set());

    act(() => {
      upsertNodeRecord(IDENTITY, { nodeId: 1, favorited: true });
      upsertNodeRecord(IDENTITY, { nodeId: 2, favorited: false });
      upsertNodeRecord(IDENTITY, { nodeId: 3, favorited: true });
    });
    expect(result.current).toEqual(new Set([1, 3]));

    act(() => {
      upsertNodeRecord(IDENTITY, { nodeId: 1, favorited: false });
    });
    expect(result.current).toEqual(new Set([3]));
  });

  it('returns an empty set for a missing bucket without allocating per call', () => {
    expect(favoriteNodeIdsFromBucket(undefined)).toBe(favoriteNodeIdsFromBucket(undefined));
  });
});
