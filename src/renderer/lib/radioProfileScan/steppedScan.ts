import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

export interface ProfileScanHit {
  /** Stable protocol-specific identity (MeshCore node id, Reticulum hash, …). */
  id: string;
  name: string;
  hops?: number;
  /** Hardware/model label when the protocol reports one (e.g. MeshCore node type). */
  model?: string;
  detail?: string;
  snr?: number;
  rssi?: number;
}

export interface ProfileScanProfileResult {
  profile: RegionalRadioProfile;
  hits: ProfileScanHit[];
  error?: string;
}

export type ProfileScanPhase = 'applying' | 'listening' | 'restoring';

export interface ProfileScanProgress {
  phase: ProfileScanPhase;
  index: number;
  total: number;
  profile?: RegionalRadioProfile;
}

export interface SteppedProfileScanResult {
  results: ProfileScanProfileResult[];
  cancelled: boolean;
  stoppedOnError: boolean;
  restoreError?: string;
  startedAtMs: number;
  finishedAtMs: number;
}

export interface SteppedProfileScanDriver {
  /** Snapshot radio state and validate scanning is possible. Called once before any tune. */
  prepare?: () => void | Promise<void>;
  applyProfile: (profile: RegionalRadioProfile) => void | Promise<void>;
  /** Return packets/nodes heard while the radio was on `profile` during this dwell. */
  collectHits: (
    profile: RegionalRadioProfile,
    startedAtMs: number,
  ) => ProfileScanHit[] | Promise<ProfileScanHit[]>;
  /** Restore the pre-scan radio state. Always called after prepare succeeded. */
  restore: () => void | Promise<void>;
}

export interface RunSteppedProfileScanOptions {
  profiles: readonly RegionalRadioProfile[];
  dwellMs: number;
  driver: SteppedProfileScanDriver;
  signal?: AbortSignal;
  onProgress?: (progress: ProfileScanProgress) => void;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Sleep that resolves early when the signal aborts (never rejects on abort). */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(
      () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

/**
 * Run a sequential stepped profile scan with a guaranteed restore.
 *
 * - `prepare` failure returns immediately (nothing to restore).
 * - `applyProfile`/`collectHits` failure stops further tuning and restores.
 * - Abort between or during dwells records partial hits and restores.
 * - Restore failure is surfaced separately and never masks the original error.
 */
export async function runSteppedProfileScan(
  opts: RunSteppedProfileScanOptions,
): Promise<SteppedProfileScanResult> {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? abortableSleep;
  const startedAtMs = now();
  const results: ProfileScanProfileResult[] = [];
  let cancelled = false;
  let stoppedOnError = false;
  let restoreError: string | undefined;
  let prepared = false;

  const total = opts.profiles.length;
  const report = (phase: ProfileScanPhase, index: number, profile?: RegionalRadioProfile): void => {
    opts.onProgress?.({ phase, index, total, profile });
  };

  try {
    if (total === 0) {
      throw new Error('No scan profiles selected');
    }
    if (!(opts.dwellMs > 0)) {
      throw new Error('Scan dwell must be positive');
    }
    await opts.driver.prepare?.();
    prepared = true;

    for (let i = 0; i < total; i += 1) {
      if (opts.signal?.aborted) {
        cancelled = true;
        break;
      }
      const profile = opts.profiles[i];
      report('applying', i + 1, profile);
      const dwellStartedAtMs = now();
      try {
        await opts.driver.applyProfile(profile);
        if (opts.signal?.aborted) {
          cancelled = true;
          results.push({ profile, hits: [] });
          break;
        }
        report('listening', i + 1, profile);
        await sleep(opts.dwellMs, opts.signal);
        let hits: ProfileScanHit[] = [];
        try {
          hits = await opts.driver.collectHits(profile, dwellStartedAtMs);
        } catch (error) {
          // catch-no-log-ok non-abort collect errors are rethrown for the scan result
          if (!opts.signal?.aborted) throw error;
        }
        results.push({ profile, hits });
        if (opts.signal?.aborted) {
          cancelled = true;
          break;
        }
      } catch (error) {
        // catch-no-log-ok scan errors are stored in the returned result
        if (isAbortError(error) || opts.signal?.aborted) {
          cancelled = true;
          results.push({ profile, hits: [] });
          break;
        }
        stoppedOnError = true;
        results.push({ profile, hits: [], error: errorText(error) });
        break;
      }
    }
  } catch (error) {
    // catch-no-log-ok only converts abort to cancelled; other errors are rethrown
    if (isAbortError(error)) cancelled = true;
    else throw error;
  } finally {
    if (prepared) {
      report('restoring', Math.min(results.length + 1, total));
      try {
        await opts.driver.restore();
      } catch (error) {
        // catch-no-log-ok restore failure is returned to the caller
        restoreError = errorText(error);
      }
    }
  }

  return {
    results,
    cancelled,
    stoppedOnError,
    ...(restoreError != null ? { restoreError } : {}),
    startedAtMs,
    finishedAtMs: now(),
  };
}
