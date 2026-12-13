import { describe, expect, it } from 'vitest';

import {
  latestChatReadMs,
  nextChatReceivedAt,
  resetChatReceiptClockForTests,
} from './chatReceiveOrder';
import { buildMeshcoreRoomIncomingMessage } from './meshcoreChannelText';
import { computeRoomUnreadCounts, totalRoomsUnreadCount } from './meshcoreRoomsUnread';

const ownNodes = new Set([0x100]);

describe('meshcoreRoomsUnread', () => {
  it('counts unread room posts newer than last-read watermark', () => {
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Hello room',
      roomServerId: 0x200,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    const counts = computeRoomUnreadCounts([msg], { 0x200: 1500 }, ownNodes);
    expect(counts.get(0x200)).toBe(1);
  });

  it('skips sending and failed outbound rows', () => {
    const stuck = buildMeshcoreRoomIncomingMessage({
      rawText: 'stuck',
      roomServerId: 0x200,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 5000,
      receivedVia: 'rf',
    });
    stuck.status = 'sending';
    expect(totalRoomsUnreadCount([stuck], {}, new Set())).toBe(0);
  });

  it('honors an optional unread eligibility predicate', () => {
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'filtered spam',
      roomServerId: 0x200,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    const counts = computeRoomUnreadCounts([msg], {}, ownNodes, undefined, undefined, () => false);
    expect(counts.size).toBe(0);
  });

  it('skips own posts and history rows', () => {
    const own = buildMeshcoreRoomIncomingMessage({
      rawText: 'Mine',
      roomServerId: 0x200,
      authorId: 0x100,
      authorName: 'Me',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    const history = buildMeshcoreRoomIncomingMessage({
      rawText: 'Old',
      roomServerId: 0x200,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    history.isHistory = true;
    const counts = computeRoomUnreadCounts([own, history], {}, ownNodes);
    expect(counts.size).toBe(0);
  });

  it('totalRoomsUnreadCount sums all rooms', () => {
    const a = buildMeshcoreRoomIncomingMessage({
      rawText: 'A',
      roomServerId: 0x200,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    const b = buildMeshcoreRoomIncomingMessage({
      rawText: 'B',
      roomServerId: 0x201,
      authorId: 0x301,
      authorName: 'Bob',
      timestamp: 3000,
      receivedVia: 'rf',
    });
    expect(totalRoomsUnreadCount([a, b], {}, ownNodes)).toBe(2);
  });

  it('counts unread for RoomsPanel-style room ids', () => {
    const roomA = 0x1005;
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'New post',
      roomServerId: roomA,
      authorId: 0x200,
      authorName: 'Alice',
      timestamp: 5000,
      receivedVia: 'rf',
    });
    const counts = computeRoomUnreadCounts([msg], {}, new Set([0x100]));
    expect(counts.get(roomA)).toBe(1);
  });

  it('excludes unread posts in muted rooms', () => {
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Muted room post',
      roomServerId: 0x1001,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    const muted = new Set(['room:4097']); // 0x1001
    expect(computeRoomUnreadCounts([msg], {}, ownNodes, muted).size).toBe(0);
    expect(totalRoomsUnreadCount([msg], {}, ownNodes, muted)).toBe(0);
  });

  it('ignores orphan room posts when knownRoomServerIds is set', () => {
    const orphan = buildMeshcoreRoomIncomingMessage({
      rawText: 'Ghost room',
      roomServerId: 0x999,
      authorId: 0x300,
      authorName: 'Alice',
      timestamp: 2000,
      receivedVia: 'rf',
    });
    const known = buildMeshcoreRoomIncomingMessage({
      rawText: 'Live room',
      roomServerId: 0x200,
      authorId: 0x301,
      authorName: 'Bob',
      timestamp: 3000,
      receivedVia: 'rf',
    });
    const knownIds = new Set([0x200]);
    expect(totalRoomsUnreadCount([orphan, known], {}, ownNodes, undefined, knownIds)).toBe(1);
    expect(totalRoomsUnreadCount([orphan], {}, ownNodes, undefined, new Set())).toBe(0);
  });

  describe('by arrival', () => {
    const now = 1_700_000_000_000;
    const HOUR = 3_600_000;
    const readAt = now - 10 * 60_000;
    const post = (timestamp: number, receivedAt: number) => ({
      ...buildMeshcoreRoomIncomingMessage({
        rawText: 'Room post',
        roomServerId: 0x200,
        authorId: 0x300,
        authorName: 'Alice',
        timestamp,
        receivedVia: 'rf',
      }),
      receivedAt,
    });

    it('counts a post stamped by a slow room clock that arrived after the read mark', () => {
      const counts = computeRoomUnreadCounts(
        [post(now - 3 * HOUR, now - 60_000)],
        { 0x200: readAt },
        ownNodes,
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(counts.get(0x200)).toBe(1);
    });

    it('does not count a fast-clock post that arrived before the read mark', () => {
      const counts = computeRoomUnreadCounts(
        [post(readAt + 3 * 60_000, readAt - 60_000)],
        { 0x200: readAt },
        ownNodes,
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(counts.size).toBe(0);
    });

    it('counts a post received after this clock was set back, and clears it once read', () => {
      try {
        nextChatReceivedAt(now);
        const back = now - HOUR;
        const fresh = post(back, nextChatReceivedAt(back));
        expect(
          computeRoomUnreadCounts(
            [fresh],
            { 0x200: now },
            ownNodes,
            undefined,
            undefined,
            undefined,
            back,
          ).get(0x200),
        ).toBe(1);
        const mark = latestChatReadMs([fresh], back);
        expect(
          computeRoomUnreadCounts(
            [fresh],
            { 0x200: mark },
            ownNodes,
            undefined,
            undefined,
            undefined,
            back,
          ).size,
        ).toBe(0);
      } finally {
        resetChatReceiptClockForTests();
      }
    });

    it('does not count a post whose arrival time is far ahead of this clock', () => {
      const counts = computeRoomUnreadCounts(
        [post(now - 60_000, now + HOUR)],
        { 0x200: readAt },
        ownNodes,
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(counts.size).toBe(0);
    });
  });
});
