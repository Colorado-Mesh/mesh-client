// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshcoreTraceResultEntry } from '@/renderer/lib/meshcore/meshcoreHookTypes';

import { LinkTestPanel } from './LinkTestPanel';

function traceResult(snrs: number[], lastSnr: number): MeshcoreTraceResultEntry {
  return {
    pathLen: 2,
    pathHashes: [1, 2],
    hashSizeBytes: 1,
    pathSnrs: snrs,
    lastSnr,
    tag: 1,
  };
}

describe('LinkTestPanel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(window.electronAPI.db.getLinkTestRuns).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.saveLinkTestRun).mockResolvedValue({ id: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for an explicit Start, collects one trace per interval, and stops at the cap', async () => {
    const requestTrace = vi.fn().mockResolvedValue(true);
    const getRuns = vi.mocked(window.electronAPI.db.getLinkTestRuns);
    getRuns.mockResolvedValue([]);
    const { rerender } = render(
      <LinkTestPanel
        identityId="identity-1"
        radioId={9}
        targetId={42}
        canTrace
        requestTrace={requestTrace}
        traceResult={traceResult([], 0)}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    expect(requestTrace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(requestTrace).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for trace reply');

    rerender(
      <LinkTestPanel
        identityId="identity-1"
        radioId={9}
        targetId={42}
        canTrace
        requestTrace={requestTrace}
        traceResult={traceResult([2.5], 6.5)}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('1 answered · 0 lost · 1 sent')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(requestTrace).toHaveBeenCalledTimes(2);
  });

  it('saves a cancelled run with the samples collected so far', async () => {
    const requestTrace = vi.fn().mockResolvedValue(true);
    const saveRun = vi.mocked(window.electronAPI.db.saveLinkTestRun);
    saveRun.mockResolvedValue({ id: 1 });
    vi.mocked(window.electronAPI.db.getLinkTestRuns).mockResolvedValue([]);
    const { rerender } = render(
      <LinkTestPanel
        identityId="identity-1"
        radioId={9}
        targetId={42}
        canTrace
        requestTrace={requestTrace}
        traceResult={traceResult([], 0)}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    rerender(
      <LinkTestPanel
        identityId="identity-1"
        radioId={9}
        targetId={42}
        canTrace
        requestTrace={requestTrace}
        traceResult={traceResult([2.5], 6.5)}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(saveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'meshcore',
        targetId: 42,
        status: 'cancelled',
        samples: [expect.objectContaining({ ok: true, forwardSnr: 6.5, returnSnr: 2.5 })],
      }),
    );
  });
});
