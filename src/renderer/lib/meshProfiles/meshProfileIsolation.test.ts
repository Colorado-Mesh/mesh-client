import { beforeEach, describe, expect, it } from 'vitest';

import {
  MESH_PROFILE_DEFAULT_ID,
  meshProfileMtMcIdentityIds,
} from '@/shared/meshProfileIdentityIds';

import { upsertMessageRecordsForIdentity, useMessageStore } from '../../stores/messageStore';
import { chatMessageToMessageRecord } from '../storeRecordAdapters';
import { getActiveMeshProfileHistoryIdentityId } from './meshProfileHistoryIdentity';
import { setMeshProfileState } from './meshProfileStore';

describe('mesh profile history isolation', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: true });
  });

  it('keeps messages in separate identity buckets per profile', () => {
    const homeId = meshProfileMtMcIdentityIds(MESH_PROFILE_DEFAULT_ID).meshtastic;
    const travelId = meshProfileMtMcIdentityIds('travel-uuid-1').meshtastic;
    upsertMessageRecordsForIdentity(homeId, [
      chatMessageToMessageRecord({
        storeId: 'h1',
        sender_id: 1,
        sender_name: 'A',
        payload: 'home',
        channel: 0,
        timestamp: 1,
      }),
    ]);
    upsertMessageRecordsForIdentity(travelId, [
      chatMessageToMessageRecord({
        storeId: 't1',
        sender_id: 1,
        sender_name: 'B',
        payload: 'travel',
        channel: 0,
        timestamp: 2,
      }),
    ]);
    setMeshProfileState({ activeProfileId: MESH_PROFILE_DEFAULT_ID });
    expect(getActiveMeshProfileHistoryIdentityId('meshtastic')).toBe(homeId);
    expect(
      Object.values(useMessageStore.getState().messages[homeId] ?? {}).map((m) => m.payload),
    ).toEqual(['home']);
    setMeshProfileState({ activeProfileId: 'travel-uuid-1' });
    expect(getActiveMeshProfileHistoryIdentityId('meshtastic')).toBe(travelId);
    expect(
      Object.values(useMessageStore.getState().messages[travelId] ?? {}).map((m) => m.payload),
    ).toEqual(['travel']);
  });
});
