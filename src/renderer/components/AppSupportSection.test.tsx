import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { CoiMemorySnapshot } from '@/renderer/lib/coiMemorySampler';
import i18n from '@/renderer/lib/i18n';
import {
  recordConnectionFailure,
  resetProtocolConnectionDiagnostics,
} from '@/renderer/stores/connectionDiagnosticsStore';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';
import type { SupportBundleMode } from '@/shared/support-bundle.types';

import { AppRendererMemorySection } from './AppRendererMemorySection';
import { AppSupportSection } from './AppSupportSection';

const memory = vi.hoisted(() => {
  const snapshot: CoiMemorySnapshot = {
    crossOriginIsolated: true,
    supported: true,
    sampling: false,
    failed: false,
    samples: [],
  };
  return { snapshot, listeners: new Set<() => void>(), sampleNow: vi.fn() };
});

vi.mock('@/renderer/lib/coiMemorySampler', () => ({
  getCoiMemorySnapshot: () => memory.snapshot,
  subscribeCoiMemorySnapshot: (listener: () => void) => {
    memory.listeners.add(listener);
    return () => memory.listeners.delete(listener);
  },
  sampleCoiMemoryNow: memory.sampleNow,
}));

function updateMemory(next: Partial<CoiMemorySnapshot>) {
  act(() => {
    memory.snapshot = { ...memory.snapshot, ...next };
    memory.listeners.forEach((listener) => {
      listener();
    });
  });
}

function openMemoryDetails(container: HTMLElement) {
  const details = container.querySelector(
    'details[data-setting-anchor="app.support.rendererMemory"]',
  );
  expect(details).toBeInstanceOf(HTMLDetailsElement);
  expect((details as HTMLDetailsElement).open).toBe(false);
  (details as HTMLDetailsElement).open = true;
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  memory.snapshot = {
    crossOriginIsolated: true,
    supported: true,
    sampling: false,
    failed: false,
    samples: [],
  };
  memory.sampleNow.mockReset();
  memory.sampleNow.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  expect(memory.listeners.size).toBe(0);
});

describe('App Support heap snapshot', () => {
  function renderOpen() {
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    return container;
  }

  it('asks for confirmation before capturing and lets the user cancel', () => {
    renderOpen();
    const capture = vi.mocked(window.electronAPI.app.captureRendererHeapSnapshot);
    capture.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Capture heap snapshot…' }));
    expect(screen.getByRole('group', { name: 'Capture a heap snapshot?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Capture a heap snapshot?' })).toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it('captures, shows the saved path, and reveals it', async () => {
    renderOpen();
    const capture = vi.mocked(window.electronAPI.app.captureRendererHeapSnapshot);
    capture.mockResolvedValueOnce({
      ok: true,
      filePath: '/tmp/x/renderer.heapsnapshot',
      bytes: 5e6,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Capture heap snapshot…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Capture snapshot' }));
    expect(await screen.findByText(/Saved 5 MB to \/tmp\/x\/renderer\.heapsnapshot/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }));
    expect(window.electronAPI.app.revealRendererHeapSnapshot).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['debugger-attached', /Close DevTools/],
    ['insufficient-disk', /Not enough free disk space/],
    ['busy', /already being captured/],
    ['capture-failed', /snapshot failed/],
  ] as const)('explains the %s failure', async (reason, text) => {
    renderOpen();
    vi.mocked(window.electronAPI.app.captureRendererHeapSnapshot).mockResolvedValueOnce({
      ok: false,
      reason,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Capture heap snapshot…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Capture snapshot' }));
    expect(await screen.findByText(text)).toBeVisible();
  });

  it('treats an IPC rejection as unavailable', async () => {
    renderOpen();
    vi.mocked(window.electronAPI.app.captureRendererHeapSnapshot).mockRejectedValueOnce(
      new Error('No handler registered'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Capture heap snapshot…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Capture snapshot' }));
    expect(await screen.findByText(/unavailable right now/)).toBeVisible();
  });
});

describe('App Support memory diagnostics', () => {
  it('shows an empty state, samples manually, and renders published results', () => {
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    expect(screen.getByText(/No samples yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sample now' }));
    expect(memory.sampleNow).toHaveBeenCalledTimes(1);
    updateMemory({ sampling: true });
    expect(screen.getByRole('button', { name: 'Sample now' })).toBeDisabled();
    expect(screen.getByText('Sampling…')).toBeInTheDocument();
    updateMemory({
      sampling: false,
      samples: [
        { at: 1_000, bytes: 10_000_000 },
        { at: 2_000, bytes: 12_000_000 },
      ],
    });
    expect(screen.getByRole('status')).toHaveTextContent('Latest estimate: 12 MB');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Sample now' })).toBeEnabled();
  });

  it('shows renderer activity and retention gauges with deltas', () => {
    memory.snapshot = {
      ...memory.snapshot,
      samples: [
        {
          at: 1_000,
          bytes: 10_000_000,
          gauges: {
            'perf.cpuPercent': 40,
            'perf.eventLoopLagMsMax': 20,
            'perf.appRenders': 100,
            'perf.chatRenders': 50,
            'ui.msgArrayCreated': 10,
            'ui.msgArrayLive': 5,
            'path.records': 2,
            'path.nodes': 1,
          },
        },
        {
          at: 2_000,
          bytes: 11_000_000,
          gauges: {
            'perf.cpuPercent': 55,
            'perf.eventLoopLagMsMax': 80,
            'perf.appRenders': 140,
            'perf.chatRenders': 55,
            'ui.msgArrayCreated': 18,
            'ui.msgArrayLive': 3,
            'path.records': 4,
            'path.nodes': 2,
          },
        },
      ],
    };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    expect(screen.getByText('Renderer activity & retention')).toBeInTheDocument();
    expect(screen.getAllByText('perf.cpuPercent: 55 (Δ +15)')).toHaveLength(2);
    expect(screen.getAllByText('ui.msgArrayCreated: 18 (Δ +8)')).toHaveLength(2);
    expect(screen.getAllByText('path.records: 4 (Δ +2)')).toHaveLength(2);
  });

  it('explains recovery mode when not isolated', () => {
    memory.snapshot = { ...memory.snapshot, crossOriginIsolated: false, supported: true };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    expect(screen.getByText(/recovery mode/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sample now' })).toBeEnabled();
  });

  it('disables sampling when no API is available', () => {
    memory.snapshot = { ...memory.snapshot, supported: false };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    expect(screen.getByText(/does not support memory sampling/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sample now' })).toBeDisabled();
  });

  it('shows an actionable failure while preserving the sample history', () => {
    memory.snapshot = {
      ...memory.snapshot,
      failed: true,
      samples: [{ at: 1_000, bytes: 10_000_000 }],
    };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    expect(screen.getByRole('status')).toHaveTextContent('Memory sampling failed');
    expect(screen.getByText('10 MB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sample now' })).toBeEnabled();
  });

  it('labels process memory and excludes browser estimates from its trend and history', () => {
    memory.snapshot = {
      ...memory.snapshot,
      samples: [
        { at: 1000, bytes: 10_000_000 },
        { at: 2000, bytes: 120_000_000, source: 'renderer-process' },
      ],
    };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    expect(screen.getByText(/Renderer process memory \(physical RAM/)).toBeInTheDocument();
    expect(screen.queryByText(/Browser estimates/)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Latest estimate: 120 MB');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByText('10 MB')).not.toBeInTheDocument();
    expect(container.querySelector('polyline')).not.toBeInTheDocument();
    updateMemory({
      samples: [
        ...memory.snapshot.samples,
        { at: 3000, bytes: 140_000_000, source: 'renderer-process' },
      ],
    });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(container.querySelector('polyline')).toHaveAttribute('points', '0,10 300,4');
  });

  it('shows JS heap, deltas, and breaks the sparkline across long gaps', () => {
    const hour = 3_600_000;
    memory.snapshot = {
      ...memory.snapshot,
      samples: [
        {
          at: 0,
          bytes: 100_000_000,
          source: 'renderer-process',
          jsHeapBytes: 40_000_000,
          domNodes: 1000,
        },
        {
          at: hour,
          bytes: 120_000_000,
          source: 'renderer-process',
          jsHeapBytes: 45_000_000,
          domNodes: 1100,
        },
        {
          at: 10 * hour,
          bytes: 200_000_000,
          source: 'renderer-process',
          jsHeapBytes: 50_000_000,
        },
        {
          at: 11 * hour,
          bytes: 180_000_000,
          source: 'renderer-process',
          jsHeapBytes: 48_000_000,
          domNodes: 1050,
        },
      ],
    };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Latest estimate: 180 MB');
    expect(status).toHaveTextContent('JS heap: 48 MB');
    expect(status).toHaveTextContent('Working set Δ: −20 MB');
    expect(status).toHaveTextContent('JS heap Δ: −2 MB');
    expect(status).toHaveTextContent('DOM nodes: 1050');
    expect(container.querySelectorAll('polyline')).toHaveLength(2);
  });

  it('keeps process sampling and its scope accessible', async () => {
    memory.snapshot = {
      ...memory.snapshot,
      samples: [{ at: 1000, bytes: 120_000_000, source: 'renderer-process' }],
    };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    openMemoryDetails(container);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps both support export actions and disables them during export', () => {
    const onExport = vi.fn().mockResolvedValue(undefined);
    const { container, rerender } = render(
      <AppSupportSection exporting={null} onExport={onExport} />,
    );
    const supportDetails = container.querySelector('details');
    expect(supportDetails).toBeInstanceOf(HTMLDetailsElement);
    supportDetails!.open = true;
    fireEvent.click(screen.getByRole('button', { name: 'Export support bundle for GitHub' }));
    expect(onExport).toHaveBeenLastCalledWith('github');
    fireEvent.click(screen.getByRole('button', { name: 'Export support bundle for developer' }));
    expect(onExport).toHaveBeenLastCalledWith('developer');
    rerender(<AppSupportSection exporting="github" onExport={onExport} />);
    const supportAfter = container.querySelector('details');
    if (supportAfter instanceof HTMLDetailsElement) supportAfter.open = true;
    expect(screen.getByRole('button', { name: 'Export support bundle for GitHub' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Export support bundle for developer' }),
    ).toBeDisabled();
  });

  it.each([false, true])('has no axe violations with isolation %s', async (isolated) => {
    memory.snapshot = {
      ...memory.snapshot,
      crossOriginIsolated: isolated,
      samples: isolated
        ? [
            { at: 1_000, bytes: 10_000_000 },
            { at: 2_000, bytes: 12_000_000 },
          ]
        : [],
    };
    const { container } = render(
      <>
        <AppSupportSection exporting={null} onExport={vi.fn()} />
        <AppRendererMemorySection />
      </>,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('connection debug capture prompt on GitHub export', () => {
    const closedWindow = (startedAtMs: number, untilMs: number) => ({
      active: false,
      startedAtMs,
      untilMs,
      linesCaptured: 4,
    });

    afterEach(() => {
      for (const protocol of REGISTERED_MESH_PROTOCOLS)
        resetProtocolConnectionDiagnostics(protocol);
    });

    function openAndClickGithub(onExport: (mode: SupportBundleMode) => Promise<void>) {
      const { container } = render(<AppSupportSection exporting={null} onExport={onExport} />);
      const details = container.querySelector('details');
      if (details instanceof HTMLDetailsElement) details.open = true;
      fireEvent.click(screen.getByRole('button', { name: 'Export support bundle for GitHub' }));
      return container;
    }

    it.each([...REGISTERED_MESH_PROTOCOLS])(
      'prompts instead of exporting when %s failed outside any capture window',
      async (protocol) => {
        recordConnectionFailure(protocol, 'connect_failed', 'boom');
        vi.mocked(window.electronAPI.log.getConnectionDebugCaptureStatus).mockResolvedValue(
          closedWindow(1, 2),
        );
        const onExport = vi.fn().mockResolvedValue(undefined);
        openAndClickGithub(onExport);
        expect(
          await screen.findByRole('group', { name: /may not include connection debug/i }),
        ).toBeVisible();
        expect(onExport).not.toHaveBeenCalled();

        fireEvent.click(
          screen.getByRole('button', {
            name: 'Export the support bundle without a connection debug capture',
          }),
        );
        expect(onExport).toHaveBeenCalledWith('github');
      },
    );

    it('start capture from the prompt opens a window and hides the prompt', async () => {
      recordConnectionFailure('meshtastic', 'connect_failed', 'boom');
      vi.mocked(window.electronAPI.log.getConnectionDebugCaptureStatus).mockResolvedValue(
        closedWindow(1, 2),
      );
      const onExport = vi.fn().mockResolvedValue(undefined);
      openAndClickGithub(onExport);
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Start 10 minute connection debug capture before exporting',
        }),
      );
      await vi.waitFor(() => {
        expect(window.electronAPI.log.startConnectionDebugCapture).toHaveBeenCalled();
        expect(
          screen.queryByRole('group', { name: /may not include connection debug/i }),
        ).toBeNull();
      });
      expect(onExport).not.toHaveBeenCalled();
    });

    it('exports straight away when a capture window covers the failure', async () => {
      recordConnectionFailure('meshcore', 'connect_failed', 'boom');
      const now = Date.now();
      vi.mocked(window.electronAPI.log.getConnectionDebugCaptureStatus).mockResolvedValue(
        closedWindow(now - 60_000, now + 60_000),
      );
      const onExport = vi.fn().mockResolvedValue(undefined);
      openAndClickGithub(onExport);
      await vi.waitFor(() => {
        expect(onExport).toHaveBeenCalledWith('github');
      });
      expect(screen.queryByRole('group', { name: /may not include connection debug/i })).toBeNull();
    });

    it('does not prompt when no connection failure was recorded', () => {
      const onExport = vi.fn().mockResolvedValue(undefined);
      openAndClickGithub(onExport);
      expect(onExport).toHaveBeenCalledWith('github');
    });

    it('has no axe violations while the prompt is shown', async () => {
      recordConnectionFailure('reticulum', 'connect_failed', 'boom');
      vi.mocked(window.electronAPI.log.getConnectionDebugCaptureStatus).mockResolvedValue(
        closedWindow(1, 2),
      );
      const container = openAndClickGithub(vi.fn().mockResolvedValue(undefined));
      await screen.findByRole('group', { name: /may not include connection debug/i });
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });
  });
});
