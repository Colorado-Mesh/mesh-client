import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LORA_BLOCKLIST_SCOPE_ID } from '@/renderer/lib/loraBlocklist';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { useMecpBlockStore } from '@/renderer/stores/mecpBlockStore';
import {
  addMessage,
  type MessageRecord,
  renameMessageId,
  resetBulkLoadedMessageIdsForTests,
  upsertMessageRecordsForIdentity,
  useMessageStore,
} from '@/renderer/stores/messageStore';

import { tryParseMecp } from './mecp/mecpMessages';
import {
  awaitNetworkAck,
  isNetworkAckCancelledError,
  isPeerMecpNetworkAck,
  MESHCORE_NETWORK_ACK_TIMEOUT_MS,
  MESHTASTIC_NETWORK_ACK_TIMEOUT_MS,
  NETWORK_ACK_CANCELLED_KEY,
  NETWORK_ACK_FAILED_KEY,
  NETWORK_ACK_TIMEOUT_KEY,
  networkAckTimeoutMs,
  readTransportVerdict,
} from './networkAckAwait';
import { useRelayCoverageStore } from './relayCoverage/relayCoverageStore';
import { RETICULUM_RECEIPT_TIMEOUT_MS } from './reticulumOutboundReceipt';

const IDENTITY = 'ack-test-identity';
const OWN_NODE = 1;
const PEER_NODE = 77;

function record(overrides: Partial<MessageRecord> & Pick<MessageRecord, 'id'>): MessageRecord {
  return {
    from: OWN_NODE,
    to: 42,
    payload: 'hello',
    channelIndex: -1,
    timestamp: Date.now(),
    status: 'sending',
    ...overrides,
  };
}

function patch(id: string, fields: Partial<MessageRecord>): void {
  useMessageStore.setState((s) => {
    const bucket = s.messages[IDENTITY] ?? {};
    return {
      messages: { ...s.messages, [IDENTITY]: { ...bucket, [id]: { ...bucket[id], ...fields } } },
    };
  });
}

function mecp(payload: string) {
  const parsed = tryParseMecp(payload);
  if (parsed == null) throw new Error(`not MECP: ${payload}`);
  return parsed;
}

describe('isPeerMecpNetworkAck', () => {
  it.each([
    ['R01 echoing our code', 'MECP/0/M01', 'MECP/0/R01 M01 on way', true],
    ['R01 echoing another code', 'MECP/0/M01', 'MECP/0/R01 T04', false],
    ['bare R01 with our severity', 'MECP/0/M01', 'MECP/0/R01', true],
    ['bare R01 with other severity', 'MECP/0/M01', 'MECP/2/R01', false],
    ['B02 for our beacon', 'MECP/0/B01', 'MECP/0/B02 heard you', true],
    ['B02 for a non-beacon', 'MECP/0/M01', 'MECP/0/B02', false],
    ['relayed copy', 'MECP/0/M01 ridge', 'MECP/0/M01 ridge', true],
    ['different report', 'MECP/0/M01 ridge', 'MECP/1/T04 valley', false],
    ['drill R01 cannot ACK real MAYDAY', 'MECP/0/M01', 'MECP/0/D01 R01 M01', false],
    ['routine R01 cannot ACK MAYDAY even echoing M01', 'MECP/0/M01', 'MECP/3/R01 M01', false],
    ['urgent R01 cannot ACK MAYDAY', 'MECP/0/M01', 'MECP/1/R01 M01', false],
    ['mismatched-severity B02 cannot ACK MAYDAY beacon', 'MECP/0/B01', 'MECP/2/B02', false],
  ])('%s → %s', (_label, ours, incoming, expected) => {
    expect(isPeerMecpNetworkAck(mecp(ours), mecp(incoming))).toBe(expected);
  });
});

describe('readTransportVerdict', () => {
  beforeEach(() => {
    useRelayCoverageStore.setState({ coverage: {} });
  });

  it('meshtastic: device or MQTT ack counts; fails only when both transports are done', () => {
    expect(readTransportVerdict('meshtastic', IDENTITY, record({ id: 'a', status: 'acked' }))).toBe(
      'acked',
    );
    expect(
      readTransportVerdict(
        'meshtastic',
        IDENTITY,
        record({ id: 'a', status: 'failed', mqttStatus: 'acked' }),
      ),
    ).toBe('acked');
    expect(
      readTransportVerdict(
        'meshtastic',
        IDENTITY,
        record({ id: 'a', status: 'failed', mqttStatus: 'sending' }),
      ),
    ).toBeUndefined();
    expect(
      readTransportVerdict('meshtastic', IDENTITY, record({ id: 'a', status: 'failed' })),
    ).toBe('failed');
  });

  it('meshcore channel: companion accept is not enough; a heard repeater is', () => {
    const channelMsg = record({ id: 'ch-1', to: 0, channelIndex: 0, status: 'acked' });
    expect(readTransportVerdict('meshcore', IDENTITY, channelMsg)).toBeUndefined();
    useRelayCoverageStore.getState().set(IDENTITY, 'ch-1', {
      protocol: 'meshcore',
      mode: 'binary-heard',
      heardRepeaters: [{ nodeId: 5 }],
    });
    expect(readTransportVerdict('meshcore', IDENTITY, channelMsg)).toBe('acked');
  });

  it('meshcore DM: acked status counts', () => {
    expect(readTransportVerdict('meshcore', IDENTITY, record({ id: 'dm', status: 'acked' }))).toBe(
      'acked',
    );
    expect(readTransportVerdict('meshcore', IDENTITY, record({ id: 'dm', status: 'failed' }))).toBe(
      'failed',
    );
  });

  it('meshcore DM: blocked ends the wait as failed without clearing blocked status', () => {
    const blocked = record({ id: 'dm', status: 'blocked', error: 'chatPanel.sendErrors.destKey' });
    expect(readTransportVerdict('meshcore', IDENTITY, blocked)).toBe('failed');
    expect(blocked.status).toBe('blocked');
  });
});

describe('networkAckTimeoutMs', () => {
  it('maps each protocol to its timeout', () => {
    expect(networkAckTimeoutMs('meshtastic')).toBe(MESHTASTIC_NETWORK_ACK_TIMEOUT_MS);
    expect(networkAckTimeoutMs('meshcore')).toBe(MESHCORE_NETWORK_ACK_TIMEOUT_MS);
    expect(networkAckTimeoutMs('reticulum')).toBe(RETICULUM_RECEIPT_TIMEOUT_MS);
  });
});

describe('awaitNetworkAck', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useRelayCoverageStore.setState({ coverage: {} });
    useMecpBlockStore.setState({ blocked: {} });
    useBlockStore.setState({ byProtocol: {} });
    resetBulkLoadedMessageIdsForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects immediately when the send returned no id', async () => {
    await expect(
      awaitNetworkAck({ protocol: 'meshcore', sendResult: undefined, payload: 'MECP/0/M01' }),
    ).rejects.toThrow(NETWORK_ACK_FAILED_KEY);
  });

  it.each(['meshtastic', 'meshcore'] as const)(
    '%s: resolves when the tracked record is acked',
    async (protocol) => {
      addMessage(IDENTITY, record({ id: '501' }));
      const wait = awaitNetworkAck({ protocol, sendResult: '501', payload: 'MECP/0/M01' });
      patch('501', { status: 'acked' });
      await expect(wait).resolves.toBeUndefined();
    },
  );

  it.each(['meshtastic', 'meshcore'] as const)(
    '%s: rejects with the record error when the send fails',
    async (protocol) => {
      addMessage(IDENTITY, record({ id: '502' }));
      const wait = awaitNetworkAck({ protocol, sendResult: '502', payload: 'MECP/0/M01' });
      patch('502', { status: 'failed', error: 'chatPanel.sendErrors.timeout' });
      await expect(wait).rejects.toThrow('chatPanel.sendErrors.timeout');
    },
  );

  it('reticulum: resolves on the LXMF receipt', async () => {
    addMessage(IDENTITY, record({ id: 'lx-1' }));
    const wait = awaitNetworkAck({
      protocol: 'reticulum',
      sendResult: 'lx-1',
      payload: 'MECP/0/M01',
      identityId: IDENTITY,
    });
    patch('lx-1', { status: 'acked' });
    await expect(wait).resolves.toBeUndefined();
  });

  it('meshtastic: follows a tempId → wire packet id rename', async () => {
    addMessage(IDENTITY, record({ id: '700' }));
    const wait = awaitNetworkAck({ protocol: 'meshtastic', sendResult: '700', payload: 'hi' });
    renameMessageId(IDENTITY, '700', '9001');
    patch('9001', { status: 'acked' });
    await expect(wait).resolves.toBeUndefined();
  });

  it('resolves when a peer ACKs our MECP report', async () => {
    addMessage(IDENTITY, record({ id: '801', payload: 'MECP/0/M01' }));
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '801',
      payload: 'MECP/0/M01',
    });
    addMessage(
      IDENTITY,
      record({ id: 'peer-1', from: PEER_NODE, payload: 'MECP/0/R01 M01', status: undefined }),
    );
    await expect(wait).resolves.toBeUndefined();
  });

  it('resolves when a peer relays the same MECP report', async () => {
    addMessage(IDENTITY, record({ id: '802', payload: 'MECP/0/M01 ridge' }));
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '802',
      payload: 'MECP/0/M01 ridge',
    });
    addMessage(
      IDENTITY,
      record({ id: 'peer-2', from: PEER_NODE, payload: 'MECP/0/M01 ridge', status: undefined }),
    );
    await expect(wait).resolves.toBeUndefined();
  });

  it('ignores our own outbound copies and non-MECP payloads', async () => {
    vi.useFakeTimers();
    addMessage(IDENTITY, record({ id: '803', payload: 'MECP/0/M01' }));
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '803',
      payload: 'MECP/0/M01',
      timeoutMs: 1_000,
    });
    const settled = vi.fn();
    wait.then(settled, settled);
    addMessage(IDENTITY, record({ id: 'own-2', payload: 'MECP/0/R01 M01', status: 'acked' }));
    addMessage(IDENTITY, record({ id: 'chat', from: PEER_NODE, payload: 'R01 M01' }));
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    await expect(wait).rejects.toThrow(NETWORK_ACK_TIMEOUT_KEY);
  });

  it('ignores peer MECP ACKs that arrive on another identity', async () => {
    vi.useFakeTimers();
    addMessage(IDENTITY, record({ id: '804', payload: 'MECP/0/M01' }));
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '804',
      payload: 'MECP/0/M01',
      timeoutMs: 1_000,
    });
    const settled = vi.fn();
    wait.then(settled, settled);
    addMessage(
      'other-identity',
      record({ id: 'peer-3', from: PEER_NODE, payload: 'MECP/0/R01 M01', status: undefined }),
    );
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    await expect(wait).rejects.toThrow(NETWORK_ACK_TIMEOUT_KEY);
  });

  it('rejects with the cancel key when aborted', async () => {
    addMessage(IDENTITY, record({ id: '901' }));
    const controller = new AbortController();
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '901',
      payload: 'MECP/0/M01',
      signal: controller.signal,
    });
    controller.abort();
    const err = await wait.catch((e: unknown) => e);
    expect(isNetworkAckCancelledError(err)).toBe(true);
    expect((err as Error).message).toBe(NETWORK_ACK_CANCELLED_KEY);
  });

  it('rejects with the cancel key when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      awaitNetworkAck({
        protocol: 'meshtastic',
        sendResult: '1',
        payload: 'x',
        signal: controller.signal,
      }),
    ).rejects.toThrow(NETWORK_ACK_CANCELLED_KEY);
  });

  it('ignores blocked senders, drills, historical/S&F/bulk-loaded rows, older timestamps, and mismatched R01', async () => {
    vi.useFakeTimers();
    const startMs = 1_700_000_010_500;
    vi.setSystemTime(startMs);

    useMecpBlockStore.getState().block('meshtastic', String(PEER_NODE), 'Spammer');
    const FULL_BLOCKED = 88;
    useBlockStore.setState({
      byProtocol: {
        meshtastic: {
          identityId: LORA_BLOCKLIST_SCOPE_ID,
          hashes: new Set([String(FULL_BLOCKED)]),
          entries: [{ hash: String(FULL_BLOCKED), createdAt: 1 }],
          loaded: true,
        },
      },
    });

    addMessage(IDENTITY, record({ id: '950', payload: 'MECP/0/M01', timestamp: startMs }));
    const wait = awaitNetworkAck({
      protocol: 'meshtastic',
      sendResult: '950',
      payload: 'MECP/0/M01',
      timeoutMs: 1_000,
    });
    const settled = vi.fn();
    wait.then(settled, settled);

    // 1. MECP-blocked sender
    addMessage(
      IDENTITY,
      record({ id: 'blk-1', from: PEER_NODE, payload: 'MECP/0/R01 M01', status: undefined }),
    );
    // 2. Fully blocked sender (blockStore)
    addMessage(
      IDENTITY,
      record({ id: 'blk-2', from: FULL_BLOCKED, payload: 'MECP/0/R01 M01', status: undefined }),
    );
    // 3. Drill R01 from non-blocked sender
    addMessage(
      IDENTITY,
      record({ id: 'drill-1', from: 99, payload: 'MECP/0/D01 R01 M01', status: undefined }),
    );
    // 4. Lower-severity R01 echoing code
    addMessage(
      IDENTITY,
      record({ id: 'sev-1', from: 99, payload: 'MECP/3/R01 M01', status: undefined }),
    );
    // 5. Historical, Store & Forward, and tapback rows
    addMessage(
      IDENTITY,
      record({
        id: 'hist-1',
        from: 99,
        payload: 'MECP/0/R01 M01',
        isHistory: true,
        status: undefined,
      }),
    );
    addMessage(
      IDENTITY,
      record({
        id: 'sf-1',
        from: 99,
        payload: 'MECP/0/R01 M01',
        viaStoreForward: true,
        status: undefined,
      }),
    );
    addMessage(
      IDENTITY,
      record({
        id: 'tap-1',
        from: 99,
        payload: 'MECP/0/R01 M01',
        tapback: true,
        status: undefined,
      }),
    );
    // 6. Pre-alert local receipt timestamp and stale sender timestamp beyond clock-skew tolerance
    addMessage(
      IDENTITY,
      record({
        id: 'old-rx-1',
        from: 99,
        payload: 'MECP/0/R01 M01',
        timestamp: startMs,
        receivedAt: startMs - 5_000,
        status: undefined,
      }),
    );
    addMessage(
      IDENTITY,
      record({
        id: 'old-1',
        from: 99,
        payload: 'MECP/0/R01 M01',
        timestamp: startMs - 120_000,
        status: undefined,
      }),
    );
    // 7. Bulk-loaded / seeded row
    upsertMessageRecordsForIdentity(IDENTITY, [
      record({ id: 'seed-1', from: 99, payload: 'MECP/0/R01 M01', status: undefined }),
    ]);

    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    await expect(wait).rejects.toThrow(NETWORK_ACK_TIMEOUT_KEY);
  });

  it('accepts a live matching R01 when peer sender clock lags behind local time', async () => {
    vi.useFakeTimers();
    const startMs = 1_700_000_050_000;
    vi.setSystemTime(startMs);
    addMessage(
      IDENTITY,
      record({ id: '960', payload: 'MECP/0/M01', timestamp: startMs, receivedAt: startMs }),
    );
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '960',
      payload: 'MECP/0/M01',
      timeoutMs: 1_000,
    });
    // Peer RTC is 5 seconds behind, but local receipt clock is fresh (after alert start).
    addMessage(
      IDENTITY,
      record({
        id: 'skewed-peer-ack',
        from: PEER_NODE,
        payload: 'MECP/0/R01 M01',
        timestamp: startMs - 5_000,
        receivedAt: startMs + 200,
        status: undefined,
      }),
    );
    await expect(wait).resolves.toBeUndefined();
  });

  it('accepts a live matching R01 without receivedAt when peer clock lags within skew window', async () => {
    vi.useFakeTimers();
    const startMs = 1_700_000_060_000;
    vi.setSystemTime(startMs);
    addMessage(IDENTITY, record({ id: '961', payload: 'MECP/0/M01', timestamp: startMs }));
    const wait = awaitNetworkAck({
      protocol: 'meshcore',
      sendResult: '961',
      payload: 'MECP/0/M01',
      timeoutMs: 1_000,
    });
    addMessage(
      IDENTITY,
      record({
        id: 'skewed-no-rx',
        from: PEER_NODE,
        payload: 'MECP/0/R01 M01',
        timestamp: startMs - 5_000,
        status: undefined,
      }),
    );
    await expect(wait).resolves.toBeUndefined();
  });

  it('accepts a drill B02 D01 ACK for a drill beacon while rejecting it for a real beacon', () => {
    const drillBeacon = tryParseMecp('MECP/0/B01 D01')!;
    const realBeacon = tryParseMecp('MECP/0/B01')!;
    const drillBeaconAck = tryParseMecp('MECP/0/B02 D01')!;
    expect(isPeerMecpNetworkAck(drillBeacon, drillBeaconAck)).toBe(true);
    expect(isPeerMecpNetworkAck(realBeacon, drillBeaconAck)).toBe(false);
  });
});
