import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meshcoreNodeHash } from '@/shared/meshcoreNodeHash';

import { MAX_IN_MEMORY_CHAT_MESSAGES } from '../lib/chatInMemoryBuffer';
import {
  openHeardRepeatWindow,
  recordMeshcoreRfRx,
  resetHeardRepeatWindowsForTests,
} from '../lib/meshcore/heardRepeatTracker';
import * as meshtasticMessageLoadLimit from '../lib/meshtasticMessageLoadLimit';
import type { Protocol } from '../lib/protocols/Protocol';
import { useReachCheckStore } from '../lib/reachCheck/reachCheckStore';
import { useRelayCoverageStore } from '../lib/relayCoverage/relayCoverageStore';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { addIdentity, removeIdentity } from './identityStore';
import {
  addMessage,
  claimOutboundMessageId,
  mergeMessageRecordsFromDbForIdentity,
  type MessageRecord,
  type MessageStoreEvent,
  pruneMessageRecordsForIdentityByChannel,
  renameMessageId,
  replaceMessageRecordsForIdentity,
  subscribeMessageStoreEvents,
  updateMessageStatus,
  upsertMessage,
  upsertMessageRecordsForIdentity,
  useMessageStore,
  wasMessageBulkLoaded,
} from './messageStore';

const ID_A = 'identity-a';
const ID_B = 'identity-b';

function sampleRecord(id: string, from = 1): MessageRecord {
  return {
    id,
    from,
    to: 0,
    payload: 'hello',
    channelIndex: 0,
    timestamp: 1_700_000_000_000,
  };
}

describe('messageStore structural sharing', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useRelayCoverageStore.setState({ coverage: {} });
  });

  it('preserves other identity bucket references when adding to one identity', () => {
    addMessage(ID_B, sampleRecord('b1'));
    const bucketBefore = useMessageStore.getState().messages[ID_B];

    addMessage(ID_A, sampleRecord('a1'));

    expect(useMessageStore.getState().messages[ID_B]).toBe(bucketBefore);
    expect(useMessageStore.getState().messages[ID_A]?.a1).toBeDefined();
  });

  it('no-ops when inserting an identical record', () => {
    const record = sampleRecord('same');
    addMessage(ID_A, record);
    const stateBefore = useMessageStore.getState();

    addMessage(ID_A, { ...record });

    expect(useMessageStore.getState()).toBe(stateBefore);
  });

  it('updates an existing record when only MeshCore wire/dedupe metadata changes', () => {
    const base: MessageRecord = {
      ...sampleRecord('metadata'),
      meshcoreDedupeKey: 'Alice: hi',
    };
    upsertMessage(ID_A, base);

    upsertMessage(ID_A, { ...base, meshcoreWireText: '@[Bob] hi' });
    expect(useMessageStore.getState().messages[ID_A]?.metadata?.meshcoreWireText).toBe('@[Bob] hi');

    upsertMessage(ID_A, { ...base, meshcoreWireText: '@[Bob] hi', meshcoreDedupeKey: 'new-key' });
    expect(useMessageStore.getState().messages[ID_A]?.metadata?.meshcoreDedupeKey).toBe('new-key');
  });
});

describe('messageStore replace and prune', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
  });

  it('replaceMessageRecordsForIdentity clears prior rows including empty reload', () => {
    addMessage(ID_A, sampleRecord('a1', 1));
    addMessage(ID_A, { ...sampleRecord('a2', 1), channelIndex: 1 });
    replaceMessageRecordsForIdentity(ID_A, []);
    expect(Object.keys(useMessageStore.getState().messages[ID_A] ?? {})).toHaveLength(0);
  });

  it('replaceMessageRecordsForIdentity replaces bucket with DB snapshot', () => {
    addMessage(ID_A, sampleRecord('old', 1));
    replaceMessageRecordsForIdentity(ID_A, [sampleRecord('new', 2)]);
    const bucket = useMessageStore.getState().messages[ID_A];
    expect(bucket?.old).toBeUndefined();
    expect(bucket?.new?.from).toBe(2);
  });

  it('mergeMessageRecordsFromDbForIdentity keeps live rows missing from DB', () => {
    addMessage(ID_A, sampleRecord('live', 1));
    mergeMessageRecordsFromDbForIdentity(ID_A, [sampleRecord('db', 2)]);
    const bucket = useMessageStore.getState().messages[ID_A];
    expect(bucket?.live?.from).toBe(1);
    expect(bucket?.db?.from).toBe(2);
  });

  it('mergeMessageRecordsFromDbForIdentity lets DB win on id collision', () => {
    addMessage(ID_A, { ...sampleRecord('same', 1), payload: 'live' });
    mergeMessageRecordsFromDbForIdentity(ID_A, [{ ...sampleRecord('same', 9), payload: 'db' }]);
    expect(useMessageStore.getState().messages[ID_A]?.same?.payload).toBe('db');
    expect(useMessageStore.getState().messages[ID_A]?.same?.from).toBe(9);
  });

  it('tracks bulk-load provenance per stored record, not per id', () => {
    upsertMessageRecordsForIdentity(ID_A, [sampleRecord('shared', 1)]);
    addMessage(ID_B, sampleRecord('shared', 2));
    const state = useMessageStore.getState().messages;
    expect(wasMessageBulkLoaded(state[ID_A].shared)).toBe(true);
    expect(wasMessageBulkLoaded(state[ID_B].shared)).toBe(false);

    addMessage(ID_A, { ...sampleRecord('shared', 1), payload: 'live edit' });
    expect(wasMessageBulkLoaded(useMessageStore.getState().messages[ID_A].shared)).toBe(false);
  });

  it('mergeMessageRecordsFromDbForIdentity marks DB rows but never demotes a live record', () => {
    addMessage(ID_A, { ...sampleRecord('same', 1), payload: 'live' });
    mergeMessageRecordsFromDbForIdentity(ID_A, [
      { ...sampleRecord('same', 9), payload: 'db' },
      sampleRecord('db-only', 2),
    ]);
    const bucket = useMessageStore.getState().messages[ID_A];
    expect(wasMessageBulkLoaded(bucket['db-only'])).toBe(true);
    expect(wasMessageBulkLoaded(bucket.same)).toBe(false);
  });

  it('pruneMessageRecordsForIdentityByChannel removes one channel slice', () => {
    addMessage(ID_A, sampleRecord('ch0', 1));
    addMessage(ID_A, { ...sampleRecord('ch1', 1), id: 'ch1', channelIndex: 1 });
    pruneMessageRecordsForIdentityByChannel(ID_A, 0);
    const bucket = useMessageStore.getState().messages[ID_A];
    expect(bucket?.ch0).toBeUndefined();
    expect(bucket?.ch1).toBeDefined();
  });
});

describe('messageStore rename / status guards for Reticulum Completes', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useRelayCoverageStore.setState({ coverage: {} });
    resetHeardRepeatWindowsForTests();
  });

  it('renameMessageId re-keys relay coverage with the message id', () => {
    const pending = 'reticulum-pending-1';
    const hash = 'cc'.repeat(32);
    addMessage(ID_A, { ...sampleRecord(pending), status: 'sending' });
    useRelayCoverageStore.getState().set(ID_A, pending, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
      predictedFirstHop: 'abcdef',
    });

    renameMessageId(ID_A, pending, hash);

    expect(useRelayCoverageStore.getState().coverageFor(ID_A, pending)).toBeUndefined();
    expect(useRelayCoverageStore.getState().coverageFor(ID_A, hash)?.predictedRelayHops).toBe(2);
  });

  it('renameMessageId moves a reach check entry with the message id', () => {
    useReachCheckStore.setState({ entries: {} });
    const pending = 'out:1700000000000:abc';
    const wireId = '305419896';
    addMessage(ID_A, { ...sampleRecord(pending), status: 'sending' });
    useReachCheckStore.getState().start(ID_A, pending, {
      origin: 'https://rangecheck.example.org',
      sessionId: 's1',
      code: 'MHC-1A2B3C',
      session: null,
      state: 'polling',
      startedAt: 1,
    });

    renameMessageId(ID_A, pending, wireId);

    expect(useReachCheckStore.getState().entryFor(ID_A, pending)).toBeUndefined();
    expect(useReachCheckStore.getState().entryFor(ID_A, wireId)?.sessionId).toBe('s1');
  });

  it('renameMessageId keeps MeshCore heard-repeat window on the new message id', () => {
    const provisional = 'out:meshcore-1';
    const persisted = 'wire-meshcore-1';
    const repeaterId = 0x0a0b0c0d;
    addMessage(ID_A, { ...sampleRecord(provisional), status: 'sending' });
    openHeardRepeatWindow(ID_A, provisional);

    renameMessageId(ID_A, provisional, persisted);

    recordMeshcoreRfRx({
      identityId: ID_A,
      isOwnMeshcoreTx: true,
      pathBytes: [meshcoreNodeHash(repeaterId)],
      pathHashSizeBytes: 1,
      myNodeNum: 0x01020304,
      candidates: [{ node_id: repeaterId, last_heard: 200 }],
      resolveRepeater: (nodeId) => (nodeId === repeaterId ? { nodeId, name: 'Rep Alpha' } : null),
    });

    expect(useRelayCoverageStore.getState().coverageFor(ID_A, provisional)).toBeUndefined();
    expect(useRelayCoverageStore.getState().coverageFor(ID_A, persisted)?.heardRepeaters).toEqual([
      { nodeId: repeaterId, name: 'Rep Alpha', snr: undefined, rssi: undefined },
    ]);
  });

  it('renameMessageId keeps hops-only predicted coverage (no via) after pending→hash', () => {
    const pending = 'reticulum-pending-hops-only';
    const hash = 'dd'.repeat(32);
    addMessage(ID_A, { ...sampleRecord(pending), status: 'sending' });
    useRelayCoverageStore.getState().set(ID_A, pending, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
    });

    renameMessageId(ID_A, pending, hash);

    const coverage = useRelayCoverageStore.getState().coverageFor(ID_A, hash);
    expect(coverage?.predictedRelayHops).toBe(2);
    expect(coverage?.predictedFirstHop).toBeUndefined();
    expect(useRelayCoverageStore.getState().coverageFor(ID_A, pending)).toBeUndefined();
  });

  it('claimOutboundMessageId keeps an unrelated occupant and suffixes the new send', () => {
    addMessage(ID_A, { ...sampleRecord('1'), payload: 'previous session', status: 'acked' });

    const id = claimOutboundMessageId(ID_A, '1', {
      from: 1,
      payload: 'new all',
      timestamp: 1_700_000_001_000,
    });

    expect(id).toBe('1-2');
    const bucket = useMessageStore.getState().messages[ID_A] ?? {};
    expect(bucket['1']?.payload).toBe('previous session');
    // Suffixed ids still parse back to the wire id for routing-ACK matching.
    expect(Number.parseInt(id, 10)).toBe(1);
  });

  it('claimOutboundMessageId reuses the id for the same logical message', () => {
    addMessage(ID_A, sampleRecord('7'));

    expect(
      claimOutboundMessageId(ID_A, '7', {
        from: 1,
        payload: 'hello',
        timestamp: 1_700_000_000_000,
      }),
    ).toBe('7');
  });

  it('claimOutboundMessageId finds the next free suffix', () => {
    addMessage(ID_A, { ...sampleRecord('1'), payload: 'old one' });
    addMessage(ID_A, { ...sampleRecord('1-2'), payload: 'old two' });

    expect(
      claimOutboundMessageId(ID_A, '1', {
        from: 1,
        payload: 'new all',
        timestamp: 1_700_000_002_000,
      }),
    ).toBe('1-3');
  });

  it('claimOutboundMessageId keeps the base id when it is free', () => {
    expect(
      claimOutboundMessageId(ID_A, '9', {
        from: 1,
        payload: 'first send',
        timestamp: 1_700_000_003_000,
      }),
    ).toBe('9');
  });

  it('claimOutboundMessageId never returns an occupied suffix', () => {
    addMessage(ID_A, { ...sampleRecord('1'), payload: 'occupant' });
    for (let n = 2; n <= 10; n++) {
      addMessage(ID_A, { ...sampleRecord(`1-${n}`), payload: `old ${n}` });
    }

    const id = claimOutboundMessageId(ID_A, '1', {
      from: 1,
      payload: 'new all',
      timestamp: 1_700_000_002_000,
    });

    expect(id).toBe('1-11');
    expect(useMessageStore.getState().messages[ID_A]?.[id]).toBeUndefined();
  });

  it('renameMessageId does not clobber an acked Completes target', () => {
    const successHash = 'aa'.repeat(32);
    const failedHash = 'bb'.repeat(32);
    addMessage(ID_A, {
      ...sampleRecord(successHash),
      payload: 'just delivered',
      status: 'acked',
      timestamp: 2_000,
    });
    addMessage(ID_A, {
      ...sampleRecord(failedHash),
      payload: 'older failed',
      status: 'sending',
      timestamp: 1_000,
    });

    renameMessageId(ID_A, failedHash, successHash);

    const bucket = useMessageStore.getState().messages[ID_A] ?? {};
    expect(bucket[failedHash]).toBeUndefined();
    expect(bucket[successHash]).toMatchObject({
      payload: 'just delivered',
      status: 'acked',
    });
  });

  it('renameMessageId onto acked Completes drops from coverage without touching to coverage', () => {
    const successHash = 'aa'.repeat(32);
    const failedHash = 'bb'.repeat(32);
    addMessage(ID_A, {
      ...sampleRecord(successHash),
      payload: 'just delivered',
      status: 'acked',
      timestamp: 2_000,
    });
    addMessage(ID_A, {
      ...sampleRecord(failedHash),
      payload: 'older failed',
      status: 'sending',
      timestamp: 1_000,
    });
    useRelayCoverageStore.getState().set(ID_A, successHash, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 1,
      predictedFirstHop: 'deadbeef',
    });
    useRelayCoverageStore.getState().set(ID_A, failedHash, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 9,
      predictedFirstHop: 'badbad',
    });

    renameMessageId(ID_A, failedHash, successHash);

    expect(useRelayCoverageStore.getState().coverageFor(ID_A, failedHash)).toBeUndefined();
    expect(useRelayCoverageStore.getState().coverageFor(ID_A, successHash)).toMatchObject({
      predictedRelayHops: 1,
      predictedFirstHop: 'deadbeef',
    });
  });

  it('renameMessageId carries voice-memo attachment metadata onto an acked Completes target', () => {
    const successHash = 'aa'.repeat(32);
    const pending = 'reticulum-pending-voice-1';
    addMessage(ID_A, {
      ...sampleRecord(successHash),
      payload: '[voice:1200]',
      status: 'acked',
      timestamp: 2_000,
    });
    addMessage(ID_A, {
      ...sampleRecord(pending),
      payload: '[voice:1200]',
      status: 'sending',
      timestamp: 1_000,
      reticulumAttachmentPath: '/cache/memo.ogg',
      reticulumAttachmentKind: 'audio',
      reticulumAudioMode: 16,
      reticulumAudioDurationSec: 1.2,
    });

    renameMessageId(ID_A, pending, successHash);

    const bucket = useMessageStore.getState().messages[ID_A] ?? {};
    expect(bucket[pending]).toBeUndefined();
    expect(bucket[successHash]).toMatchObject({
      payload: '[voice:1200]',
      status: 'acked',
      reticulumAttachmentPath: '/cache/memo.ogg',
      reticulumAttachmentKind: 'audio',
      reticulumAudioMode: 16,
      reticulumAudioDurationSec: 1.2,
    });
  });

  it('renameMessageId carries audio mode and duration when target already has attachment path', () => {
    const successHash = 'aa'.repeat(32);
    const pending = 'reticulum-pending-voice-2';
    addMessage(ID_A, {
      ...sampleRecord(successHash),
      payload: '[voice:1200]',
      status: 'acked',
      timestamp: 2_000,
      reticulumAttachmentPath: '/cache/from-completes.ogg',
      reticulumAttachmentKind: 'audio',
    });
    addMessage(ID_A, {
      ...sampleRecord(pending),
      payload: '[voice:1200]',
      status: 'sending',
      timestamp: 1_000,
      reticulumAttachmentPath: '/cache/memo.ogg',
      reticulumAttachmentKind: 'audio',
      reticulumAudioMode: 16,
      reticulumAudioDurationSec: 1.2,
    });

    renameMessageId(ID_A, pending, successHash);

    const bucket = useMessageStore.getState().messages[ID_A] ?? {};
    expect(bucket[successHash]).toMatchObject({
      reticulumAttachmentPath: '/cache/from-completes.ogg',
      reticulumAudioMode: 16,
      reticulumAudioDurationSec: 1.2,
    });
  });

  it('renameMessageId still rekeys onto a vacant or non-acked target', () => {
    const pending = 'reticulum-pending-1';
    const hash = 'cc'.repeat(32);
    addMessage(ID_A, {
      ...sampleRecord(pending),
      payload: 'going out',
      status: 'sending',
    });

    renameMessageId(ID_A, pending, hash);

    const bucket = useMessageStore.getState().messages[ID_A] ?? {};
    expect(bucket[pending]).toBeUndefined();
    expect(bucket[hash]).toMatchObject({ id: hash, payload: 'going out', status: 'sending' });
  });

  it('updateMessageStatus to failed ends the reach check of that message only', () => {
    useReachCheckStore.setState({ entries: {} });
    const failedId = 'out:1700000000000:fail';
    const keptId = 'out:1700000000000:keep';
    addMessage(ID_A, { ...sampleRecord(failedId), status: 'sending' });
    addMessage(ID_A, { ...sampleRecord(keptId), status: 'sending' });
    const entry = {
      origin: 'https://rangecheck.example.org',
      code: 'MHC-1A2B3C',
      session: null,
      state: 'polling' as const,
      startedAt: 1,
    };
    useReachCheckStore.getState().start(ID_A, failedId, { ...entry, sessionId: 's-fail' });
    useReachCheckStore.getState().start(ID_A, keptId, { ...entry, sessionId: 's-keep' });

    // No chat row needs to be mounted: the send can fail after the user left the channel.
    updateMessageStatus(ID_A, failedId, 'failed', 'radio refused');
    updateMessageStatus(ID_A, keptId, 'acked');

    expect(useReachCheckStore.getState().entryFor(ID_A, failedId)).toBeUndefined();
    expect(useReachCheckStore.getState().entryFor(ID_A, keptId)?.sessionId).toBe('s-keep');
  });

  it('updateMessageStatus refuses acked → sending', () => {
    const hash = 'dd'.repeat(32);
    addMessage(ID_A, { ...sampleRecord(hash), status: 'acked', payload: 'done' });
    updateMessageStatus(ID_A, hash, 'sending');
    expect(useMessageStore.getState().messages[ID_A]?.[hash]?.status).toBe('acked');
  });
});

describe('messageStore events', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
  });

  it('emits added, updated for edits, and renamed only for real renames', () => {
    const events: MessageStoreEvent[] = [];
    const unsubscribe = subscribeMessageStoreEvents((e) => events.push(e));
    try {
      addMessage(ID_A, sampleRecord('m1'));
      addMessage(ID_A, { ...sampleRecord('m1'), payload: 'edited' });
      upsertMessage(ID_A, sampleRecord('m2'));
      renameMessageId(ID_A, 'm1', 'm1');
      renameMessageId(ID_A, 'missing', 'x');
      renameMessageId(ID_A, 'm1', 'wire-1');
    } finally {
      unsubscribe();
    }
    expect(events.map((e) => (e.type === 'added' ? `added:${e.record.id}` : e.type))).toEqual([
      'added:m1',
      'updated',
      'added:m2',
      'renamed',
    ]);
    expect(events[1]).toMatchObject({
      type: 'updated',
      identityId: ID_A,
      record: { id: 'm1', payload: 'edited' },
    });
    expect(events[3]).toEqual({ type: 'renamed', identityId: ID_A, fromId: 'm1', toId: 'wire-1' });
  });

  it('stops emitting after unsubscribe and isolates throwing listeners', () => {
    const { spy, restore } = mockConsoleWarn();
    try {
      const good = vi.fn();
      const unsubBad = subscribeMessageStoreEvents(() => {
        throw new Error('boom');
      });
      const unsubGood = subscribeMessageStoreEvents(good);
      addMessage(ID_A, sampleRecord('e1'));
      expect(good).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalled();
      unsubGood();
      unsubBad();
      addMessage(ID_A, sampleRecord('e2'));
      expect(good).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });
});

describe('messageStore live trim', () => {
  const TRIM_ID = 'identity-trim-mt';

  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useRelayCoverageStore.setState({ coverage: {} });
    resetHeardRepeatWindowsForTests();
    vi.spyOn(meshtasticMessageLoadLimit, 'getMeshtasticMessageLoadLimit').mockReturnValue(3);
    addIdentity({
      id: TRIM_ID,
      protocol: { type: 'meshtastic' } as unknown as Protocol,
      signature: '',
      transports: [],
      createdAt: 0,
      lastSeenAt: 0,
    });
  });

  afterEach(() => {
    removeIdentity(TRIM_ID);
    vi.restoreAllMocks();
  });

  it('addMessage drops oldest rows past the Meshtastic load limit', () => {
    addMessage(TRIM_ID, { ...sampleRecord('old'), timestamp: 1 });
    addMessage(TRIM_ID, { ...sampleRecord('mid'), timestamp: 2 });
    addMessage(TRIM_ID, { ...sampleRecord('new'), timestamp: 3 });
    addMessage(TRIM_ID, { ...sampleRecord('newest'), timestamp: 4 });

    const bucket = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(Object.keys(bucket).sort()).toEqual(['mid', 'new', 'newest']);
    expect(bucket.old).toBeUndefined();
  });

  it('upsertMessage insert trims; update of an existing id does not', () => {
    upsertMessage(TRIM_ID, { ...sampleRecord('a'), timestamp: 1 });
    upsertMessage(TRIM_ID, { ...sampleRecord('b'), timestamp: 2 });
    upsertMessage(TRIM_ID, { ...sampleRecord('c'), timestamp: 3 });
    expect(Object.keys(useMessageStore.getState().messages[TRIM_ID] ?? {})).toHaveLength(3);

    upsertMessage(TRIM_ID, { ...sampleRecord('a'), timestamp: 1, payload: 'edited' });
    const afterUpdate = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(Object.keys(afterUpdate).sort()).toEqual(['a', 'b', 'c']);
    expect(afterUpdate.a?.payload).toBe('edited');

    upsertMessage(TRIM_ID, { ...sampleRecord('d'), timestamp: 4 });
    const afterInsert = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(Object.keys(afterInsert).sort()).toEqual(['b', 'c', 'd']);
  });

  it('bulk upsertMessageRecordsForIdentity does not trim past the live cap', () => {
    upsertMessageRecordsForIdentity(TRIM_ID, [
      { ...sampleRecord('b1'), timestamp: 1 },
      { ...sampleRecord('b2'), timestamp: 2 },
      { ...sampleRecord('b3'), timestamp: 3 },
      { ...sampleRecord('b4'), timestamp: 4 },
    ]);
    expect(Object.keys(useMessageStore.getState().messages[TRIM_ID] ?? {}).sort()).toEqual([
      'b1',
      'b2',
      'b3',
      'b4',
    ]);
  });

  it('removes relay coverage for an evicted message id', () => {
    addMessage(TRIM_ID, { ...sampleRecord('old'), timestamp: 1 });
    useRelayCoverageStore.getState().set(TRIM_ID, 'old', {
      protocol: 'meshtastic',
      mode: 'predicted',
      predictedRelayHops: 1,
    });
    addMessage(TRIM_ID, { ...sampleRecord('mid'), timestamp: 2 });
    addMessage(TRIM_ID, { ...sampleRecord('new'), timestamp: 3 });
    addMessage(TRIM_ID, { ...sampleRecord('newest'), timestamp: 4 });

    expect(useRelayCoverageStore.getState().coverageFor(TRIM_ID, 'old')).toBeUndefined();
    expect(useMessageStore.getState().messages[TRIM_ID]?.old).toBeUndefined();
  });

  it('drops multiple oldest rows when the live cap shrinks mid-session', () => {
    addMessage(TRIM_ID, { ...sampleRecord('a'), timestamp: 1 });
    addMessage(TRIM_ID, { ...sampleRecord('b'), timestamp: 2 });
    addMessage(TRIM_ID, { ...sampleRecord('c'), timestamp: 3 });
    expect(Object.keys(useMessageStore.getState().messages[TRIM_ID] ?? {})).toHaveLength(3);

    vi.mocked(meshtasticMessageLoadLimit.getMeshtasticMessageLoadLimit).mockReturnValue(1);
    addMessage(TRIM_ID, { ...sampleRecord('d'), timestamp: 4 });

    const bucket = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(Object.keys(bucket)).toEqual(['d']);
  });
});

describe.each(['meshcore', 'reticulum'] as const)(
  'messageStore live trim hard cap (%s)',
  (type) => {
    const TRIM_ID = `identity-trim-${type}`;

    beforeEach(() => {
      useMessageStore.setState({ messages: {} });
      useRelayCoverageStore.setState({ coverage: {} });
      // Meshtastic load limit stays tiny so a mistaken branch would under-cap.
      vi.spyOn(meshtasticMessageLoadLimit, 'getMeshtasticMessageLoadLimit').mockReturnValue(3);
      addIdentity({
        id: TRIM_ID,
        protocol: { type } as unknown as Protocol,
        signature: '',
        transports: [],
        createdAt: 0,
        lastSeenAt: 0,
      });
    });

    afterEach(() => {
      removeIdentity(TRIM_ID);
      vi.restoreAllMocks();
    });

    it(`retains ${MAX_IN_MEMORY_CHAT_MESSAGES} after live overflow past the hard cap`, () => {
      const seeded: MessageRecord[] = [];
      for (let i = 0; i < MAX_IN_MEMORY_CHAT_MESSAGES; i++) {
        seeded.push({ ...sampleRecord(`m${i}`), timestamp: i + 1 });
      }
      // Bulk seed avoids O(n²) live inserts; one live add exercises the non-Meshtastic cap.
      replaceMessageRecordsForIdentity(TRIM_ID, seeded);
      addMessage(TRIM_ID, {
        ...sampleRecord('overflow'),
        timestamp: MAX_IN_MEMORY_CHAT_MESSAGES + 1,
      });

      const bucket = useMessageStore.getState().messages[TRIM_ID] ?? {};
      expect(Object.keys(bucket)).toHaveLength(MAX_IN_MEMORY_CHAT_MESSAGES);
      expect(bucket.m0).toBeUndefined();
      expect(bucket.overflow).toBeDefined();
      expect(meshtasticMessageLoadLimit.getMeshtasticMessageLoadLimit).not.toHaveBeenCalled();
    });
  },
);

describe('messageStore MeshCore fair channel floors', () => {
  const TRIM_ID = 'identity-trim-meshcore-floors';

  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    addIdentity({
      id: TRIM_ID,
      protocol: { type: 'meshcore' } as unknown as Protocol,
      signature: '',
      transports: [],
      createdAt: 0,
      lastSeenAt: 0,
    });
  });

  afterEach(() => {
    removeIdentity(TRIM_ID);
  });

  it('keeps a quiet channel when a live insert follows a >2000 fair hydration', () => {
    const seeded: MessageRecord[] = [];
    for (let channel = 0; channel < 21; channel++) {
      for (let i = 0; i < 100; i++) {
        seeded.push({
          ...sampleRecord(`${channel}-${i}`),
          channelIndex: channel,
          timestamp: channel * 1_000 + i,
        });
      }
    }
    replaceMessageRecordsForIdentity(TRIM_ID, seeded);
    addMessage(TRIM_ID, {
      ...sampleRecord('live'),
      channelIndex: 20,
      timestamp: 999_999,
    });

    const bucket = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(bucket['0-0']).toBeDefined();
    expect(Object.values(bucket).filter((message) => message.channelIndex === 0)).toHaveLength(100);
    expect(bucket.live).toBeDefined();
  });
});

describe('messageStore live trim keeps sending rows', () => {
  const TRIM_ID = 'identity-trim-sending';

  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    vi.spyOn(meshtasticMessageLoadLimit, 'getMeshtasticMessageLoadLimit').mockReturnValue(2);
    addIdentity({
      id: TRIM_ID,
      protocol: { type: 'meshtastic' } as unknown as Protocol,
      signature: '',
      transports: [],
      createdAt: 0,
      lastSeenAt: 0,
    });
  });

  afterEach(() => {
    removeIdentity(TRIM_ID);
    vi.restoreAllMocks();
  });

  it('does not evict a sending row when a newer message arrives', () => {
    addMessage(TRIM_ID, { ...sampleRecord('old'), timestamp: 1, status: 'sending' });
    addMessage(TRIM_ID, { ...sampleRecord('mid'), timestamp: 2 });
    addMessage(TRIM_ID, { ...sampleRecord('new'), timestamp: 3 });
    const bucket = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(bucket.old?.status).toBe('sending');
    expect(bucket.new).toBeDefined();
    expect(bucket.mid).toBeUndefined();
  });

  it('emits added only when the inserted id remains', () => {
    addMessage(TRIM_ID, { ...sampleRecord('a'), timestamp: 2 });
    addMessage(TRIM_ID, { ...sampleRecord('b'), timestamp: 3 });
    const events: MessageStoreEvent[] = [];
    const unsubscribe = subscribeMessageStoreEvents((event) => {
      events.push(event);
    });
    // A record that arrives already carrying an older receipt is the oldest row, so the cap drops it.
    addMessage(TRIM_ID, { ...sampleRecord('ancient'), timestamp: 1, receivedAt: 1 });
    unsubscribe();
    expect(useMessageStore.getState().messages[TRIM_ID]?.ancient).toBeUndefined();
    expect(events.filter((event) => event.type === 'added')).toEqual([]);
  });

  it('keeps a message that just arrived with an old sender clock and drops the oldest receipt', () => {
    addMessage(TRIM_ID, { ...sampleRecord('a'), timestamp: 2 });
    addMessage(TRIM_ID, { ...sampleRecord('b'), timestamp: 3 });
    addMessage(TRIM_ID, { ...sampleRecord('late clock'), timestamp: 1 });
    const bucket = useMessageStore.getState().messages[TRIM_ID] ?? {};
    expect(Object.keys(bucket).sort()).toEqual(['b', 'late clock']);
  });
});

describe('messageStore ordered message ids', () => {
  const ID = 'identity-ordered-ids';

  beforeEach(() => {
    useMessageStore.setState({ messages: {}, orderedMessageIds: {} });
  });

  it('inserts new ids in receive order', () => {
    upsertMessage(ID, { ...sampleRecord('b'), timestamp: 2, receivedAt: 2 });
    upsertMessage(ID, { ...sampleRecord('a'), timestamp: 1, receivedAt: 1 });
    expect(useMessageStore.getState().orderedMessageIds[ID]).toEqual(['a', 'b']);
  });

  it('keeps ordered ids stable when an existing row is updated in place', () => {
    upsertMessage(ID, { ...sampleRecord('a'), timestamp: 1, receivedAt: 1 });
    upsertMessage(ID, { ...sampleRecord('b'), timestamp: 2, receivedAt: 2 });
    const before = useMessageStore.getState().orderedMessageIds[ID];
    upsertMessage(ID, { ...sampleRecord('a'), timestamp: 1, receivedAt: 1, payload: 'edited' });
    const after = useMessageStore.getState().orderedMessageIds[ID];
    expect(after).toEqual(['a', 'b']);
    expect(after).toBe(before);
  });

  it('keeps sending rows in ordered ids when live trim runs', () => {
    const TRIM_ID = 'identity-ordered-trim';
    useMessageStore.setState({ messages: {}, orderedMessageIds: {} });
    vi.spyOn(meshtasticMessageLoadLimit, 'getMeshtasticMessageLoadLimit').mockReturnValue(2);
    addIdentity({
      id: TRIM_ID,
      protocol: { type: 'meshtastic' } as unknown as Protocol,
      signature: '',
      transports: [],
      createdAt: 0,
      lastSeenAt: 0,
    });
    try {
      addMessage(TRIM_ID, {
        ...sampleRecord('old'),
        timestamp: 1,
        status: 'sending',
        receivedAt: 1,
      });
      addMessage(TRIM_ID, { ...sampleRecord('mid'), timestamp: 2, receivedAt: 2 });
      addMessage(TRIM_ID, { ...sampleRecord('new'), timestamp: 3, receivedAt: 3 });
      expect(useMessageStore.getState().orderedMessageIds[TRIM_ID]).toEqual(['old', 'new']);
    } finally {
      removeIdentity(TRIM_ID);
      vi.restoreAllMocks();
    }
  });
});

describe('messageStore receipt times', () => {
  const ID = 'identity-receipts';
  const stored = (id: string) => useMessageStore.getState().messages[ID]?.[id];

  beforeEach(() => {
    useMessageStore.setState({ messages: {}, orderedMessageIds: {} });
  });

  it('stamps a first sighting and keeps that receipt when the message arrives again', () => {
    upsertMessage(ID, sampleRecord('m'));
    const first = stored('m')?.receivedAt;
    expect(typeof first).toBe('number');
    upsertMessage(ID, { ...sampleRecord('m'), receivedAt: first! + 5_000 });
    addMessage(ID, { ...sampleRecord('m'), payload: 'edited', receivedAt: first! + 9_000 });
    expect(stored('m')?.receivedAt).toBe(first);
  });

  it('takes an earlier receipt carried by a merged copy of the same message', () => {
    upsertMessage(ID, sampleRecord('m'));
    upsertMessage(ID, { ...sampleRecord('m'), receivedAt: 42 });
    expect(stored('m')?.receivedAt).toBe(42);
  });

  it('leaves a row loaded without a receipt without one when the message arrives again', () => {
    replaceMessageRecordsForIdentity(ID, [sampleRecord('old')]);
    upsertMessage(ID, sampleRecord('old'));
    addMessage(ID, { ...sampleRecord('old'), payload: 'again' });
    expect(stored('old')?.receivedAt).toBeUndefined();
  });

  it('lets a stored row without a receipt win over a live stamp, and keeps an earlier stored one', () => {
    upsertMessage(ID, sampleRecord('replayed old'));
    upsertMessage(ID, { ...sampleRecord('kept'), receivedAt: 500 });
    mergeMessageRecordsFromDbForIdentity(ID, [
      { ...sampleRecord('replayed old'), status: 'acked' },
      { ...sampleRecord('kept'), receivedAt: 900, status: 'acked' },
    ]);
    expect(stored('replayed old')?.receivedAt).toBeUndefined();
    expect(stored('kept')?.receivedAt).toBe(500);
    upsertMessageRecordsForIdentity(ID, [{ ...sampleRecord('kept'), receivedAt: 300 }]);
    expect(stored('kept')?.receivedAt).toBe(300);
  });

  it('keeps the first receipt when a sent row is renamed onto its delivered copy', () => {
    upsertMessage(ID, { ...sampleRecord('pending'), receivedAt: 100, status: 'sending' });
    upsertMessage(ID, { ...sampleRecord('hash'), receivedAt: 200, status: 'acked' });
    renameMessageId(ID, 'pending', 'hash');
    expect(stored('hash')?.receivedAt).toBe(100);
  });
});
