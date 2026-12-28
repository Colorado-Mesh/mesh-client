import { describe, expect, it } from 'vitest';

import { chartTooltipStyles } from './chartTheme';

describe('chartTooltipStyles', () => {
  it('lifts tooltips above later positioned sections', () => {
    expect(chartTooltipStyles().wrapperStyle.zIndex).toBeGreaterThan(0);
  });
});
