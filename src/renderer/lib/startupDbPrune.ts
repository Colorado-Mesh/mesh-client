import { MESHCOM_CONTACT_CAP_DEFAULT } from '@/shared/meshcomConstants';
import { MS_PER_DAY } from '@/shared/timeConstants';

import { getAppSettingsRaw } from './appSettingsStorage';
import { DEFAULT_APP_SETTINGS_SHARED } from './defaultAppSettings';
import { errLikeToLogString } from './errLikeToLogString';
import { fetchMessageRetention, RRC_MESSAGE_RETENTION_DEFAULT_AGE_DAYS } from './messageRetention';
import { parseStoredJson } from './parseStoredJson';
import { measureRendererTimingAsync } from './rendererTimings';
import { notifyReticulumDestinationVerificationChanged } from './reticulum/reticulumDestinationVerificationEvents';
import { MAX_MESH_ENTITY_CAP, SESSION_DB_PRUNE_INTERVAL_MS } from './sessionMemoryCaps';

let startupDbPrunePromise: Promise<void> | null = null;
let startupCriticalPrunePromise: Promise<void> | null = null;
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
 * Yield a macrotask between synchronous main-thread SQLite prune IPCs so UI IPCs,
 * protocol asset fetches, and timers interleave without stalling the event loop.
 * Uses MessageChannel so Vitest fake timers do not freeze prune chains.
 */
function yieldMacrotask(): Promise<void> {
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        port2.close();
        resolve();
      };
      port2.postMessage(null);
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function runPacedPruneTasks(tasks: (() => Promise<unknown>)[]): Promise<void> {
  for (let i = 0; i < tasks.length; i++) {
    if (i > 0) {
      await yieldMacrotask();
    }
    await tasks[i]();
  }
}

/**
 * One-shot startup DB maintenance (node/message retention, migrations).
 * Single-flight per app session so unstable React deps cannot re-trigger IPC;
 * options from later calls while in flight are ignored.
 */
export function runStartupDbPrune(opts?: DbPruneOptions): Promise<void> {
  if (startupDbPrunePromise) return startupDbPrunePromise;
  const critical = executeCriticalPreHydratePrune('startup');
  startupCriticalPrunePromise = critical;
  startupDbPrunePromise = critical.then(async () => {
    await yieldMacrotask();
    await executeRetentionDbPrune('startup', opts);
  });
  return startupDbPrunePromise;
}

/**
 * Resolves once pre-hydrate cleanup (stub migration plus node/contact/destination/message
 * retention) has settled, so protocol hydrations never load rows retention is about to delete,
 * without waiting on the deferred position-history/telemetry prunes.
 * Resolves at once when no startup prune has started (tests, or code running before App mounts),
 * and resolves rather than rejects when the prune failed: `useAppStartupDbPrune` logs that.
 */
export async function afterStartupDbPrune(): Promise<void> {
  const prune = startupCriticalPrunePromise ?? startupDbPrunePromise;
  if (!prune) return;
  await prune.catch((e: unknown) => {
    console.debug('[renderer/lib/startupDbPrune] catch:', e);
  });
}

/** Periodic maintenance while the app stays connected (same ops as startup prune). */
export function runSessionDbPrune(opts?: DbPruneOptions): Promise<void> {
  if (sessionDbPrunePromise) return sessionDbPrunePromise;
  sessionDbPrunePromise = executeCriticalPreHydratePrune('session')
    .then(() => executeRetentionDbPrune('session', opts))
    .finally(() => {
      sessionDbPrunePromise = null;
    });
  return sessionDbPrunePromise;
}

/** @internal Vitest only — resets single-flight guard between tests. */
export function resetStartupDbPruneForTests(): void {
  startupDbPrunePromise = null;
  startupCriticalPrunePromise = null;
  sessionDbPrunePromise = null;
}

async function executeCriticalPreHydratePrune(label: 'startup' | 'session'): Promise<void> {
  // Retention runs for all protocols every startup/session — not only the last-active tab.
  const migrate = window.electronAPI.db.migrateRfStubNodes().catch((e: unknown) => {
    console.warn(`mcL1143 [App] ${label} migrateRfStubNodes failed ` + errLikeToLogString(e));
  });
  const neverHeard = window.electronAPI.db.deleteNodesNeverHeard().catch((e: unknown) => {
    console.warn(`mcL1144 [App] ${label} deleteNodesNeverHeard failed ` + errLikeToLogString(e));
  });
  await migrate;
  await neverHeard;
  await yieldMacrotask();
  await runPacedPruneTasks(buildPreHydrateRetentionTasks(label, readPruneSettings()));
}

function readPruneSettings(): typeof DEFAULT_APP_SETTINGS_SHARED {
  const raw =
    parseStoredJson<Record<string, unknown>>(getAppSettingsRaw(), 'App startup node pruning') ?? {};
  return { ...DEFAULT_APP_SETTINGS_SHARED, ...raw };
}

/** Node / contact / destination / message tables that protocol hydrations load into memory. */
function buildPreHydrateRetentionTasks(
  label: 'startup' | 'session',
  s: typeof DEFAULT_APP_SETTINGS_SHARED,
): (() => Promise<unknown>)[] {
  const tasks: (() => Promise<unknown>)[] = [];

  if (s.autoPruneEnabled) {
    const days = typeof s.autoPruneDays === 'number' && s.autoPruneDays > 0 ? s.autoPruneDays : 30;
    tasks.push(() =>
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
    tasks.push(() =>
      window.electronAPI.db.pruneNodesByCount(cap).catch((e: unknown) => {
        console.warn(`mcL1146 [App] ${label} pruneNodesByCount failed ` + errLikeToLogString(e));
      }),
    );
  }
  if (s.pruneEmptyNamesEnabled) {
    tasks.push(() =>
      window.electronAPI.db.deleteNodesWithoutLongname().catch((e: unknown) => {
        console.warn(
          `mcL1147 [App] ${label} deleteNodesWithoutLongname failed ` + errLikeToLogString(e),
        );
      }),
    );
  }

  if (s.meshcoreDeleteNeverAdvertised) {
    tasks.push(() =>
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
    tasks.push(() =>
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
    tasks.push(() =>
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
    tasks.push(
      () =>
        window.electronAPI.db
          .deleteReticulumDestinationsByAge(days)
          .then((res) => {
            if (res.changes > 0) {
              notifyReticulumDestinationVerificationChanged();
            }
          })
          .catch((e: unknown) => {
            console.warn(
              `mcL1154 [App] ${label} deleteReticulumDestinationsByAge failed ` +
                errLikeToLogString(e),
            );
          }),
      () =>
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
    tasks.push(() =>
      window.electronAPI.db
        .pruneReticulumDestinationsByCount(cap)
        .then((res) => {
          if (res.changes > 0) {
            notifyReticulumDestinationVerificationChanged();
          }
        })
        .catch((e: unknown) => {
          console.warn(
            `mcL1156 [App] ${label} pruneReticulumDestinationsByCount failed ` +
              errLikeToLogString(e),
          );
        }),
    );
  }
  // Always bound MeshCom contacts (DoS: unique spoofed callsigns).
  tasks.push(() =>
    window.electronAPI.db
      .pruneMeshcomContactsByCount(MESHCOM_CONTACT_CAP_DEFAULT)
      .catch((e: unknown) => {
        console.warn(
          `mcL1160 [App] ${label} pruneMeshcomContactsByCount failed ` + errLikeToLogString(e),
        );
      }),
  );
  tasks.push(() =>
    fetchMessageRetention()
      .then(async (r) => {
        const innerTasks: (() => Promise<unknown>)[] = [];
        if (r.meshtasticEnabled) {
          innerTasks.push(() =>
            window.electronAPI.db.pruneMessagesByCount(r.meshtasticCount).catch((e: unknown) => {
              console.warn(
                `mcL1157 [App] ${label} pruneMessagesByCount failed ` + errLikeToLogString(e),
              );
            }),
          );
        }
        if (r.meshcoreEnabled) {
          innerTasks.push(() =>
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
          innerTasks.push(() =>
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
        if (r.reticulumEnabled) {
          innerTasks.push(() =>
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
          innerTasks.push(
            () =>
              window.electronAPI.db.pruneRrcMessagesByCount(r.rrcCount).catch((e: unknown) => {
                console.warn(
                  `mcL1162 [App] ${label} pruneRrcMessagesByCount failed ` + errLikeToLogString(e),
                );
              }),
            () =>
              window.electronAPI.db
                .pruneRrcMessagesByAge(RRC_MESSAGE_RETENTION_DEFAULT_AGE_DAYS)
                .catch((e: unknown) => {
                  console.warn(
                    `mcL1163 [App] ${label} pruneRrcMessagesByAge failed ` + errLikeToLogString(e),
                  );
                }),
          );
        }
        await runPacedPruneTasks(innerTasks);
      })
      .catch((e: unknown) => {
        console.warn(
          `mcL1164 [App] ${label} message retention prune failed ` + errLikeToLogString(e),
        );
      }),
  );
  return tasks;
}

/** Position history and telemetry — not loaded by startup hydration, so pruned afterward. */
async function executeRetentionDbPrune(
  label: 'startup' | 'session',
  opts?: DbPruneOptions,
): Promise<void> {
  const s = readPruneSettings();
  const tasks: (() => Promise<unknown>)[] = [];

  if (s.positionHistoryPruneEnabled) {
    const days =
      typeof s.positionHistoryPruneDays === 'number' && s.positionHistoryPruneDays > 0
        ? s.positionHistoryPruneDays
        : 30;
    const exempt = opts?.exemptNodeIds ? [...opts.exemptNodeIds] : [];
    tasks.push(
      () =>
        (exempt.length > 0
          ? window.electronAPI.db.prunePositionHistory(days, exempt)
          : window.electronAPI.db.prunePositionHistory(days)
        ).catch((e: unknown) => {
          console.warn(
            `mcL1148 [App] ${label} prunePositionHistory failed ` + errLikeToLogString(e),
          );
        }),
      () =>
        (exempt.length > 0
          ? window.electronAPI.db.prunePositionHistoryPerNode(2000, exempt)
          : window.electronAPI.db.prunePositionHistoryPerNode(2000)
        ).catch((e: unknown) => {
          console.warn(
            `mcL1149 [App] ${label} prunePositionHistoryPerNode failed ` + errLikeToLogString(e),
          );
        }),
    );
  }

  tasks.push(() =>
    window.electronAPI.db.pruneEnvironmentTelemetry().catch((e: unknown) => {
      console.warn(
        `mcL1150 [App] ${label} pruneEnvironmentTelemetry failed ` + errLikeToLogString(e),
      );
    }),
  );

  tasks.push(() =>
    window.electronAPI.db.pruneRadioHealth().catch((e: unknown) => {
      console.debug(`[App] ${label} pruneRadioHealth failed ` + errLikeToLogString(e));
    }),
  );

  if (tasks.length > 0) {
    await runPacedPruneTasks(tasks);
  }

  // VACUUM is intentionally not part of cold-start prune — it rewrites the whole DB and
  // dominated Reticulum startups (~1s). Use scheduleReticulumVacuumIfNeeded() after prune
  // that deleted rows, or idle/manual maintenance.
}
