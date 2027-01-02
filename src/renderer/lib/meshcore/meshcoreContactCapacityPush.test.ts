// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../i18n', () => ({
  default: {
    t: (key: string) => key,
  },
}));

vi.mock('../../components/Toast', () => ({
  pushAppToast: vi.fn(),
}));

import { pushAppToast } from '../../components/Toast';
import { upsertNodeRecord, useNodeStore } from '../../stores/nodeStore';
import { packetRouter } from '../drivers/PacketRouter';
import { isMeshcoreTableFullError } from '../meshcoreRadioErr';
import { MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS } from '../timeConstants';
import {
  applyMeshcoreContactDeletedFromRadio,
  attachMeshcoreContactCapacityPush,
  endMeshcoreOffload,
  getMeshcoreRadioMaxContacts,
  handleMeshcoreContactsFullPush,
  isMeshcoreAutoOffloadInFlight,
  isMeshcoreFirmwareContactsFullActive,
  maybeRequestMeshcoreAutoOffloadForCount,
  maybeRequestMeshcoreAutoOffloadForError,
  type MeshcoreContactsFullOffloadRunner,
  registerMeshcoreContactsFullOffloadRunner,
  requestMeshcoreAutoOffload,
  resetMeshcoreContactCapacityPushForTests,
  setMeshcoreRadioMaxContacts,
  subscribeMeshcoreContactsFullAlarmDismissed,
  tryBeginMeshcoreOffload,
  writeMeshcoreAutoOffloadWhenFull,
  writeMeshcoreContactsFullAlarmDismissed,
} from './meshcoreContactCapacityPush';

type ConfirmFull = Parameters<MeshcoreContactsFullOffloadRunner>[0];

/** Stands for a radio with 350 contacts that all leave it. */
function fullTableRunner(confirmFull: ConfirmFull): Promise<number> {
  return Promise.resolve(confirmFull(350, true) ? 350 : 0);
}

describe('meshcoreContactCapacityPush', () => {
  const identityId = 'meshcore:test';

  beforeEach(() => {
    resetMeshcoreContactCapacityPushForTests();
    writeMeshcoreAutoOffloadWhenFull(false);
    writeMeshcoreContactsFullAlarmDismissed(false);
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    vi.mocked(pushAppToast).mockClear();
    vi.mocked(window.electronAPI.db.markMeshcoreContactOffRadio).mockReset();
    vi.mocked(window.electronAPI.db.markMeshcoreContactOffRadio).mockResolvedValue({ changes: 1 });
    vi.mocked(window.electronAPI.db.offloadAllMeshcoreContacts).mockClear();
  });

  it('marks only the deleted contact off-radio and does not zero the capacity count', async () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const nodeId = 0xabcdef01;
    upsertNodeRecord(identityId, {
      nodeId,
      longName: 'Evicted',
      onRadio: true,
      publicKey,
    });

    const result = await applyMeshcoreContactDeletedFromRadio({
      identityId,
      nodeId,
      publicKey,
    });

    expect(result.markedOffRadio).toBe(true);
    expect(window.electronAPI.db.markMeshcoreContactOffRadio).toHaveBeenCalledTimes(1);
    const [identityArg, hexArg] = vi.mocked(window.electronAPI.db.markMeshcoreContactOffRadio).mock
      .calls[0];
    // Only this profile's row goes off-radio; another profile may hold the same key.
    expect(identityArg).toBe(identityId);
    expect(hexArg).toHaveLength(64);
    expect(useNodeStore.getState().nodes[identityId][nodeId].onRadio).toBe(false);
    expect(window.electronAPI.db.offloadAllMeshcoreContacts).not.toHaveBeenCalled();
  });

  it('alarms with Offload CTA when auto-offload is off', () => {
    const runner = vi.fn().mockResolvedValue(undefined);
    registerMeshcoreContactsFullOffloadRunner(runner);

    handleMeshcoreContactsFullPush(1_000);
    expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
    expect(pushAppToast).toHaveBeenCalledWith(
      'radioPanel.contactsFullAlarm',
      'error',
      20_000,
      expect.objectContaining({
        action: expect.objectContaining({ label: 'radioPanel.contactsFullAlarmAction' }),
        secondaryAction: expect.objectContaining({
          label: 'radioPanel.contactsFullAlarmDontRemind',
        }),
      }),
    );
    expect(runner).not.toHaveBeenCalled();

    handleMeshcoreContactsFullPush(1_000 + MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS - 1);
    expect(pushAppToast).toHaveBeenCalledTimes(1);
  });

  it('suppresses the contacts-full alarm when permanently dismissed', () => {
    writeMeshcoreContactsFullAlarmDismissed(true);
    const runner = vi.fn().mockResolvedValue(undefined);
    registerMeshcoreContactsFullOffloadRunner(runner);

    handleMeshcoreContactsFullPush(2_000);
    expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
    expect(pushAppToast).not.toHaveBeenCalled();
    expect(runner).not.toHaveBeenCalled();
  });

  it('notifies subscribers when toast Do not remind or settings restore the dismiss preference', () => {
    const seen: boolean[] = [];
    const unsub = subscribeMeshcoreContactsFullAlarmDismissed((value) => {
      seen.push(value);
    });
    handleMeshcoreContactsFullPush(4_000);
    const secondary = vi.mocked(pushAppToast).mock.calls[0]?.[3]?.secondaryAction;
    expect(secondary).toBeDefined();
    secondary?.onClick();
    expect(seen).toEqual([true]);
    writeMeshcoreContactsFullAlarmDismissed(false);
    expect(seen).toEqual([true, false]);
    unsub();
  });

  it('does not notify subscribers when localStorage dismiss write fails', () => {
    const seen: boolean[] = [];
    const unsub = subscribeMeshcoreContactsFullAlarmDismissed((value) => {
      seen.push(value);
    });
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    writeMeshcoreContactsFullAlarmDismissed(true);
    expect(seen).toEqual([]);
    setItem.mockRestore();
    unsub();
  });

  it('clears permanent dismiss when enabling auto-offload', async () => {
    writeMeshcoreContactsFullAlarmDismissed(true);
    writeMeshcoreAutoOffloadWhenFull(true);
    const runner = vi.fn(fullTableRunner);
    registerMeshcoreContactsFullOffloadRunner(runner);

    handleMeshcoreContactsFullPush(3_000);
    expect(pushAppToast).toHaveBeenCalledWith(
      'radioPanel.contactsFullAutoOffloadStarted',
      'warning',
      6000,
    );
    await vi.waitFor(() => {
      expect(runner).toHaveBeenCalledTimes(1);
    });
  });

  it('auto-offloads when preference is enabled', async () => {
    writeMeshcoreAutoOffloadWhenFull(true);
    const runner = vi.fn(fullTableRunner);
    registerMeshcoreContactsFullOffloadRunner(runner);

    handleMeshcoreContactsFullPush(5_000);
    expect(pushAppToast).toHaveBeenCalledWith(
      'radioPanel.contactsFullAutoOffloadStarted',
      'warning',
      6000,
    );
    await vi.waitFor(() => {
      expect(runner).toHaveBeenCalledTimes(1);
    });
  });

  it('debounces auto-offload toasts and runner while cooldown is active', async () => {
    writeMeshcoreAutoOffloadWhenFull(true);
    const runner = vi.fn(async (confirmFull: ConfirmFull) => {
      await fullTableRunner(confirmFull);
      throw new Error('offload failed');
    });
    registerMeshcoreContactsFullOffloadRunner(runner);

    handleMeshcoreContactsFullPush(10_000);
    await vi.waitFor(() => {
      expect(runner).toHaveBeenCalledTimes(1);
      expect(pushAppToast).toHaveBeenCalledTimes(2);
    });

    handleMeshcoreContactsFullPush(10_000 + MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS - 1);
    expect(pushAppToast).toHaveBeenCalledTimes(2);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it.each(['firmware_full', 'count_threshold', 'table_full_error', 'overwrite_eviction'] as const)(
    'runs the offload runner for reason %s when auto-offload is on',
    async (reason) => {
      writeMeshcoreAutoOffloadWhenFull(true);
      const runner = vi.fn().mockResolvedValue(undefined);
      registerMeshcoreContactsFullOffloadRunner(runner);

      requestMeshcoreAutoOffload(reason, 1_000);
      await vi.waitFor(() => {
        expect(runner).toHaveBeenCalledTimes(1);
      });
    },
  );

  it.each([
    // Table size known: every signal needs a (nearly) full table.
    { reason: 'table_full_error', max: 350, count: 33, full: false },
    { reason: 'firmware_full', max: 350, count: 33, full: false },
    { reason: 'overwrite_eviction', max: 350, count: 33, full: false },
    { reason: 'table_full_error', max: 350, count: 339, full: false },
    { reason: 'table_full_error', max: 350, count: 340, full: true },
    { reason: 'table_full_error', max: 100, count: 95, full: true },
    // Size not reported, or the 510 ceiling: only the pushes of a full table count by themselves.
    { reason: 'firmware_full', max: null, count: 100, full: true },
    { reason: 'overwrite_eviction', max: null, count: 100, full: true },
    { reason: 'table_full_error', max: null, count: 33, full: false },
    { reason: 'firmware_full', max: 510, count: 400, full: true },
    { reason: 'table_full_error', max: 510, count: 400, full: false },
    { reason: 'table_full_error', max: 510, count: 1000, full: true },
  ] as const)(
    'takes $count contacts of $max for full=$full after $reason',
    async ({ reason, max, count, full }) => {
      writeMeshcoreAutoOffloadWhenFull(true);
      setMeshcoreRadioMaxContacts(max);
      const answers: boolean[] = [];
      registerMeshcoreContactsFullOffloadRunner((confirmFull) => {
        answers.push(confirmFull(count, true));
        return Promise.resolve(undefined);
      });

      requestMeshcoreAutoOffload(reason, 1_000);
      await vi.waitFor(() => {
        expect(isMeshcoreAutoOffloadInFlight()).toBe(false);
      });

      expect(answers).toEqual([full]);
      // "Starting auto-offload" is only said when it starts.
      expect(pushAppToast).toHaveBeenCalledTimes(full ? 1 : 0);
    },
  );

  it.each([
    { title: 'says so when the table was not full', removed: undefined, toasts: 2 },
    { title: 'leaves the result to the runner otherwise', removed: 12, toasts: 1 },
  ])('Offload in the alarm $title', async ({ removed, toasts }) => {
    setMeshcoreRadioMaxContacts(350);
    registerMeshcoreContactsFullOffloadRunner(() => Promise.resolve(removed));
    handleMeshcoreContactsFullPush(1_000);

    vi.mocked(pushAppToast).mock.calls[0]?.[3]?.action?.onClick();
    await vi.waitFor(() => {
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(false);
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(pushAppToast).toHaveBeenCalledTimes(toasts);
  });

  describe('after an incomplete contact list', () => {
    /** Stands for a radio that says it is full and lists only `count` contacts. */
    const runnerWith = (count: number) =>
      vi.fn((confirmFull: ConfirmFull) =>
        Promise.resolve(confirmFull(count, false) ? count : undefined),
      );

    it('keeps the full flag and says nothing, also when no list is ever complete', async () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      setMeshcoreRadioMaxContacts(350);
      const runner = runnerWith(33);
      registerMeshcoreContactsFullOffloadRunner(runner);

      const minute = MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS;
      for (const now of [minute, minute + 1, 2 * minute - 1, 2 * minute]) {
        requestMeshcoreAutoOffload('table_full_error', now);
        await vi.waitFor(() => {
          expect(isMeshcoreAutoOffloadInFlight()).toBe(false);
        });
      }

      // The radio is asked once a minute at most.
      expect(runner).toHaveBeenCalledTimes(2);
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
      expect(pushAppToast).not.toHaveBeenCalled();
    });

    it('offloads when the listed contacts alone fill the table', async () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      setMeshcoreRadioMaxContacts(350);
      registerMeshcoreContactsFullOffloadRunner(runnerWith(340));

      requestMeshcoreAutoOffload('table_full_error', 1_000);

      await vi.waitFor(() => {
        expect(isMeshcoreFirmwareContactsFullActive()).toBe(false);
      });
    });

    it('answers Offload in the alarm with a failure', async () => {
      setMeshcoreRadioMaxContacts(350);
      registerMeshcoreContactsFullOffloadRunner(runnerWith(33));
      handleMeshcoreContactsFullPush(1_000);

      vi.mocked(pushAppToast).mock.calls[0]?.[3]?.action?.onClick();

      await vi.waitFor(() => {
        expect(pushAppToast).toHaveBeenCalledTimes(2);
      });
      expect(pushAppToast).toHaveBeenLastCalledWith('radioPanel.failedOffloadContacts', 'error');
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
    });
  });

  it('does not start a second offload while one is in flight', async () => {
    writeMeshcoreAutoOffloadWhenFull(true);
    let finish: () => void = () => {};
    const runner = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => {
            resolve(undefined);
          };
        }),
    );
    registerMeshcoreContactsFullOffloadRunner(runner);

    requestMeshcoreAutoOffload('count_threshold', 1_000);
    requestMeshcoreAutoOffload(
      'overwrite_eviction',
      1_000 + MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS + 1,
    );
    expect(runner).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => {
      expect(runner).toHaveBeenCalledTimes(1);
    });
  });

  it('stays silent for count/eviction signals when auto-offload is off', () => {
    const runner = vi.fn().mockResolvedValue(undefined);
    registerMeshcoreContactsFullOffloadRunner(runner);

    requestMeshcoreAutoOffload('count_threshold', 1_000);
    requestMeshcoreAutoOffload('overwrite_eviction', 2_000);
    expect(runner).not.toHaveBeenCalled();
    expect(pushAppToast).not.toHaveBeenCalled();
  });

  it('alarms with Offload CTA for a table-full error when auto-offload is off', () => {
    registerMeshcoreContactsFullOffloadRunner(vi.fn().mockResolvedValue(undefined));

    expect(maybeRequestMeshcoreAutoOffloadForError({ errCode: 3 }, 1_000)).toBe(true);
    expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
    expect(pushAppToast).toHaveBeenCalledWith(
      'radioPanel.contactsFullAlarm',
      'error',
      20_000,
      expect.anything(),
    );
  });

  it('detects only ERR_CODE_TABLE_FULL errors', () => {
    expect(isMeshcoreTableFullError({ errCode: 3 })).toBe(true);
    expect(isMeshcoreTableFullError({ errCode: 2 })).toBe(false);
    expect(isMeshcoreTableFullError(undefined)).toBe(false);
    expect(isMeshcoreTableFullError(new Error('table full'))).toBe(false);
    expect(maybeRequestMeshcoreAutoOffloadForError({ errCode: 4 })).toBe(false);
  });

  describe('count trigger', () => {
    it('skips count thresholds until setMeshcoreRadioMaxContacts establishes the max', () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      const runner = vi.fn().mockResolvedValue(undefined);
      registerMeshcoreContactsFullOffloadRunner(runner);

      expect(maybeRequestMeshcoreAutoOffloadForCount(340, 1_000)).toBe(false);
      expect(runner).not.toHaveBeenCalled();

      setMeshcoreRadioMaxContacts(350);
      expect(maybeRequestMeshcoreAutoOffloadForCount(339, 2_000)).toBe(false);
      expect(maybeRequestMeshcoreAutoOffloadForCount(340, 2_000)).toBe(true);
    });

    it('fires at radio max minus the margin once the max is known (350 → 340)', async () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      const runner = vi.fn().mockResolvedValue(undefined);
      registerMeshcoreContactsFullOffloadRunner(runner);
      setMeshcoreRadioMaxContacts(350);

      expect(maybeRequestMeshcoreAutoOffloadForCount(339, 1_000)).toBe(false);
      expect(maybeRequestMeshcoreAutoOffloadForCount(340, 1_000)).toBe(true);
      await vi.waitFor(() => {
        expect(runner).toHaveBeenCalledTimes(1);
      });
    });

    it('uses the radio-reported table size', () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      registerMeshcoreContactsFullOffloadRunner(vi.fn().mockResolvedValue(undefined));
      setMeshcoreRadioMaxContacts(100);
      expect(getMeshcoreRadioMaxContacts()).toBe(100);

      expect(maybeRequestMeshcoreAutoOffloadForCount(89, 1_000)).toBe(false);
      expect(maybeRequestMeshcoreAutoOffloadForCount(90, 1_000)).toBe(true);
    });

    it('skips count thresholds when DEVICE_INFO reports the 510 protocol ceiling', () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      const runner = vi.fn().mockResolvedValue(undefined);
      registerMeshcoreContactsFullOffloadRunner(runner);
      setMeshcoreRadioMaxContacts(510);

      expect(maybeRequestMeshcoreAutoOffloadForCount(500, 1_000)).toBe(false);
      expect(maybeRequestMeshcoreAutoOffloadForCount(510, 1_000)).toBe(false);
      expect(runner).not.toHaveBeenCalled();
      expect(pushAppToast).not.toHaveBeenCalled();
    });

    it('still handles TABLE_FULL when max is the protocol ceiling', () => {
      writeMeshcoreAutoOffloadWhenFull(false);
      setMeshcoreRadioMaxContacts(510);
      registerMeshcoreContactsFullOffloadRunner(vi.fn().mockResolvedValue(undefined));

      expect(maybeRequestMeshcoreAutoOffloadForError({ errCode: 3 }, 1_000)).toBe(true);
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
      expect(pushAppToast).toHaveBeenCalledWith(
        'radioPanel.contactsFullAlarm',
        'error',
        20_000,
        expect.anything(),
      );
    });

    it('still handles firmware CONTACTS_FULL when max is the protocol ceiling', () => {
      writeMeshcoreAutoOffloadWhenFull(false);
      setMeshcoreRadioMaxContacts(510);
      registerMeshcoreContactsFullOffloadRunner(vi.fn().mockResolvedValue(undefined));

      handleMeshcoreContactsFullPush(1_000);
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
      expect(pushAppToast).toHaveBeenCalledWith(
        'radioPanel.contactsFullAlarm',
        'error',
        20_000,
        expect.anything(),
      );
    });

    it('does nothing when auto-offload is off', () => {
      const runner = vi.fn().mockResolvedValue(undefined);
      registerMeshcoreContactsFullOffloadRunner(runner);
      expect(maybeRequestMeshcoreAutoOffloadForCount(350, 1_000)).toBe(false);
      expect(runner).not.toHaveBeenCalled();
    });

    it('ignores invalid radio max values', () => {
      setMeshcoreRadioMaxContacts(0);
      expect(getMeshcoreRadioMaxContacts()).toBe(350);
      setMeshcoreRadioMaxContacts(null);
      expect(getMeshcoreRadioMaxContacts()).toBe(350);
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'keeps the alarm debounce and firmware-full latch when auto-offload removes nothing on %s',
    async () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      setMeshcoreRadioMaxContacts(510);
      const runner = vi.fn().mockResolvedValue(0);
      registerMeshcoreContactsFullOffloadRunner(runner);

      requestMeshcoreAutoOffload('firmware_full', 1_000);
      await vi.waitFor(() => {
        expect(runner).toHaveBeenCalledTimes(1);
      });
      expect(isMeshcoreAutoOffloadInFlight()).toBe(false);
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);

      requestMeshcoreAutoOffload('firmware_full', 1_001);
      expect(runner).toHaveBeenCalledTimes(1);
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'clears the alarm debounce after auto-offload removes contacts on %s',
    async () => {
      writeMeshcoreAutoOffloadWhenFull(true);
      const runner = vi.fn().mockResolvedValue(2);
      registerMeshcoreContactsFullOffloadRunner(runner);

      requestMeshcoreAutoOffload('count_threshold', 1_000);
      await vi.waitFor(() => {
        expect(runner).toHaveBeenCalledTimes(1);
      });

      requestMeshcoreAutoOffload('count_threshold', 1_001);
      await vi.waitFor(() => {
        expect(runner).toHaveBeenCalledTimes(2);
      });
    },
  );

  it('shares the offload lock with a manual begin', async () => {
    writeMeshcoreAutoOffloadWhenFull(true);
    const runner = vi.fn().mockResolvedValue(1);
    registerMeshcoreContactsFullOffloadRunner(runner);
    expect(tryBeginMeshcoreOffload()).toBe(true);
    expect(isMeshcoreAutoOffloadInFlight()).toBe(true);

    requestMeshcoreAutoOffload('firmware_full', 1_000);
    expect(runner).not.toHaveBeenCalled();

    endMeshcoreOffload();
    requestMeshcoreAutoOffload('firmware_full', 1_000);
    await vi.waitFor(() => {
      expect(runner).toHaveBeenCalledTimes(1);
    });
  });

  it('0x8F contact-deleted (overwrite eviction) triggers auto-offload when enabled', async () => {
    writeMeshcoreAutoOffloadWhenFull(true);
    const runner = vi.fn().mockResolvedValue(undefined);
    registerMeshcoreContactsFullOffloadRunner(runner);
    const detach = attachMeshcoreContactCapacityPush(identityId);
    try {
      packetRouter.dispatch(
        {
          type: 'meshcore_contact_deleted',
          payload: { nodeId: 0x01020304, publicKey: new Uint8Array(32).fill(7) },
        },
        identityId,
      );
      await vi.waitFor(() => {
        expect(runner).toHaveBeenCalledTimes(1);
      });
    } finally {
      detach();
    }
  });
});
