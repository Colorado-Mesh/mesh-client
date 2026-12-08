import { describe, expect, it } from 'vitest';

import {
  ALERT_SECTOR_WATCH_NODE_CAP,
  defaultAlertSectorNodeIds,
} from './defaultAlertSectorNodeIds';

describe('defaultAlertSectorNodeIds', () => {
  it('prefers a plotted selected node', () => {
    expect(
      defaultAlertSectorNodeIds({
        monitoredNodeIds: [1, 2, 3],
        selectedNodeId: 2,
      }),
    ).toEqual([2]);
  });

  it('falls back to all monitored nodes when selection is missing', () => {
    expect(
      defaultAlertSectorNodeIds({
        monitoredNodeIds: [1, 2],
        selectedNodeId: null,
      }),
    ).toEqual([1, 2]);
  });

  it('caps membership to the map marker density budget', () => {
    const monitoredNodeIds = Array.from(
      { length: ALERT_SECTOR_WATCH_NODE_CAP + 50 },
      (_, i) => i + 1,
    );
    expect(
      defaultAlertSectorNodeIds({
        monitoredNodeIds,
        selectedNodeId: null,
      }),
    ).toHaveLength(ALERT_SECTOR_WATCH_NODE_CAP);
  });
});
