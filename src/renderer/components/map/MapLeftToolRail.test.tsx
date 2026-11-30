// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  MAP_LEFT_TOOL_RAIL_MARGIN_TOP_PX,
  MapLeftToolRail,
  MapLeftToolSlot,
} from './MapLeftToolRail';

vi.mock('leaflet', () => ({
  DomEvent: {
    disableClickPropagation: vi.fn(),
    disableScrollPropagation: vi.fn(),
    off: vi.fn(),
  },
}));

describe('MapLeftToolRail', () => {
  it('portals chrome into one leaflet-left column below Locate Me', async () => {
    render(
      <MapLeftToolRail>
        <MapLeftToolSlot chrome={<button type="button">Measure</button>} />
        <MapLeftToolSlot
          chrome={
            <>
              <button type="button">Site plan</button>
              <div role="status">site panel</div>
            </>
          }
        />
        <div data-testid="layer-sibling">layer stays outside rail</div>
      </MapLeftToolRail>,
    );

    const rail = await screen.findByTestId('map-left-tool-rail');
    expect(rail.style.marginTop).toBe(`${MAP_LEFT_TOOL_RAIL_MARGIN_TOP_PX}px`);
    expect(rail.className).toContain('flex-col');
    expect(rail.parentElement?.className).toContain('leaflet-top');
    expect(rail.parentElement?.className).toContain('leaflet-left');

    await waitFor(() => {
      expect(rail.querySelectorAll('button')).toHaveLength(2);
    });
    expect(rail.contains(screen.getByRole('status'))).toBe(true);
    expect(rail.contains(screen.getByTestId('layer-sibling'))).toBe(false);
    expect(document.querySelectorAll('.leaflet-top.leaflet-left')).toHaveLength(1);
  });

  it('does not mount tool children until the rail target exists', () => {
    let childMounted = false;
    function Probe() {
      childMounted = true;
      return <MapLeftToolSlot chrome={<span>probe</span>} />;
    }

    act(() => {
      render(
        <MapLeftToolRail>
          <Probe />
        </MapLeftToolRail>,
      );
    });

    // After commit + ref, children should be mounted.
    expect(childMounted).toBe(true);
    expect(screen.getByTestId('map-left-tool-rail').textContent).toContain('probe');
  });
});
