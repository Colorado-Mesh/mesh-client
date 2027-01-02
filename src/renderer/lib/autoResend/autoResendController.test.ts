import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getConnection,
  setConnection,
  useConnectionStore,
} from '@/renderer/stores/connectionStore';
import { type IdentityRecord, useIdentityStore } from '@/renderer/stores/identityStore';
import {
  addMessage,
  type MessageRecord,
  renameMessageId,
  useMessageStore,
} from '@/renderer/stores/messageStore';

import { connectionDriver } from '../drivers/ConnectionDriver';
import { resetSerialDeliveryHealthForTests } from '../serialDeliveryHealth';
import { registerMeshtasticSession } from '../sessions/meshtasticSession';
import type { MeshProtocol } from '../types';
import {
  autoResendKey,
  autoResendMessageId,
  type AutoResendSendFn,
  cancelAutoResend,
  giveUpAutoResend,
  isAutoResendEligible,
  resetAutoResendForTests,
  startAutoResend,
  subscribeAutoResendOutcomes,
  useAutoResendStore,
} from './autoResendController';
import { AUTO_RESEND_DELAYS_MS, REGULAR_MESSAGE_MAX_AUTO_RESENDS } from './autoResendPolicy';

const PROTOCOLS = ['meshtastic', 'meshcore', 'reticulum', 'meshcom'] as const;

function identityFor(protocol: MeshProtocol): string {
  return `id-${protocol}`;
}

function protocolOf(identityId: string): MeshProtocol | null {
  return PROTOCOLS.find((p) => identityFor(p) === identityId) ?? null;
}

function dm(id: string, overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id,
    from: 1,
    to: 42,
    payload: 'hello',
    channelIndex: -1,
    timestamp: Date.now(),
    status: 'sending',
    ...overrides,
  };
}

function setStatus(identityId: string, id: string, status: MessageRecord['status']): void {
  useMessageStore.setState((s) => {
    const bucket = s.messages[identityId] ?? {};
    return {
      messages: { ...s.messages, [identityId]: { ...bucket, [id]: { ...bucket[id], status } } },
    };
  });
}

function hasMessage(identityId: string, id: string): boolean {
  return Object.hasOwn(useMessageStore.getState().messages[identityId] ?? {}, id);
}

describe('isAutoResendEligible', () => {
  it('excludes tapbacks, room posts and MECP payloads', () => {
    expect(isAutoResendEligible('meshtastic', dm('1'))).toBe(true);
    expect(isAutoResendEligible('meshtastic', dm('1', { tapback: true }))).toBe(false);
    expect(isAutoResendEligible('meshcore', dm('1', { roomServerId: 'abc' } as never))).toBe(false);
    expect(isAutoResendEligible('meshtastic', dm('1', { payload: 'MECP/0/M01' }))).toBe(false);
  });

  it('excludes blocked and encryption-blocked error rows', () => {
    expect(isAutoResendEligible('meshcore', dm('1', { status: 'blocked' }))).toBe(false);
    expect(
      isAutoResendEligible(
        'meshcore',
        dm('1', { status: 'failed', error: 'chatPanel.sendErrors.missingDestinationKey' }),
      ),
    ).toBe(false);
  });

  it('skips channel sends only where the protocol has no channel delivery ACK', () => {
    const channel = dm('1', { to: 0, channelIndex: 0 });
    expect(isAutoResendEligible('meshtastic', channel)).toBe(true);
    expect(isAutoResendEligible('meshcore', channel)).toBe(false);
    // MeshCom enables DM ACK capability but still skips ALL/GRC auto-resend.
    expect(isAutoResendEligible('meshcom', channel)).toBe(false);
    expect(isAutoResendEligible('meshcom', dm('2'))).toBe(true);
  });
});

describe('autoResendMessageId', () => {
  it('prefers storeId, then reticulum hash, then packetId', () => {
    expect(autoResendMessageId({ storeId: 's', reticulum_message_hash: 'h', packetId: 3 })).toBe(
      's',
    );
    expect(autoResendMessageId({ reticulum_message_hash: 'h', packetId: 3 })).toBe('h');
    expect(autoResendMessageId({ packetId: 3 })).toBe('3');
    expect(autoResendMessageId({})).toBeNull();
  });
});

describe('startAutoResend', () => {
  let stop: () => void = () => {};
  let nextId = 1000;
  let send: ReturnType<typeof vi.fn<AutoResendSendFn>>;
  const deleteFailedOutboundMessage = vi.fn().mockResolvedValue({ changes: 1 });

  beforeEach(() => {
    vi.useFakeTimers();
    resetAutoResendForTests();
    useMessageStore.setState({ messages: {} });
    useConnectionStore.setState({ connections: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    deleteFailedOutboundMessage.mockClear();
    vi.stubGlobal('window', { electronAPI: { db: { deleteFailedOutboundMessage } } });
    send = vi.fn<AutoResendSendFn>((protocol, args) => {
      nextId += 1;
      const id = String(nextId);
      addMessage(identityFor(protocol), dm(id, { payload: args.text }));
      return id;
    });
    stop = startAutoResend(send, protocolOf);
  });

  afterEach(() => {
    stop();
    resetAutoResendForTests();
    registerMeshtasticSession(null);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(PROTOCOLS)(
    '%s: resends a failed message up to 3 times with backoff, then stops',
    (protocol) => {
      const identityId = identityFor(protocol);
      addMessage(identityId, dm('1'));
      let currentId = '1';
      for (let attempt = 1; attempt <= REGULAR_MESSAGE_MAX_AUTO_RESENDS; attempt += 1) {
        setStatus(identityId, currentId, 'failed');
        const entry = useAutoResendStore.getState().entries[autoResendKey(protocol, currentId)];
        expect(entry).toMatchObject({ attempt, messageId: currentId });
        vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[attempt - 1] - 1);
        expect(send).toHaveBeenCalledTimes(attempt - 1);
        vi.advanceTimersByTime(1);
        expect(send).toHaveBeenCalledTimes(attempt);
        expect(send).toHaveBeenLastCalledWith(
          protocol,
          expect.objectContaining({ text: 'hello', destination: 42, retryOfStoreId: currentId }),
        );
        const superseded = currentId;
        currentId = String(nextId);
        expect(hasMessage(identityId, superseded)).toBe(protocol === 'reticulum');
      }
      setStatus(identityId, currentId, 'failed');
      expect(useAutoResendStore.getState().entries).toEqual({});
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(send).toHaveBeenCalledTimes(REGULAR_MESSAGE_MAX_AUTO_RESENDS);
      if (protocol === 'meshtastic' || protocol === 'meshcore') {
        expect(deleteFailedOutboundMessage).toHaveBeenCalledWith(protocol, identityId, 1);
      }
    },
  );

  it.each(PROTOCOLS)('%s: Cancel retry stops the pending resend', (protocol) => {
    const identityId = identityFor(protocol);
    addMessage(identityId, dm('1'));
    setStatus(identityId, '1', 'failed');
    expect(useAutoResendStore.getState().entries[autoResendKey(protocol, '1')]).toBeDefined();
    cancelAutoResend(protocol, '1');
    expect(useAutoResendStore.getState().entries).toEqual({});
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(send).not.toHaveBeenCalled();
    expect(hasMessage(identityId, '1')).toBe(true);
  });

  it.each([
    { written: 'by the node that is connected', from: 2, sends: 1 },
    { written: 'by another node', from: 1, sends: 0 },
    { written: 'before the own node was known', from: 0, sends: 1 },
  ])('resends a message written $written: $sends', ({ from, sends }) => {
    for (const protocol of PROTOCOLS) {
      send.mockClear();
      const identityId = identityFor(protocol);
      setConnection(identityId, { myNodeNum: 2 });
      addMessage(identityId, dm('1', { from }));
      setStatus(identityId, '1', 'failed');
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
      expect(send).toHaveBeenCalledTimes(sends);
      if (sends === 0) expect(hasMessage(identityId, '1')).toBe(true);
    }
  });

  it.each([
    { protocol: 'meshtastic', sends: 0 },
    { protocol: 'meshcore', sends: 0 },
    // Has no identity per mesh profile.
    { protocol: 'reticulum', sends: 1 },
  ] as const)(
    '$protocol: resends after a change of the identity: $sends',
    ({ protocol, sends }) => {
      const identityId = identityFor(protocol);
      addMessage(identityId, dm('1'));
      setStatus(identityId, '1', 'failed');
      const next = { id: 'id-next', protocol: { type: protocol }, transports: [] };
      useIdentityStore.setState({
        identities: { 'id-next': next as unknown as IdentityRecord },
        activeIdentityId: 'id-next',
      });
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
      expect(send).toHaveBeenCalledTimes(sends);
    },
  );

  it('does not wait for a radio of a mesh profile that was left while it was connecting', () => {
    const identityId = identityFor('meshcore');
    addMessage(identityId, dm('1'));
    setStatus(identityId, '1', 'failed');
    setConnection(identityId, { status: 'connecting', myNodeNum: 0 });
    const next = { id: 'id-next', protocol: { type: 'meshcore' }, transports: [] };
    useIdentityStore.setState({
      identities: { 'id-next': next as unknown as IdentityRecord },
      activeIdentityId: 'id-next',
    });
    vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
    expect(send).not.toHaveBeenCalled();
    expect(useAutoResendStore.getState().entries).toEqual({});
  });

  describe.each([
    { protocol: 'meshcore', status: 'connecting', lastNodeNum: 0 },
    { protocol: 'meshcore', status: 'reconnecting', lastNodeNum: 0 },
    // Keeps the number of the previous radio until the next one has said its own.
    { protocol: 'meshtastic', status: 'connecting', lastNodeNum: 1 },
    { protocol: 'meshtastic', status: 'reconnecting', lastNodeNum: 1 },
    // Without a radio, MQTT can refuse the message: the channels are the radio's.
    { protocol: 'meshtastic', status: 'reconnecting', lastNodeNum: 1, mqttStatus: 'connected' },
    { protocol: 'meshcore', status: 'reconnecting', lastNodeNum: 1, mqttStatus: 'connected' },
  ] as const)(
    '$protocol, $status with own node $lastNodeNum',
    ({ protocol, status, lastNodeNum, ...mqtt }) => {
      const identityId = identityFor(protocol);
      const key = autoResendKey(protocol, '1');

      beforeEach(() => {
        addMessage(identityId, dm('1'));
        setStatus(identityId, '1', 'failed');
        setConnection(identityId, { status, myNodeNum: lastNodeNum, ...mqtt });
        vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0] + 10_000);
        expect(send).not.toHaveBeenCalled();
        expect(useAutoResendStore.getState().entries[key].attempt).toBe(1);
      });

      it('resends once the radio has said that it is the same node', () => {
        setConnection(identityId, { status: 'configured', myNodeNum: 1 });
        vi.advanceTimersByTime(1_000);
        expect(send).toHaveBeenCalledTimes(1);
        setStatus(identityId, String(nextId), 'failed');
        vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[1] - 1);
        expect(send).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);
        expect(send).toHaveBeenCalledTimes(2);
      });

      it('does not resend once the radio has said that it is another node', () => {
        setConnection(identityId, { status: 'configured', myNodeNum: 2 });
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(send).not.toHaveBeenCalled();
        expect(useAutoResendStore.getState().entries).toEqual({});
      });

      it('does not resend after Cancel retry', () => {
        cancelAutoResend(protocol, '1');
        setConnection(identityId, { status: 'configured', myNodeNum: 1 });
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(send).not.toHaveBeenCalled();
      });
    },
  );

  it('reticulum, connecting: does not wait, because its identity does not depend on a radio', () => {
    const identityId = identityFor('reticulum');
    setConnection(identityId, { status: 'connecting', myNodeNum: 1 });
    addMessage(identityId, dm('1'));
    setStatus(identityId, '1', 'failed');
    vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { protocol: 'meshtastic', hasRadio: false, sends: 0 },
    { protocol: 'meshtastic', hasRadio: true, sends: 1 },
    // These never send over MQTT without a radio, so the Meshtastic radio does not matter to them.
    { protocol: 'meshcore', hasRadio: false, sends: 1 },
    { protocol: 'reticulum', hasRadio: false, sends: 1 },
    { protocol: 'meshcom', hasRadio: false, sends: 1 },
  ] as const)(
    '$protocol: resends with MQTT connected and a Meshtastic radio ($hasRadio): $sends',
    ({ protocol, hasRadio, sends }) => {
      registerMeshtasticSession({ hasRadio: () => hasRadio } as never);
      const identityId = identityFor(protocol);
      setConnection(identityId, {
        status: 'disconnected',
        myNodeNum: 1,
        mqttStatus: 'connected',
      });
      addMessage(identityId, dm('1'));
      setStatus(identityId, '1', 'failed');
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
      expect(send).toHaveBeenCalledTimes(sends);
      expect(useAutoResendStore.getState().entries).toEqual({});
      if (sends === 0) expect(hasMessage(identityId, '1')).toBe(true);
    },
  );

  it('advances attempt + backoff when send fails immediately inside sendFn (sending→failed)', () => {
    // Mirrors MeshCore DM auto-resend when companion send fails before ACK (e.g. missing key):
    // addMessage(sending) then updateMessageStatus(failed) run inside sendFn, before it returns.
    const protocol: MeshProtocol = 'meshcore';
    const identityId = identityFor(protocol);
    send.mockImplementation((_proto, args) => {
      nextId += 1;
      const id = String(nextId);
      addMessage(identityId, dm(id, { payload: args.text, status: 'sending' }));
      setStatus(identityId, id, 'failed');
      return id;
    });

    addMessage(identityId, dm('1'));
    setStatus(identityId, '1', 'failed');
    expect(useAutoResendStore.getState().entries[autoResendKey(protocol, '1')]).toMatchObject({
      attempt: 1,
    });

    vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
    expect(send).toHaveBeenCalledTimes(1);
    const afterFirst = String(nextId);
    expect(
      useAutoResendStore.getState().entries[autoResendKey(protocol, afterFirst)],
    ).toMatchObject({
      attempt: 2,
      messageId: afterFirst,
    });

    vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[1]);
    expect(send).toHaveBeenCalledTimes(2);
    const afterSecond = String(nextId);
    expect(
      useAutoResendStore.getState().entries[autoResendKey(protocol, afterSecond)],
    ).toMatchObject({
      attempt: 3,
      messageId: afterSecond,
    });

    vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[2]);
    expect(send).toHaveBeenCalledTimes(3);
    setStatus(identityId, String(nextId), 'failed');
    expect(useAutoResendStore.getState().entries).toEqual({});
  });

  it('does not resend when the message is acked before the timer fires', () => {
    const identityId = identityFor('meshtastic');
    addMessage(identityId, dm('1'));
    setStatus(identityId, '1', 'failed');
    setStatus(identityId, '1', 'acked');
    expect(useAutoResendStore.getState().entries).toEqual({});
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores MECP payloads and incoming messages', () => {
    const identityId = identityFor('meshtastic');
    addMessage(identityId, dm('1', { payload: 'MECP/0/M01' }));
    addMessage(identityId, dm('2', { status: undefined, from: 99 }));
    setStatus(identityId, '1', 'failed');
    setStatus(identityId, '2', 'failed');
    expect(useAutoResendStore.getState().entries).toEqual({});
  });

  it('follows a renamed message id', () => {
    const identityId = identityFor('meshtastic');
    addMessage(identityId, dm('1'));
    renameMessageId(identityId, '1', '555');
    setStatus(identityId, '555', 'failed');
    expect(useAutoResendStore.getState().entries[autoResendKey('meshtastic', '555')]).toBeDefined();
  });

  describe('outcomes', () => {
    let outcomes: unknown[];
    /** The open link of the radio, or null while there is none. */
    let link: object | null;
    beforeEach(() => {
      outcomes = [];
      subscribeAutoResendOutcomes((o) => outcomes.push(o));
      link = {};
      vi.spyOn(connectionDriver, 'getHandle').mockImplementation(() => link);
      resetSerialDeliveryHealthForTests();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('reports an ack under the first send, through a re-key and a resend', () => {
      const identityId = identityFor('meshtastic');
      addMessage(identityId, dm('1'));
      renameMessageId(identityId, '1', '555');
      setStatus(identityId, '555', 'failed');
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
      expect(outcomes).toEqual([]);
      setStatus(identityId, String(nextId), 'acked');
      expect(outcomes).toEqual([
        { identityId, protocol: 'meshtastic', originId: '1', outcome: 'acked' },
      ]);
    });

    it('reports giving up once the last resend has failed too', () => {
      const identityId = identityFor('meshcore');
      addMessage(identityId, dm('1'));
      let currentId = '1';
      for (let attempt = 1; attempt <= REGULAR_MESSAGE_MAX_AUTO_RESENDS; attempt += 1) {
        setStatus(identityId, currentId, 'failed');
        vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[attempt - 1]);
        currentId = String(nextId);
      }
      expect(outcomes).toEqual([]);
      setStatus(identityId, currentId, 'failed');
      expect(outcomes).toEqual([
        { identityId, protocol: 'meshcore', originId: '1', outcome: 'gave-up' },
      ]);
    });

    it('reports giving up when a resend cannot start', () => {
      const identityId = identityFor('meshtastic');
      send.mockReturnValueOnce(undefined);
      addMessage(identityId, dm('1'));
      setStatus(identityId, '1', 'failed');
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
      expect(outcomes).toEqual([
        { identityId, protocol: 'meshtastic', originId: '1', outcome: 'gave-up' },
      ]);
    });

    it('reports giving up on a message of another node, which says nothing about the serial link', () => {
      const identityId = identityFor('meshcore');
      addMessage(identityId, dm('1'));
      setStatus(identityId, '1', 'failed');
      setConnection(identityId, { myNodeNum: 2, connectionType: 'serial', status: 'configured' });
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(outcomes).toEqual([
        { identityId, protocol: 'meshcore', originId: '1', outcome: 'gave-up' },
      ]);
      expect(getConnection(identityId)?.status).toBe('configured');
    });

    describe.each([
      { name: 'open', isOpen: true, isBlamed: true },
      { name: 'closed', isOpen: false, isBlamed: false },
    ])('on a serial link that is $name', ({ isOpen, isBlamed }) => {
      it.each([
        { name: 'returns no id', resend: () => undefined },
        {
          name: 'throws',
          resend: () => {
            throw new Error('port is gone');
          },
        },
        {
          name: 'fails as the last one',
          resend: () => {
            addMessage(identityFor('meshtastic'), dm('last'));
            setStatus(identityFor('meshtastic'), 'last', 'failed');
            return 'last';
          },
        },
      ])(`${isBlamed ? 'blames' : 'does not blame'} the link when a resend $name`, ({ resend }) => {
        const identityId = identityFor('meshtastic');
        setConnection(identityId, { connectionType: 'serial', status: 'configured' });
        addMessage(identityId, dm('1'));
        let currentId = '1';
        for (let attempt = 1; attempt < REGULAR_MESSAGE_MAX_AUTO_RESENDS; attempt += 1) {
          setStatus(identityId, currentId, 'failed');
          vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[attempt - 1]);
          currentId = String(nextId);
        }
        setStatus(identityId, currentId, 'failed');
        if (!isOpen) link = null;
        send.mockImplementationOnce(resend);
        vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[REGULAR_MESSAGE_MAX_AUTO_RESENDS - 1]);

        expect(outcomes).toHaveLength(1);
        expect(getConnection(identityId)?.serialNeedsReselect ?? false).toBe(isBlamed);
      });
    });

    it('emits gave-up exactly once when sendFn synchronously fails at the last attempt', () => {
      const identityId = identityFor('meshcore');
      addMessage(identityId, dm('1'));
      let currentId = '1';
      for (let attempt = 1; attempt < REGULAR_MESSAGE_MAX_AUTO_RESENDS; attempt += 1) {
        setStatus(identityId, currentId, 'failed');
        vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[attempt - 1]);
        currentId = String(nextId);
      }
      // Final attempt: create as sending (tracks lineage) then fail before sendFn returns.
      send.mockImplementationOnce((protocol, args) => {
        nextId += 1;
        const id = String(nextId);
        addMessage(identityFor(protocol), dm(id, { payload: args.text }));
        setStatus(identityFor(protocol), id, 'failed');
        return id;
      });
      setStatus(identityId, currentId, 'failed');
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[REGULAR_MESSAGE_MAX_AUTO_RESENDS - 1]);
      expect(outcomes).toEqual([
        { identityId, protocol: 'meshcore', originId: '1', outcome: 'gave-up' },
      ]);
      // A subsequent store tick must not emit a second gave-up for a restored lineage.
      setStatus(identityId, String(nextId), 'failed');
      expect(outcomes).toEqual([
        { identityId, protocol: 'meshcore', originId: '1', outcome: 'gave-up' },
      ]);
    });

    it.each(PROTOCOLS)('%s: reports giving up on a resend that is under way, once', (protocol) => {
      const identityId = identityFor(protocol);
      addMessage(identityId, dm('1'));
      setStatus(identityId, '1', 'failed');
      vi.advanceTimersByTime(AUTO_RESEND_DELAYS_MS[0]);
      expect(send).toHaveBeenCalledOnce();

      giveUpAutoResend(protocol, String(nextId));
      setStatus(identityId, String(nextId), 'failed');
      vi.advanceTimersByTime(60 * 60 * 1000);

      expect(send).toHaveBeenCalledOnce();
      expect(outcomes).toEqual([{ identityId, protocol, originId: '1', outcome: 'gave-up' }]);
    });

    it('reports nothing when it gives up on a message it does not follow', () => {
      giveUpAutoResend('meshcore', 'unknown');
      expect(outcomes).toEqual([]);
    });

    it('reports nothing for a cancelled retry', () => {
      const identityId = identityFor('meshtastic');
      addMessage(identityId, dm('1'));
      setStatus(identityId, '1', 'failed');
      cancelAutoResend('meshtastic', '1');
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(outcomes).toEqual([]);
    });
  });
});
