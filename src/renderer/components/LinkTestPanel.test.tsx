// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LinkTestTraceResult } from '@/renderer/lib/linkTestTrace';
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

function okResult(snrs: number[], lastSnr: number): LinkTestTraceResult {
  return { outcome: 'ok', result: traceResult(snrs, lastSnr) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const PROPS = {
  identityId: 'identity-1',
  radioId: 9,
  targetId: 42,
  canTrace: true,
};

describe('LinkTestPanel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(window.electronAPI.db.getLinkTestRuns).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.saveLinkTestRun).mockResolvedValue({ id: 1 });
    vi.mocked(window.electronAPI.db.saveLinkTestRunSync).mockReturnValue({ id: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for an explicit Start, collects one trace per interval, and stops at the cap', async () => {
    const first = deferred<LinkTestTraceResult>();
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(okResult([2.5], 6.5));
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    expect(requestTrace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(requestTrace).toHaveBeenCalledTimes(1);
    expect(requestTrace.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for trace reply');

    await act(async () => {
      first.resolve(okResult([2.5], 6.5));
      await Promise.resolve();
    });
    expect(screen.getByText('1 answered · 0 lost · 1 sent')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.resolve();
    });
    expect(requestTrace).toHaveBeenCalledTimes(2);
    expect(screen.getByText('2 answered · 0 lost · 2 sent')).toBeInTheDocument();
  });

  it('saves a cancelled run with the samples collected so far', async () => {
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue(okResult([2.5], 6.5));
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(window.electronAPI.db.saveLinkTestRun).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'meshcore',
        targetId: 42,
        status: 'cancelled',
        samples: [expect.objectContaining({ ok: true, forwardSnr: 6.5, returnSnr: 2.5 })],
      }),
    );
  });

  it('records a transmitted lost trace as a lost attempt instead of cancelling the run', async () => {
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue({ outcome: 'lost' });
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('0 answered · 1 lost · 1 sent')).toBeInTheDocument();
    expect(window.electronAPI.db.saveLinkTestRun).not.toHaveBeenCalled();
  });

  it('aborts the active trace request on Stop and ignores its late result', async () => {
    const pending = deferred<LinkTestTraceResult>();
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockReturnValue(pending.promise);
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    const signal = requestTrace.mock.calls[0]?.[0];
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve(okResult([2.5], 6.5));
      await Promise.resolve();
    });
    expect(window.electronAPI.db.saveLinkTestRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'cancelled', samples: [] }),
    );
  });

  it('persists an active run synchronously on unload', async () => {
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue(okResult([2.5], 6.5));
    const { unmount } = render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent(window, new Event('pagehide'));
    expect(window.electronAPI.db.saveLinkTestRunSync).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'meshcore',
        targetId: 42,
        status: 'cancelled',
        samples: [expect.objectContaining({ ok: true, forwardSnr: 6.5 })],
      }),
    );
    unmount();
    expect(window.electronAPI.db.saveLinkTestRun).not.toHaveBeenCalled();
  });

  it('shows the saved-run list when only one run exists', async () => {
    const now = Date.now();
    vi.mocked(window.electronAPI.db.getLinkTestRuns).mockResolvedValue([
      {
        id: 7,
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        targetId: 42,
        startedAt: now - 60_000,
        finishedAt: now,
        intervalMs: 60_000,
        maxSamples: 5,
        status: 'completed',
        samples: [{ at: now, ok: true, rttMs: null, forwardSnr: 4, returnSnr: 2 }],
      },
    ]);
    render(
      <LinkTestPanel
        {...PROPS}
        requestTrace={vi.fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    expect(screen.getByText('Saved runs for this repeater')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /1 answered, 0 lost/ })).toBeInTheDocument();
  });

  it('shows a visible cancellation when the identity changes mid-run', async () => {
    const pending = deferred<LinkTestTraceResult>();
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockReturnValue(pending.promise);
    const { rerender } = render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    rerender(<LinkTestPanel {...PROPS} identityId="identity-2" requestTrace={requestTrace} />);
    expect(window.electronAPI.db.saveLinkTestRun).toHaveBeenCalledWith(
      expect.objectContaining({ identityId: 'identity-1', status: 'cancelled' }),
    );
    expect(screen.getByRole('button', { name: /Start link test/ })).toBeInTheDocument();
  });

  it('clears a save failure when starting a new run and ignores stale save callbacks', async () => {
    const pendingSave = deferred<{ id: number | null }>();
    vi.mocked(window.electronAPI.db.saveLinkTestRun).mockReturnValueOnce(pendingSave.promise);
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue({ outcome: 'lost' });
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      pendingSave.resolve({ id: null });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not show a failed run save on a different saved run', async () => {
    const now = Date.now();
    vi.mocked(window.electronAPI.db.getLinkTestRuns).mockResolvedValue([
      {
        id: 7,
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        targetId: 42,
        startedAt: now - 60_000,
        finishedAt: now,
        intervalMs: 60_000,
        maxSamples: 5,
        status: 'completed',
        samples: [{ at: now, ok: true, rttMs: null, forwardSnr: 4, returnSnr: 2 }],
      },
    ]);
    vi.mocked(window.electronAPI.db.saveLinkTestRun).mockResolvedValue({ id: null });
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue({ outcome: 'lost' });
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('history was not saved');
    fireEvent.click(screen.getByRole('button', { name: /1 answered, 0 lost/ }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('warns when the finished run was not saved to history', async () => {
    vi.mocked(window.electronAPI.db.saveLinkTestRun).mockResolvedValue({ id: null });
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue({ outcome: 'lost' });
    render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('history was not saved');
  });

  it('clears the displayed run when switching targets or radios and shows save errors for 0-sample runs', async () => {
    vi.mocked(window.electronAPI.db.saveLinkTestRun).mockResolvedValue({ id: null });
    const requestTrace = vi
      .fn<(signal: AbortSignal) => Promise<LinkTestTraceResult>>()
      .mockResolvedValue({ outcome: 'not-sent' });
    const { rerender } = render(<LinkTestPanel {...PROPS} requestTrace={requestTrace} />);
    fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
    fireEvent.click(screen.getByRole('button', { name: /Start link test/ }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('history was not saved');

    rerender(<LinkTestPanel {...PROPS} targetId={99} requestTrace={requestTrace} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Stopped early.')).not.toBeInTheDocument();
  });
});
