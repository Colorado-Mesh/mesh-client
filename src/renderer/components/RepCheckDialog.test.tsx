// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';

import { RepCheckDialog } from './RepCheckDialog';

function repeater(nodeId: number, name: string, favorited = false): MeshNode {
  return {
    node_id: nodeId,
    long_name: name,
    short_name: name.slice(0, 4),
    hw_model: 'Repeater',
    battery: 100,
    snr: 4,
    rssi: -90,
    last_heard: 100,
    latitude: null,
    longitude: null,
    favorited,
  };
}

describe('RepCheckDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends one trace per selected repeater only after Start', async () => {
    const onPing = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(
      <RepCheckDialog
        repeaters={[repeater(1, 'One', true), repeater(2, 'Two')]}
        onPing={onPing}
        onClose={onClose}
      />,
    );
    expect(onPing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Rep Check' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onPing).toHaveBeenCalledWith(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300);
    });
    expect(onPing).toHaveBeenCalledTimes(2);
  });
});
