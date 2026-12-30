import { useCallback, useEffect, useRef } from 'react';

import type {
  MeshcoreRadioWriteToken,
  MeshCoreSelfInfo,
} from '@/renderer/lib/meshcore/meshcoreHookTypes';
import {
  createMeshcoreScanDriver,
  type MeshcoreRadioParams,
} from '@/renderer/lib/radioProfileScan/meshcoreScan';
import { runSteppedProfileScan } from '@/renderer/lib/radioProfileScan/steppedScan';
import type { MeshNode } from '@/renderer/lib/types';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import { useProfileScanRunner } from './useProfileScanRunner';

export interface MeshcoreProfileScanOptions {
  selfInfo: Pick<
    MeshCoreSelfInfo,
    'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
  > | null;
  applyRadioParams: (params: MeshcoreRadioParams) => Promise<void>;
  getNodes: () => ReadonlyMap<number, MeshNode>;
  ownerKey?: string;
  recoveryKey?: string;
  captureWriteToken?: () => MeshcoreRadioWriteToken | null;
  isWriteTokenCurrent?: (token: MeshcoreRadioWriteToken) => boolean;
  applyRadioParamsWithToken?: (
    token: MeshcoreRadioWriteToken,
    params: MeshcoreRadioParams,
    expected?: MeshcoreRadioParams,
  ) => Promise<void>;
  getCurrentRadioParams?: () => Pick<
    MeshCoreSelfInfo,
    'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
  > | null;
  scanActive?: boolean;
}

export function useMeshcoreProfileScan(opts: MeshcoreProfileScanOptions) {
  const {
    start: runScan,
    cancel,
    running,
    progress,
    result,
    error,
  } = useProfileScanRunner({
    resetKey: opts.ownerKey,
    active: opts.scanActive,
  });
  const optsRef = useRef(opts);

  useEffect(() => {
    optsRef.current = opts;
  }, [opts]);

  const start = useCallback(
    (profiles: readonly RegionalRadioProfile[], dwellMs: number) =>
      runScan((signal, onProgress) => {
        const current = optsRef.current;
        const driver = createMeshcoreScanDriver({
          selfInfo: current.selfInfo,
          applyRadioParams: current.applyRadioParams,
          getNodes: current.getNodes,
          captureWriteToken: current.captureWriteToken,
          isWriteTokenCurrent: current.isWriteTokenCurrent,
          applyRadioParamsWithToken: current.applyRadioParamsWithToken,
          getCurrentRadioParams: current.getCurrentRadioParams,
          recoveryKey: current.recoveryKey,
        });
        return runSteppedProfileScan({
          profiles,
          dwellMs,
          driver,
          signal,
          onProgress,
        });
      }, optsRef.current.ownerKey ?? 'meshcore'),
    [runScan],
  );

  return { running, progress, result, error, start, cancel };
}
