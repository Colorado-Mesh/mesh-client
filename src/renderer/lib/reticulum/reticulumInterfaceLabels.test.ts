import { describe, expect, it, vi } from 'vitest';

import type { Translate } from '../translateTypes';
import {
  formatReticulumInterfaceRowSummary,
  reticulumIfaceTypeLabel,
} from './reticulumInterfaceLabels';

describe('reticulumInterfaceLabels', () => {
  const t = vi.fn((key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
  ) as unknown as Translate;

  it('maps wire types to display acronyms', () => {
    expect(reticulumIfaceTypeLabel('tcp')).toBe('TCP');
    expect(reticulumIfaceTypeLabel('rnode')).toBe('RNode');
  });

  it('formats row summary with translated status', () => {
    formatReticulumInterfaceRowSummary(t, {
      name: 'Hub',
      type: 'tcp',
      status: 'down',
    });
    expect(t).toHaveBeenCalledWith(
      'connectionPanel.reticulumInterfaces.rowSummary',
      expect.objectContaining({
        name: 'Hub',
        type: 'TCP',
      }),
    );
  });

  it('formats row summary with mode when set', () => {
    formatReticulumInterfaceRowSummary(t, {
      name: 'Hub',
      type: 'tcp',
      status: 'up',
      mode: 'boundary',
    });
    expect(t).toHaveBeenCalledWith(
      'connectionPanel.reticulumInterfaces.rowSummaryWithMode',
      expect.objectContaining({
        name: 'Hub',
        type: 'TCP',
        mode: 'connectionPanel.reticulumInterfaces.modeOption.boundary',
      }),
    );
  });

  it('falls back to plain summary for invalid mode', () => {
    vi.mocked(t).mockClear();
    formatReticulumInterfaceRowSummary(t, {
      name: 'Hub',
      type: 'tcp',
      status: 'up',
      mode: 'nonsense',
    });
    expect(t).toHaveBeenCalledWith(
      'connectionPanel.reticulumInterfaces.rowSummary',
      expect.objectContaining({ name: 'Hub', type: 'TCP' }),
    );
    expect(t).not.toHaveBeenCalledWith(
      'connectionPanel.reticulumInterfaces.rowSummaryWithMode',
      expect.anything(),
    );
  });
});
