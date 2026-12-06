import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  resetProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '@/renderer/stores/connectionDiagnosticsStore';

import {
  createReticulumSidecarDiagnosticsFeed,
  RETICULUM_DIAG_CODE_SIDECAR_ERROR,
  RETICULUM_DIAG_CODE_SIDECAR_UNHEALTHY,
} from './reticulumSidecarDiagnosticsFeed';

describe('createReticulumSidecarDiagnosticsFeed', () => {
  it('records a new sidecar error once, not on every poll', () => {
    const record = vi.fn();
    const feed = createReticulumSidecarDiagnosticsFeed(record, () => 7);
    feed.observe({ lastError: 'bind failed' });
    feed.observe({ lastError: 'bind failed' });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(RETICULUM_DIAG_CODE_SIDECAR_ERROR, 'bind failed', 7);
  });

  it('records a changed error, and a repeat after the error cleared', () => {
    const record = vi.fn();
    const feed = createReticulumSidecarDiagnosticsFeed(record, () => 1);
    feed.observe({ lastError: 'a' });
    feed.observe({ lastError: 'b' });
    feed.observe({ lastError: undefined });
    feed.observe({ lastError: 'b' });
    expect(record.mock.calls.map((c) => c[1])).toEqual(['a', 'b', 'b']);
  });

  it('records unhealthy on the false edge only, using unhealthySince as the time', () => {
    const record = vi.fn();
    const feed = createReticulumSidecarDiagnosticsFeed(record, () => 99);
    feed.observe({ healthy: true });
    feed.observe({ healthy: undefined });
    feed.observe({ healthy: false, unhealthySince: 42 });
    feed.observe({ healthy: false, unhealthySince: 42 });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      RETICULUM_DIAG_CODE_SIDECAR_UNHEALTHY,
      expect.any(String),
      42,
    );
    feed.observe({ healthy: true });
    feed.observe({ healthy: false });
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('reset forgets edge state', () => {
    const record = vi.fn();
    const feed = createReticulumSidecarDiagnosticsFeed(record, () => 1);
    feed.observe({ lastError: 'x', healthy: false });
    feed.reset();
    feed.observe({ lastError: 'x', healthy: false });
    expect(record).toHaveBeenCalledTimes(4);
  });

  describe('default recorder', () => {
    afterEach(() => {
      resetProtocolConnectionDiagnostics('reticulum');
    });

    it('lands in the reticulum diagnostics trace and last failure', () => {
      const feed = createReticulumSidecarDiagnosticsFeed();
      feed.observe({ lastError: 'rnsd port in use' });
      const diag = useConnectionDiagnosticsStore.getState().byProtocol.reticulum;
      expect(diag.lastFailure).toMatchObject({
        code: RETICULUM_DIAG_CODE_SIDECAR_ERROR,
        message: 'rnsd port in use',
      });
      expect(diag.trace.at(-1)).toMatchObject({
        kind: 'failure',
        code: RETICULUM_DIAG_CODE_SIDECAR_ERROR,
      });
      for (const other of ['meshtastic', 'meshcore', 'meshcom'] as const) {
        expect(useConnectionDiagnosticsStore.getState().byProtocol[other].lastFailure).toBeNull();
      }
    });
  });
});
