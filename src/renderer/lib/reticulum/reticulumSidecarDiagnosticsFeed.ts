import { recordConnectionFailure } from '@/renderer/stores/connectionDiagnosticsStore';
import type { ReticulumSidecarStatus } from '@/shared/reticulum-types';

export const RETICULUM_DIAG_CODE_SIDECAR_ERROR = 'sidecar_error';
export const RETICULUM_DIAG_CODE_SIDECAR_UNHEALTHY = 'sidecar_unhealthy';

export interface ReticulumSidecarDiagnosticsFeed {
  /** Feed one sidecar status snapshot; records only edges, never every poll. */
  observe: (
    status: Pick<ReticulumSidecarStatus, 'lastError' | 'healthy' | 'unhealthySince'>,
  ) => void;
  /** Forget edge state (for example after the stack stops). */
  reset: () => void;
}

/**
 * Writes Reticulum sidecar state into connectionDiagnosticsStore so the troubleshooter and the
 * capture trace see Reticulum the same way they see the LoRa protocols. The sidecar owns the
 * reconnect and the hung-process watchdog; this only mirrors its outcomes (parity matrix
 * `telemetryFeed`). Edge-triggered: a new `lastError` text, or `healthy` flipping to false.
 */
export function createReticulumSidecarDiagnosticsFeed(
  record: (code: string, message: string, at: number) => void = (code, message, at) => {
    recordConnectionFailure('reticulum', code, message, at);
  },
  now: () => number = Date.now,
): ReticulumSidecarDiagnosticsFeed {
  let lastErrorSeen: string | null = null;
  let unhealthy = false;
  return {
    observe(status) {
      const error = status.lastError?.trim() || null;
      if (error !== null && error !== lastErrorSeen) {
        record(RETICULUM_DIAG_CODE_SIDECAR_ERROR, error, now());
      }
      lastErrorSeen = error;

      const nowUnhealthy = status.healthy === false;
      if (nowUnhealthy && !unhealthy) {
        record(
          RETICULUM_DIAG_CODE_SIDECAR_UNHEALTHY,
          'Sidecar stopped responding',
          status.unhealthySince ?? now(),
        );
      }
      unhealthy = nowUnhealthy;
    },
    reset() {
      lastErrorSeen = null;
      unhealthy = false;
    },
  };
}
