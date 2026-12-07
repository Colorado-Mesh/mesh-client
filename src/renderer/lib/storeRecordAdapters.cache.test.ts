import { describe, expect, it } from 'vitest';

import {
  addMessage,
  type MessageRecord,
  updateMessageStatus,
  useMessageStore,
} from '../stores/messageStore';
import type { NodeRecord } from '../stores/nodeStore';
import { OFFLINE_MESHTASTIC_IDENTITY_ID } from './offlineProtocolIdentities';
import {
  messageRecordsToChatMessages,
  messageRecordToChatMessage,
  messageRecordToChatMessageCached,
  nodeRecordBucketToMeshNodeMap,
  nodeRecordsToMeshNodeMap,
  nodeRecordToMeshNodeCached,
  resetNodeRecordsToMeshNodeMapCacheForTests,
} from './storeRecordAdapters';

describe('messageRecordToChatMessage cache', () => {
  it('returns the same ChatMessage reference for the same MessageRecord object', () => {
    const record: MessageRecord = {
      id: '42',
      from: 1,
      to: 0,
      payload: 'hi',
      channelIndex: 0,
      timestamp: 100,
      status: 'acked',
    };
    const a = messageRecordToChatMessageCached(record);
    const b = messageRecordToChatMessageCached(record);
    expect(a).toBe(b);
    expect(messageRecordsToChatMessages([record])[0]).toBe(a);
  });

  it('does not cache through the uncached converter', () => {
    const record: MessageRecord = {
      id: '43',
      from: 1,
      to: 0,
      payload: 'hi',
      channelIndex: 0,
      timestamp: 100,
      status: 'acked',
    };
    const a = messageRecordToChatMessage(record);
    const b = messageRecordToChatMessage(record);
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });

  it('invalidates when the store replaces the record object', () => {
    useMessageStore.setState({ messages: {} });
    const id = 'cache-status-1';
    addMessage(OFFLINE_MESHTASTIC_IDENTITY_ID, {
      id,
      from: 1,
      to: 0,
      payload: 'sending',
      channelIndex: 0,
      timestamp: 100,
      status: 'sending',
    });
    const first = useMessageStore.getState().messages[OFFLINE_MESHTASTIC_IDENTITY_ID][id];
    const firstChat = messageRecordToChatMessageCached(first);
    updateMessageStatus(OFFLINE_MESHTASTIC_IDENTITY_ID, id, 'acked');
    const second = useMessageStore.getState().messages[OFFLINE_MESHTASTIC_IDENTITY_ID][id];
    expect(second).not.toBe(first);
    const secondChat = messageRecordToChatMessageCached(second);
    expect(secondChat).not.toBe(firstChat);
    expect(secondChat.status).toBe('acked');
  });
});

describe('nodeRecordBucketToMeshNodeMap & multi-protocol cache', () => {
  it('reuses MeshNode and Map references across interleaved 4-protocol exports without eviction', () => {
    resetNodeRecordsToMeshNodeMapCacheForTests();
    const mtBucket: Record<number, NodeRecord> = {
      101: { nodeId: 101, longName: 'MT-A' },
      102: { nodeId: 102, longName: 'MT-B' },
    };
    const mcBucket: Record<number, NodeRecord> = {
      201: { nodeId: 201, longName: 'MC-A' },
      202: { nodeId: 202, longName: 'MC-B' },
      203: { nodeId: 203, longName: 'MC-C' },
    };
    const rnBucket: Record<number, NodeRecord> = {
      301: { nodeId: 301, longName: 'RN-A' },
    };
    const cmBucket: Record<number, NodeRecord> = {
      401: { nodeId: 401, longName: 'CM-A' },
      402: { nodeId: 402, longName: 'CM-B' },
      403: { nodeId: 403, longName: 'CM-C' },
      404: { nodeId: 404, longName: 'CM-D' },
    };

    const mt1 = nodeRecordBucketToMeshNodeMap(mtBucket);
    const mc1 = nodeRecordBucketToMeshNodeMap(mcBucket);
    const rn1 = nodeRecordBucketToMeshNodeMap(rnBucket);
    const cm1 = nodeRecordBucketToMeshNodeMap(cmBucket);

    expect(nodeRecordBucketToMeshNodeMap(mtBucket)).toBe(mt1);
    expect(nodeRecordBucketToMeshNodeMap(mcBucket)).toBe(mc1);
    expect(nodeRecordBucketToMeshNodeMap(rnBucket)).toBe(rn1);
    expect(nodeRecordBucketToMeshNodeMap(cmBucket)).toBe(cm1);

    // Even direct nodeRecordsToMeshNodeMap with distinct arrays hits per-protocol slot
    expect(nodeRecordsToMeshNodeMap(Object.values(mtBucket))).toBe(mt1);
    expect(nodeRecordsToMeshNodeMap(Object.values(mcBucket))).toBe(mc1);

    // Updating one node in mtBucket reuses unchanged sibling MeshNode via WeakMap
    const updatedMtBucket: Record<number, NodeRecord> = {
      ...mtBucket,
      102: { nodeId: 102, longName: 'MT-B-updated' },
    };
    const mt2 = nodeRecordBucketToMeshNodeMap(updatedMtBucket);
    expect(mt2).not.toBe(mt1);
    expect(mt2.get(101)).toBe(nodeRecordToMeshNodeCached(mtBucket[101]));
    expect(mt2.get(102)?.long_name).toBe('MT-B-updated');
  });
});
