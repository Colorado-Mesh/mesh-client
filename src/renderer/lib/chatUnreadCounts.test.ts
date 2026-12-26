import { afterEach, describe, expect, it, vi } from 'vitest';

import { useMeshBeaconStore } from '@/renderer/stores/meshBeaconStore';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { useWordFilterStore } from '@/renderer/stores/wordFilterStore';

import {
  latestChatReadMs,
  nextChatReceivedAt,
  resetChatReceiptClockForTests,
} from './chatReceiveOrder';
import {
  buildProtocolSwitcherUnreadByProtocol,
  chatViewKeyForMessage,
  computeChannelUnreadCounts,
  computeDmUnreadCounts,
  computeReticulumChatUnread,
  computeUnreadMecpSeverityByView,
  hasAudibleBackgroundMessages,
  mostSevereMecp,
  pickAudibleNotificationType,
  resolveChatDmPeer,
  resolveChatNotificationType,
  totalUnreadCount,
} from './chatUnreadCounts';
import {
  clearReticulumHashRegistry,
  registerReticulumDestinationHash,
  reticulumHashToNodeId,
} from './reticulum/destHash';
import { LXMF_DELIVERY_ASPECT } from './reticulum/resolveReticulumChatLxmfDest';
import { LXST_TELEPHONY_ASPECT } from './reticulumVoiceCapability';
import type { ChatMessage } from './types';

const ownNodes = new Set([1]);

function msg(overrides: Partial<ChatMessage> & Pick<ChatMessage, 'channel'>): ChatMessage {
  return {
    sender_id: 2,
    sender_name: 'Alice',
    payload: 'hi',
    timestamp: 1000,
    status: 'acked',
    ...overrides,
  };
}

describe('chatUnreadCounts', () => {
  it('counts unread channel messages newer than last-read watermark', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 1, timestamp: 3000 })],
      { 'ch:0': 1500 },
      ownNodes,
      'meshtastic',
    );
    expect(counts.get(0)).toBe(1);
    expect(counts.get(1)).toBe(1);
  });

  it('counts visible beacons as unread but skips beacons hidden for the channel', () => {
    const beacon = msg({
      channel: 0,
      timestamp: 2000,
      meshBeacon: { source: 'port37', offerChannelName: 'Ops' },
    });
    expect(computeChannelUnreadCounts([beacon], {}, ownNodes, 'meshtastic').get(0)).toBe(1);
    useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', true);
    expect(computeChannelUnreadCounts([beacon], {}, ownNodes, 'meshtastic').size).toBe(0);
    useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', false);
  });

  it('skips history rehydration rows and own messages', () => {
    const counts = computeChannelUnreadCounts(
      [
        msg({ channel: 0, isHistory: true }),
        msg({ channel: 0, sender_id: 1 }),
        msg({ channel: 0, to: 1 }),
      ],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(counts.size).toBe(0);
  });

  it('excludes MeshCom ACK/REJ-shaped rows from unread counts', () => {
    const counts = computeChannelUnreadCounts(
      [
        msg({ channel: 0, timestamp: 2000, payload: 'hello' }),
        msg({ channel: 0, timestamp: 3000, payload: 'ack425' }),
        msg({ channel: 0, timestamp: 4000, payload: 'OE1ABC-1 :ack042' }),
        msg({ channel: 0, timestamp: 5000, payload: 'see log:ack42' }),
      ],
      {},
      ownNodes,
      'meshcom',
    );
    expect(counts.get(0)).toBe(2);
  });

  it('ignores broadcast unread on channels not configured on the connected radio', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 1, timestamp: 3000 })],
      {},
      ownNodes,
      'meshtastic',
      Date.now(),
      { configuredChannelIndices: new Set([0]) },
    );
    expect(counts.get(0)).toBe(1);
    expect(counts.get(1)).toBeUndefined();
    const total = totalUnreadCount(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 1, timestamp: 3000 })],
      {},
      ownNodes,
      'meshtastic',
      undefined,
      { configuredChannelIndices: new Set([0]) },
    );
    expect(total).toBe(1);
  });

  it('ignores MeshCore broadcast unread on unconfigured channel slots', () => {
    const total = totalUnreadCount(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 1, timestamp: 3000 })],
      {},
      ownNodes,
      'meshcore',
      undefined,
      { configuredChannelIndices: new Set([0]) },
    );
    expect(total).toBe(1);
  });

  it('counts unread on restored last-radio chips once configured indices are seeded', () => {
    // Disconnected restore seeds configuredChannelIndices from the last radio's Chat chips.
    const restoredChipIndices = new Set([0, 2]);
    const counts = computeChannelUnreadCounts(
      [
        msg({ channel: 0, timestamp: 2000 }),
        msg({ channel: 1, timestamp: 3000 }),
        msg({ channel: 2, timestamp: 4000 }),
      ],
      {},
      ownNodes,
      'meshcore',
      Date.now(),
      { configuredChannelIndices: restoredChipIndices },
    );
    expect(counts.get(0)).toBe(1);
    expect(counts.get(1)).toBeUndefined();
    expect(counts.get(2)).toBe(1);
  });

  it('does not filter channels when configuredChannelIndices is empty', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 1, timestamp: 3000 })],
      {},
      ownNodes,
      'meshtastic',
      Date.now(),
      { configuredChannelIndices: new Set() },
    );
    expect(counts.get(0)).toBe(1);
    expect(counts.get(1)).toBe(1);
  });

  it('counts DM unread separately from channels', () => {
    const dmCounts = computeDmUnreadCounts(
      [msg({ channel: 0, to: 1, timestamp: 2000 })],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(dmCounts.get(2)).toBe(1);
  });

  it('excludes MeshCore room-server peers from DM unread when requested', () => {
    const dmCounts = computeDmUnreadCounts(
      [msg({ channel: 0, to: 1, timestamp: 2000 })],
      {},
      ownNodes,
      'meshcore',
      { excludeDmPeer: (peer) => peer === 2 },
    );
    expect(dmCounts.size).toBe(0);
  });

  it('excludes Reticulum tapbacks (hash parent, no numeric replyId) from DM unread', () => {
    const dmCounts = computeDmUnreadCounts(
      [
        msg({
          channel: 0,
          to: 1,
          timestamp: 2000,
          emoji: 0x1f44d,
          payload: '\u{1F44D}',
          reticulum_reply_to_hash: 'aabbccddeeff00112233445566778899',
        }),
      ],
      {},
      ownNodes,
      'reticulum',
    );
    expect(dmCounts.size).toBe(0);
  });

  it('clears Reticulum DM unread once the watermark reaches the newest regular message', () => {
    const messages = [
      msg({ channel: 0, to: 1, timestamp: 2000 }),
      msg({
        channel: 0,
        to: 1,
        timestamp: 3000,
        emoji: 0x2764,
        payload: '\u2764',
        reticulum_reply_to_hash: 'aabbccddeeff00112233445566778899',
      }),
    ];
    // The read watermark can only advance to the newest *visible* message (2000).
    const dmCounts = computeDmUnreadCounts(messages, { 'dm:2': 2000 }, ownNodes, 'reticulum');
    expect(dmCounts.size).toBe(0);
    expect(totalUnreadCount(messages, { 'dm:2': 2000 }, ownNodes, 'reticulum')).toBe(0);
  });

  it('still excludes Meshtastic and MeshCore tapbacks keyed by numeric replyId', () => {
    for (const protocol of ['meshtastic', 'meshcore'] as const) {
      const dmCounts = computeDmUnreadCounts(
        [msg({ channel: 0, to: 1, timestamp: 2000, emoji: 0x1f44d, replyId: 42 })],
        {},
        ownNodes,
        protocol,
      );
      expect(dmCounts.size).toBe(0);
    }
  });

  it('counts a plain Reticulum emoji message that is not a tapback', () => {
    const dmCounts = computeDmUnreadCounts(
      [msg({ channel: 0, to: 1, timestamp: 2000, emoji: 0x1f44d, payload: '\u{1F44D}' })],
      {},
      ownNodes,
      'reticulum',
    );
    expect(dmCounts.get(2)).toBe(1);
  });

  it('totalUnreadCount sums channel and DM unreads', () => {
    const total = totalUnreadCount(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 1, to: 1, timestamp: 2000 })],
      {},
      ownNodes,
      'meshcore',
    );
    expect(total).toBe(2);
  });

  it('totalUnreadCount for reticulum ignores channel-indexed rows (DM-only chat)', () => {
    const channelOnly = totalUnreadCount(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 0, timestamp: 3000 })],
      {},
      ownNodes,
      'reticulum',
    );
    const meshtasticSame = totalUnreadCount(
      [msg({ channel: 0, timestamp: 2000 }), msg({ channel: 0, timestamp: 3000 })],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(channelOnly).toBe(0);
    expect(meshtasticSame).toBe(2);
  });

  it('does not count future poison rows toward channel unread (RTC skew)', () => {
    vi.useFakeTimers();
    const nowMs = 1_700_000_000_000;
    vi.setSystemTime(nowMs);
    const futurePoison = nowMs + 8 * 365 * 24 * 3600 * 1000;
    const legitBot = nowMs - 60_000;
    const counts = computeChannelUnreadCounts(
      [
        msg({ channel: 4, timestamp: futurePoison, sender_id: 99 }),
        msg({ channel: 4, timestamp: legitBot, sender_id: 99 }),
      ],
      { 'ch:4': 0 },
      ownNodes,
      'meshcore',
      nowMs,
    );
    expect(counts.get(4)).toBe(1);
    vi.useRealTimers();
  });

  it('counts device-timestamp message unread when lastRead used client clock from poison mark-read', () => {
    const nowMs = 1_700_000_000_000;
    const deviceTs = nowMs - 60_000;
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: deviceTs })],
      { 'ch:0': nowMs },
      ownNodes,
      'meshcore',
      nowMs,
    );
    expect(counts.get(0)).toBeUndefined();
  });

  it('counts inbound after lastRead when watermark matches newest legitimate message only', () => {
    const nowMs = 1_700_000_000_000;
    const olderBot = nowMs - 120_000;
    const newerBot = nowMs - 30_000;
    const counts = computeChannelUnreadCounts(
      [
        msg({ channel: 4, timestamp: olderBot, sender_id: 99 }),
        msg({ channel: 4, timestamp: newerBot, sender_id: 99 }),
      ],
      { 'ch:4': olderBot },
      ownNodes,
      'meshcore',
      nowMs,
    );
    expect(counts.get(4)).toBe(1);
  });

  it('excludes MeshCore room BBS posts from channel unread', () => {
    const total = totalUnreadCount(
      [
        msg({ channel: -2, roomServerId: 0xabc, timestamp: 2000 }),
        msg({ channel: 0, timestamp: 2000 }),
      ],
      {},
      ownNodes,
      'meshcore',
    );
    expect(total).toBe(1);
  });

  it('counts DB-hydrated MeshCore messages as unread when lastRead is behind', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 1, timestamp: 5000 })],
      { 'ch:1': 1000 },
      ownNodes,
      'meshcore',
    );
    expect(counts.get(1)).toBe(1);
  });

  it('counts DB-hydrated Meshtastic messages as unread when lastRead is behind (parity guard)', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 1, timestamp: 5000 })],
      { 'ch:1': 1000 },
      ownNodes,
      'meshtastic',
    );
    expect(counts.get(1)).toBe(1);
  });

  it('does not count DB-hydrated MeshCore messages marked isHistory (MsgWaiting backlog)', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 1, timestamp: 5000, isHistory: true })],
      { 'ch:1': 1000 },
      ownNodes,
      'meshcore',
    );
    expect(counts.size).toBe(0);
  });

  it('does not count MeshCore DM with to:0 as channel unread on ch:-1', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: -1, to: 0, timestamp: 2000 })],
      {},
      ownNodes,
      'meshcore',
    );
    expect(counts.size).toBe(0);
  });

  it('counts MeshCore DM with to:0 in DM unread using sender as peer', () => {
    const dmCounts = computeDmUnreadCounts(
      [msg({ channel: -1, to: 0, timestamp: 2000 })],
      {},
      ownNodes,
      'meshcore',
    );
    expect(dmCounts.get(2)).toBe(1);
  });

  it('MeshCore DM with to:0 does not inflate totalUnread via phantom ch:-1', () => {
    const total = totalUnreadCount(
      [msg({ channel: -1, to: 0, timestamp: 2000 })],
      {},
      ownNodes,
      'meshcore',
    );
    expect(total).toBe(1);
  });

  it('Reticulum inbound with to:0 infers peer from reticulum_sender_hash', () => {
    const peerId = parseInt('8fd7a9361aca', 16) >>> 0;
    const peer = resolveChatDmPeer(
      msg({
        channel: 0,
        to: 0,
        sender_id: peerId,
        reticulum_sender_hash: '8fd7a9361aca00000000000000000000',
      }),
      ownNodes,
      'reticulum',
    );
    expect(peer).toBe(peerId);
  });

  it('Reticulum inbound with to:0 infers peer from sender_id when hash absent', () => {
    const peerId = 2838895306;
    const peer = resolveChatDmPeer(
      msg({ channel: 0, to: 0, sender_id: peerId }),
      ownNodes,
      'reticulum',
    );
    expect(peer).toBe(peerId);
  });

  it('Reticulum outbound self→peer resolves peer when ownNodeIds populated', () => {
    const selfId = 1;
    const peerId = 2838895306;
    const own = new Set([selfId]);
    const peer = resolveChatDmPeer(
      msg({ channel: 0, sender_id: selfId, to: peerId }),
      own,
      'reticulum',
    );
    expect(peer).toBe(peerId);
  });

  it('Reticulum resolveChatDmPeer collapses telephony-attributed peers onto LXMF fold', () => {
    const identity = '0f79468863d76b3ba574baa92606ffcb';
    const lxmf = 'e3359f1314aff4fb6261400a8202149b';
    const telephony = 'ab1d53d6923d6983dfb4451e3869b878';
    const telephonyId = reticulumHashToNodeId(telephony) >>> 0;
    const lxmfId = reticulumHashToNodeId(lxmf) >>> 0;
    clearReticulumHashRegistry();
    registerReticulumDestinationHash(telephonyId, telephony);
    registerReticulumDestinationHash(lxmfId, lxmf);
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          telephony,
          [
            {
              destination_hash: telephony,
              aspect: LXST_TELEPHONY_ASPECT,
              identity_hash: identity,
              last_seen: 200,
            },
          ],
        ],
        [
          lxmf,
          [
            {
              destination_hash: lxmf,
              aspect: LXMF_DELIVERY_ASPECT,
              identity_hash: identity,
              last_seen: 150,
            },
          ],
        ],
      ]),
    });
    const own = new Set([1]);
    expect(
      resolveChatDmPeer(msg({ channel: 0, sender_id: 1, to: telephonyId }), own, 'reticulum'),
    ).toBe(lxmfId);
    expect(
      chatViewKeyForMessage(msg({ channel: 0, sender_id: telephonyId, to: 0 }), 'reticulum', own),
    ).toBe(`dm:${String(lxmfId)}`);
    const dmCounts = computeDmUnreadCounts(
      [
        msg({ channel: 0, sender_id: telephonyId, to: 0, timestamp: 2000 }),
        msg({ channel: 0, sender_id: lxmfId, to: 0, timestamp: 2100 }),
      ],
      {},
      own,
      'reticulum',
    );
    expect(dmCounts.get(lxmfId)).toBe(2);
    expect(dmCounts.get(telephonyId)).toBeUndefined();
    clearReticulumHashRegistry();
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
  });

  it('Reticulum inbound with to_hash infers peer when own identity is unknown', () => {
    const peerId = 2838895306;
    const peer = resolveChatDmPeer(
      msg({ channel: 0, sender_id: peerId, to: 4172361550 }),
      new Set(),
      'reticulum',
    );
    expect(peer).toBe(peerId);
  });

  it('Reticulum outbound with unknown own prefers hash-backed sender until identity is known', () => {
    const selfHash = 'f9aa38ba0c5a00000000000000000000';
    const selfId = parseInt(selfHash.slice(0, 12), 16) >>> 0;
    const peerId = 2838895306;
    const peer = resolveChatDmPeer(
      msg({
        channel: 0,
        sender_id: selfId,
        to: peerId,
        reticulum_sender_hash: selfHash,
      }),
      new Set(),
      'reticulum',
    );
    // Ambiguous without own IDs — prefer sender (same rule that fixes inbound self-DM on launch).
    // Chat filters self tabs once App passes identity-backed ownNodeIds.
    expect(peer).toBe(selfId);
  });

  it('Reticulum inbound to=self + hash resolves peer when ownNodeIds populated', () => {
    const peerHash = '8fd7a9361aca00000000000000000000';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const selfId = 4172361550;
    const peer = resolveChatDmPeer(
      msg({
        channel: 0,
        sender_id: peerId,
        to: selfId,
        reticulum_sender_hash: peerHash,
      }),
      new Set([selfId]),
      'reticulum',
    );
    expect(peer).toBe(peerId);
  });

  it('Reticulum inbound to=self + hash prefers sender peer when own empty', () => {
    const peerHash = '8fd7a9361aca00000000000000000000';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const selfId = 4172361550;
    const peer = resolveChatDmPeer(
      msg({
        channel: 0,
        sender_id: peerId,
        to: selfId,
        reticulum_sender_hash: peerHash,
      }),
      new Set(),
      'reticulum',
    );
    expect(peer).toBe(peerId);
  });

  it('computeReticulumChatUnread clears after dm:peer last-read when own populated', () => {
    const peerHash = '8fd7a9361aca00000000000000000000';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const selfId = 4172361550;
    const own = new Set([selfId]);
    const inbound = msg({
      channel: 0,
      sender_id: peerId,
      to: selfId,
      reticulum_sender_hash: peerHash,
      timestamp: 2000,
    });
    expect(computeReticulumChatUnread([inbound], 'configured', {}, own)).toBe(1);
    expect(
      computeReticulumChatUnread([inbound], 'configured', { [`dm:${peerId}`]: 2000 }, own),
    ).toBe(0);
    // Empty own still attributes inbound hash-backed DMs to the sender peer.
    expect(
      computeReticulumChatUnread([inbound], 'configured', { [`dm:${peerId}`]: 2000 }, new Set()),
    ).toBe(0);
  });
});

describe('computeUnreadMecpSeverityByView', () => {
  it('keeps the most severe unread MECP per channel', () => {
    const { channels } = computeUnreadMecpSeverityByView(
      [
        msg({ channel: 0, payload: 'MECP/3/D02', timestamp: 2000 }),
        msg({ channel: 0, payload: 'MECP/2/H01', timestamp: 2100 }),
        msg({ channel: 1, payload: 'MECP/3/D01', timestamp: 2200 }),
        msg({ channel: 2, payload: 'plain chat', timestamp: 2300 }),
      ],
      {},
      ownNodes,
      'meshcore',
    );
    expect(channels.get(0)).toBe(2);
    expect(channels.get(1)).toBe(3);
    expect(channels.has(2)).toBe(false);
  });

  it('clears once the read watermark passes the MECP', () => {
    const { channels } = computeUnreadMecpSeverityByView(
      [msg({ channel: 0, payload: 'MECP/0/M01', timestamp: 2000 })],
      { 'ch:0': 2500 },
      ownNodes,
      'meshtastic',
    );
    expect(channels.size).toBe(0);
  });

  it('ignores own and history MECP', () => {
    const { channels } = computeUnreadMecpSeverityByView(
      [
        msg({ channel: 0, payload: 'MECP/0/M01', sender_id: 1, timestamp: 2000 }),
        msg({ channel: 0, payload: 'MECP/1/T04', isHistory: true, timestamp: 2000 }),
      ],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(channels.size).toBe(0);
  });

  it('keys DM MECP by peer, not channel', () => {
    const { channels, dms } = computeUnreadMecpSeverityByView(
      [msg({ channel: 0, to: 1, sender_id: 7, payload: 'MECP/1/T04', timestamp: 2000 })],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(dms.get(7)).toBe(1);
    expect(channels.size).toBe(0);
  });

  it('mostSevereMecp picks the lowest severity among keys', () => {
    const map = new Map([
      [0, 3 as const],
      [1, 1 as const],
      [2, 2 as const],
    ]);
    expect(mostSevereMecp(map, [0, 2])).toBe(2);
    expect(mostSevereMecp(map, [0, 1, 2])).toBe(1);
    expect(mostSevereMecp(map, [5])).toBeNull();
  });
});

describe('chatViewKeyForMessage', () => {
  it('maps MeshCore channel traffic to ch:N', () => {
    expect(chatViewKeyForMessage(msg({ channel: 0 }), 'meshcore', ownNodes)).toBe('ch:0');
  });

  it('maps MeshCore DM with to:0 to dm:sender (not ch:-1)', () => {
    expect(
      chatViewKeyForMessage(msg({ channel: -1, to: 0, sender_id: 2 }), 'meshcore', ownNodes),
    ).toBe('dm:2');
  });

  it('maps MeshCore DM with to unset to dm:sender', () => {
    expect(resolveChatDmPeer(msg({ channel: -1, sender_id: 2 }), ownNodes, 'meshcore')).toBe(2);
    expect(chatViewKeyForMessage(msg({ channel: -1, sender_id: 2 }), 'meshcore', ownNodes)).toBe(
      'dm:2',
    );
  });

  it('MeshCom channel traffic with stray to is not a DM peer', () => {
    const own = new Set([10]);
    expect(
      resolveChatDmPeer(msg({ channel: 0, sender_id: 10, to: 0xcd5305e1 }), own, 'meshcom'),
    ).toBeUndefined();
    expect(
      resolveChatDmPeer(msg({ channel: 312, sender_id: 2, to: 0x62b42631 }), own, 'meshcom'),
    ).toBeUndefined();
    expect(chatViewKeyForMessage(msg({ channel: 0, sender_id: 2, to: 99 }), 'meshcom', own)).toBe(
      'ch:0',
    );
  });

  it('MeshCom channel -1 resolves DM peer from sender or destination', () => {
    const own = new Set([10]);
    expect(resolveChatDmPeer(msg({ channel: -1, sender_id: 2, to: 10 }), own, 'meshcom')).toBe(2);
    expect(resolveChatDmPeer(msg({ channel: -1, sender_id: 10, to: 3 }), own, 'meshcom')).toBe(3);
    expect(resolveChatDmPeer(msg({ channel: -1, sender_id: 2 }), own, 'meshcom')).toBe(2);
    // Console `{CALL}text` attributes peer as both from and to — still a DM peer.
    expect(resolveChatDmPeer(msg({ channel: -1, sender_id: 2, to: 2 }), own, 'meshcom')).toBe(2);
  });

  it('counts MeshCom channel and DM unread for the protocol badge', () => {
    const messages = [
      msg({ channel: 0, sender_id: 2, timestamp: 2000 }),
      msg({ channel: -1, sender_id: 3, timestamp: 3000 }),
    ];
    expect(totalUnreadCount(messages, { 'ch:0': 1500, 'dm:3': 2500 }, ownNodes, 'meshcom')).toBe(2);
  });
});

describe('hasAudibleBackgroundMessages', () => {
  it('returns false when all messages are on muted views', () => {
    const messages = [msg({ channel: 0, timestamp: 2000 })];
    expect(hasAudibleBackgroundMessages(messages, 'meshcore', new Set(['ch:0']), ownNodes)).toBe(
      false,
    );
  });

  it('returns true when at least one message is on an unmuted view', () => {
    const messages = [msg({ channel: 1, timestamp: 2000 })];
    expect(hasAudibleBackgroundMessages(messages, 'meshcore', new Set(['ch:0']), ownNodes)).toBe(
      true,
    );
  });

  it('returns false when every new message matches a muted DM key', () => {
    const messages = [msg({ channel: -1, to: 0, sender_id: 2, timestamp: 2000 })];
    expect(hasAudibleBackgroundMessages(messages, 'meshcore', new Set(['dm:2']), ownNodes)).toBe(
      false,
    );
  });

  it('returns true when DM mute key does not match chatViewKeyForMessage peer', () => {
    const messages = [msg({ channel: -1, to: 0, sender_id: 2, timestamp: 2000 })];
    expect(hasAudibleBackgroundMessages(messages, 'meshcore', new Set(['ch:-1']), ownNodes)).toBe(
      true,
    );
  });
});

describe('word filter unread suppression', () => {
  afterEach(() => {
    useWordFilterStore.setState({
      enabled: false,
      words: [],
      disabledConversations: new Set(),
    });
  });

  it('suppresses matching channel unread and keeps MECP visible', () => {
    useWordFilterStore.setState({
      enabled: true,
      words: ['spam'],
      disabledConversations: new Set(),
    });
    const counts = computeChannelUnreadCounts(
      [
        msg({ channel: 0, timestamp: 2000, payload: 'buy SPAM now' }),
        msg({ channel: 0, timestamp: 2100, payload: 'MECP/0/M01 M07 P05 2pax 48.65,20.13' }),
        msg({ channel: 0, timestamp: 2200, payload: 'hello' }),
      ],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(counts.get(0)).toBe(2);
  });

  it('suppresses matching DM unread with dm:peer conversation key', () => {
    useWordFilterStore.setState({
      enabled: true,
      words: ['spam'],
      disabledConversations: new Set(),
    });
    const dmCounts = computeDmUnreadCounts(
      [
        msg({ channel: 0, to: 1, timestamp: 2000, payload: 'this is spam' }),
        msg({ channel: 0, to: 1, timestamp: 2100, payload: 'hi there' }),
      ],
      {},
      ownNodes,
      'meshtastic',
    );
    expect(dmCounts.get(2)).toBe(1);
  });

  it('does not beep for word-filtered channel traffic', () => {
    useWordFilterStore.setState({
      enabled: true,
      words: ['spam'],
      disabledConversations: new Set(),
    });
    const filtered = msg({ channel: 0, timestamp: 2000, payload: 'spam offer' });
    expect(resolveChatNotificationType(filtered, [filtered], ownNodes, 'meshtastic')).toBeNull();
    const clean = msg({ channel: 0, timestamp: 2000, payload: 'hello' });
    expect(resolveChatNotificationType(clean, [clean], ownNodes, 'meshtastic')).toBe('channel');
  });
});

describe('resolveChatNotificationType', () => {
  it('classifies channel messages', () => {
    const messages = [msg({ channel: 0 })];
    expect(resolveChatNotificationType(messages[0], messages, ownNodes, 'meshtastic')).toBe(
      'channel',
    );
  });

  it('does not notify for Mesh Beacon rows hidden in their channel', () => {
    const beacon = msg({
      channel: 0,
      timestamp: 2000,
      meshBeacon: { source: 'port37', offerChannelName: 'Ops' },
    });
    useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', true);
    try {
      expect(resolveChatNotificationType(beacon, [beacon], ownNodes, 'meshtastic')).toBeNull();
      expect(pickAudibleNotificationType([beacon], 'meshtastic', new Set(), ownNodes)).toBeNull();
      // Ordinary channel traffic in the same hidden channel still notifies.
      const ordinary = msg({ channel: 0, timestamp: 2000 });
      expect(resolveChatNotificationType(ordinary, [ordinary], ownNodes, 'meshtastic')).toBe(
        'channel',
      );
    } finally {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', false);
    }
    expect(resolveChatNotificationType(beacon, [beacon], ownNodes, 'meshtastic')).toBe('channel');
  });

  it('classifies DMs', () => {
    const messages = [msg({ channel: 0, to: 1, sender_id: 2 })];
    expect(resolveChatNotificationType(messages[0], messages, ownNodes, 'meshtastic')).toBe('dm');
  });

  it('classifies replies to own messages', () => {
    const parent = msg({ channel: 0, sender_id: 1, packetId: 100, timestamp: 500 });
    const reply = msg({ channel: 0, sender_id: 2, replyId: 100, timestamp: 1000 });
    const messages = [parent, reply];
    expect(resolveChatNotificationType(reply, messages, ownNodes, 'meshtastic')).toBe('reply');
  });

  it('returns null for tapbacks', () => {
    const reaction = msg({ channel: 0, emoji: 0x1f44d, replyId: 42 });
    expect(resolveChatNotificationType(reaction, [reaction], ownNodes, 'meshtastic')).toBeNull();
  });

  it('classifies DM replies to own messages as reply', () => {
    const parent = msg({ channel: 0, sender_id: 1, packetId: 100, timestamp: 500, to: 1 });
    const reply = msg({ channel: 0, sender_id: 2, replyId: 100, timestamp: 1000, to: 1 });
    const messages = [parent, reply];
    expect(resolveChatNotificationType(reply, messages, ownNodes, 'meshtastic')).toBe('reply');
  });
});

describe('pickAudibleNotificationType', () => {
  it('returns null when all messages are muted', () => {
    const messages = [msg({ channel: 0, timestamp: 2000 })];
    expect(pickAudibleNotificationType(messages, 'meshtastic', new Set(['ch:0']), ownNodes)).toBe(
      null,
    );
  });

  it('returns channel for unmuted channel traffic', () => {
    const messages = [msg({ channel: 1, timestamp: 2000 })];
    expect(pickAudibleNotificationType(messages, 'meshtastic', new Set(['ch:0']), ownNodes)).toBe(
      'channel',
    );
  });

  it('picks dm over channel in a batch', () => {
    const messages = [
      msg({ channel: 0, timestamp: 2000 }),
      msg({ channel: 0, to: 1, sender_id: 2, timestamp: 3000 }),
    ];
    expect(pickAudibleNotificationType(messages, 'meshtastic', new Set(), ownNodes)).toBe('dm');
  });

  it('picks reply over channel in a batch', () => {
    const parent = msg({ channel: 0, sender_id: 1, packetId: 100, timestamp: 500 });
    const channelMsg = msg({ channel: 0, timestamp: 2000 });
    const reply = msg({ channel: 0, sender_id: 2, replyId: 100, timestamp: 3000 });
    const messages = [parent, channelMsg, reply];
    expect(pickAudibleNotificationType(messages, 'meshtastic', new Set(), ownNodes)).toBe('reply');
  });

  it('skips history and own messages', () => {
    const messages = [
      msg({ channel: 0, isHistory: true }),
      msg({ channel: 0, sender_id: 1 }),
      msg({ channel: 0, emoji: 0x1f44d, replyId: 99 }),
    ];
    expect(pickAudibleNotificationType(messages, 'meshtastic', new Set(), ownNodes)).toBe(null);
  });

  it('skips MECP payloads (owned by triggerMecpAlert)', () => {
    const messages = [msg({ channel: 0, payload: 'MECP/0/M01', timestamp: 2000 })];
    expect(pickAudibleNotificationType(messages, 'meshtastic', new Set(), ownNodes)).toBe(null);
  });

  it('resolves reply parents from allMessages when batch only contains the reply', () => {
    const parent = msg({ channel: 0, sender_id: 1, packetId: 100, timestamp: 500 });
    const reply = msg({ channel: 0, sender_id: 2, replyId: 100, timestamp: 1000 });
    expect(
      pickAudibleNotificationType([reply], 'meshtastic', new Set(), ownNodes, undefined, [
        parent,
        reply,
      ]),
    ).toBe('reply');
  });
});

describe('buildProtocolSwitcherUnreadByProtocol', () => {
  it('keeps meshtastic and meshcore chat-only and sums reticulum chat with rrc', () => {
    expect(buildProtocolSwitcherUnreadByProtocol(2, 5, 3, 4)).toEqual({
      meshtastic: 2,
      meshcore: 5,
      reticulum: 7,
      meshcom: 0,
    });
  });

  it('leaves zeros zero when chat and rrc are empty', () => {
    expect(buildProtocolSwitcherUnreadByProtocol(0, 0, 0, 0)).toEqual({
      meshtastic: 0,
      meshcore: 0,
      reticulum: 0,
      meshcom: 0,
    });
  });

  it('badges reticulum from rrc alone when lxmf chat is zero', () => {
    expect(buildProtocolSwitcherUnreadByProtocol(0, 1, 0, 6)).toEqual({
      meshtastic: 0,
      meshcore: 1,
      reticulum: 6,
      meshcom: 0,
    });
  });

  it('includes games unread in the reticulum protocol-switcher total', () => {
    expect(buildProtocolSwitcherUnreadByProtocol(0, 3, 1, 2, 4)).toEqual({
      meshtastic: 0,
      meshcore: 3,
      reticulum: 7,
      meshcom: 0,
    });
  });

  it('includes meshcom chat unread on the protocol switcher', () => {
    expect(buildProtocolSwitcherUnreadByProtocol(0, 0, 0, 0, 0, 9)).toEqual({
      meshtastic: 0,
      meshcore: 0,
      reticulum: 0,
      meshcom: 9,
    });
  });
});

describe('unread by arrival', () => {
  const now = 1_700_000_000_000;
  const HOUR = 3_600_000;
  // The read mark is the arrival time of the last line the user read.
  const readAt = now - 10 * 60_000;

  it.each(['meshtastic', 'meshcore', 'reticulum', 'meshcom'] as const)(
    'counts a %s channel line from a slow clock that arrived after the read mark',
    (protocol) => {
      const counts = computeChannelUnreadCounts(
        [msg({ channel: 0, timestamp: now - 2 * HOUR, receivedAt: now - 60_000 })],
        { 'ch:0': readAt },
        ownNodes,
        protocol,
        now,
      );
      expect(counts.get(0)).toBe(1);
    },
  );

  it('does not count a fast-clock line that arrived before the read mark', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: readAt + 3 * 60_000, receivedAt: readAt - 60_000 })],
      { 'ch:0': readAt },
      ownNodes,
      'meshcore',
      now,
    );
    expect(counts.get(0)).toBeUndefined();
  });

  it('counts a line stamped far in the future once it has a sane arrival time', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: now + 365 * 24 * HOUR, receivedAt: now - 60_000 })],
      { 'ch:0': readAt },
      ownNodes,
      'meshcore',
      now,
    );
    expect(counts.get(0)).toBe(1);
  });

  it('does not count a line whose arrival time is far ahead of this clock', () => {
    const counts = computeChannelUnreadCounts(
      [msg({ channel: 0, timestamp: now - 60_000, receivedAt: now + HOUR })],
      { 'ch:0': readAt },
      ownNodes,
      'meshcore',
      now,
    );
    expect(counts.get(0)).toBeUndefined();
  });

  it('counts a slow-clock DM that arrived after the DM was read', () => {
    const counts = computeDmUnreadCounts(
      [
        msg({
          channel: 0,
          to: 1,
          sender_id: 7,
          timestamp: now - 2 * HOUR,
          receivedAt: now - 60_000,
        }),
      ],
      { 'dm:7': readAt },
      ownNodes,
      'meshtastic',
      undefined,
      now,
    );
    expect(counts.get(7)).toBe(1);
  });

  it('keeps an unread MECP marker for a slow-clock line that arrived after the read mark', () => {
    const { channels } = computeUnreadMecpSeverityByView(
      [
        msg({
          channel: 0,
          payload: 'MECP/1/T04',
          timestamp: now - 2 * HOUR,
          receivedAt: now - 60_000,
        }),
      ],
      { 'ch:0': readAt },
      ownNodes,
      'meshtastic',
      undefined,
      undefined,
      now,
    );
    expect(channels.get(0)).toBe(1);
  });
});

describe('unread after this clock is set back', () => {
  const now = 1_700_000_000_000;
  const back = now - 3_600_000;

  afterEach(() => {
    resetChatReceiptClockForTests();
  });

  /** A line read before the set-back, and one received after it (its receipt runs ahead). */
  function setBackLines(overrides: Partial<ChatMessage> & Pick<ChatMessage, 'channel'>) {
    const readBefore = nextChatReceivedAt(now);
    const arrivedAfter = nextChatReceivedAt(back);
    return {
      read: msg({ ...overrides, timestamp: now, receivedAt: readBefore }),
      fresh: msg({ ...overrides, timestamp: back, receivedAt: arrivedAfter }),
      readBefore,
    };
  }

  it.each(['meshcore', 'meshtastic'] as const)(
    'counts a %s channel line received after the set-back, and clears it once read',
    (protocol) => {
      const { read, fresh, readBefore } = setBackLines({ channel: 0 });
      const lines = [read, fresh];
      expect(
        computeChannelUnreadCounts(lines, { 'ch:0': readBefore }, ownNodes, protocol, back).get(0),
      ).toBe(1);
      const mark = latestChatReadMs(lines, back);
      expect(
        computeChannelUnreadCounts(lines, { 'ch:0': mark }, ownNodes, protocol, back).size,
      ).toBe(0);
    },
  );

  it.each(['meshcore', 'meshtastic', 'reticulum'] as const)(
    'counts a %s DM received after the set-back, and clears it once read',
    (protocol) => {
      const { read, fresh, readBefore } = setBackLines({ channel: 0, to: 1 });
      const lines = [read, fresh];
      expect(
        computeDmUnreadCounts(
          lines,
          { 'dm:2': readBefore },
          ownNodes,
          protocol,
          undefined,
          back,
        ).get(2),
      ).toBe(1);
      const mark = latestChatReadMs(lines, back);
      expect(
        computeDmUnreadCounts(lines, { 'dm:2': mark }, ownNodes, protocol, undefined, back).size,
      ).toBe(0);
    },
  );
});
