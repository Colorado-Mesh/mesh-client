import { beforeEach, describe, expect, it } from 'vitest';

import { useAlertSectorStore } from './alertSectorStore';

describe('alertSectorStore', () => {
  beforeEach(() => {
    useAlertSectorStore.setState({ sectors: [], log: [], drawActive: false });
  });

  it('adds, mutes, and exports log', () => {
    const added = useAlertSectorStore.getState().addSector({
      name: 'Alpha',
      shape: { kind: 'circle', center: { lat: 40, lon: -105 }, radiusM: 200 },
      nodeIds: [1, 2],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    useAlertSectorStore.getState().setMuted(added.id, true);
    expect(useAlertSectorStore.getState().sectors[0]?.muted).toBe(true);
    useAlertSectorStore
      .getState()
      .appendLog([{ sectorId: added.id, nodeId: 1, kind: 'exit', at: 100 }]);
    expect(useAlertSectorStore.getState().exportLogCsv()).toContain('exit');
    useAlertSectorStore.getState().removeSector(added.id);
    expect(useAlertSectorStore.getState().sectors).toHaveLength(0);
  });
});
