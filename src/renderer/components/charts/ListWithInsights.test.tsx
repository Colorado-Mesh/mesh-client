import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListWithInsights } from './ListWithInsights';

const setRailVisible = vi.fn();
let railVisible = true;

vi.mock('@/renderer/stores/listInsightsStore', () => ({
  useListInsightsStore: (
    selector: (s: { railVisible: boolean; setRailVisible: unknown }) => unknown,
  ) => selector({ railVisible, setRailVisible }),
}));

describe('ListWithInsights', () => {
  beforeEach(() => {
    setRailVisible.mockClear();
    railVisible = true;
  });

  it('docks the insights rail beside the list when Show charts is on', () => {
    render(<ListWithInsights list={<div>List</div>} insights={<div>Charts</div>} />);
    expect(screen.getByLabelText('List insights charts')).toBeTruthy();
    expect(screen.getByText('Charts')).toBeTruthy();
    expect(document.querySelector('[data-list-insights-host]')).not.toBeNull();
    expect(document.querySelector('[data-list-insights]')).not.toBeNull();
  });

  it('hides charts while a detail pane is open without clearing railVisible', () => {
    const { rerender } = render(
      <ListWithInsights list={<div>List</div>} insights={<div>Charts</div>} detailPaneOpen />,
    );
    expect(screen.queryByLabelText('List insights charts')).toBeNull();
    expect(screen.queryByText('Charts')).toBeNull();
    expect(setRailVisible).not.toHaveBeenCalled();

    rerender(
      <ListWithInsights
        list={<div>List</div>}
        insights={<div>Charts</div>}
        detailPaneOpen={false}
      />,
    );
    expect(screen.getByLabelText('List insights charts')).toBeTruthy();
    expect(screen.getByText('Charts')).toBeTruthy();
    expect(setRailVisible).not.toHaveBeenCalled();
  });

  it('hides the rail when Show charts is off', () => {
    railVisible = false;
    render(<ListWithInsights list={<div>List</div>} insights={<div>Charts</div>} />);
    expect(screen.queryByLabelText('List insights charts')).toBeNull();
    expect(screen.queryByText('Charts')).toBeNull();
  });
});
