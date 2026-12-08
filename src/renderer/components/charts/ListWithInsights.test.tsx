import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIST_INSIGHTS_DOCK_MIN_WIDTH_PX, ListWithInsights } from './ListWithInsights';

const setRailVisible = vi.fn();
let railVisible = true;

vi.mock('@/renderer/stores/listInsightsStore', () => ({
  useListInsightsStore: (
    selector: (s: { railVisible: boolean; setRailVisible: unknown }) => unknown,
  ) => selector({ railVisible, setRailVisible }),
}));

type RoCallback = ResizeObserverCallback;
let latestRoCallback: RoCallback | null = null;

class MockResizeObserver {
  constructor(cb: RoCallback) {
    latestRoCallback = cb;
  }
  observe(): void {
    // Tests fire sizes explicitly via fireHostWidth.
  }
  disconnect(): void {
    latestRoCallback = null;
  }
  unobserve(): void {
    // no-op — jsdom mock
  }
}

function fireHostWidth(width: number): void {
  act(() => {
    latestRoCallback?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
  });
}

describe('ListWithInsights', () => {
  const originalRo = globalThis.ResizeObserver;

  beforeEach(() => {
    setRailVisible.mockClear();
    railVisible = true;
    latestRoCallback = null;
    globalThis.ResizeObserver = MockResizeObserver;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 900,
      height: 600,
      top: 0,
      left: 0,
      bottom: 600,
      right: 900,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalRo;
    vi.restoreAllMocks();
  });

  it('docks the insights rail beside the list when Show charts is on', () => {
    render(<ListWithInsights list={<div>List</div>} insights={<div>Charts</div>} />);
    expect(screen.getByLabelText('List insights charts')).toBeTruthy();
    expect(screen.getByText('Charts')).toBeTruthy();
    expect(document.querySelector('[data-list-insights-host]')).not.toBeNull();
    expect(document.querySelector('[data-list-insights]')).not.toBeNull();
  });

  it('unmounts charts on a narrow host without clearing railVisible', () => {
    render(<ListWithInsights list={<div>List</div>} insights={<div>Charts</div>} />);
    expect(screen.getByText('Charts')).toBeTruthy();
    fireHostWidth(LIST_INSIGHTS_DOCK_MIN_WIDTH_PX - 1);
    expect(screen.queryByText('Charts')).toBeNull();
    expect(document.querySelector('[data-list-insights-narrow]') !== null).toBe(true);
    expect(setRailVisible).not.toHaveBeenCalled();
    fireHostWidth(LIST_INSIGHTS_DOCK_MIN_WIDTH_PX);
    expect(screen.getByText('Charts')).toBeTruthy();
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
