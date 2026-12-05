import { MESHCOM_CONTACT_CAP_DEFAULT } from '@/shared/meshcomConstants';
import { MS_PER_DAY } from '@/shared/timeConstants';

import { getAppSettingsRaw } from './appSettingsStorage';
import { DEFAULT_APP_SETTINGS_SHARED } from './defaultAppSettings';
import { errLikeToLogString } from './errLikeToLogString';
import { fetchMessageRetention, RRC_MESSAGE_RETENTION_DEFAULT_AGE_DAYS } from './messageRetention';
import { parseStoredJson } from './parseStoredJson';
import { measureRendererTimingAsync } from './rendererTimings';
import { MAX_MESH_ENTITY_CAP, SESSION_DB_PRUNE_INTERVAL_MS } from './sessionMemoryCaps';

let startupDbPrunePromise: Promise<void> | null = null;
let sessionDbPrunePromise: Promise<void> | null = null;
let reticulumVacuumScheduled = false;
let dbMaintenanceScheduled = false;

export { SESSION_DB_PRUNE_INTERVAL_MS };

/** At most one idle VACUUM per this interval (localStorage gate). */
const RETICULUM_VACUUM_MIN_INTERVAL_MS = 7 * MS_PER_DAY;
const RETICULUM_VACUUM_LAST_MS_KEY = 'mesh-client:lastReticulumVacuumMs';

/**
 * Schedule a Reticulum table VACUUM after first paint / idle — never on the cold-start
 * prune path. Single-flight per session; skipped if vacuumed within the last 7 days.
 */
export function scheduleReticulumVacuumIfNeeded(): void {
  if (reticulumVacuumScheduled) return;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (typeof window === 'undefined' || !window.electronAPI.db.vacuumReticulumTables) return;

  let lastMs = 0;
  try {
    const raw = localStorage.getItem(RETICULUM_VACUUM_LAST_MS_KEY);
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) lastMs = n;
    }
  } catch (e: unknown) {
    console.debug('[renderer/lib/startupDbPrune] catch:', e);
  }
  if (Date.now() - lastMs < RETICULUM_VACUUM_MIN_INTERVAL_MS) return;

  reticulumVacuumScheduled = true;
  const run = (): void => {
    void window.electronAPI.db
      .vacuumReticulumTables()
      .then(() => {
        try {
          localStorage.setItem(RETICULUM_VACUUM_LAST_MS_KEY, String(Date.now()));
        } catch (e: unknown) {
          console.debug('[renderer/lib/startupDbPrune] catch:', e);
        }
      })
      .catch((e: unknown) => {
        console.warn('mcL1142 [App] idle vacuumReticulumTables failed ' + errLikeToLogString(e));
      });
  };

  const ric = (
    window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof ric === 'function') {
    ric(run, { timeout: 60_000 });
  } else {
    setTimeout(run, 30_000);
  }
}

/** @internal Vitest only */
export function resetReticulumVacuumScheduleForTests(): void {
  reticulumVacuumScheduled = false;
}

/**
 * Schedule conservative SQLite maintenance after first paint / idle — not on the cold-start
 * prune path. Single-flight per session.
 */
export function scheduleDbMaintenanceIfNeeded(): void {
  if (dbMaintenanceScheduled) return;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard for stub/missing API.
  if (typeof window === 'undefined' || !window.electronAPI.db.runMaintenance) return;

  dbMaintenanceScheduled = true;
  const run = (): void => {
    void measureRendererTimingAsync('maintenance:run', () =>
      window.electronAPI.db.runMaintenance(),
    ).catch((e: unknown) => {
      console.debug('[renderer/lib/startupDbPrune] runMaintenance failed:', e);
    });
  };

  const ric = (
    window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof ric === 'function') {
    ric(run, { timeout: 60_000 });
  } else {
    setTimeout(run, 30_000);
  }
}

/** @internal Vitest only */
export function resetDbMaintenanceScheduleForTests(): void {
  dbMaintenanceScheduled = false;
}

export interface DbPruneOptions {
  /** Node ids whose position history is kept regardless of age/per-node caps (open incidents). */
  exemptNodeIds?: ReadonlySet<string> | readonly string[];
}

/**
 * One-shot startup DB maintenance (node/message retention, migrations).
 * Single-flight per app session so unstable React deps cannot re-trigger IPC;
 * options from later calls while in flight are ignored.
 */
export function runStartupDbPrune(opts?: DbPruneOptions): Promise<void> {
  if (startupDbPrunePromise) return startupDbPrunePromise;
  startupDbPrunePromise = executeDbPrune('startup', opts);
  return startupDbPrunePromise;
}

/**
 * Resolves once the startup prune has settled, so a load that reads SQLite on its own at launch
 * (a protocol runtime's mount load) sees the pruned rows, not the ones the prune is deleting.
 * Resolves at once when no startup prune has started (tests, or code running before App mounts),
 * and resolves rather than rejects when the prune failed: `useAppStartupDbPrune` logs that.
 */
export async function afterStartupDbPrune(): Promise<void> {
  const prune = startupDbPrunePromise;
  if (!prune) return;
  await prune.catch((e: unknown) => {
    console.debug('[renderer/lib/startupDbPrune] catch:', e);
  });
}

/** Periodic maintenance while the app stays connected (same ops as startup prune). */
export function runSessionDbPrune(opts?: DbPruneOptions): Promise<void> {
  if (sessionDbPrunePromise) return sessionDbPrunePromise;
  sessionDbPrunePromise = executeDbPrune('session', opts).finally(() => {
    sessionDbPrunePromise = null;
  });
  return sessionDbPrunePromise;
}

/** @internal Vitest only — resets single-flight guard between tests. */
export function resetStartupDbPruneForTests(): void {
  startupDbPrunePromise = null;
  sessionDbPrunePromise = null;
}

async function executeDbPrune(label: 'startup' | 'session', opts?: DbPruneOptions): Promise<void> {
  const raw =
    parseStoredJson<Record<string, unknown>>(getAppSettingsRaw(), 'App startup node pruning') ?? {};
  const s = { ...DEFAULT_APP_SETTINGS_SHARED, ...raw };
  const ops: Promise<unknown>[] = [];

  // Retention runs for all protocols every startup/session — not only the last-active tab.
  ops.push(
    window.electronAPI.db.migrateRfStubNodes().catch((e: unknown) => {
      console.warn(`mcL1143 [App] ${label} migrateRfStubNodes failed ` + errLikeToLogString(e));
    }),
    window.electronAPI.db.deleteNodesNeverHeard().catch((e: unknown) => {
      console.warn(`mcL1144 [App] ${label} deleteNodesNeverHeard failed ` + errLikeToLogString(e));
    }),
  );
  if (s.autoPruneEnabled) {
    const days = typeof s.autoPruneDays === 'number' && s.autoPruneDays > 0 ? s.autoPruneDays : 30;
    ops.push(
      window.electronAPI.db.deleteNodesByAge(days).catch((e: unknown) => {
        console.warn(`mcL1145 [App] ${label} deleteNodesByAge failed ` + errLikeToLogString(e));
      }),
    );
  }
  if (s.nodeCapEnabled) {
    const cap =
      typeof s.nodeCapCount === 'number' && s.nodeCapCount > 0
        ? s.nodeCapCount
        : MAX_MESH_ENTITY_CAP;
    ops.push(
      window.electronAPI.db.pruneNodesByCount(cap).catch((e: unknown) => {
        console.warn(`mcL1146 [App] ${label} pruneNodesByCount failed ` + errLikeToLogString(e));
      }),
    );
  }
  if (s.pruneEmptyNamesEnabled) {
    ops.push(
      window.electronAPI.db.deleteNodesWithoutLongname().catch((e: unknown) => {
        console.warn(
          `mcL1147 [App] ${label} deleteNodesWithoutLongname failed ` + errLikeToLogString(e),
        );
      }),
    );
  }
  if (s.positionHistoryPruneEnabled) {
    const days =
      typeof s.positionHistoryPruneDays === 'number' && s.positionHistoryPruneDays > 0
        ? s.positionHistoryPruneDays
        : 30;
    const exempt = opts?.exemptNodeIds ? [...opts.exemptNodeIds] : [];
    const prunePosition =
      exempt.length > 0
        ? window.electronAPI.db.prunePositionHistory(days, exempt)
        : window.electronAPI.db.prunePositionHistory(days);
    const prunePositionPerNode =
      exempt.length > 0
        ? window.electronAPI.db.prunePositionHistoryPerNode(2000, exempt)
        : window.electronAPI.db.prunePositionHistoryPerNode(2000);
    ops.push(
      prunePosition.catch((e: unknown) => {
        console.warn(`mcL1148 [App] ${label} prunePositionHistory failed ` + errLikeToLogString(e));
      }),
      prunePositionPerNode.catch((e: unknown) => {
        console.warn(
          `mcL1149 [App] ${label} prunePositionHistoryPerNode failed ` + errLikeToLogString(e),
        );
      }),
    );
  }

  ops.push(
    window.electronAPI.db.pruneEnvironmentTelemetry().catch((e: unknown) => {
      console.warn(
        `mcL1150 [App] ${label} pruneEnvironmentTelemetry failed ` + errLikeToLogString(e),
      );
    }),
  );

  if (s.meshcoreDeleteNeverAdvertised) {
    ops.push(
      window.electronAPI.db.deleteMeshcoreContactsNeverAdvertised().catch((e: unknown) => {
        console.warn(
          `mcL1151 [App] ${label} deleteMeshcoreContactsNeverAdvertised failed ` +
            errLikeToLogString(e),
        );
      }),
    );
  }
  if (s.meshcoreAutoPruneEnabled) {
    const days =
      typeof s.meshcoreAutoPruneDays === 'number' && s.meshcoreAutoPruneDays > 0
        ? s.meshcoreAutoPruneDays
        : 30;
    ops.push(
      window.electronAPI.db.deleteMeshcoreContactsByAge(days).catch((e: unknown) => {
        console.warn(
          `mcL1152 [App] ${label} deleteMeshcoreContactsByAge failed ` + errLikeToLogString(e),
        );
      }),
    );
  }
  if (s.meshcoreContactCapEnabled) {
    const cap =
      typeof s.meshcoreContactCapCount === 'number' && s.meshcoreContactCapCount > 0
        ? s.meshcoreContactCapCount
        : MAX_MESH_ENTITY_CAP;
    ops.push(
      window.electronAPI.db.pruneMeshcoreContactsByCount(cap).catch((e: unknown) => {
        console.warn(
          `mcL1153 [App] ${label} pruneMeshcoreContactsByCount failed ` + errLikeToLogString(e),
        );
      }),
    );
  }

  if (s.reticulumAutoPruneEnabled) {
    const days =
      typeof s.reticulumAutoPruneDays === 'number' && s.reticulumAutoPruneDays > 0
        ? s.reticulumAutoPruneDays
        : 30;
    ops.push(
      window.electronAPI.db.deleteReticulumDestinationsByAge(days).catch((e: unknown) => {
        console.warn(
          `mcL1154 [App] ${label} deleteReticulumDestinationsByAge failed ` + errLikeToLogString(e),
        );
      }),
      window.electronAPI.db.pruneReticulumIdentityActivityByAge(days).catch((e: unknown) => {
        console.warn(
          `mcL1155 [App] ${label} pruneReticulumIdentityActivityByAge failed ` +
            errLikeToLogString(e),
        );
      }),
    );
  }
  if (s.reticulumDestinationCapEnabled) {
    const cap =
      typeof s.reticulumDestinationCapCount === 'number' && s.reticulumDestinationCapCount > 0
        ? Math.min(100_000, s.reticulumDestinationCapCount)
        : DEFAULT_APP_SETTINGS_SHARED.reticulumDestinationCapCount;
    ops.push(
      window.electronAPI.db.pruneReticulumDestinationsByCount(cap).catch((e: unknown) => {
        console.warn(
          `mcL1156 [App] ${label} pruneReticulumDestinationsByCount failed ` +
            errLikeToLogString(e),
        );
      }),
    );
  }

  ops.push(
    fetchMessageRetention()
      .then((r) => {
        const innerOps: Promise<unknown>[] = [];
        if (r.meshtasticEnabled) {
          innerOps.push(
            window.electronAPI.db.pruneMessagesByCount(r.meshtasticCount).catch((e: unknown) => {
              console.warn(
                `mcL1157 [App] ${label} pruneMessagesByCount failed ` + errLikeToLogString(e),
              );
            }),
          );
        }
        if (r.meshcoreEnabled) {
          innerOps.push(
            window.electronAPI.db
              .pruneMeshcoreMessagesByCount(r.meshcoreCount)
              .catch((e: unknown) => {
                console.warn(
                  `mcL1158 [App] ${label} pruneMeshcoreMessagesByCount failed ` +
                    errLikeToLogString(e),
                );
              }),
          );
        }
        if (r.meshcomEnabled) {
          innerOps.push(
            window.electronAPI.db
              .pruneMeshcomMessagesByCount(r.meshcomCount)
              .catch((e: unknown) => {
                console.warn(
                  `mcL1159 [App] ${label} pruneMeshcomMessagesByCount failed ` +
                    errLikeToLogString(e),
                );
              }),
          );
        }
        // Always bound MeshCom contacts (DoS: unique spoofed callsigns).
        innerOps.push(
          window.electronAPI.db
            .pruneMeshcomContactsByCount(MESHCOM_CONTACT_CAP_DEFAULT)
            .catch((e: unknown) => {
              console.warn(
                `mcL1160 [App] ${label} pruneMeshcomContactsByCount failed ` +
                  errLikeToLogString(e),
              );
            }),
        );
        if (r.reticulumEnabled) {
          innerOps.push(
            window.electronAPI.db
              .pruneReticulumMessagesByCount(r.reticulumCount)
              .catch((e: unknown) => {
                console.warn(
                  `mcL1161 [App] ${label} pruneReticulumMessagesByCount failed ` +
                    errLikeToLogString(e),
                );
              }),
          );
        }
        if (r.rrcEnabled) {
          innerOps.push(
            window.electronAPI.db.pruneRrcMessagesByCount(r.rrcCount).catch((e: unknown) => {
              console.warn(
                `mcL1162 [App] ${label} pruneRrcMessagesByCount failed ` + errLikeToLogString(e),
              );
            }),
            window.electronAPI.db
              .pruneRrcMessagesByAge(RRC_MESSAGE_RETENTION_DEFAULT_AGE_DAYS)
              .catch((e: unknown) => {
                console.warn(
                  `mcL1163 [App] ${label} pruneRrcMessagesByAge failed ` + errLikeToLogString(e),
                );
              }),
          );
        }
        return Promise.all(innerOps);
      })
      .catch((e: unknown) => {
        console.warn(
          `mcL1164 [App] ${label} message retention prune failed ` + errLikeToLogString(e),
        );
      }),
  );

  if (ops.length > 0) {
    await Promise.all(ops);
  }

  // VACUUM is intentionally not part of cold-start prune — it rewrites the whole DB and
  // dominated Reticulum startups (~1s). Use scheduleReticulumVacuumIfNeeded() after prune
  // that deleted rows, or idle/manual maintenance.
}
