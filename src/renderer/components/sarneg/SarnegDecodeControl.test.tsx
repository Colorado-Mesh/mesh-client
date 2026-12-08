import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetSarnegStoreForTests, useSarnegStore } from '@/renderer/stores/sarnegStore';

import { SarnegDecodeControl, shouldShowSarnegDecode } from './SarnegDecodeControl';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

describe('shouldShowSarnegDecode', () => {
  it('shows tagged messages', () => {
    expect(shouldShowSarnegDecode('[SARNEG] LRs KSAC', 'BLACKHORSE', false)).toEqual({
      show: true,
      maybe: false,
    });
  });

  it('shows unmarked only when enabled', () => {
    expect(shouldShowSarnegDecode('LRs KSAC', 'BLACKHORSE', false).show).toBe(false);
    expect(shouldShowSarnegDecode('LRs KSAC', 'BLACKHORSE', true)).toEqual({
      show: true,
      maybe: true,
    });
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
    useSarnegStore.getState().setLicensedBlocked(true);
    const { container } = render(
      <SarnegDecodeControl payload="[SARNEG] LRs KSAC" messageTimestampMs={Date.now()} />,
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
});
