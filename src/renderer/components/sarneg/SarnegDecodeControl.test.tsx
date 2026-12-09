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
  it('shows tagged messages', () => {
    expect(shouldShowSarnegDecode('[SARNEG] LRs KSAC', 'BLACKHORSE')).toEqual({
      show: true,
      maybe: false,
    });
  });

  it('shows unmarked messages when the heuristic matches', () => {
    expect(shouldShowSarnegDecode('LRs KSAC', 'BLACKHORSE')).toEqual({
      show: true,
      maybe: true,
    });
  });

  it('hides unmarked messages without a word or heuristic match', () => {
    expect(shouldShowSarnegDecode('LRs KSAC', null).show).toBe(false);
    expect(shouldShowSarnegDecode('lrs ksac', 'BLACKHORSE').show).toBe(false);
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

  it('Incident Command auto-decode expands decoded text without a tap', () => {
    render(
      <SarnegDecodeControl
        payload="[SARNEG] LRs KSAC"
        messageTimestampMs={Date.now()}
        autoDecode
      />,
    );
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });

  it('auto-decodes unmarked messages when the heuristic matches', () => {
    render(<SarnegDecodeControl payload="LRs KSAC" messageTimestampMs={Date.now()} autoDecode />);
    expect(screen.getByText('17s 4823')).toBeInTheDocument();
  });
});
