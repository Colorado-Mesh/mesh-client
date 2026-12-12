import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HelpAiEnableNudge } from './HelpAiEnableNudge';

const requestOpenSetting = vi.fn();

vi.mock('@/renderer/lib/openSettingRequest', () => ({
  requestOpenSetting: (...args: unknown[]) => requestOpenSetting(...args),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe('HelpAiEnableNudge', () => {
  afterEach(() => {
    cleanup();
    requestOpenSetting.mockReset();
  });

  it.each(['inline', 'panel'] as const)('opens AI settings from %s variant', (variant) => {
    render(<HelpAiEnableNudge variant={variant} />);
    fireEvent.click(screen.getByRole('button', { name: 'help.aiEnableNudgeAria' }));
    expect(requestOpenSetting).toHaveBeenCalledWith({ slot: 'App', id: 'app.aiProvider' });
    expect(screen.getByRole('link', { name: 'help.aiEnableLearnMore' })).toHaveAttribute(
      'href',
      expect.stringContaining('ai-catch-up'),
    );
  });
});
