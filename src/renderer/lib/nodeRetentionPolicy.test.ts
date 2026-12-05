// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { NodeRecord } from '../stores/nodeStore';
import {
  classifyNodeRetention,
  DEFAULT_RECENT_NODE_LAST_HEARD_MS,
  isProtectedNodeRecord,
  trimNodeStoreWorkingSet,
} from './nodeRetentionPolicy';

function node(id: number, patch: Partial<NodeRecord> = {}): NodeRecord {
  return { nodeId: id, ...patch };
}

describe('nodeRetentionPolicy', () => {
  const nowMs = 1_700_000_000_000;

  it('marks self, selected, and favorited nodes as protected', () => {
    const ctx = { selfNodeId: 1, selectedNodeId: 2, nowMs };
    expect(isProtectedNodeRecord(node(1), ctx)).toBe(true);
    expect(isProtectedNodeRecord(node(2), ctx)).toBe(true);
    expect(isProtectedNodeRecord(node(3, { favorited: true }), ctx)).toBe(true);
    expect(classifyNodeRetention(node(9, { lastHeardAt: 0 }), { nowMs })).toBe('evictable');
  });

  it('classifies fresh last_heard as recent', () => {
    const fresh = nowMs - DEFAULT_RECENT_NODE_LAST_HEARD_MS + 1000;
    expect(
      classifyNodeRetention(node(10, { lastHeardAt: fresh }), {
        nowMs,
      }),
    ).toBe('recent');
    expect(
      classifyNodeRetention(
        node(11, { lastHeardAt: nowMs - DEFAULT_RECENT_NODE_LAST_HEARD_MS - 1 }),
        {
          nowMs,
        },
      ),
    ).toBe('evictable');
  });

  it('never evicts protected nodes when trimming', () => {
    const byId: Record<number, NodeRecord> = {
      1: node(1, { favorited: true, lastHeardAt: 0 }),
      2: node(2, { lastHeardAt: nowMs }),
      3: node(3, { lastHeardAt: nowMs - 1 }),
      4: node(4, { lastHeardAt: nowMs - 2 }),
    };
    const trimmed = trimNodeStoreWorkingSet(byId, {
      selfNodeId: 99,
      selectedNodeId: 4,
      maxNodes: 2,
      nowMs,
    });
    expect(trimmed[1]).toBeDefined();
    expect(trimmed[4]).toBeDefined();
    expect(Object.keys(trimmed)).toHaveLength(2);
  });

  it('drops evictable rows before oldest recent rows', () => {
    const stale = nowMs - DEFAULT_RECENT_NODE_LAST_HEARD_MS - 10_000;
    const recent = nowMs - 1000;
    const byId: Record<number, NodeRecord> = {
      10: node(10, { lastHeardAt: stale }),
      11: node(11, { lastHeardAt: stale - 1 }),
      12: node(12, { lastHeardAt: recent }),
      13: node(13, { lastHeardAt: recent - 1 }),
    };
    const trimmed = trimNodeStoreWorkingSet(byId, { maxNodes: 2, nowMs });
    expect(trimmed[12]).toBeDefined();
    expect(trimmed[13]).toBeDefined();
    expect(trimmed[10]).toBeUndefined();
    expect(trimmed[11]).toBeUndefined();
  });
});
