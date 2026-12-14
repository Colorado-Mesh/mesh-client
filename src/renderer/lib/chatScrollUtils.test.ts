import type { RefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildChatMessageVirtualizerKeys,
  buildRoomPostVirtualizerKeys,
  CHAT_LINK_PREVIEW_ESTIMATE_PX,
  CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX,
  createChatScrollAdjustPredicate,
  createStableChatMeasureElement,
  estimateChatRowHeight,
  findFirstMessageIndexByDayKey,
  findIndexByRowKey,
  findMessageIndexByKey,
  findMessageIndexByReticulumHash,
  getChatDayKey,
  pruneVirtualizerItemSizeCache,
  revealElementWithinContainer,
  roomPostRowKey,
  scheduleVirtualRowRemeasure,
  scrollElementWithinContainer,
} from './chatScrollUtils';
import type { ChatMessage } from './types';

function makeMsg(overrides: Partial<ChatMessage> & Pick<ChatMessage, 'timestamp'>): ChatMessage {
  return {
    sender_id: 1,
    sender_name: 'Alice',
    payload: 'hello',
    channel: 0,
    status: 'acked',
    ...overrides,
  };
}

function mockMeasureInstance(
  overrides: Partial<{
    scrollDirection: 'forward' | 'backward' | null;
    cachedSize: number;
    index: number;
    key: string;
  }> = {},
) {
  const index = overrides.index ?? 0;
  const key = overrides.key ?? 'k0';
  return {
    indexFromElement: () => index,
    scrollDirection: overrides.scrollDirection ?? null,
    measurementsCache: [{ size: overrides.cachedSize ?? 80 }],
    itemSizeCache: new Map<string, number>([[key, overrides.cachedSize ?? 80]]),
    options: {
      getItemKey: () => key,
      horizontal: false,
      estimateSize: () => 96,
    },
  };
}

describe('createChatScrollAdjustPredicate', () => {
  const item = { index: 2, key: 'k2', start: 192, size: 96, end: 288, lane: 0 };

  function makePredicate(
    overrides: {
      unreadStartIndex?: number;
      isPinned?: boolean;
    } = {},
  ) {
    const unreadStartIndexRef = {
      current: overrides.unreadStartIndex ?? -1,
    } as RefObject<number>;
    const isPinnedToBottomRef = {
      current: overrides.isPinned ?? true,
    } as RefObject<boolean>;
    return createChatScrollAdjustPredicate({ unreadStartIndexRef, isPinnedToBottomRef });
  }

  function mockInstance(
    scrollDirection: 'forward' | 'backward' | null,
    atEnd: boolean,
    opts: { measured?: boolean; scrollOffset?: number } = {},
  ) {
    return {
      scrollDirection,
      isAtEnd: () => atEnd,
      itemSizeCache: new Map<string, number>(opts.measured === false ? [] : [[item.key, 96]]),
      scrollOffset: opts.scrollOffset ?? 0,
    };
  }

  it('returns false when scrolling backward', () => {
    const adjust = makePredicate();
    expect(adjust(item, 0, mockInstance('backward', true) as never)).toBe(false);
  });

  it.each(['backward', 'forward', null] as const)(
    'compensates first measurement of a row above the fold (direction %s)',
    (dir) => {
      const adjust = makePredicate({ isPinned: false });
      expect(
        adjust(
          item,
          -37,
          mockInstance(dir, false, { measured: false, scrollOffset: 1000 }) as never,
        ),
      ).toBe(true);
    },
  );

  it('does not compensate a re-measured row above the fold while scrolling backward', () => {
    const adjust = makePredicate({ isPinned: false });
    expect(
      adjust(item, -37, mockInstance('backward', false, { scrollOffset: 1000 }) as never),
    ).toBe(false);
  });

  it('does not compensate first measurement of a row below the fold while scrolling backward', () => {
    const adjust = makePredicate({ isPinned: false });
    expect(
      adjust(
        item,
        -37,
        mockInstance('backward', false, { measured: false, scrollOffset: 0 }) as never,
      ),
    ).toBe(false);
  });

  it('returns false when virtualizer is no longer at end (stale pin ref)', () => {
    const adjust = makePredicate({ isPinned: true });
    expect(adjust(item, 0, mockInstance('forward', false) as never)).toBe(false);
    expect(adjust(item, 0, mockInstance(null, false) as never)).toBe(false);
  });

  it('returns false at unread divider index', () => {
    const adjust = makePredicate({ unreadStartIndex: 2 });
    expect(adjust(item, 0, mockInstance('forward', true) as never)).toBe(false);
  });

  it('returns false when not pinned to bottom', () => {
    const adjust = makePredicate({ isPinned: false });
    expect(adjust(item, 0, mockInstance('forward', true) as never)).toBe(false);
  });

  it('returns true when pinned, at end, and not on unread divider', () => {
    const adjust = makePredicate();
    expect(adjust(item, 0, mockInstance('forward', true) as never)).toBe(true);
    expect(adjust(item, 0, mockInstance(null, true) as never)).toBe(true);
  });
});

describe('getChatDayKey', () => {
  it('uses 1-based calendar month (June is 6, not zero-based 5)', () => {
    const ts = new Date(2026, 5, 15, 23, 59).getTime();
    expect(getChatDayKey(ts)).toBe('2026-6-15');
  });
});

describe('findMessageIndexByKey', () => {
  it('finds by packetId first', () => {
    const messages = [
      makeMsg({ timestamp: 100, packetId: 42 }),
      makeMsg({ timestamp: 200, packetId: 99 }),
    ];
    expect(findMessageIndexByKey(messages, 99)).toBe(1);
  });

  it('falls back to timestamp', () => {
    const messages = [makeMsg({ timestamp: 12345 })];
    expect(findMessageIndexByKey(messages, 12345)).toBe(0);
  });

  it('finds row when reply key is firmware seconds and stored timestamp is ms', () => {
    const messages: ChatMessage[] = [
      {
        sender_id: 1,
        sender_name: 'A',
        payload: 'x',
        channel: 0,
        timestamp: 1_780_240_708_000,
        status: 'acked',
      },
    ];
    expect(findMessageIndexByKey(messages, 1_780_240_708)).toBe(0);
  });
});

describe('findMessageIndexByReticulumHash', () => {
  it('finds by reticulum_message_hash', () => {
    const parentHash = 'ab'.repeat(32);
    const messages = [
      makeMsg({ timestamp: 100, reticulum_message_hash: 'cd'.repeat(32) }),
      makeMsg({ timestamp: 200, reticulum_message_hash: parentHash }),
    ];
    expect(findMessageIndexByReticulumHash(messages, parentHash)).toBe(1);
    expect(findMessageIndexByReticulumHash(messages, parentHash.toUpperCase())).toBe(1);
    expect(findMessageIndexByReticulumHash(messages, 'ff'.repeat(32))).toBe(-1);
  });
});

describe('findFirstMessageIndexByDayKey', () => {
  it('returns first matching day', () => {
    const day = getChatDayKey(new Date(2026, 0, 10, 12).getTime());
    const messages = [
      makeMsg({ timestamp: new Date(2026, 0, 9).getTime() }),
      makeMsg({ timestamp: new Date(2026, 0, 10, 8).getTime() }),
      makeMsg({ timestamp: new Date(2026, 0, 10, 20).getTime() }),
    ];
    expect(findFirstMessageIndexByDayKey(messages, day)).toBe(1);
  });

  it('finds a message by the day it arrived, not the day its sender clock gave it', () => {
    const arrivalDay = getChatDayKey(new Date(2026, 0, 10, 12).getTime());
    const messages = [
      makeMsg({ timestamp: new Date(2026, 0, 9, 8).getTime() }),
      makeMsg({
        timestamp: new Date(2026, 0, 7, 9).getTime(),
        receivedAt: new Date(2026, 0, 10, 9).getTime(),
      }),
    ];
    expect(findFirstMessageIndexByDayKey(messages, arrivalDay)).toBe(1);
    expect(findFirstMessageIndexByDayKey(messages, getChatDayKey(messages[1].timestamp))).toBe(-1);
  });
});

describe('findIndexByRowKey', () => {
  it('finds item by custom row key', () => {
    const items = [{ id: 'a' }, { id: 'b' }];
    expect(findIndexByRowKey(items, 'b', (x) => x.id)).toBe(1);
  });
});

describe('buildChatMessageVirtualizerKeys', () => {
  it('keeps keys unique when timestamp and packetId match in the same list', () => {
    const a = makeMsg({ timestamp: 1000, packetId: 42 });
    const b = makeMsg({ timestamp: 1000, packetId: 42 });
    const keys = buildChatMessageVirtualizerKeys([a, b]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('uses stable db id key independent of list index across ring-buffer eviction', () => {
    const first = makeMsg({ id: 6, timestamp: 900, packetId: 41 });
    const second = makeMsg({ id: 7, timestamp: 1000, packetId: 42 });
    const third = makeMsg({ id: 8, timestamp: 1100, packetId: 43 });
    const beforeEvict = buildChatMessageVirtualizerKeys([first, second]);
    const afterEvict = buildChatMessageVirtualizerKeys([second, third]);
    expect(beforeEvict[1]).toBe('db-7');
    expect(afterEvict[0]).toBe('db-7');
  });

  it('prefers storeId over timestamp fallback so Reticulum rows with colliding timestamps keep stable keys across eviction', () => {
    const first = makeMsg({ timestamp: 1000, sender_id: 99, storeId: 'rns-hash-1' });
    const second = makeMsg({ timestamp: 1000, sender_id: 99, storeId: 'rns-hash-2' });
    const beforeEvict = buildChatMessageVirtualizerKeys([first, second]);
    expect(beforeEvict).toEqual(['store-rns-hash-1', 'store-rns-hash-2']);
    const afterEvict = buildChatMessageVirtualizerKeys([second]);
    expect(afterEvict).toEqual(['store-rns-hash-2']);
  });
});

describe('buildRoomPostVirtualizerKeys', () => {
  it('content row key tells two same-second posts from one sender apart by their text', () => {
    const ts = 1_710_000_000_500;
    const a = makeMsg({ timestamp: ts, sender_id: 99, payload: 'hi', roomServerId: 1 });
    const b = makeMsg({ timestamp: ts + 100, sender_id: 99, payload: 'again', roomServerId: 1 });
    expect(roomPostRowKey(a)).not.toBe(roomPostRowKey(b));
  });

  it('virtualizer keys stay unique for colliding content keys without embedding full payload or shifting on eviction', () => {
    const ts = 1_710_000_000_500;
    const bigPayload = 'x'.repeat(512);
    const posts = [
      makeMsg({ timestamp: ts, sender_id: 99, payload: bigPayload, roomServerId: 1 }),
      makeMsg({ timestamp: ts + 100, sender_id: 99, payload: bigPayload, roomServerId: 1 }),
      makeMsg({ timestamp: ts + 2000, sender_id: 100, payload: 'later', roomServerId: 1 }),
    ];
    expect(roomPostRowKey(posts[0])).toBe(roomPostRowKey(posts[1]));
    const keys = buildRoomPostVirtualizerKeys(posts);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0].length).toBeLessThan(80);
    // Remaining distinct post keeps its exact key when older posts evict.
    const shifted = buildRoomPostVirtualizerKeys([posts[2]]);
    expect(shifted[0]).toBe(keys[2]);
  });
});

describe('pruneVirtualizerItemSizeCache', () => {
  it('evicts keys no longer in the live list once cache grows past threshold', () => {
    const itemSizeCache = new Map<unknown, number>();
    for (let i = 0; i < 600; i++) {
      itemSizeCache.set(`old-${i}`, 80);
    }
    itemSizeCache.set('live-1', 96);
    itemSizeCache.set('live-2', 110);
    pruneVirtualizerItemSizeCache({ itemSizeCache }, ['live-1', 'live-2']);
    expect(itemSizeCache.size).toBe(2);
    expect(itemSizeCache.get('live-1')).toBe(96);
    expect(itemSizeCache.get('live-2')).toBe(110);
  });

  it('is a no-op while cache stays below threshold', () => {
    const itemSizeCache = new Map<unknown, number>([
      ['old-1', 80],
      ['live-1', 96],
    ]);
    pruneVirtualizerItemSizeCache({ itemSizeCache }, ['live-1']);
    expect(itemSizeCache.size).toBe(2);
  });
});

describe('createStableChatMeasureElement', () => {
  it('locks cached size when scrolling backward and DOM would shrink', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 170, configurable: true });
    const size = measure(
      el,
      undefined,
      mockMeasureInstance({ scrollDirection: 'backward', cachedSize: 180 }) as never,
    );
    expect(size).toBe(180);
  });

  it('allows growth when scrolling backward and DOM is taller than cache', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 220, configurable: true });
    const size = measure(
      el,
      undefined,
      mockMeasureInstance({ scrollDirection: 'backward', cachedSize: 180 }) as never,
    );
    expect(size).toBe(220);
  });

  it('measures DOM when backward cache is still an estimate', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 200, configurable: true });
    const size = measure(
      el,
      undefined,
      mockMeasureInstance({ scrollDirection: 'backward', cachedSize: 96 }) as never,
    );
    expect(size).toBe(200);
  });

  it('measures DOM instead of estimate cache when not scrolling backward', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 200, configurable: true });
    const size = measure(
      el,
      undefined,
      mockMeasureInstance({ scrollDirection: null, cachedSize: 96 }) as never,
    );
    expect(size).toBe(200);
  });

  it('remeasures when scrolling forward with ResizeObserver entry', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 200, configurable: true });
    const entry = {
      borderBoxSize: [{ blockSize: 180, inlineSize: 300 }],
    } as unknown as ResizeObserverEntry;
    const size = measure(
      el,
      entry,
      mockMeasureInstance({ scrollDirection: 'forward', cachedSize: 72 }) as never,
    );
    expect(size).toBe(180);
  });

  it('uses ResizeObserver borderBoxSize when present', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    const entry = {
      borderBoxSize: [{ blockSize: 110, inlineSize: 300 }],
    } as unknown as ResizeObserverEntry;
    const size = measure(el, entry, mockMeasureInstance({ scrollDirection: 'forward' }) as never);
    expect(size).toBe(110);
  });

  it('honors ResizeObserver growth when scrolling backward', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 96, configurable: true });
    const entry = {
      borderBoxSize: [{ blockSize: 240, inlineSize: 300 }],
    } as unknown as ResizeObserverEntry;
    const size = measure(
      el,
      entry,
      mockMeasureInstance({ scrollDirection: 'backward', cachedSize: 180 }) as never,
    );
    expect(size).toBe(240);
  });

  it('locks ResizeObserver shrink when scrolling backward', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    const entry = {
      borderBoxSize: [{ blockSize: 160, inlineSize: 300 }],
    } as unknown as ResizeObserverEntry;
    const size = measure(
      el,
      entry,
      mockMeasureInstance({ scrollDirection: 'backward', cachedSize: 180 }) as never,
    );
    expect(size).toBe(180);
  });

  it('ignores a 0px offsetHeight (ancestor display:none) and keeps the cached size', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetHeight', { value: 0, configurable: true });
    const size = measure(
      el,
      undefined,
      mockMeasureInstance({ scrollDirection: 'forward', cachedSize: 180 }) as never,
    );
    expect(size).toBe(180);
  });

  it('ignores a 0px ResizeObserver entry (ancestor display:none) and keeps the cached size', () => {
    const measure = createStableChatMeasureElement(() => 96);
    const el = document.createElement('div');
    const entry = {
      borderBoxSize: [{ blockSize: 0, inlineSize: 0 }],
    } as unknown as ResizeObserverEntry;
    const size = measure(
      el,
      entry,
      mockMeasureInstance({ scrollDirection: 'forward', cachedSize: 180 }) as never,
    );
    expect(size).toBe(180);
  });
});

describe('scheduleVirtualRowRemeasure', () => {
  function setVisibility(state: DocumentVisibilityState): void {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
  }

  afterEach(() => {
    setVisibility('visible');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('schedules a visible-row remeasure on the next animation frame', () => {
    setVisibility('visible');
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const container = document.createElement('div');
    container.innerHTML = '<div data-index="2"></div>';
    const measure = vi.fn();

    const cancel = scheduleVirtualRowRemeasure(measure, container, 2);
    expect(measure).not.toHaveBeenCalled();
    frames.shift()?.(0);
    expect(measure).toHaveBeenCalledWith(container.querySelector('[data-index="2"]'));
    cancel();
  });

  it('uses a timer instead of leaving a paused frame callback queued while hidden', () => {
    vi.useFakeTimers();
    setVisibility('hidden');
    const raf = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);
    const container = document.createElement('div');
    container.innerHTML = '<div data-index="1"></div>';
    const measure = vi.fn();

    scheduleVirtualRowRemeasure(measure, container, 1);
    expect(raf).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(measure).toHaveBeenCalledWith(container.querySelector('[data-index="1"]'));
  });
});

describe('estimateChatRowHeight', () => {
  it('adds reply and long-payload budgets', () => {
    expect(estimateChatRowHeight(makeMsg({ timestamp: 1 }))).toBe(96);
    expect(
      estimateChatRowHeight(makeMsg({ timestamp: 1, replyId: 42, replyPreviewText: 'parent' })),
    ).toBe(168);
    expect(estimateChatRowHeight(makeMsg({ timestamp: 1, payload: 'x'.repeat(121) }))).toBe(144);
  });

  it('adds per-URL link preview budget', () => {
    const oneUrl = estimateChatRowHeight(
      makeMsg({ timestamp: 1, payload: 'see https://example.com now' }),
    );
    expect(oneUrl).toBe(96 + CHAT_LINK_PREVIEW_ESTIMATE_PX);
    const twoUrls = estimateChatRowHeight(
      makeMsg({
        timestamp: 1,
        payload: 'https://a.com and https://b.com',
      }),
    );
    expect(twoUrls).toBe(96 + CHAT_LINK_PREVIEW_ESTIMATE_PX * 2);
  });

  it('applies compact mode and unread divider extra', () => {
    expect(estimateChatRowHeight(makeMsg({ timestamp: 1 }), { compactMode: true })).toBe(56);
    expect(
      estimateChatRowHeight(makeMsg({ timestamp: 1 }), {
        unreadDividerExtra: CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX,
      }),
    ).toBe(96 + CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX);
  });
});

describe('revealElementWithinContainer', () => {
  function setup(target: { top: number; bottom: number }) {
    const container = document.createElement('div');
    const element = document.createElement('div');
    container.appendChild(element);
    Object.defineProperty(container, 'scrollTop', {
      value: 500,
      writable: true,
      configurable: true,
    });
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 300 }),
    );
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: target.top, width: 300, height: target.bottom - target.top }),
    );
    return container;
  }

  it('scrolls up to an element whose top is above the view', () => {
    const container = setup({ top: 40, bottom: 240 });
    revealElementWithinContainer(container, container.firstElementChild as HTMLElement);
    expect(container.scrollTop).toBe(440);
  });

  it('scrolls down just far enough to show an element below the view', () => {
    const container = setup({ top: 300, bottom: 450 });
    revealElementWithinContainer(container, container.firstElementChild as HTMLElement);
    expect(container.scrollTop).toBe(550);
  });

  it('keeps the top in view when the element is taller than the view', () => {
    const container = setup({ top: 250, bottom: 700 });
    revealElementWithinContainer(container, container.firstElementChild as HTMLElement);
    expect(container.scrollTop).toBe(650);
  });

  it('leaves an element that is already in view alone', () => {
    const container = setup({ top: 150, bottom: 350 });
    revealElementWithinContainer(container, container.firstElementChild as HTMLElement);
    expect(container.scrollTop).toBe(500);
  });
});

describe('scrollElementWithinContainer', () => {
  it('scrolls container to element start offset', () => {
    const container = document.createElement('div');
    const child = document.createElement('div');
    container.appendChild(child);
    document.body.appendChild(container);

    Object.defineProperty(container, 'clientHeight', { value: 400, configurable: true });
    container.scrollTo = vi.fn();

    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 500,
      left: 0,
      right: 300,
      width: 300,
      height: 400,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    vi.spyOn(child, 'getBoundingClientRect').mockReturnValue({
      top: 250,
      bottom: 300,
      left: 0,
      right: 300,
      width: 300,
      height: 50,
      x: 0,
      y: 250,
      toJSON: () => ({}),
    });

    Object.defineProperty(container, 'scrollTop', {
      value: 50,
      writable: true,
      configurable: true,
    });

    scrollElementWithinContainer(container, child, 'start', 'auto');
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 200, behavior: 'auto' });

    document.body.removeChild(container);
  });
});
