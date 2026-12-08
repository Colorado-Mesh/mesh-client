import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListWithInsights } from './ListWithInsights';

const setRailVisible = vi.fn();

vi.mock('@/renderer/hooks/useMediaQuery', () => ({
  useMediaQuery: () => true,
}));

vi.mock('@/renderer/stores/listInsightsStore', () => ({
  useListInsightsStore: (
    selector: (s: { railVisible: boolean; setRailVisible: unknown }) => unknown,
  ) => selector({ railVisible: true, setRailVisible }),
}));

describe('ListWithInsights', () => {
  beforeEach(() => {
    setRailVisible.mockClear();
  });

  it('docks the insights rail when there is room and no detail pane', () => {
    render(<ListWithInsights list={<div>List</div>} insights={<div>Charts</div>} />);
    expect(screen.getByLabelText('List insights charts')).toBeTruthy();
    expect(screen.getByText('Charts')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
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
});
