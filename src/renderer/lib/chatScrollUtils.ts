import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';
import type { RefObject } from 'react';

import { parseChatMentionSegments } from './chatMentionSegments';
import { chatReceivedAtMs } from './chatReceiveOrder';
import { meshcoreMessageMatchesReplyKey } from './meshcoreChannelText';
import { scheduleRendererFrame } from './rendererFrame';
import {
  normalizeReticulumMessageHash,
  reticulumMessageHashesEqual,
} from './reticulum/reticulumMessageHash';
import type { ChatMessage } from './types';

/** Bottom-follow tolerance for fractional scroll offsets; scrolling up must release the pin. */
export const CHAT_SCROLL_END_THRESHOLD = 2;

/**
 * TanStack Virtual end-pin threshold (`wasAtEnd`, `followOnAppend`, default `isAtEnd()`).
 * Used by the packet log. Chat views use CHAT_SCROLL_END_THRESHOLD for both their
 * own pin and the virtualizer, so append/resize following cannot override a released pin.
 */
export const VIRTUALIZER_SCROLL_END_THRESHOLD = 30;

/** Extra virtual row height budget when the unread divider renders in that row. */
export const CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX = 40;

/** Per-URL link-preview card height budget (matches LinkPreview layout). */
export const CHAT_LINK_PREVIEW_ESTIMATE_PX = 120;
const CHAT_LINK_PREVIEW_ESTIMATE_COMPACT_PX = 80;

export interface EstimateChatRowHeightOptions {
  compactMode?: boolean;
  unreadDividerExtra?: number;
}

/** Heuristic virtual row height for chat messages and room posts. */
export function estimateChatRowHeight(
  msg: Pick<ChatMessage, 'payload' | 'replyId' | 'replyPreviewText'> | null | undefined,
  options: EstimateChatRowHeightOptions = {},
): number {
  const compactMode = options.compactMode ?? false;
  let base = compactMode ? 56 : 96;
  if (msg?.replyId != null || msg?.replyPreviewText) {
    base += compactMode ? 40 : 72;
  }
  if ((msg?.payload.length ?? 0) > 120) {
    base += compactMode ? 24 : 48;
  }
  const urlCount = parseChatMentionSegments(msg?.payload ?? '').filter(
    (seg) => seg.kind === 'url',
  ).length;
  if (urlCount > 0) {
    base +=
      urlCount *
      (compactMode ? CHAT_LINK_PREVIEW_ESTIMATE_COMPACT_PX : CHAT_LINK_PREVIEW_ESTIMATE_PX);
  }
  return base + (options.unreadDividerExtra ?? 0);
}

/**
 * Distance from the “bottom” of the chat (latest messages). Uses the **maximum** of:
 * - Inner `overflow-y-auto` distance when the message list overflows, and
 * - Message-end sentinel vs `outerScrollRoot` (app main viewport), so we still
 *   detect “not at latest” when the inner scroller is at max but the shell scroll
 *   has moved the thread off-screen (or vice versa).
 */
export function getDistFromChatBottom(
  inner: HTMLDivElement | null,
  messagesEnd: HTMLDivElement | null,
  outerScrollRoot: HTMLElement | null,
): number | null {
  if (!inner) return null;

  let dist = 0;

  if (inner.scrollHeight > inner.clientHeight + 1) {
    dist = Math.max(dist, inner.scrollHeight - inner.scrollTop - inner.clientHeight);
  }

  if (outerScrollRoot && messagesEnd) {
    const rootRect = outerScrollRoot.getBoundingClientRect();
    const endRect = messagesEnd.getBoundingClientRect();
    dist = Math.max(dist, Math.max(0, endRect.bottom - rootRect.bottom));
  }

  return dist;
}

/** Day key for grouping messages (matches ChatPanel jump-to-date). Month is 1-based. */
export function getChatDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Scroll an element within a scroll container without scrollIntoView (avoids outer viewport fights). */
export function scrollElementWithinContainer(
  container: HTMLElement,
  element: HTMLElement,
  align: 'start' | 'center',
  behavior: ScrollBehavior = 'auto',
): void {
  const containerRect = container.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  const offsetTop = elementRect.top - containerRect.top + container.scrollTop;
  const targetTop =
    align === 'center'
      ? offsetTop - container.clientHeight / 2 + elementRect.height / 2
      : offsetTop;
  container.scrollTo({ top: Math.max(0, targetTop), behavior });
}

/** Scroll `container` the least distance that shows `element`, or its top when it is taller. */
export function revealElementWithinContainer(container: HTMLElement, element: HTMLElement): void {
  const box = container.getBoundingClientRect();
  const target = element.getBoundingClientRect();
  if (target.top < box.top) {
    container.scrollTop += target.top - box.top;
  } else if (target.bottom > box.bottom) {
    container.scrollTop += Math.min(target.bottom - box.bottom, target.top - box.top);
  }
}

type ScrollMeasureInstance = Pick<
  Virtualizer<HTMLDivElement, Element>,
  'indexFromElement' | 'scrollDirection' | 'measurementsCache' | 'itemSizeCache' | 'options'
>;

/** TanStack measureElement that locks cached sizes while scrolling backward. */
export function createStableChatMeasureElement(
  estimateSize: (index: number) => number,
): NonNullable<Virtualizer<HTMLDivElement, Element>['options']['measureElement']> {
  return (element, entry, instance: ScrollMeasureInstance) => {
    const index = instance.indexFromElement(element);
    const htmlEl = element as HTMLElement;
    const sizeProp = instance.options.horizontal ? 'offsetWidth' : 'offsetHeight';

    if (index < 0) {
      return htmlEl[sizeProp];
    }

    const key = instance.options.getItemKey(index);
    const estimated = estimateSize(index);
    const cached = instance.measurementsCache[index]?.size ?? instance.itemSizeCache.get(key);
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
    const hasMeasuredSize = cached != null && cached !== estimated;

    const box = entry?.borderBoxSize[0];
    const domSize = box
      ? Math.round(box[instance.options.horizontal ? 'inlineSize' : 'blockSize'])
      : htmlEl[sizeProp];

    // A real chat row is never 0px. The ancestor tab panel goes `display:none` on
    // tab switch, which fires a 0x0 ResizeObserver entry for every rendered row;
    // caching that would corrupt the size cache while hidden and make scrollToEnd()
    // land at a wrong, variable position on return. Fall back to what we already know.
    if (domSize === 0) {
      return cached;
    }

    if (instance.scrollDirection === 'backward' && hasMeasuredSize) {
      // Allow growth (async previews, layout) but prevent shrink jitter while scrolling up.
      return Math.max(domSize, cached);
    }

    return domSize;
  };
}

/** Re-measure a virtualized chat row after async content (e.g. link preview) changes height. */
export function scheduleVirtualRowRemeasure(
  measureElement: (node: Element) => void,
  container: HTMLElement | null,
  rowIndex: number,
): () => void {
  return scheduleRendererFrame(() => {
    const row = container?.querySelector(`[data-index="${rowIndex}"]`);
    if (row instanceof HTMLElement) {
      measureElement(row);
    }
  });
}

export interface ChatScrollAdjustDeps {
  unreadStartIndexRef: RefObject<number>;
  isPinnedToBottomRef: RefObject<boolean>;
}

/** Composes TanStack default backward guard with chat unread/pin rules. */
export function createChatScrollAdjustPredicate(deps: ChatScrollAdjustDeps) {
  return (
    item: VirtualItem,
    _delta: number,
    instance: Pick<
      Virtualizer<HTMLDivElement, Element>,
      'scrollDirection' | 'isAtEnd' | 'itemSizeCache' | 'scrollOffset'
    >,
  ): boolean => {
    // First measurement of a row above the fold: the estimate→actual delta must be
    // compensated in either direction, or content shifts under the reader while
    // scrolling up into unmeasured history.
    // scrollOffset alone: TanStack folds corrections into it (scrollAdjustments is always 0).
    if (!instance.itemSizeCache.has(item.key) && item.start < (instance.scrollOffset ?? 0)) {
      return true;
    }
    if (instance.scrollDirection === 'backward') return false;
    // Pin ref updates in React onScroll, after virtualizer flushSync during resizeItem.
    if (!instance.isAtEnd()) return false;
    if (item.index === deps.unreadStartIndexRef.current) return false;
    if (!deps.isPinnedToBottomRef.current) return false;
    return true;
  };
}

/** Resolve virtual index for quote-reply jump (`packetId ?? timestamp`). */
export function findMessageIndexByKey(messages: readonly ChatMessage[], key: number): number {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if ((msg.packetId ?? msg.timestamp) === key || meshcoreMessageMatchesReplyKey(msg, key)) {
      return i;
    }
  }
  return -1;
}

/** Resolve virtual index for Reticulum quote jump by LXMF message hash. */
export function findMessageIndexByReticulumHash(
  messages: readonly ChatMessage[],
  replyToHash: string,
): number {
  const target = normalizeReticulumMessageHash(replyToHash);
  if (!target) return -1;
  for (let i = 0; i < messages.length; i++) {
    if (reticulumMessageHashesEqual(messages[i].reticulum_message_hash, target)) return i;
  }
  return -1;
}

/** First message index whose arrival falls on a calendar day key (rows are in arrival order). */
export function findFirstMessageIndexByDayKey(
  messages: readonly ChatMessage[],
  dayKey: string,
): number {
  for (let i = 0; i < messages.length; i++) {
    if (getChatDayKey(chatReceivedAtMs(messages[i])) === dayKey) return i;
  }
  return -1;
}

/** FNV-1a 32-bit hash of a string as 8 hex chars — keeps virtualizer keys short without embedding full payloads. */
function shortContentHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Build unique, index-independent keys for a virtualized list.
 *
 * Unlike `-${index}` suffixes, remaining items keep their exact keys when older entries evict
 * from the front of a ring buffer, preventing full visible-row unmount/remount churn and
 * unbounded TanStack Virtual `itemSizeCache` growth. Colliding base keys get `#2`, `#3`, etc.
 */
function buildUniqueVirtualizerKeys<T>(
  items: readonly T[],
  getBaseKey: (item: T) => string,
): string[] {
  const counts = new Map<string, number>();
  const keys = new Array<string>(items.length);
  for (let i = 0; i < items.length; i++) {
    const base = getBaseKey(items[i]);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    keys[i] = seen === 0 ? base : `${base}#${seen + 1}`;
  }
  return keys;
}

/**
 * Evict stale keys from TanStack Virtual's unbounded `itemSizeCache` Map once it exceeds twice
 * the live list length (min 512). O(1) on normal renders, O(cache + live) amortized on eviction.
 */
export function pruneVirtualizerItemSizeCache(
  virtualizer: { itemSizeCache?: Map<unknown, number> },
  activeKeys: readonly (string | number)[],
): void {
  const cache = virtualizer.itemSizeCache;
  if (!cache) return;
  const threshold = Math.max(512, activeKeys.length * 2);
  if (cache.size <= threshold) return;
  const live = new Set<unknown>(activeKeys);
  for (const key of cache.keys()) {
    if (!live.has(key)) cache.delete(key);
  }
}

/** Stable base virtualizer key for a chat message row (independent of list index). */
function chatMessageVirtualizerBaseKey(
  msg:
    Pick<ChatMessage, 'id' | 'storeId' | 'timestamp' | 'packetId' | 'sender_id'> | null | undefined,
): string {
  if (!msg) return 'msg-slot';
  if (msg.id != null) return `db-${msg.id}`;
  if (msg.storeId) return `store-${msg.storeId}`;
  return `${msg.timestamp}-${msg.packetId ?? 'x'}-${msg.sender_id}`;
}

/** Unique, index-stable TanStack virtualizer keys for chat message rows. */
export function buildChatMessageVirtualizerKeys(
  messages: readonly Pick<ChatMessage, 'id' | 'storeId' | 'timestamp' | 'packetId' | 'sender_id'>[],
): string[] {
  return buildUniqueVirtualizerKeys(messages, chatMessageVirtualizerBaseKey);
}

/**
 * Stable content key for room BBS posts (star id, starred jump, scroll-to-row). It ends with the
 * post's text so two posts by one author in the same second keep separate stars; `loadStarred`
 * moves stars saved before that to this shape.
 */
export function roomPostRowKey(m: ChatMessage): string {
  return m.roomServerId != null
    ? `room:${m.roomServerId}:${Math.floor(m.timestamp / 1000)}:${m.sender_id}:${m.payload}`
    : `${m.timestamp}:${m.sender_id}:${m.payload}`;
}

/** Stable short base virtualizer key for room posts (avoids embedding full payloads or list indices). */
function roomPostVirtualizerBaseKey(m: ChatMessage): string {
  if (m.id != null) return `room-db-${m.id}`;
  const prefix = m.roomServerId != null ? `room:${m.roomServerId}` : 'room';
  return `${prefix}:${Math.floor(m.timestamp / 1000)}:${m.sender_id}:${m.payload.length}:${shortContentHash(m.payload)}`;
}

/** Unique, index-stable TanStack virtualizer keys for room posts. */
export function buildRoomPostVirtualizerKeys(posts: readonly ChatMessage[]): string[] {
  return buildUniqueVirtualizerKeys(posts, roomPostVirtualizerBaseKey);
}

/** Generic row-key lookup for virtualized lists (e.g. room posts). */
export function findIndexByRowKey<T>(
  items: readonly T[],
  rowKey: string,
  getRowKey: (item: T) => string,
): number {
  for (let i = 0; i < items.length; i++) {
    if (getRowKey(items[i]) === rowKey) return i;
  }
  return -1;
}
