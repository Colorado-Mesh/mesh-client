/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useNodeStore } from '../stores/nodeStore';
import { ensureNodeRecordFromDb } from './ensureNodeRecordFromDb';
import { OFFLINE_MESHCORE_IDENTITY_ID } from './offlineProtocolIdentities';

describe('ensureNodeRecordFromDb', () => {
  const getNodeById = vi.fn().mockResolvedValue(null);

  beforeEach(() => {
    useNodeStore.setState({ nodes: {} });
    getNodeById.mockReset();
    getNodeById.mockResolvedValue(null);
    window.electronAPI = {
      db: { getNodeById },
    } as unknown as typeof window.electronAPI;
  });

  it('returns existing store row without IPC', async () => {
    useNodeStore.setState({
      nodes: {
        [OFFLINE_MESHCORE_IDENTITY_ID]: {
          7: { nodeId: 7, longName: 'Local' },
        },
      },
    });
    const row = await ensureNodeRecordFromDb(OFFLINE_MESHCORE_IDENTITY_ID, 7);
    expect(row?.longName).toBe('Local');
    expect(getNodeById).not.toHaveBeenCalled();
  });

  it('upserts a DB miss into the identity store', async () => {
    getNodeById.mockResolvedValue({
      node_id: 42,
      long_name: 'FromDb',
      short_name: 'FD',
      hw_model: 'TBeam',
      battery: 80,
      snr: 1,
      last_heard: 1_700_000_000,
      favorited: 0,
      source: 'rf',
    });

    const row = await ensureNodeRecordFromDb(OFFLINE_MESHCORE_IDENTITY_ID, 42);
    expect(row?.nodeId).toBe(42);
    expect(row?.longName).toBe('FromDb');
    expect(useNodeStore.getState().nodes[OFFLINE_MESHCORE_IDENTITY_ID][42].longName).toBe('FromDb');
  });
});
