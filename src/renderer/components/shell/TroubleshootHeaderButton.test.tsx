import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { TroubleshootHeaderButton } from './TroubleshootHeaderButton';

describe('TroubleshootHeaderButton', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses accent foreground checked against appBg, not fixed near-white ink', () => {
    render(<TroubleshootHeaderButton />);
    const button = screen.getByRole('button', { name: 'Open the Troubleshoot panel' });
    expect(button).toHaveClass('text-bright-green');
    expect(button).not.toHaveClass('text-ink-100');
  });

  it('opens the general Troubleshoot panel on the Now tab', async () => {
    const openSpy = vi.fn();
    window.addEventListener('mesh-client:openTroubleshoot', openSpy);
    render(<TroubleshootHeaderButton />);
    await userEvent.click(screen.getByRole('button', { name: 'Open the Troubleshoot panel' }));
    expect(openSpy).toHaveBeenCalledOnce();
    const detail = (openSpy.mock.calls[0]?.[0] as CustomEvent).detail as {
      tab?: string;
      protocol?: string;
    };
    expect(detail).toEqual({ tab: 'now' });
    expect(detail.protocol).toBeUndefined();
    window.removeEventListener('mesh-client:openTroubleshoot', openSpy);
  });

  it('has no axe violations', async () => {
    const { container } = render(<TroubleshootHeaderButton />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
