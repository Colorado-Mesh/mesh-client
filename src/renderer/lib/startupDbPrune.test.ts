import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { subscribeReticulumDestinationVerificationChanged } from './reticulum/reticulumDestinationVerificationEvents';
import {
  afterStartupDbPrune,
  resetDbMaintenanceScheduleForTests,
  resetReticulumVacuumScheduleForTests,
  resetStartupDbPruneForTests,
  runSessionDbPrune,
  runStartupDbPrune,
  scheduleDbMaintenanceIfNeeded,
  scheduleReticulumVacuumIfNeeded,
} from './startupDbPrune';
import { MESH_PROTOCOL_STORAGE_KEY } from './storedMeshProtocol';
import { mockConsoleWarn } from './vitestConsoleMock';

describe('runStartupDbPrune', () => {
  beforeEach(() => {
    resetStartupDbPruneForTests();
    resetReticulumVacuumScheduleForTests();
    localStorage.clear();
    localStorage.setItem(MESH_PROTOCOL_STORAGE_KEY, 'meshtastic');
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({
        autoPruneEnabled: false,
        nodeCapEnabled: true,
        pruneEmptyNamesEnabled: true,
        positionHistoryPruneEnabled: false,
      }),
    );

    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockResolvedValue(0);
    vi.mocked(window.electronAPI.db.deleteNodesNeverHeard).mockResolvedValue(0);
    vi.mocked(window.electronAPI.db.pruneNodesByCount).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db.deleteNodesWithoutLongname).mockResolvedValue(0);
    vi.mocked(window.electronAPI.db.pruneMessagesByCount).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db.pruneMeshcoreMessagesByCount).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db.pruneMeshcomMessagesByCount).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db.pruneMeshcomContactsByCount).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db.pruneReticulumMessagesByCount).mockResolvedValue({
      changes: 0,
    });
    vi.mocked(window.electronAPI.db.pruneRrcMessagesByCount).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db.pruneRrcMessagesByAge).mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
  });

  afterEach(() => {
    resetStartupDbPruneForTests();
    resetReticulumVacuumScheduleForTests();
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockClear();
    vi.mocked(window.electronAPI.db.deleteNodesNeverHeard).mockClear();
    vi.mocked(window.electronAPI.db.pruneNodesByCount).mockClear();
    vi.mocked(window.electronAPI.db.deleteNodesWithoutLongname).mockClear();
    vi.mocked(window.electronAPI.db.pruneMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneMeshcoreMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneMeshcomMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneMeshcomContactsByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneReticulumMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneRrcMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneRrcMessagesByAge).mockClear();
  });

  it('runs meshtastic startup prune IPC once per session', async () => {
    await runStartupDbPrune();
    await runStartupDbPrune();

    expect(window.electronAPI.db.migrateRfStubNodes).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.deleteNodesNeverHeard).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneNodesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.deleteNodesWithoutLongname).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneMeshcoreMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneMeshcomMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneMeshcomContactsByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneReticulumMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneRrcMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneRrcMessagesByAge).toHaveBeenCalledTimes(1);
  });

  it('prunes environment telemetry history on startup', async () => {
    vi.mocked(window.electronAPI.db.pruneEnvironmentTelemetry).mockClear();
    await runStartupDbPrune();
    expect(window.electronAPI.db.pruneEnvironmentTelemetry).toHaveBeenCalledTimes(1);
  });

  it('runSessionDbPrune repeats after prior run settles (single-flight only while in-flight)', async () => {
    await runStartupDbPrune();
    await runSessionDbPrune();
    await runSessionDbPrune();

    expect(window.electronAPI.db.pruneReticulumMessagesByCount).toHaveBeenCalledTimes(3);
  });

  it('coalesces concurrent session prune callers', async () => {
    await runStartupDbPrune();
    vi.mocked(window.electronAPI.db.pruneReticulumMessagesByCount).mockClear();
    await Promise.all([runSessionDbPrune(), runSessionDbPrune(), runSessionDbPrune()]);
    expect(window.electronAPI.db.pruneReticulumMessagesByCount).toHaveBeenCalledTimes(1);
  });

  it('does not re-run when invoked again after concurrent callers', async () => {
    await Promise.all([runStartupDbPrune(), runStartupDbPrune(), runStartupDbPrune()]);

    expect(window.electronAPI.db.pruneMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneMeshcoreMessagesByCount).toHaveBeenCalledTimes(1);
  });

  it('runs reticulum destination prune without startup vacuum', async () => {
    localStorage.setItem(MESH_PROTOCOL_STORAGE_KEY, 'reticulum');
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({
        reticulumAutoPruneEnabled: true,
        reticulumAutoPruneDays: 14,
        reticulumDestinationCapEnabled: true,
        reticulumDestinationCapCount: 1234,
      }),
    );
    const deleteByAge = vi.fn().mockResolvedValue({ changes: 0 });
    const pruneActivity = vi.fn().mockResolvedValue({ changes: 0 });
    const pruneByCount = vi.fn().mockResolvedValue({ changes: 0 });
    const vacuum = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.db).deleteReticulumDestinationsByAge = deleteByAge;
    vi.mocked(window.electronAPI.db).pruneReticulumIdentityActivityByAge = pruneActivity;
    vi.mocked(window.electronAPI.db).pruneReticulumDestinationsByCount = pruneByCount;
    vi.mocked(window.electronAPI.db).vacuumReticulumTables = vacuum;

    await runStartupDbPrune();
    expect(deleteByAge).toHaveBeenCalledWith(14);
    expect(pruneActivity).toHaveBeenCalledWith(14);
    expect(pruneByCount).toHaveBeenCalledWith(1234);
    expect(vacuum).not.toHaveBeenCalled();
    // Cross-protocol: Meshtastic node maintenance still runs on Reticulum tab.
    expect(window.electronAPI.db.migrateRfStubNodes).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.deleteNodesNeverHeard).toHaveBeenCalledTimes(1);

    deleteByAge.mockClear();
    vacuum.mockClear();
    await runSessionDbPrune();
    expect(deleteByAge).toHaveBeenCalledTimes(1);
    expect(vacuum).not.toHaveBeenCalled();
  });

  it('notifies Reticulum verification subscribers when destination retention deletes rows', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({
        reticulumAutoPruneEnabled: true,
        reticulumAutoPruneDays: 14,
        reticulumDestinationCapEnabled: true,
        reticulumDestinationCapCount: 1234,
      }),
    );
    const deleteByAge = vi.fn().mockResolvedValue({ changes: 2 });
    const pruneByCount = vi.fn().mockResolvedValue({ changes: 1 });
    vi.mocked(window.electronAPI.db).deleteReticulumDestinationsByAge = deleteByAge;
    vi.mocked(window.electronAPI.db).pruneReticulumIdentityActivityByAge = vi
      .fn()
      .mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db).pruneReticulumDestinationsByCount = pruneByCount;
    const onVerificationChanged = vi.fn();
    const unsubscribe = subscribeReticulumDestinationVerificationChanged(onVerificationChanged);
    try {
      await runStartupDbPrune();
      expect(onVerificationChanged).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  it('runs all protocol retention IPCs regardless of last-active tab', async () => {
    localStorage.setItem(MESH_PROTOCOL_STORAGE_KEY, 'reticulum');
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({
        autoPruneEnabled: true,
        autoPruneDays: 21,
        nodeCapEnabled: false,
        pruneEmptyNamesEnabled: false,
        positionHistoryPruneEnabled: true,
        positionHistoryPruneDays: 10,
        meshcoreAutoPruneEnabled: true,
        meshcoreAutoPruneDays: 7,
        meshcoreDeleteNeverAdvertised: true,
        meshcoreContactCapEnabled: true,
        meshcoreContactCapCount: 500,
        reticulumAutoPruneEnabled: true,
        reticulumAutoPruneDays: 14,
        reticulumDestinationCapEnabled: true,
        reticulumDestinationCapCount: 2000,
      }),
    );
    const deleteNodesByAge = vi.fn().mockResolvedValue(0);
    const prunePosition = vi.fn().mockResolvedValue({ changes: 0 });
    const prunePositionPerNode = vi.fn().mockResolvedValue({ changes: 0 });
    const deleteMcNever = vi.fn().mockResolvedValue(0);
    const deleteMcByAge = vi.fn().mockResolvedValue(0);
    const pruneMcByCount = vi.fn().mockResolvedValue({ changes: 0 });
    const deleteRnByAge = vi.fn().mockResolvedValue({ changes: 0 });
    const pruneRnActivity = vi.fn().mockResolvedValue({ changes: 0 });
    const pruneRnByCount = vi.fn().mockResolvedValue({ changes: 0 });
    vi.mocked(window.electronAPI.db).deleteNodesByAge = deleteNodesByAge;
    vi.mocked(window.electronAPI.db).prunePositionHistory = prunePosition;
    vi.mocked(window.electronAPI.db).prunePositionHistoryPerNode = prunePositionPerNode;
    vi.mocked(window.electronAPI.db).deleteMeshcoreContactsNeverAdvertised = deleteMcNever;
    vi.mocked(window.electronAPI.db).deleteMeshcoreContactsByAge = deleteMcByAge;
    vi.mocked(window.electronAPI.db).pruneMeshcoreContactsByCount = pruneMcByCount;
    vi.mocked(window.electronAPI.db).deleteReticulumDestinationsByAge = deleteRnByAge;
    vi.mocked(window.electronAPI.db).pruneReticulumIdentityActivityByAge = pruneRnActivity;
    vi.mocked(window.electronAPI.db).pruneReticulumDestinationsByCount = pruneRnByCount;

    await runStartupDbPrune();

    expect(deleteNodesByAge).toHaveBeenCalledWith(21);
    expect(prunePosition).toHaveBeenCalledWith(10);
    expect(prunePositionPerNode).toHaveBeenCalledWith(2000);
    expect(deleteMcNever).toHaveBeenCalledTimes(1);
    expect(deleteMcByAge).toHaveBeenCalledWith(7);
    expect(pruneMcByCount).toHaveBeenCalledWith(500);
    expect(deleteRnByAge).toHaveBeenCalledWith(14);
    expect(pruneRnActivity).toHaveBeenCalledWith(14);
    expect(pruneRnByCount).toHaveBeenCalledWith(2000);
  });

  it('forwards incident exempt node ids to position-history prunes', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ positionHistoryPruneEnabled: true, positionHistoryPruneDays: 5 }),
    );
    const prunePosition = vi.fn().mockResolvedValue(0);
    const prunePositionPerNode = vi.fn().mockResolvedValue(0);
    vi.mocked(window.electronAPI.db).prunePositionHistory = prunePosition;
    vi.mocked(window.electronAPI.db).prunePositionHistoryPerNode = prunePositionPerNode;

    await runSessionDbPrune({ exemptNodeIds: new Set(['!abcd1234', '!0000beef']) });

    expect(prunePosition).toHaveBeenCalledWith(5, ['!abcd1234', '!0000beef']);
    expect(prunePositionPerNode).toHaveBeenCalledWith(2000, ['!abcd1234', '!0000beef']);
  });

  it('omits exempt arg when no exempt node ids are provided', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ positionHistoryPruneEnabled: true, positionHistoryPruneDays: 5 }),
    );
    const prunePosition = vi.fn().mockResolvedValue(0);
    vi.mocked(window.electronAPI.db).prunePositionHistory = prunePosition;
    vi.mocked(window.electronAPI.db).prunePositionHistoryPerNode = vi.fn().mockResolvedValue(0);

    await runSessionDbPrune({ exemptNodeIds: [] });

    expect(prunePosition.mock.calls[0]).toEqual([5]);
  });
});

describe('scheduleDbMaintenanceIfNeeded', () => {
  beforeEach(() => {
    resetDbMaintenanceScheduleForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetDbMaintenanceScheduleForTests();
    vi.useRealTimers();
  });

  it('schedules idle maintenance once per session', async () => {
    const runMaintenance = vi.fn().mockResolvedValue({ ok: true, durationMs: 1 });
    vi.mocked(window.electronAPI.db).runMaintenance = runMaintenance;

    scheduleDbMaintenanceIfNeeded();
    scheduleDbMaintenanceIfNeeded();
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.resolve();

    expect(runMaintenance).toHaveBeenCalledTimes(1);
  });
});

describe('scheduleReticulumVacuumIfNeeded', () => {
  beforeEach(() => {
    resetReticulumVacuumScheduleForTests();
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetReticulumVacuumScheduleForTests();
    vi.useRealTimers();
  });

  it('schedules idle vacuum once when never vacuumed', async () => {
    const vacuum = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.db).vacuumReticulumTables = vacuum;

    scheduleReticulumVacuumIfNeeded();
    scheduleReticulumVacuumIfNeeded();
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.resolve();

    expect(vacuum).toHaveBeenCalledTimes(1);
  });

  it('skips when vacuumed recently', () => {
    const vacuum = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.db).vacuumReticulumTables = vacuum;
    localStorage.setItem('mesh-client:lastReticulumVacuumMs', String(Date.now()));

    scheduleReticulumVacuumIfNeeded();
    void vi.advanceTimersByTimeAsync(30_000);

    expect(vacuum).not.toHaveBeenCalled();
  });
});

describe('afterStartupDbPrune', () => {
  beforeEach(() => {
    resetStartupDbPruneForTests();
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockResolvedValue(0);
  });

  afterEach(() => {
    resetStartupDbPruneForTests();
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockResolvedValue(0);
  });

  it('resolves at once when no startup prune has started', async () => {
    await expect(afterStartupDbPrune()).resolves.toBeUndefined();
    expect(window.electronAPI.db.migrateRfStubNodes).not.toHaveBeenCalled();
  });

  it('waits for the startup prune in flight', async () => {
    let releasePrune: () => void = () => undefined;
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockReturnValue(
      new Promise<number>((resolve) => {
        releasePrune = () => {
          resolve(0);
        };
      }),
    );
    const prune = runStartupDbPrune();
    let waited = false;
    const wait = afterStartupDbPrune().then(() => {
      waited = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(waited).toBe(false);

    releasePrune();
    await prune;
    await wait;
    expect(waited).toBe(true);
  });

  it('unblocks afterStartupDbPrune after entity and message retention without waiting for history prunes', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({
        nodeCapEnabled: true,
        pruneEmptyNamesEnabled: true,
        meshcoreAutoPruneEnabled: true,
        positionHistoryPruneEnabled: true,
      }),
    );
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
    vi.mocked(window.electronAPI.db.pruneNodesByCount).mockClear();
    vi.mocked(window.electronAPI.db.deleteMeshcoreContactsByAge).mockClear();
    vi.mocked(window.electronAPI.db.pruneMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.pruneMeshcoreMessagesByCount).mockClear();
    vi.mocked(window.electronAPI.db.prunePositionHistory).mockClear();
    let releaseHistory: () => void = () => undefined;
    vi.mocked(window.electronAPI.db.pruneEnvironmentTelemetry).mockReturnValueOnce(
      new Promise<number>((resolve) => {
        releaseHistory = () => {
          resolve(0);
        };
      }),
    );

    const fullPrune = runStartupDbPrune();
    await expect(afterStartupDbPrune()).resolves.toBeUndefined();
    // Hydrations read these tables, so their retention must land before the barrier opens.
    expect(window.electronAPI.db.pruneNodesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.deleteMeshcoreContactsByAge).toHaveBeenCalledTimes(1);
    // Message hydration must not load rows the count prune is about to delete.
    expect(window.electronAPI.db.pruneMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneMeshcoreMessagesByCount).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.db.pruneEnvironmentTelemetry).not.toHaveBeenCalled();

    await vi.waitFor(() => {
      expect(window.electronAPI.db.pruneEnvironmentTelemetry).toHaveBeenCalled();
    });
    releaseHistory();
    await fullPrune;
    expect(window.electronAPI.db.prunePositionHistory).toHaveBeenCalledTimes(1);
  });

  it('resolves when the startup prune fails', async () => {
    const warn = mockConsoleWarn();
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockImplementation(() => {
      throw new Error('db closed');
    });
    const prune = runStartupDbPrune();
    await expect(afterStartupDbPrune()).resolves.toBeUndefined();
    await expect(prune).rejects.toThrow('db closed');
    warn.restore();
  });
});
