import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { applyFontScale } from '@/renderer/lib/fontScale';
import { rrcNickColorClass } from '@/renderer/lib/rrcNickColor';
import { resetTranslation } from '@/renderer/lib/translation/translationTestFixtures';
import type { RrcChatMessage } from '@/shared/rrc-types';

import { estimateRrcRowHeight, RrcChatView } from './RrcChatView';

const mockScrollToEnd = vi.fn();
const mockScrollToIndex = vi.fn();
const mockMeasure = vi.fn();
const mockMeasureElement = vi.fn();
const mockResizeItem = vi.fn();
let mockIsAtEnd = true;
let mockVirtualWindowSize = Infinity;
/** Last options handed to the virtualizer, for row-estimate assertions. */
let lastVirtualizerOpts: { count: number; estimateSize: (index: number) => number } | null = null;

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: Record<string, unknown> & { count: number }) => {
    const count = opts.count;
    lastVirtualizerOpts = opts as unknown as {
      count: number;
      estimateSize: (index: number) => number;
    };
    return {
      measure: mockMeasure,
      getVirtualItems: () =>
        Array.from({ length: Math.min(count, mockVirtualWindowSize) }, (_, index) => ({
          index,
          key: index,
          start: index * 22,
        })),
      getTotalSize: () => count * 22,
      measureElement: mockMeasureElement,
      resizeItem: mockResizeItem,
      containerRef: { current: null },
      isAtEnd: () => mockIsAtEnd,
      scrollToEnd: mockScrollToEnd,
      scrollToIndex: mockScrollToIndex,
      scrollDirection: 'forward' as const,
      shouldAdjustScrollPositionOnItemSizeChange: undefined as
        ((item: { index: number }) => boolean) | undefined,
    };
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string) => key,
  }),
}));

function makeMsg(
  partial: Partial<RrcChatMessage> & Pick<RrcChatMessage, 'id' | 'body'>,
): RrcChatMessage {
  return {
    room: '#general',
    kind: 'msg',
    timestamp: Date.now(),
    nickname: 'alice',
    sender_hash: 'bb'.repeat(16),
    ...partial,
  };
}

const baseProps = {
  connected: true as const,
  activeRoom: '#general',
  showTimestamps: false,
  canSend: true,
  isMuted: false,
  maxMsgBodyBytes: 350,
  onSendChunk: vi.fn().mockResolvedValue(undefined),
  onInterceptSend: vi.fn().mockResolvedValue(false),
};

describe.each(['linux', 'darwin', 'win32'] as const)('RRC unread markers on %s', (platform) => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
    mockIsAtEnd = false;
    mockScrollToIndex.mockClear();
    mockScrollToEnd.mockClear();
  });
  afterEach(() => {
    mockIsAtEnd = true;
  });

  it('opens at the first incoming message, excluding self and grouped hub notices', async () => {
    const hub = 'aa'.repeat(16);
    const own = 'cc'.repeat(16);
    const messages = [
      makeMsg({ id: 'old', body: 'Read already', timestamp: 100 }),
      makeMsg({ id: 'self', body: 'My message', timestamp: 101, sender_hash: own }),
      makeMsg({
        id: 'notice1',
        body: 'Welcome to Community.',
        kind: 'notice',
        timestamp: 102,
        sender_hash: hub,
        nickname: null,
      }),
      makeMsg({
        id: 'notice2',
        body: 'Welcome to Community.',
        kind: 'notice',
        timestamp: 103,
        sender_hash: hub,
        nickname: null,
      }),
      makeMsg({ id: 'unread', body: 'First incoming', timestamp: 104 }),
    ];
    const caughtUp = vi.fn();
    const { container, rerender } = render(
      <RrcChatView
        {...baseProps}
        hubDestHash={hub}
        localIdentityHash={own}
        unreadWatermark={100}
        messages={messages}
        onCaughtUp={caughtUp}
      />,
    );
    const divider = screen.getByRole('separator', { name: 'chatPanel.newMessagesDivider' });
    expect(divider.closest('[data-testid="rrc-chat-line"]')).toHaveTextContent('First incoming');
    expect(mockScrollToIndex).toHaveBeenCalledWith(3, { align: 'center' });
    expect(lastVirtualizerOpts?.estimateSize(3)).toBe(62);
    expect(caughtUp).not.toHaveBeenCalled();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    rerender(
      <RrcChatView
        {...baseProps}
        hubDestHash={hub}
        localIdentityHash={own}
        unreadWatermark={null}
        messages={messages}
      />,
    );
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
  });

  it('waits for history before positioning or marking a room read', () => {
    const caughtUp = vi.fn();
    const { rerender } = render(
      <RrcChatView
        {...baseProps}
        historyReady={false}
        unreadWatermark={100}
        messages={[]}
        onCaughtUp={caughtUp}
      />,
    );
    expect(mockScrollToIndex).not.toHaveBeenCalled();
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    expect(caughtUp).not.toHaveBeenCalled();
    fireEvent.scroll(screen.getByTestId('rrc-message-stream'));
    rerender(
      <RrcChatView
        {...baseProps}
        historyReady
        unreadWatermark={100}
        messages={[
          makeMsg({ id: 'old', body: 'Older', timestamp: 99 }),
          makeMsg({ id: 'new', body: 'Unread', timestamp: 101 }),
        ]}
        onCaughtUp={caughtUp}
      />,
    );
    expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'center' });
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('preserves a reader’s position when new unread traffic arrives', () => {
    const messages = [makeMsg({ id: 'old', body: 'Read already', timestamp: 100 })];
    const reading = vi.fn();
    const { rerender } = render(
      <RrcChatView {...baseProps} messages={messages} onReadingLatestChange={reading} />,
    );
    fireEvent.scroll(screen.getByTestId('rrc-message-stream'));
    expect(reading).toHaveBeenLastCalledWith(false);
    mockScrollToIndex.mockClear();
    mockScrollToEnd.mockClear();
    rerender(
      <RrcChatView
        {...baseProps}
        unreadWatermark={100}
        messages={[...messages, makeMsg({ id: 'new', body: 'Incoming', timestamp: 101 })]}
        onReadingLatestChange={reading}
      />,
    );
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(mockScrollToIndex).not.toHaveBeenCalled();
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.jumpToUnread' }));
    expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'center', behavior: 'smooth' });
  });

  // Dropping every measured size here put rows back at estimates that leave out reaction
  // chips: the chips covered the next line, and catching up pushed the view off the bottom.
  it('keeps measured row sizes when the unread divider appears and clears', async () => {
    const messages = [
      makeMsg({ id: 'old', body: 'Read already', timestamp: 100 }),
      makeMsg({ id: 'new', body: 'Incoming', timestamp: 101 }),
    ];
    const { rerender } = render(<RrcChatView {...baseProps} messages={messages} />);
    mockMeasure.mockClear();
    mockResizeItem.mockClear();

    rerender(<RrcChatView {...baseProps} unreadWatermark={100} messages={messages} />);
    expect(screen.getByRole('separator')).toBeInTheDocument();
    rerender(<RrcChatView {...baseProps} unreadWatermark={null} messages={messages} />);
    expect(screen.queryByRole('separator')).toBeNull();
    await Promise.resolve();

    expect(mockMeasure).not.toHaveBeenCalled();
    // Only the row that held the divider ("new", row 1) is sized again.
    expect(mockResizeItem).toHaveBeenCalledTimes(1);
    expect(mockResizeItem).toHaveBeenCalledWith(1, expect.any(Number));
  });

  it('marks an incoming whisper and isolates openings for the same room on another hub', () => {
    const messages = [
      makeMsg({ id: 'whisper', body: 'Private update', kind: 'notice', timestamp: 101 }),
    ];
    const props = {
      ...baseProps,
      activeRoom: '@' + 'bb'.repeat(16),
      unreadWatermark: 100,
      messages,
    };
    const { rerender } = render(<RrcChatView {...props} hubDestHash={'aa'.repeat(16)} />);
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(mockScrollToIndex).toHaveBeenCalledWith(0, { align: 'center' });
    mockScrollToIndex.mockClear();
    rerender(<RrcChatView {...props} hubDestHash={'cc'.repeat(16)} />);
    expect(mockScrollToIndex).toHaveBeenCalledWith(0, { align: 'center' });
  });

  it('ignores scroll frames queued by a previous room', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const previousCaughtUp = vi.fn();
    const { rerender } = render(
      <RrcChatView
        {...baseProps}
        activeRoom="#old"
        messages={[makeMsg({ id: 'old', body: 'Unread', timestamp: 101 })]}
        unreadWatermark={100}
        onCaughtUp={previousCaughtUp}
      />,
    );
    const previousFrames = frames.splice(0);
    rerender(<RrcChatView {...baseProps} activeRoom="#new" messages={[]} unreadWatermark={null} />);
    mockIsAtEnd = true;
    act(() => {
      for (const frame of previousFrames) frame(0);
    });
    expect(previousCaughtUp).not.toHaveBeenCalled();
    vi.mocked(window.requestAnimationFrame).mockRestore();
  });

  it('does not restore another hub’s scroll offset after an inactive switch', () => {
    const messages = [makeMsg({ id: 'new', body: 'Unread', timestamp: 101 })];
    const { rerender } = render(
      <RrcChatView {...baseProps} hubDestHash="hub-a" messages={messages} />,
    );
    const stream = screen.getByTestId('rrc-message-stream');
    Object.defineProperty(stream, 'scrollTop', { configurable: true, writable: true, value: 500 });
    fireEvent.scroll(stream);
    rerender(
      <RrcChatView {...baseProps} hubDestHash="hub-a" messages={messages} isActive={false} />,
    );
    rerender(
      <RrcChatView
        {...baseProps}
        hubDestHash="hub-b"
        messages={messages}
        isActive={false}
        unreadWatermark={100}
      />,
    );
    stream.scrollTop = 0;
    mockScrollToIndex.mockClear();
    rerender(
      <RrcChatView {...baseProps} hubDestHash="hub-b" messages={messages} unreadWatermark={100} />,
    );
    expect(mockScrollToIndex).toHaveBeenCalledWith(0, { align: 'center' });
    expect(stream.scrollTop).toBe(0);
  });
});

describe('estimateRrcRowHeight', () => {
  afterEach(() => {
    document.documentElement.style.fontSize = '';
  });

  it('scales with wrapped body length', () => {
    expect(estimateRrcRowHeight(makeMsg({ id: '1', body: 'hi' }))).toBe(22);
    // 160 chars over the 64-char message column: 3 lines * 20 + 2
    expect(estimateRrcRowHeight(makeMsg({ id: '2', body: 'x'.repeat(160) }))).toBe(62);
    expect(estimateRrcRowHeight(undefined)).toBe(22);
  });

  it('grows rows and wraps sooner at a larger root font scale', () => {
    document.documentElement.style.fontSize = '150%';

    // 20px line * 1.5 + 2px gap
    expect(estimateRrcRowHeight(makeMsg({ id: '1', body: 'hi' }))).toBe(32);
    // 160 chars over ~53 chars/line rounds up to 4 lines: 4 * 30 + 2
    expect(estimateRrcRowHeight(makeMsg({ id: '2', body: 'x'.repeat(160) }))).toBe(122);
  });
});

describe('RrcChatView font scale re-measure', () => {
  const longHistory = Array.from({ length: 600 }, (_, i) =>
    makeMsg({ id: `m${i}`, body: 'x'.repeat(120 + (i % 40)) }),
  );

  /** Total size and per-row offsets the virtualizer derives from the estimates. */
  function readEstimatedLayout(): { total: number; offsets: number[] } {
    const opts = lastVirtualizerOpts;
    if (!opts) throw new Error('virtualizer was not mounted');
    const offsets: number[] = [];
    let total = 0;
    for (let i = 0; i < opts.count; i += 1) {
      offsets.push(total);
      total += opts.estimateSize(i);
    }
    return { total, offsets };
  }

  beforeEach(() => {
    // Retain all 600 estimates while mounting a realistic visible subset of the history.
    mockVirtualWindowSize = 30;
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
    mockMeasure.mockClear();
    lastVirtualizerOpts = null;
  });

  afterEach(() => {
    mockVirtualWindowSize = Infinity;
    document.documentElement.style.fontSize = '';
  });

  it('invalidates cached row measurements and re-anchors when the font scale changes', () => {
    render(<RrcChatView {...baseProps} messages={longHistory} />);

    const before = readEstimatedLayout();
    expect(before.offsets).toHaveLength(600);
    expect(screen.getAllByTestId('rrc-chat-line')).toHaveLength(30);
    mockScrollToEnd.mockClear();

    act(() => {
      applyFontScale(1.5);
    });

    expect(mockMeasure).toHaveBeenCalledTimes(1);
    expect(mockScrollToEnd).toHaveBeenCalled();

    const after = readEstimatedLayout();
    expect(after.total).toBeGreaterThan(before.total);
    // Every row past the first shifts down, so off-screen offsets cannot stay stale.
    for (let i = 1; i < after.offsets.length; i += 1) {
      expect(after.offsets[i]).toBeGreaterThan(before.offsets[i] ?? 0);
    }
  });

  it('does not re-anchor to the end when the user has scrolled up', () => {
    mockIsAtEnd = false;
    render(<RrcChatView {...baseProps} messages={longHistory} />);

    fireEvent.scroll(screen.getByTestId('rrc-message-stream'));
    mockScrollToEnd.mockClear();

    act(() => {
      applyFontScale(1.25);
    });

    expect(mockMeasure).toHaveBeenCalledTimes(1);
    expect(mockScrollToEnd).not.toHaveBeenCalled();
  });
});

describe('RrcChatView IRC layout', () => {
  beforeEach(() => {
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
  });

  function lineCells(line: HTMLElement) {
    const nick = line.querySelector<HTMLElement>('[data-testid="rrc-line-nick"]');
    const body = line.querySelector<HTMLElement>('.min-w-0');
    return { nick, body };
  }

  it('renders nick and body in separate columns without angle brackets', () => {
    render(
      <RrcChatView
        {...baseProps}
        messages={[makeMsg({ id: '1', body: 'hello', nickname: 'nv0n' })]}
      />,
    );
    const line = screen.getByTestId('rrc-chat-line');
    const { nick, body } = lineCells(line);
    expect(nick?.textContent).toBe('nv0n');
    expect(nick).toHaveAttribute('title', 'nv0n');
    expect(nick?.className).toContain('text-right');
    expect(nick?.className).toContain(rrcNickColorClass('nv0n'));
    expect(line.textContent).not.toMatch(/[<>]/);
    expect(body?.textContent).toBe('hello');
    expect(body?.className).toContain('whitespace-pre-wrap');
    expect(body?.querySelector('div')).toBeNull();
    expect(line.firstElementChild?.className).toContain('grid');
  });

  it('truncates long nicks in the nick column but keeps the full nick in title', () => {
    const longNick = 'NONGKHAEM_RCC_LONG_NICK';
    render(
      <RrcChatView
        {...baseProps}
        messages={[makeMsg({ id: '1', body: 'hi', nickname: longNick })]}
      />,
    );
    const { nick } = lineCells(screen.getByTestId('rrc-chat-line'));
    expect(nick?.className).toContain('truncate');
    expect(nick).toHaveAttribute('title', longNick);
  });

  it('shows the timestamp column only when timestamps are on', () => {
    const msgs = [makeMsg({ id: '1', body: 'hi', nickname: 'nv0n' })];
    const { rerender } = render(<RrcChatView {...baseProps} messages={msgs} />);
    expect(screen.queryByTestId('rrc-line-time')).toBeNull();
    rerender(<RrcChatView {...baseProps} showTimestamps messages={msgs} />);
    const time = screen.getByTestId('rrc-line-time');
    expect(time.textContent).not.toBe('');
    expect(time.textContent).not.toMatch(/[[\]]/);
  });

  it.each([false, true])(
    'lets time and nick columns shrink so the message keeps half the row (timestamps %s)',
    (showTimestamps) => {
      render(
        <RrcChatView
          {...baseProps}
          showTimestamps={showTimestamps}
          messages={[makeMsg({ id: '1', body: 'hi', nickname: 'nv0n' })]}
        />,
      );
      const grid = screen.getByTestId('rrc-chat-line').firstElementChild;
      expect(grid?.className).toContain('minmax(0,14ch)');
      expect(grid?.className).toContain('minmax(50%,1fr)');
      if (showTimestamps) {
        expect(screen.getByTestId('rrc-line-time').className).toContain('truncate');
      }
    },
  );

  it('marks notice and system rows in the nick column', () => {
    render(
      <RrcChatView
        {...baseProps}
        messages={[
          makeMsg({ id: '1', kind: 'notice', body: 'heads up', nickname: 'Zeva' }),
          makeMsg({ id: '2', kind: 'system', body: 'joined', nickname: null }),
        ]}
      />,
    );
    const [notice, system] = screen.getAllByTestId('rrc-chat-line');
    expect(lineCells(notice).nick?.textContent).toBe('-Zeva-');
    expect(lineCells(notice).body?.textContent).toBe('heads up');
    expect(lineCells(system).nick?.textContent).toBe('*');
    expect(lineCells(system).body?.textContent).toBe('joined');
  });

  it('has no axe violations for column rows with timestamps', async () => {
    const { container } = render(
      <RrcChatView
        {...baseProps}
        showTimestamps
        messages={[
          makeMsg({ id: '1', body: 'hello', nickname: 'nv0n' }),
          makeMsg({ id: '2', kind: 'action', body: 'waves', nickname: 'Zeva' }),
        ]}
      />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('highlights self @nick in IRC bold red', () => {
    render(
      <RrcChatView
        {...baseProps}
        nickname="nv0n"
        messages={[makeMsg({ id: '1', body: 'hey @nv0n check', nickname: 'Zeva' })]}
      />,
    );
    const el = screen.getByText('@nv0n');
    expect(el.tagName).toBe('SPAN');
    expect(el.className).toContain('font-semibold');
    expect(el.className).toContain('text-red-500');
    expect(el.className).not.toMatch(/bg-yellow/);
  });

  it('renders [whispers] inbound notice as room-style <nick> body', () => {
    render(
      <RrcChatView
        {...baseProps}
        activeRoom="[whispers]"
        messages={[
          makeMsg({
            id: '1',
            room: '[whispers]',
            kind: 'notice',
            body: 'psst',
            nickname: 'Zeva',
          }),
        ]}
      />,
    );
    const line = screen.getByTestId('rrc-chat-line');
    expect(lineCells(line).nick?.textContent).toBe('Zeva');
    expect(lineCells(line).body?.textContent).toBe('psst');
    expect(line.textContent).not.toMatch(/-Zeva-/);
    expect(line.innerHTML).toContain(rrcNickColorClass('Zeva'));
    expect(line.className).toContain('text-ink-100');
  });

  it('hides empty system/notice rows', () => {
    render(
      <RrcChatView
        {...baseProps}
        messages={[
          makeMsg({ id: '1', body: '', kind: 'system', nickname: null }),
          makeMsg({ id: '2', body: 'kept', nickname: 'alice' }),
        ]}
      />,
    );
    expect(screen.getByText(/kept/)).toBeInTheDocument();
    expect(screen.getAllByTestId('rrc-chat-line')).toHaveLength(1);
  });

  it('renders legacy → whisper echo as <selfNick> without arrows', () => {
    render(
      <RrcChatView
        {...baseProps}
        activeRoom="[whispers]"
        nickname="nv0n"
        messages={[
          makeMsg({
            id: '1',
            kind: 'system',
            body: '→ Zeva: hi there',
            nickname: null,
            sender_hash: null,
            room: '[whispers]',
          }),
        ]}
      />,
    );
    const line = screen.getByTestId('rrc-chat-line');
    expect(lineCells(line).nick?.textContent).toBe('nv0n');
    expect(lineCells(line).body?.textContent).toBe('hi there');
    expect(line.textContent).not.toContain('→');
    expect(line.className).toContain('text-ink-100');
    expect(line.innerHTML).toContain(rrcNickColorClass('nv0n'));
  });

  it('renders outbound whisper msg as room-style <selfNick>', () => {
    render(
      <RrcChatView
        {...baseProps}
        activeRoom="[whispers]"
        nickname="nv0n"
        messages={[
          makeMsg({
            id: '1',
            room: '[whispers]',
            kind: 'msg',
            body: 'testing',
            nickname: 'nv0n',
            dst_hash: 'aa'.repeat(16),
          }),
        ]}
      />,
    );
    const line = screen.getByTestId('rrc-chat-line');
    expect(lineCells(line).nick?.textContent).toBe('nv0n');
    expect(lineCells(line).body?.textContent).toBe('testing');
    expect(line.textContent).not.toContain('→');
  });

  it('renders /me action with colored nick', () => {
    render(
      <RrcChatView
        {...baseProps}
        messages={[makeMsg({ id: '1', kind: 'action', body: 'waves', nickname: 'Zeva' })]}
      />,
    );
    const line = screen.getByTestId('rrc-chat-line');
    expect(lineCells(line).nick?.textContent).toBe('*');
    expect(lineCells(line).body?.textContent).toMatch(/^Zeva\s+waves/);
    expect(line.innerHTML).toContain(rrcNickColorClass('Zeva'));
  });
});

describe('RrcChatView Reticulum links', () => {
  const HASH = '3b5bc6888356193f1ac1bfb716c1beef';
  const PAGE = `${HASH}:/page/index.mu`;

  beforeEach(() => {
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
  });

  it('renders a nomad page address as a button that requests navigation', () => {
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('mesh-client:openNomadPage', listener);
    try {
      render(
        <RrcChatView {...baseProps} messages={[makeMsg({ id: '1', body: `see ${PAGE} now` })]} />,
      );
      const button = screen.getByRole('button', { name: /nomad/i });
      expect(button.textContent).toBe(PAGE);
      fireEvent.click(button);
      expect(events).toHaveLength(1);
      expect(events[0].detail).toEqual({
        destinationHash: HASH,
        path: '/page/index.mu',
      });
      expect(screen.getByTestId('rrc-chat-line').textContent).toContain('see');
      expect(screen.getByTestId('rrc-chat-line').textContent).toContain('now');
    } finally {
      window.removeEventListener('mesh-client:openNomadPage', listener);
    }
  });

  function renderBareHash(onOpenDm: () => void) {
    return render(
      <RrcChatView
        {...baseProps}
        onOpenDm={onOpenDm}
        messages={[makeMsg({ id: '1', body: `ping ${HASH.toUpperCase()}` })]}
      />,
    );
  }

  it('prompts instead of acting when a bare hash is clicked', () => {
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('mesh-client:openNomadPage', listener);
    const onOpenDm = vi.fn();
    try {
      renderBareHash(onOpenDm);
      fireEvent.click(screen.getByRole('button', { name: 'rrc.openReticulumAddress' }));
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(onOpenDm).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
    } finally {
      window.removeEventListener('mesh-client:openNomadPage', listener);
    }
  });

  it('opens the Nomad page when that choice is picked', () => {
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('mesh-client:openNomadPage', listener);
    const onOpenDm = vi.fn();
    try {
      renderBareHash(onOpenDm);
      fireEvent.click(screen.getByRole('button', { name: 'rrc.openReticulumAddress' }));
      fireEvent.click(screen.getByRole('button', { name: 'rrc.addressChoiceNomad' }));
      expect(events).toHaveLength(1);
      expect(events[0].detail).toEqual({ destinationHash: HASH, path: '/page/index.mu' });
      expect(onOpenDm).not.toHaveBeenCalled();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    } finally {
      window.removeEventListener('mesh-client:openNomadPage', listener);
    }
  });

  it('opens a DM when that choice is picked', () => {
    const onOpenDm = vi.fn();
    renderBareHash(onOpenDm);
    fireEvent.click(screen.getByRole('button', { name: 'rrc.openReticulumAddress' }));
    fireEvent.click(screen.getByRole('button', { name: 'rrc.addressChoiceDm' }));
    expect(onOpenDm).toHaveBeenCalledWith(HASH);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does nothing when the choice dialog is dismissed with Escape', () => {
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('mesh-client:openNomadPage', listener);
    const onOpenDm = vi.fn();
    try {
      renderBareHash(onOpenDm);
      fireEvent.click(screen.getByRole('button', { name: 'rrc.openReticulumAddress' }));
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onOpenDm).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
      expect(screen.queryByRole('alertdialog')).toBeNull();
    } finally {
      window.removeEventListener('mesh-client:openNomadPage', listener);
    }
  });

  it('has no axe violations with the choice dialog open', async () => {
    const { container } = renderBareHash(vi.fn());
    fireEvent.click(screen.getByRole('button', { name: 'rrc.openReticulumAddress' }));
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders an lxmf:// address as a DM button', () => {
    const onOpenDm = vi.fn();
    render(
      <RrcChatView
        {...baseProps}
        onOpenDm={onOpenDm}
        messages={[makeMsg({ id: '1', body: `lxmf://${HASH}` })]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'rrc.openDm' }));
    expect(onOpenDm).toHaveBeenCalledWith(HASH);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('leaves a destination hash as plain text when no DM handler is provided', () => {
    render(<RrcChatView {...baseProps} messages={[makeMsg({ id: '1', body: HASH })]} />);
    expect(screen.queryByRole('button', { name: /openDm|openReticulumAddress/i })).toBeNull();
    expect(screen.getByTestId('rrc-chat-line').textContent).toContain(HASH);
  });

  it('keeps self-mention highlighting alongside a page link', () => {
    render(
      <RrcChatView
        {...baseProps}
        nickname="nv0n"
        messages={[makeMsg({ id: '1', body: `@nv0n look at ${PAGE}`, nickname: 'Zeva' })]}
      />,
    );
    expect(screen.getByText('@nv0n').className).toContain('text-red-500');
    expect(screen.getByRole('button', { name: /nomad/i }).textContent).toBe(PAGE);
  });
});

describe('RrcChatView mention completer', () => {
  beforeEach(() => {
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
    localStorage.clear();
    hydrateAxeThemeColors(document.documentElement);
  });

  it('shows listbox and inserts @Zeva on select via ChatComposer', async () => {
    const user = userEvent.setup();
    const members = [{ identity_hash: 'aa'.repeat(16), nickname: 'Zeva' }];

    const { container } = render(<RrcChatView {...baseProps} members={members} messages={[]} />);
    const box = screen.getByRole('textbox');
    await user.type(box, '@ze');
    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('option', { name: /Zeva/i }));
    expect(box).toHaveValue('@Zeva ');
    expect((box as HTMLTextAreaElement).value).not.toContain('@[');
  });

  it('completes @ from provided room members', async () => {
    const user = userEvent.setup();
    const members = [{ identity_hash: 'aa'.repeat(16), nickname: 'Zeva' }];

    render(<RrcChatView {...baseProps} activeRoom="[whispers]" members={members} messages={[]} />);
    const box = screen.getByRole('textbox');
    await user.type(box, '@ze');
    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('option', { name: /Zeva/i }));
    expect(box).toHaveValue('@Zeva ');
  });

  it('Tab cycles nick completion while the mention list stays open', async () => {
    const user = userEvent.setup();
    const members = [
      { identity_hash: 'aa'.repeat(16), nickname: 'Zeva' },
      { identity_hash: 'bb'.repeat(16), nickname: 'Zoe' },
    ];

    render(<RrcChatView {...baseProps} members={members} messages={[]} />);
    const box = screen.getByRole('textbox');
    await user.type(box, '@z');
    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
    await user.keyboard('{Tab}');
    expect(box).toHaveValue('@Zeva ');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Tab}');
    expect(box).toHaveValue('@Zoe ');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(box).toHaveValue('@Zeva ');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
});

describe('RrcChatView alwaysShowMessageActions', () => {
  beforeEach(() => {
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
  });

  it('keeps copy control visible when alwaysShowMessageActions is set', () => {
    render(
      <RrcChatView
        {...baseProps}
        messages={[makeMsg({ id: '1', body: 'hello' })]}
        alwaysShowMessageActions
      />,
    );
    const btn = screen.getByLabelText('rrc.copyMessage');
    expect(btn.className).toContain('opacity-100');
    expect(btn.className).not.toMatch(/(?:^|\s)opacity-0(?:\s|$)/);
  });

  it('uses hover/focus-within visibility for copy by default', () => {
    render(<RrcChatView {...baseProps} messages={[makeMsg({ id: '1', body: 'hello' })]} />);
    const btn = screen.getByLabelText('rrc.copyMessage');
    expect(btn.className).toMatch(/(?:^|\s)opacity-0(?:\s|$)/);
    expect(btn.className).toContain('group-focus-within:opacity-100');
    expect(btn.className).toContain('group-hover:opacity-100');
  });
});

describe('RrcChatView stick-to-bottom', () => {
  beforeEach(() => {
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
  });

  it('keeps Chat/Rooms flex + overflow-anchor stream classes', () => {
    render(<RrcChatView {...baseProps} messages={[makeMsg({ id: '1', body: 'one' })]} />);
    const stream = screen.getByTestId('rrc-message-stream');
    expect(stream).toHaveClass(
      'overflow-y-auto',
      'overscroll-contain',
      'min-h-0',
      '[overflow-anchor:none]',
    );
    expect(stream.parentElement).toHaveClass('min-h-0', 'flex-1');
  });

  it('scrolls to end when a message appends while pinned', async () => {
    const { rerender } = render(
      <RrcChatView {...baseProps} messages={[makeMsg({ id: '1', body: 'one' })]} />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
    mockScrollToEnd.mockClear();

    rerender(
      <RrcChatView
        {...baseProps}
        messages={[makeMsg({ id: '1', body: 'one' }), makeMsg({ id: '2', body: 'two' })]}
      />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
  });

  it('follows when the latest id changes at a fixed list length (history cap)', async () => {
    const firstBatch = [
      makeMsg({ id: '1', body: 'old' }),
      makeMsg({ id: '2', body: 'mid' }),
      makeMsg({ id: '3', body: 'newer' }),
    ];
    const { rerender } = render(<RrcChatView {...baseProps} isActive messages={firstBatch} />);
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
    mockScrollToEnd.mockClear();

    // Same length, new tail id — mirrors MAX_MESSAGES_PER_ROOM slice on busy rooms.
    rerender(
      <RrcChatView
        {...baseProps}
        isActive
        messages={[
          makeMsg({ id: '2', body: 'mid' }),
          makeMsg({ id: '3', body: 'newer' }),
          makeMsg({ id: '4', body: 'newest' }),
        ]}
      />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
  });

  it('does not follow appends while the window is visible but unfocused', async () => {
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      const { rerender } = render(
        <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
      );
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });
      mockScrollToEnd.mockClear();

      hasFocusSpy.mockReturnValue(false);
      fireEvent(window, new Event('blur'));
      rerender(
        <RrcChatView
          {...baseProps}
          isActive
          messages={[makeMsg({ id: '1', body: 'one' }), makeMsg({ id: '2', body: 'two' })]}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(mockScrollToEnd).not.toHaveBeenCalled();
    } finally {
      hasFocusSpy.mockRestore();
    }
  });

  it('follows appends when focused and pinned', async () => {
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      const { rerender } = render(
        <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
      );
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });
      mockScrollToEnd.mockClear();

      rerender(
        <RrcChatView
          {...baseProps}
          isActive
          messages={[makeMsg({ id: '1', body: 'one' }), makeMsg({ id: '2', body: 'two' })]}
        />,
      );
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });
    } finally {
      hasFocusSpy.mockRestore();
    }
  });

  it('re-follows when focus returns while pinned', async () => {
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      render(
        <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
      );
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });
      mockScrollToEnd.mockClear();

      hasFocusSpy.mockReturnValue(false);
      fireEvent(window, new Event('blur'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockScrollToEnd).not.toHaveBeenCalled();

      hasFocusSpy.mockReturnValue(true);
      fireEvent(window, new Event('focus'));
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });
    } finally {
      hasFocusSpy.mockRestore();
    }
  });

  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      ['#general', '[hub]', `@${'bb'.repeat(16)}`].flatMap((activeRoom) =>
        [2, 3, 8, 60, 150].map((distance) => ({ platform, activeRoom, distance })),
      ),
    ),
  )(
    'follows appends only within the bottom tolerance ($distance px in $activeRoom on $platform)',
    async ({ platform, activeRoom, distance }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const props = { ...baseProps, activeRoom };
      const user = userEvent.setup();
      const { rerender } = render(
        <RrcChatView {...props} messages={[makeMsg({ id: '1', body: 'one', room: activeRoom })]} />,
      );
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });

      const stream = screen.getByTestId('rrc-message-stream');
      Object.defineProperties(stream, {
        scrollHeight: { value: 2000, configurable: true },
        clientHeight: { value: 400, configurable: true },
        scrollTop: { value: 1600 - distance, writable: true, configurable: true },
      });
      fireEvent.scroll(stream);
      if (distance <= 2) {
        expect(screen.queryByLabelText('rrc.jumpToLatest')).not.toBeInTheDocument();
      } else {
        expect(screen.getByLabelText('rrc.jumpToLatest')).toBeInTheDocument();
      }

      mockScrollToEnd.mockClear();
      rerender(
        <RrcChatView
          {...props}
          messages={[
            makeMsg({ id: '1', body: 'one', room: activeRoom }),
            makeMsg({ id: '2', body: 'two', room: activeRoom }),
          ]}
        />,
      );
      if (distance <= 2) {
        await waitFor(() => {
          expect(mockScrollToEnd).toHaveBeenCalled();
        });
      } else {
        await waitFor(() => {
          expect(screen.getByLabelText('rrc.jumpToLatest')).toBeInTheDocument();
        });
        expect(mockScrollToEnd).not.toHaveBeenCalled();

        await user.click(screen.getByLabelText('rrc.jumpToLatest'));
        expect(mockScrollToEnd).toHaveBeenCalledWith({ behavior: 'smooth' });
      }
    },
  );

  it('scrolls to end when activeRoom changes', async () => {
    const { rerender } = render(
      <RrcChatView {...baseProps} messages={[makeMsg({ id: '1', body: 'a', room: '#general' })]} />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
    mockScrollToEnd.mockClear();

    rerender(
      <RrcChatView
        {...baseProps}
        activeRoom="#ops"
        messages={[makeMsg({ id: '2', body: 'b', room: '#ops' })]}
      />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
  });

  it('scrolls to end when hub changes with the same room name', async () => {
    const hubA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const hubB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const { rerender } = render(
      <RrcChatView
        {...baseProps}
        hubDestHash={hubA}
        activeRoom="#general"
        messages={[makeMsg({ id: '1', body: 'a', room: '#general' })]}
      />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });

    mockIsAtEnd = false;
    fireEvent.scroll(screen.getByTestId('rrc-message-stream'));
    expect(screen.getByLabelText('rrc.jumpToLatest')).toBeInTheDocument();
    mockScrollToEnd.mockClear();

    rerender(
      <RrcChatView
        {...baseProps}
        hubDestHash={hubB}
        activeRoom="#general"
        messages={[makeMsg({ id: '2', body: 'b', room: '#general' })]}
      />,
    );
    await waitFor(() => {
      expect(mockScrollToEnd).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText('rrc.jumpToLatest')).not.toBeInTheDocument();
  });

  it('restores scrollTop on tab re-entry when not pinned', () => {
    const { rerender } = render(
      <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
    );
    const stream = screen.getByTestId('rrc-message-stream');
    Object.defineProperty(stream, 'scrollTop', {
      value: 500,
      writable: true,
      configurable: true,
    });
    mockIsAtEnd = false;
    fireEvent.scroll(stream);

    rerender(
      <RrcChatView
        {...baseProps}
        isActive={false}
        messages={[makeMsg({ id: '1', body: 'one' })]}
      />,
    );
    (stream as HTMLDivElement).scrollTop = 0;

    mockScrollToEnd.mockClear();
    rerender(
      <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
    );

    expect((stream as HTMLDivElement).scrollTop).toBe(500);
  });

  it('scrolls to end on tab re-entry when pinned', () => {
    const { rerender } = render(
      <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
    );
    const stream = screen.getByTestId('rrc-message-stream');
    Object.defineProperty(stream, 'scrollTop', {
      value: 400,
      writable: true,
      configurable: true,
    });

    rerender(
      <RrcChatView
        {...baseProps}
        isActive={false}
        messages={[makeMsg({ id: '1', body: 'one' })]}
      />,
    );

    mockScrollToEnd.mockClear();
    mockScrollToEnd.mockImplementation(() => {
      (stream as HTMLDivElement).scrollTop = 900;
    });

    rerender(
      <RrcChatView {...baseProps} isActive messages={[makeMsg({ id: '1', body: 'one' })]} />,
    );

    expect(mockScrollToEnd).toHaveBeenCalled();
    expect((stream as HTMLDivElement).scrollTop).toBe(900);
  });

  it('calls onCaughtUp after pinned tab re-entry when near bottom', async () => {
    const onCaughtUp = vi.fn();
    const { rerender } = render(
      <RrcChatView
        {...baseProps}
        isActive
        onCaughtUp={onCaughtUp}
        messages={[makeMsg({ id: '1', body: 'one' })]}
      />,
    );
    const stream = screen.getByTestId('rrc-message-stream');
    Object.defineProperty(stream, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(stream, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });

    rerender(
      <RrcChatView
        {...baseProps}
        isActive={false}
        onCaughtUp={onCaughtUp}
        messages={[makeMsg({ id: '1', body: 'one' })]}
      />,
    );

    mockScrollToEnd.mockClear();
    onCaughtUp.mockClear();

    rerender(
      <RrcChatView
        {...baseProps}
        isActive
        onCaughtUp={onCaughtUp}
        messages={[makeMsg({ id: '1', body: 'one' }), makeMsg({ id: '2', body: 'two' })]}
      />,
    );

    await waitFor(() => {
      expect(onCaughtUp).toHaveBeenCalled();
    });
  });
});

describe('RrcChatView hub notice grouping', () => {
  const HUB = 'cc'.repeat(16);
  const hubNotice = (id: string, body: string): RrcChatMessage =>
    makeMsg({ id, body, kind: 'notice', nickname: null, sender_hash: HUB });
  const burst = [
    makeMsg({ id: 'c1', body: 'Morning!', nickname: 'Zeva' }),
    hubNotice('h1', 'Welcome to the Colorado Mesh RRC hub.'),
    hubNotice('h2', 'room #general: registered; mode=+r; topic=Everyone is welcome!'),
    hubNotice('h3', 'members in #general: alice (0123456789ab), bob (ba9876543210)'),
    makeMsg({ id: 'c2', body: 'hi', nickname: 'alice' }),
  ];

  beforeEach(() => {
    mockIsAtEnd = true;
    mockScrollToEnd.mockClear();
  });

  it('collapses a reconnect burst into one expandable row', () => {
    render(<RrcChatView {...baseProps} hubDestHash={HUB} messages={burst} />);
    expect(screen.getAllByTestId('rrc-chat-line')).toHaveLength(2);
    expect(screen.getAllByTestId('rrc-notice-group')).toHaveLength(1);
    expect(screen.queryByText(/Welcome to the Colorado Mesh/)).toBeNull();

    const toggle = screen.getByRole('button', { name: 'rrc.hubSession.expand' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);

    expect(screen.getByRole('button', { name: 'rrc.hubSession.collapse' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getAllByTestId('rrc-chat-line')).toHaveLength(5);
    expect(screen.getByText(/Welcome to the Colorado Mesh/)).toBeInTheDocument();
  });

  it('keeps a lone hub notice inline', () => {
    render(
      <RrcChatView {...baseProps} hubDestHash={HUB} messages={[burst[0], burst[2], burst[4]]} />,
    );
    expect(screen.queryByTestId('rrc-notice-group')).toBeNull();
    expect(screen.getAllByTestId('rrc-chat-line')).toHaveLength(3);
  });

  it('has no axe violations collapsed or expanded', async () => {
    const { container } = render(<RrcChatView {...baseProps} hubDestHash={HUB} messages={burst} />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'rrc.hubSession.expand' }));
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('RRC translation actions', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  it.each([true, false])('translates retained rows with connection=%s', async (connected) => {
    const api = resetTranslation();
    render(
      <RrcChatView
        {...baseProps}
        connected={connected}
        canSend={connected}
        messages={[makeMsg({ id: 'translation', body: 'Bonjour à tous, comment allez-vous ?' })]}
      />,
    );
    const composer = screen.getByRole('textbox');
    fireEvent.change(composer, { target: { value: 'sounds good' } });
    mockMeasure.mockClear();
    mockMeasureElement.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'chatTranslation.translate' }));
    expect(await screen.findByText('Hello everyone')).toBeInTheDocument();
    // Only the translated row is re-measured; a full measure() resets every row to its estimate.
    await waitFor(() => {
      expect(mockMeasureElement).toHaveBeenCalledWith(
        screen.getByText('Hello everyone').closest('[data-index="0"]'),
      );
    });
    expect(mockMeasure).not.toHaveBeenCalled();
    expect(api.translate).toHaveBeenCalledWith(expect.objectContaining({ provider: 'offline' }));
    expect(composer).toHaveValue('sounds good');
    const reply = screen.getByRole('button', { name: 'rrc.replyToUser' });
    if (connected) {
      fireEvent.click(reply);
      await waitFor(() => {
        expect(composer).toHaveValue('@alice sounds good');
      });
    } else {
      expect(reply).toBeDisabled();
    }
  });
});

describe('RRC hover reply', () => {
  beforeEach(() => {
    localStorage.clear();
    baseProps.onSendChunk.mockClear();
  });
  it.each(['linux', 'darwin', 'win32'])(
    'inserts a mention, preserves the draft and focuses the composer on %s',
    async () => {
      const user = userEvent.setup();
      render(<RrcChatView {...baseProps} messages={[makeMsg({ id: 'reply', body: 'hello' })]} />);
      const composer = screen.getByRole('textbox');
      await user.type(composer, 'sounds good');
      await user.click(screen.getByRole('button', { name: 'rrc.replyToUser' }));
      await waitFor(() => {
        expect(composer).toHaveValue('@alice sounds good');
      });
      await waitFor(() => {
        expect(composer).toHaveFocus();
      });
      await user.click(screen.getByRole('button', { name: 'rrc.replyToUser' }));
      expect(composer).toHaveValue('@alice sounds good');
      expect(baseProps.onSendChunk).not.toHaveBeenCalled();
    },
  );
  it('does not reply to system lines and disables replies while sending is unavailable', () => {
    render(
      <RrcChatView
        {...baseProps}
        canSend={false}
        messages={[
          makeMsg({ id: 'sys', body: 'joined', kind: 'system', nickname: null }),
          makeMsg({ id: 'msg', body: 'hello' }),
        ]}
      />,
    );
    expect(screen.getAllByRole('button', { name: 'rrc.replyToUser' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'rrc.replyToUser' })).toBeDisabled();
  });
  it('lets later nicklist seeds win and does not replay a reply when switching hubs', async () => {
    const user = userEvent.setup();
    const props = {
      ...baseProps,
      hubDestHash: 'aa'.repeat(16),
      messages: [makeMsg({ id: 'reply', body: 'hello' })],
    };
    const { rerender } = render(<RrcChatView {...props} />);
    expect(screen.getByRole('textbox')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'rrc.replyToUser' }));
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toHaveValue('@alice ');
    });
    rerender(<RrcChatView {...props} composeSeed={{ text: '/msg bob ', token: 123 }} />);
    expect(screen.getByRole('textbox')).toHaveValue('/msg bob ');
    rerender(<RrcChatView {...props} hubDestHash={'cc'.repeat(16)} />);
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});

it('preserves a reply draft across hub changes with a consumed nicklist seed still present', async () => {
  localStorage.clear();
  const user = userEvent.setup();
  const seed = { text: '/msg bob ', token: 123 };
  const props = {
    ...baseProps,
    hubDestHash: 'aa'.repeat(16),
    composeSeed: seed,
    messages: [makeMsg({ id: 'reply-stale', body: 'hello' })],
  };
  const { rerender } = render(<RrcChatView {...props} composeSeed={null} />);
  rerender(<RrcChatView {...props} />);
  await user.click(screen.getByRole('button', { name: 'rrc.replyToUser' }));
  await waitFor(() => {
    expect(screen.getByRole('textbox')).toHaveValue('@alice /msg bob ');
  });
  await user.type(screen.getByRole('textbox'), 'my draft');
  rerender(<RrcChatView {...props} hubDestHash={'cc'.repeat(16)} />);
  expect(screen.getByRole('textbox')).toHaveValue('');
  rerender(<RrcChatView {...props} />);
  expect(screen.getByRole('textbox')).toHaveValue('@alice /msg bob my draft');
});

it('does not turn nameless sender hashes into mention targets', () => {
  render(
    <RrcChatView
      {...baseProps}
      messages={[makeMsg({ id: 'nameless', body: 'hello', nickname: null })]}
    />,
  );
  expect(screen.queryByRole('button', { name: 'rrc.replyToUser' })).not.toBeInTheDocument();
});

describe('RrcChatView reactions', () => {
  const SELF = 'aa'.repeat(16);
  const target = makeMsg({ id: '1111111111111111', body: 'ship it?', nickname: 'alice' });
  const reactionFrom = (nickname: string, sender: string, id: string, emoji = '👍') =>
    makeMsg({ id, body: emoji, nickname, sender_hash: sender, react_to: target.id });

  beforeEach(() => {
    mockIsAtEnd = true;
    vi.mocked(window.electronAPI.showEmojiPanel).mockClear().mockResolvedValue(undefined);
  });

  it('shows reactions as chips under the target, not as transcript lines', () => {
    render(
      <RrcChatView
        {...baseProps}
        localIdentityHash={SELF}
        messages={[
          target,
          reactionFrom('bob', 'cc'.repeat(16), '2222222222222222'),
          reactionFrom('me', SELF, '3333333333333333'),
        ]}
      />,
    );
    expect(screen.getAllByTestId('rrc-line-nick')).toHaveLength(1);
    const chips = within(screen.getByTestId('rrc-reactions')).getAllByRole('img');
    expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
      'chatPanel.reactionOtherAria',
      'chatPanel.reactionYouAria',
    ]);
    expect(chips[0]).toHaveTextContent('bob👍');
    // Your own chip under someone else's line drops the label, as in Chat.
    expect(chips[1]).toHaveTextContent(/^👍$/);
  });

  it('offers React only on lines a reaction can reference', () => {
    const { rerender } = render(
      <RrcChatView
        {...baseProps}
        messages={[target, makeMsg({ id: 'hub-1', kind: 'notice', body: 'topic set' })]}
      />,
    );
    expect(screen.queryByRole('button', { name: 'chatPanel.addReaction' })).toBeNull();

    rerender(
      <RrcChatView
        {...baseProps}
        onReact={vi.fn().mockResolvedValue(undefined)}
        messages={[target, makeMsg({ id: '4444444444444444', kind: 'notice', body: 'topic set' })]}
      />,
    );
    expect(screen.getAllByRole('button', { name: 'chatPanel.addReaction' })).toHaveLength(1);
  });

  it('disables React when the hub session cannot send', () => {
    render(
      <RrcChatView
        {...baseProps}
        canSend={false}
        onReact={vi.fn().mockResolvedValue(undefined)}
        messages={[target]}
      />,
    );
    expect(screen.getByRole('button', { name: 'chatPanel.addReaction' })).toBeDisabled();
  });

  it.each(['darwin', 'win32'] as const)(
    'opens the OS emoji panel on %s and sends the picked emoji',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const { container } = render(
        <RrcChatView {...baseProps} onReact={onReact} messages={[target]} />,
      );
      const capture = container.querySelector<HTMLInputElement>(
        'input[aria-label="chatPanel.addReaction"]',
      )!;
      expect(capture).toHaveAttribute('aria-hidden', 'true');

      await userEvent.click(screen.getByRole('button', { name: 'chatPanel.addReaction' }));
      expect(window.electronAPI.showEmojiPanel).toHaveBeenCalledOnce();
      expect(container.querySelector('emoji-picker')).toBeNull();
      // Focused while the panel is open, so it is exposed to assistive tech by name.
      expect(screen.getByRole('textbox', { name: 'chatPanel.addReaction' })).toBe(capture);
      expect(capture).toHaveFocus();

      fireEvent.input(capture, { target: { value: '🎉' } });
      expect(onReact).toHaveBeenCalledWith(target, '🎉');
      await waitFor(() => {
        expect(capture).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByRole('textbox')).toHaveFocus();
      });
    },
  );

  it('ignores text typed into the capture input and hands focus back', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('darwin');
    const onReact = vi.fn().mockResolvedValue(undefined);
    render(<RrcChatView {...baseProps} onReact={onReact} messages={[target]} />);
    await userEvent.click(screen.getByRole('button', { name: 'chatPanel.addReaction' }));
    const capture = screen.getByRole('textbox', { name: 'chatPanel.addReaction' });
    fireEvent.keyDown(capture, { key: 'a' });
    expect(screen.getByRole('textbox')).toHaveFocus();
    fireEvent.input(capture, { target: { value: '🎉' } });
    expect(onReact).not.toHaveBeenCalled();
  });

  it.each([
    ['Escape', (capture: HTMLElement) => fireEvent.keyDown(capture, { key: 'Escape' })],
    ['a typed letter', (capture: HTMLElement) => fireEvent.keyDown(capture, { key: 'a' })],
    ['blur', (capture: HTMLElement) => fireEvent.blur(capture)],
    ['the panel closing', () => fireEvent.focus(window)],
  ])('hides the capture input again after %s', async (_label, end) => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    const onReact = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <RrcChatView {...baseProps} onReact={onReact} messages={[target]} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'chatPanel.addReaction' }));
    const capture = screen.getByRole('textbox', { name: 'chatPanel.addReaction' });

    end(capture);
    expect(capture).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('textbox', { name: 'chatPanel.addReaction' })).toBeNull();
    expect(onReact).not.toHaveBeenCalled();
    expect(container.querySelectorAll('input[aria-label="chatPanel.addReaction"]')).toHaveLength(1);
  });

  it('has no axe violations while the OS emoji panel is open', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('darwin');
    const { container } = render(
      <RrcChatView
        {...baseProps}
        onReact={vi.fn().mockResolvedValue(undefined)}
        messages={[target]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'chatPanel.addReaction' }));
    expect(screen.getByRole('textbox', { name: 'chatPanel.addReaction' })).toHaveFocus();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the inline picker on Linux and toggles it closed', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const onReact = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <RrcChatView {...baseProps} onReact={onReact} messages={[target]} />,
    );
    const react = screen.getByRole('button', { name: 'chatPanel.addReaction' });
    await userEvent.click(react);
    expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
    expect(container.querySelector('input[aria-label="chatPanel.addReaction"]')).toBeNull();

    const picker = container.querySelector('emoji-picker')!;
    act(() => {
      picker.dispatchEvent(
        new CustomEvent('emoji-click', { detail: { emoji: { unicode: '🔥' } } }),
      );
    });
    expect(onReact).toHaveBeenCalledWith(target, '🔥');
    expect(container.querySelector('emoji-picker')).toBeNull();

    await userEvent.click(react);
    expect(container.querySelector('emoji-picker')).not.toBeNull();
    await userEvent.click(react);
    expect(container.querySelector('emoji-picker')).toBeNull();
  });

  it('gives the Linux picker the full line width and scrolls it into view', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function rectFor(this: Element) {
        if (this.getAttribute('data-testid') === 'rrc-message-stream') {
          return DOMRect.fromRect({ x: 0, y: 100, width: 400, height: 300 });
        }
        if (this.tagName === 'EMOJI-PICKER') {
          return DOMRect.fromRect({ x: 0, y: 350, width: 320, height: 300 });
        }
        return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
      });
    try {
      render(
        <RrcChatView
          {...baseProps}
          onReact={vi.fn().mockResolvedValue(undefined)}
          messages={[target]}
        />,
      );
      const stream = screen.getByTestId('rrc-message-stream');
      Object.defineProperty(stream, 'scrollTop', { value: 0, writable: true, configurable: true });
      await userEvent.click(screen.getByRole('button', { name: 'chatPanel.addReaction' }));

      const wrapper = screen.getByTestId('rrc-inline-reaction-picker');
      expect(wrapper).toHaveClass('col-span-full');
      expect(wrapper.parentElement?.className).toContain('grid');
      // The picker (350 to 650) runs past the view (100 to 400), so the list scrolls by 250.
      expect(stream.scrollTop).toBe(250);
    } finally {
      frame.mockRestore();
      rect.mockRestore();
    }
  });

  it('has no axe violations with reaction chips', async () => {
    const { container } = render(
      <RrcChatView
        {...baseProps}
        onReact={vi.fn().mockResolvedValue(undefined)}
        messages={[target, reactionFrom('bob', 'cc'.repeat(16), '2222222222222222')]}
      />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('RET-39: notification mute (isMuted=true) keeps composer, Reply, and React enabled', async () => {
    render(
      <RrcChatView
        {...baseProps}
        isMuted={true}
        onReact={vi.fn().mockResolvedValue(undefined)}
        messages={[target]}
      />,
    );

    const composer = screen.getByRole('textbox');
    expect(composer).not.toBeDisabled();

    const replyBtn = screen.getByRole('button', { name: 'rrc.replyToUser' });
    expect(replyBtn).not.toBeDisabled();

    const reactBtn = screen.getByRole('button', { name: 'chatPanel.addReaction' });
    expect(reactBtn).not.toBeDisabled();

    await userEvent.click(replyBtn);
    expect((composer as HTMLTextAreaElement).value).toContain('@alice ');
  });
});
