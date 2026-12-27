import { describe, expect, it, vi } from 'vitest';

vi.mock('./components/AppPanel', () => ({
  default: function AppPanelStub() {
    return null;
  },
}));

import * as lazyPanels from './lazyTabPanels';

describe('lazyTabPanels', () => {
  it('exposes all lazy panel slots and preloads AppPanel', async () => {
    expect(Object.keys(lazyPanels).length).toBeGreaterThan(30);
    for (const [name, value] of Object.entries(lazyPanels)) {
      if (name === 'preloadAppPanel') continue;
      expect(value, name).toBeTruthy();
    }
    await expect(lazyPanels.preloadAppPanel()).resolves.toMatchObject({
      default: expect.any(Function),
    });
  });
});
