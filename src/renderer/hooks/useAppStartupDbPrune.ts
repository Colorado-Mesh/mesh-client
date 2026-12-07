import { useLayoutEffect } from 'react';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { nodesExemptFromPositionPrune } from '@/renderer/lib/incidentTrackExemption';
import {
  afterStartupDbPrune,
  type DbPruneOptions,
  runSessionDbPrune,
  runStartupDbPrune,
  SESSION_DB_PRUNE_INTERVAL_MS,
} from '@/renderer/lib/startupDbPrune';
import { useEnvironmentTelemetryStore } from '@/renderer/stores/environmentTelemetryStore';
import { useIncidentStore } from '@/renderer/stores/incidentStore';

/** Senders of open/acked incidents keep their track through retention prune (S12). */
export function incidentPruneOptions(): DbPruneOptions {
  return {
    exemptNodeIds: nodesExemptFromPositionPrune(
      Object.values(useIncidentStore.getState().incidents),
    ),
  };
}

/** Run SQLite retention prune once at startup, then every {@link SESSION_DB_PRUNE_INTERVAL_MS}. */
export function useAppStartupDbPrune(onAfterPrune: () => void): void {
  // A layout effect runs before every passive effect of the same commit, so the prune is in
  // flight by the time a runtime mount load (declared earlier in App) asks to wait for it via
  // afterStartupDbPrune. Starting it only queues IPC, so this does not delay the first paint.
  useLayoutEffect(() => {
    let unmounted = false;
    // floating-ok: runStartupDbPrune swallows per-op IPC errors; catch covers unexpected throws.
    const prune = runStartupDbPrune(incidentPruneOptions());
    void afterStartupDbPrune()
      .then(() => {
        if (!unmounted) onAfterPrune();
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL1589 [useAppStartupDbPrune] post-prune callback failed ' + errLikeToLogString(e),
        );
      });
    void prune
      .then(() => {
        // Hydrate after retention prune so expired sensor rows are never loaded into memory.
        return useEnvironmentTelemetryStore.getState().loadFromDb();
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL0716 [useAppStartupDbPrune] startup prune failed ' + errLikeToLogString(e),
        );
      });
    const intervalId = setInterval(() => {
      // floating-ok: runSessionDbPrune swallows per-op IPC errors; catch covers unexpected throws.
      void runSessionDbPrune(incidentPruneOptions()).catch((e: unknown) => {
        console.warn(
          'mcL0717 [useAppStartupDbPrune] session prune failed ' + errLikeToLogString(e),
        );
      });
    }, SESSION_DB_PRUNE_INTERVAL_MS);
    return () => {
      unmounted = true;
      clearInterval(intervalId);
    };
  }, [onAfterPrune]);
}
