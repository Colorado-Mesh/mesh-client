// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetReticulumManualStackStopSuppressForTests } from '@/renderer/lib/reticulum/reticulumManualStackStopSuppress';
import { useReticulumRuntime } from '@/renderer/runtime/useReticulumRuntime';
import {
  resetProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '@/renderer/stores/connectionDiagnosticsStore';
import type * as ReticulumPeerStoreModule from '@/renderer/stores/reticulumPeerStore';
import { refreshReticulumPeersFromSidecar } from '@/renderer/stores/reticulumPeerStore';

vi.mock('@/renderer/stores/reticulumPeerStore', async (importOriginal) => ({
  ...(await importOriginal<typeof ReticulumPeerStoreModule>()),
  refreshReticulumPeersFromSidecar: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/renderer/lib/reticulum/fetchRecentInboundLxmf', () => ({
  fetchRecentInboundLxmfDetailed: vi.fn().mockResolvedValue({ messages: [], ringLen: 0 }),
}));

vi.mock('@/renderer/lib/reticulum/useReticulumPropagationAutoSync', () => ({
  useReticulumPropagationAutoSync: () => {},
}));

vi.mock('@/renderer/components/Toast', () => ({
  pushAppToast: vi.fn(),
  useToast: () => ({ addToast: vi.fn() }),
}));

describe('useReticulumRuntime start aborted at quit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReticulumManualStackStopSuppressForTests();
    resetProtocolConnectionDiagnostics('reticulum');
    vi.mocked(refreshReticulumPeersFromSidecar).mockResolvedValue([]);
    vi.mocked(window.electronAPI.reticulum.getStatus).mockResolvedValue({
      running: false,
      port: 0,
      pid: null,
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    resetReticulumManualStackStopSuppressForTests();
    vi.restoreAllMocks();
  });

  it('records a sidecar start failure in the Reticulum connection trace', async () => {
    vi.mocked(window.electronAPI.reticulum.start).mockRejectedValueOnce(new Error('spawn failed'));
    const { result, unmount } = renderHook(() => useReticulumRuntime());

    await act(async () => {
      await expect(result.current.connect()).rejects.toThrow('spawn failed');
    });

    const diag = useConnectionDiagnosticsStore.getState().byProtocol.reticulum;
    expect(diag.lastFailure).toMatchObject({
      code: 'sidecar_start_failed',
      message: 'spawn failed',
    });
    expect(diag.trace[0]).toMatchObject({ kind: 'stage', stage: 'sidecar_starting' });
    expect(diag.trace.at(-1)).toMatchObject({
      kind: 'failure',
      code: 'sidecar_start_failed',
    });
    unmount();
  });

  it('records an aborted start trace when main reports the start never ran', async () => {
    vi.mocked(window.electronAPI.reticulum.start).mockResolvedValueOnce({
      running: false,
      port: 0,
      pid: null,
    });
    const { result, unmount } = renderHook(() => useReticulumRuntime());

    await act(async () => {
      await result.current.connect();
    });

    const diag = useConnectionDiagnosticsStore.getState().byProtocol.reticulum;
    expect(diag.trace.map((e) => e.stage)).toEqual(['sidecar_starting', 'start_aborted']);
    unmount();
  });

  it('resolves quietly when main reports the start never ran (quit in flight)', async () => {
    vi.mocked(window.electronAPI.reticulum.start).mockResolvedValueOnce({
      running: false,
      port: 0,
      pid: null,
    });
    const { result, unmount } = renderHook(() => useReticulumRuntime());

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.state.status).toBe('disconnected');
    expect(console.debug).toHaveBeenCalledWith(
      '[useReticulumRuntime] connect aborted before the sidecar started',
    );
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('mcL1378'));
    // No identity/peer hydration against a sidecar that never started.
    expect(window.electronAPI.reticulum.proxyGet).not.toHaveBeenCalled();
    unmount();
  });
});
