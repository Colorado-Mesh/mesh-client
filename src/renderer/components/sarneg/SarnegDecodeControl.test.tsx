import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetSarnegStoreForTests } from '@/renderer/stores/sarnegStore';

import { SarnegDecodeControl, shouldShowSarnegDecode } from './SarnegDecodeControl';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

describe('shouldShowSarnegDecode', () => {
  it('shows tagged messages and flags a missing word', () => {
    expect(shouldShowSarnegDecode('[SARNEG] LRs KSAC', null, false)).toEqual({
      show: true,
      maybe: false,
      missingWord: true,
    });
    expect(shouldShowSarnegDecode('[SARNEG] LRs KSAC', 'BLACKHORSE', false)).toEqual({
      show: true,
      maybe: false,
      missingWord: false,
    });
  });

  it('hides unmarked messages unless heuristic decoding is enabled', () => {
    expect(shouldShowSarnegDecode('LRs KSAC', 'BLACKHORSE', false).show).toBe(false);
    expect(shouldShowSarnegDecode('LRs KSAC', 'BLACKHORSE', true)).toEqual({
      show: true,
      maybe: true,
      missingWord: false,
    });
  });

  it('hides unmarked messages without a word or heuristic match', () => {
    expect(shouldShowSarnegDecode('LRs KSAC', null, true).show).toBe(false);
    expect(shouldShowSarnegDecode('lrs ksac', 'BLACKHORSE', true).show).toBe(false);
    expect(shouldShowSarnegDecode('Good morning from SE Aurora', 'BLACKHORSE', true).show).toBe(
      false,
    );
    expect(shouldShowSarnegDecode('see [SARNEG] later', 'BLACKHORSE', false).show).toBe(false);
  });

  it('detects multi-part chunks yet keeps mid-sentence mentions out', () => {
    expect(shouldShowSarnegDecode('[1/2] [SARNEG] LRs KSAC', 'BLACKHORSE', false)).toEqual({
      show: true,
      maybe: false,
      missingWord: false,
    });
    expect(shouldShowSarnegDecode('[2/3] LRs KSAC', 'BLACKHORSE', true)).toEqual({
      show: true,
      maybe: true,
      missingWord: false,
    });
    expect(shouldShowSarnegDecode('meet [1/2] LRs KSAC', 'BLACKHORSE', true).show).toBe(false);
  });
});

describe('SarnegDecodeControl', () => {
  beforeEach(() => {
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
  });

  it('decodes on tap', async () => {
    const user = userEvent.setup();
    render(<SarnegDecodeControl payload="[SARNEG] LRs KSAC" messageTimestampMs={Date.now()} />);
    await user.click(screen.getByRole('button', { name: 'chatPanel.sarnegTapToDecode' }));
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });

  it('decodes a tagged multi-part chunk', async () => {
    const user = userEvent.setup();
    render(
      <SarnegDecodeControl payload="[1/2] [SARNEG] LRs KSAC" messageTimestampMs={Date.now()} />,
    );
    await user.click(screen.getByRole('button', { name: 'chatPanel.sarnegTapToDecode' }));
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });

  it('hides when licensed blocked', () => {
    const { container } = render(
      <SarnegDecodeControl
        payload="[SARNEG] LRs KSAC"
        messageTimestampMs={Date.now()}
        licensedBlocked
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the marker without a word and opens settings instead of decoding', async () => {
    __resetSarnegStoreForTests();
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(
      <SarnegDecodeControl
        payload="[SARNEG] LRs KSAC"
        messageTimestampMs={Date.now()}
        onOpenSettings={onOpenSettings}
      />,
    );
    expect(screen.queryByText('17s 4823')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'chatPanel.sarnegMissingWord' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders without throwing on out-of-range message timestamps', async () => {
    const user = userEvent.setup();
    render(
      <SarnegDecodeControl
        payload="[SARNEG] LRs KSAC"
        messageTimestampMs={Number.MAX_SAFE_INTEGER}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'chatPanel.sarnegTapToDecode' }));
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });

  it('Incident Command auto-decode expands tagged text without a tap', () => {
    render(
      <SarnegDecodeControl
        payload="[SARNEG] LRs KSAC"
        messageTimestampMs={Date.now()}
        autoDecode
      />,
    );
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });

  it('auto-decodes unmarked messages when heuristic decoding is enabled', () => {
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE', decodeUnmarked: true });
    render(<SarnegDecodeControl payload="LRs KSAC" messageTimestampMs={Date.now()} autoDecode />);
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });

  it('does not auto-decode unmarked messages while heuristic decoding is off', () => {
    render(<SarnegDecodeControl payload="LRs KSAC" messageTimestampMs={Date.now()} autoDecode />);
    expect(screen.queryByText('17s 4823')).not.toBeInTheDocument();
  });
});
