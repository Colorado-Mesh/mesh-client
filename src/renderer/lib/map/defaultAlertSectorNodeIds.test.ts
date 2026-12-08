import { describe, expect, it } from 'vitest';

import { defaultAlertSectorNodeIds } from './defaultAlertSectorNodeIds';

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
});
