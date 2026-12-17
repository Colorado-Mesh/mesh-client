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

  it('ignores cached traces when the current attempt failed', async () => {
    const onPing = vi.fn().mockResolvedValue(false);
    render(
      <RepCheckDialog
        repeaters={[repeater(1, 'One', true)]}
        traceResults={
          new Map([
            [
              1,
              {
                pathLen: 2,
                lastSnr: 5.5,
                pathHashes: [1, 2],
                hashSizeBytes: 1,
                pathSnrs: [],
                tag: 1,
              },
            ],
          ])
        }
        onPing={onPing}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start Rep Check' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('5.5 dB')).not.toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  });

  it('cancels remaining pings when the dialog unmounts and closes on Escape', async () => {
    const onPing = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    const { unmount } = render(
      <RepCheckDialog
        repeaters={[repeater(1, 'One', true), repeater(2, 'Two')]}
        onPing={onPing}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start Rep Check' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onPing).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(onPing).toHaveBeenCalledTimes(1);

    render(<RepCheckDialog repeaters={[repeater(1, 'One')]} onPing={onPing} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cancels the settle wait immediately on Stop and reports cancelled rather than finished', async () => {
    const onPing = vi.fn().mockResolvedValue(true);
    render(
      <RepCheckDialog
        repeaters={[repeater(1, 'One', true), repeater(2, 'Two', true)]}
        onPing={onPing}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start Rep Check' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onPing).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Start Rep Check' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Stopped early.');
    expect(onPing).toHaveBeenCalledTimes(1);
  });
});
