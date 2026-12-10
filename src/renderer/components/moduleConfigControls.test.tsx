import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { ConfigToggle } from './moduleConfigControls';

describe('moduleConfigControls ConfigToggle', () => {
  it.each([false, true])(
    'exposes accessible switch semantics and high-contrast thumb (checked=%s) with zero axe violations',
    async (checked) => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const { container } = render(
        <ConfigToggle
          label="Enable telemetry"
          description="Broadcast device readings periodically."
          checked={checked}
          onChange={onChange}
          disabled={false}
          anchorId="modules.telemetry.enabled"
        />,
      );

      const toggle = screen.getByRole('switch', { name: 'Enable telemetry' });
      expect(toggle).toHaveAttribute('aria-checked', String(checked));
      expect(
        container.querySelector('[data-setting-anchor="modules.telemetry.enabled"]'),
      ).not.toBeNull();

      const thumb = toggle.querySelector('span[aria-hidden="true"]');
      expect(thumb).not.toBeNull();
      if (checked) {
        expect(toggle).toHaveClass('bg-brand-green');
        expect(thumb).toHaveClass('bg-app-bg');
        expect(thumb).not.toHaveClass('bg-white');
      }

      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();

      await user.click(toggle);
      expect(onChange).toHaveBeenCalledWith(!checked);
    },
  );
});
