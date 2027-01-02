/* eslint-disable react-hooks/set-state-in-effect */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getIdentityIdForProtocolClear } from '../lib/identityByProtocol';
import {
  clearMeshcoreFirmwareContactsFullLatch,
  endMeshcoreOffload,
  getMeshcoreRadioMaxContacts,
  isMeshcoreAutoOffloadInFlight,
  isMeshcoreFirmwareContactsFullActive,
  subscribeMeshcoreContactCountRefresh,
  subscribeMeshcoreFirmwareContactsFull,
  subscribeMeshcoreRadioMaxContacts,
  tryBeginMeshcoreOffload,
} from '../lib/meshcore/meshcoreContactCapacityPush';
import {
  isMeshcoreOffloadAbortError,
  MeshcoreOffloadAbortedError,
  meshcoreOffloadAbortRemovedCount,
  type MeshcoreOffloadFromRadioOptions,
  type MeshcoreOffloadProgress,
  throwIfMeshcoreOffloadAborted,
} from '../lib/meshcoreOffload';
import {
  meshcoreContactThresholds,
  meshcoreReportedMaxContactsIsProtocolCeiling,
} from '../lib/meshcoreUtils';

export type MeshcoreContactCapacityLevel = 'unknown' | 'normal' | 'warning' | 'critical';

export interface MeshcoreContactCapacitySummary {
  count: number | null;
  max: number;
  level: MeshcoreContactCapacityLevel;
  isWarning: boolean;
  isCritical: boolean;
}

interface OffloadMeshcoreContactsResult {
  offloadedFromRadioCount: number | null;
  offloadedCount: number;
  reconciledCount: number | null;
  refreshFailed: boolean;
}

export type OffloadContactsFromRadioFn = (
  options?: MeshcoreOffloadFromRadioOptions,
) => Promise<number>;

/** Exported for unit tests of protocol-ceiling capacity behaviour. */
export function summarizeMeshcoreContactCapacity(
  count: number | null,
  firmwareFull: boolean,
  radioMax: number,
): MeshcoreContactCapacitySummary {
  const { max, warning, critical } = meshcoreContactThresholds(radioMax);
  if (firmwareFull) {
    return { count, max, level: 'critical', isWarning: true, isCritical: true };
  }
  // DEVICE_INFO max of 510 is a protocol ceiling, not a reliable table size — skip count levels.
  if (meshcoreReportedMaxContactsIsProtocolCeiling(max)) {
    if (count === null) {
      return { count, max, level: 'unknown', isWarning: false, isCritical: false };
    }
    return { count, max, level: 'normal', isWarning: false, isCritical: false };
  }
  if (count === null) {
    return { count, max, level: 'unknown', isWarning: false, isCritical: false };
  }
  if (count >= critical) {
    return { count, max, level: 'critical', isWarning: true, isCritical: true };
  }
  if (count >= warning) {
    return { count, max, level: 'warning', isWarning: true, isCritical: false };
  }
  return { count, max, level: 'normal', isWarning: false, isCritical: false };
}

export interface UseMeshcoreContactCapacityOptions {
  enabled?: boolean;
}

export function useMeshcoreContactCapacity(options: UseMeshcoreContactCapacityOptions = {}) {
  const { enabled = true } = options;
  const [contactCount, setContactCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [offloadProgress, setOffloadProgress] = useState<MeshcoreOffloadProgress | null>(null);
  const [firmwareContactsFull, setFirmwareContactsFull] = useState(() =>
    isMeshcoreFirmwareContactsFullActive(),
  );
  const [radioMaxContacts, setRadioMaxContacts] = useState(() => getMeshcoreRadioMaxContacts());
  const offloadAbortRef = useRef<AbortController | null>(null);
  const removedFromRadioRef = useRef(0);

  const refreshCount = useCallback(async (opts?: { preserveOnError?: boolean }) => {
    const preserveOnError = opts?.preserveOnError ?? false;
    try {
      // The MeshCore tab's profile: other profiles' rows belong to other radios' tables.
      const count = await window.electronAPI.db.getMeshcoreContactCount(
        getIdentityIdForProtocolClear('meshcore'),
      );
      setContactCount(count);
      return count;
    } catch (e) {
      if (!preserveOnError) {
        setContactCount(null);
      }
      console.warn(
        'mcL0756 [useMeshcoreContactCapacity] getMeshcoreContactCount error:',
        e instanceof Error ? e.message : String(e),
      );
      return null;
    }
  }, []);

  const cancelOffload = useCallback(() => {
    offloadAbortRef.current?.abort();
  }, []);

  const offloadAndReconcile = useCallback(
    async (
      refreshContacts?: () => Promise<void>,
      offloadFromRadio?: OffloadContactsFromRadioFn,
    ): Promise<OffloadMeshcoreContactsResult> => {
      if (isMeshcoreAutoOffloadInFlight() || !tryBeginMeshcoreOffload()) {
        throw new Error('meshcore offload already in progress');
      }
      offloadAbortRef.current?.abort();
      const controller = new AbortController();
      offloadAbortRef.current = controller;
      const { signal } = controller;
      // Bind the reconcile to the profile shown when the offload started.
      const dbIdentityId = getIdentityIdForProtocolClear('meshcore');

      setLoading(true);
      setOffloadProgress(null);
      removedFromRadioRef.current = 0;
      let radioOffloadStarted = false;
      let offloadedFromRadioCount: number | null = null;

      try {
        if (offloadFromRadio) {
          radioOffloadStarted = true;
          offloadedFromRadioCount = await offloadFromRadio({
            signal,
            onProgress: (progress) => {
              setOffloadProgress(progress);
              if (progress.phase === 'removing') {
                removedFromRadioRef.current = progress.current;
              }
            },
          });
          removedFromRadioRef.current = offloadedFromRadioCount;
        }

        throwIfMeshcoreOffloadAborted(signal, removedFromRadioRef.current);

        setOffloadProgress({ phase: 'reconciling', current: 0, total: 0 });
        // The radio offload already marked the contacts that left. Marking all would also mark
        // the ones the radio refused.
        const offloadedCount =
          offloadedFromRadioCount ??
          (await window.electronAPI.db.offloadAllMeshcoreContacts(dbIdentityId));

        throwIfMeshcoreOffloadAborted(signal, removedFromRadioRef.current);

        let refreshFailed = false;
        if (refreshContacts) {
          try {
            await refreshContacts();
          } catch (e) {
            if (isMeshcoreOffloadAbortError(e)) {
              throw e;
            }
            refreshFailed = true;
            console.warn(
              'mcL0757 [useMeshcoreContactCapacity] refreshContacts after offload failed:',
              e instanceof Error ? e.message : String(e),
            );
          }
        }

        throwIfMeshcoreOffloadAborted(signal, removedFromRadioRef.current);

        const reconciledCount = await refreshCount({ preserveOnError: true });
        const radioMax = getMeshcoreRadioMaxContacts();
        const capacityAvailable =
          reconciledCount != null && reconciledCount < meshcoreContactThresholds(radioMax).critical;
        // Zero radio removals with a still-full table must keep the firmware-full latch.
        if (capacityAvailable || (offloadedFromRadioCount ?? 0) > 0) {
          clearMeshcoreFirmwareContactsFullLatch();
        }
        return { offloadedFromRadioCount, offloadedCount, reconciledCount, refreshFailed };
      } catch (e) {
        if (isMeshcoreOffloadAbortError(e)) {
          if (radioOffloadStarted && refreshContacts) {
            try {
              await refreshContacts();
            } catch (refreshErr) {
              console.warn(
                'mcL0758 [useMeshcoreContactCapacity] refreshContacts after offload cancel failed:',
                refreshErr instanceof Error ? refreshErr.message : String(refreshErr),
              );
            }
          }
          await refreshCount({ preserveOnError: true });
          const removedFromRadio = Math.max(
            meshcoreOffloadAbortRemovedCount(e),
            removedFromRadioRef.current,
          );
          throw new MeshcoreOffloadAbortedError(removedFromRadio);
        }
        throw e;
      } finally {
        if (offloadAbortRef.current === controller) {
          offloadAbortRef.current = null;
        }
        setLoading(false);
        setOffloadProgress(null);
        endMeshcoreOffload();
      }
    },
    [refreshCount],
  );

  useEffect(() => {
    if (!enabled) return;
    void refreshCount();
  }, [enabled, refreshCount]);

  useEffect(() => {
    return subscribeMeshcoreFirmwareContactsFull(() => {
      setFirmwareContactsFull(isMeshcoreFirmwareContactsFullActive());
    });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return subscribeMeshcoreContactCountRefresh(() => {
      void refreshCount({ preserveOnError: true });
    });
  }, [enabled, refreshCount]);

  useEffect(() => {
    return subscribeMeshcoreRadioMaxContacts(() => {
      setRadioMaxContacts(getMeshcoreRadioMaxContacts());
    });
  }, []);

  const summary = useMemo(
    () => summarizeMeshcoreContactCapacity(contactCount, firmwareContactsFull, radioMaxContacts),
    [contactCount, firmwareContactsFull, radioMaxContacts],
  );

  return {
    contactCount,
    loading,
    offloadProgress,
    cancelOffload,
    refreshCount,
    offloadAndReconcile,
    summary,
  };
}
