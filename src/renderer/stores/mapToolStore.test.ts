import { beforeEach, describe, expect, it } from 'vitest';

import { useAlertSectorStore } from './alertSectorStore';
import { useMapToolStore } from './mapToolStore';

describe('mapToolStore', () => {
  beforeEach(() => {
    useMapToolStore.setState({
      measureActive: false,
      sitePlannerActive: false,
      profileActive: false,
      wardrivePanelOpen: false,
      profileEndpoints: [],
    });
    useAlertSectorStore.setState({ sectors: [], log: [], drawActive: false });
  });

  it('defaults measureActive to false', () => {
    expect(useMapToolStore.getState().measureActive).toBe(false);
  });

  it('toggles measureActive', () => {
    useMapToolStore.getState().setMeasureActive(true);
    expect(useMapToolStore.getState().measureActive).toBe(true);
    useMapToolStore.getState().setMeasureActive(false);
    expect(useMapToolStore.getState().measureActive).toBe(false);
  });

  it('clears alert-sector draw when measure activates', () => {
    useAlertSectorStore.getState().setDrawActive(true);
    useMapToolStore.getState().setMeasureActive(true);
    expect(useAlertSectorStore.getState().drawActive).toBe(false);
  });

  it('makes site planner and wardrive panels exclusive', () => {
    useMapToolStore.getState().setWardrivePanelOpen(true);
    expect(useMapToolStore.getState().wardrivePanelOpen).toBe(true);
    useMapToolStore.getState().setSitePlannerActive(true);
    expect(useMapToolStore.getState()).toMatchObject({
      sitePlannerActive: true,
      wardrivePanelOpen: false,
      measureActive: false,
      profileActive: false,
    });
  });
});
