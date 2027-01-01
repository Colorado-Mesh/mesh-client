import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import { upsertMessage, useMessageStore } from '../stores/messageStore';
import { upsertNode, useNodeStore } from '../stores/nodeStore';
import { mergeOfflineStoreIntoIdentity } from './mergeOfflineIdentityStore';
import { setMeshProfileState } from './meshProfiles/meshProfileStore';
import {
  ensureOfflineProtocolIdentities,
  OFFLINE_MESHCORE_IDENTITY_ID,
} from './offlineProtocolIdentities';

describe('mergeOfflineStoreIntoIdentity', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {} });
  });

  it('copies offline messages and nodes into target identity', () => {
    ensureOfflineProtocolIdentities();
    const targetId = 'id-mc-target';
    upsertNode(OFFLINE_MESHCORE_IDENTITY_ID, { nodeId: 42, longName: 'Contact' });
    upsertMessage(OFFLINE_MESHCORE_IDENTITY_ID, {
      id: 'msg-offline',
      from: 42,
      to: 0,
      payload: 'hello',
      channelIndex: 30,
      timestamp: 1,
    });

    mergeOfflineStoreIntoIdentity('meshcore', targetId);

    expect(useNodeStore.getState().nodes[targetId][42].longName).toBe('Contact');
    expect(useMessageStore.getState().messages[targetId]['msg-offline'].payload).toBe('hello');
  });

  it('no-ops when target is the offline slot', () => {
    ensureOfflineProtocolIdentities();
    upsertMessage(OFFLINE_MESHCORE_IDENTITY_ID, {
      id: 'msg-only-offline',
      from: 1,
      to: 0,
      payload: 'stay',
      channelIndex: 0,
      timestamp: 1,
    });
    mergeOfflineStoreIntoIdentity('meshcore', OFFLINE_MESHCORE_IDENTITY_ID);
    expect(Object.keys(useMessageStore.getState().messages)).toEqual([
      OFFLINE_MESHCORE_IDENTITY_ID,
    ]);
  });

  describe.each(['meshtastic', 'meshcore'] as const)(
    '%s with a travel profile active',
    (protocol) => {
      const homeId = meshProfileMtMcIdentityIds('home')[protocol];
      const travelId = meshProfileMtMcIdentityIds('travel')[protocol];

      function addRows(identityId: string, name: string): void {
        upsertNode(identityId, { nodeId: name.length, longName: name });
        upsertMessage(identityId, {
          id: `msg-${name}`,
          from: name.length,
          to: 0,
          payload: name,
          channelIndex: 0,
          timestamp: 1,
        });
      }
      const rowsOf = (identityId: string) => ({
        nodes: Object.values(useNodeStore.getState().nodes[identityId] ?? {}).map(
          (n) => n.longName,
        ),
        messages: Object.values(useMessageStore.getState().messages[identityId] ?? {}).map(
          (m) => m.payload,
        ),
      });

      beforeEach(() => {
        setMeshProfileState({ profiles: [], activeProfileId: 'travel', loaded: true });
        addRows(homeId, 'home');
        addRows(travelId, 'travel');
      });

      afterEach(() => {
        setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
      });

      it('leaves Home rows out of the travel identity', () => {
        mergeOfflineStoreIntoIdentity(protocol, travelId);

        expect(rowsOf(travelId)).toEqual({ nodes: ['travel'], messages: ['travel'] });
      });

      it('copies the rows of the travel profile into another live identity', () => {
        mergeOfflineStoreIntoIdentity(protocol, 'id-live');

        expect(rowsOf('id-live')).toEqual({ nodes: ['travel'], messages: ['travel'] });
      });
    },
  );
});
