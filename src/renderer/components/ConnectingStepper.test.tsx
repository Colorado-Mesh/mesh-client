import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { CONNECT_STAGE_ORDER } from '../lib/connectStages';
import { ConnectingStepper } from './ConnectingStepper';

describe('ConnectingStepper', () => {
  afterEach(() => {
    cleanup();
  });

  it.each(CONNECT_STAGE_ORDER)('marks %s as the current step', (stage) => {
    render(<ConnectingStepper activeStage={stage} />);
    const current = screen.getAllByRole('listitem').filter((li) => li.hasAttribute('aria-current'));
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute('aria-current')).toBe('step');
  });

  it('marks no current step before the first stage', () => {
    render(<ConnectingStepper activeStage={null} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(CONNECT_STAGE_ORDER.length);
    expect(screen.getAllByRole('listitem').some((li) => li.hasAttribute('aria-current'))).toBe(
      false,
    );
  });

  it.each([null, ...CONNECT_STAGE_ORDER])('has no axe violations (active=%s)', async (stage) => {
    const { container } = render(<ConnectingStepper activeStage={stage} />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
