import { useCallback, useEffect, useRef } from 'react';

import {
  createReticulumScanDriver,
  type ReticulumProxyGet,
  type ReticulumProxyPut,
  type ReticulumScanActivate,
} from '@/renderer/lib/radioProfileScan/reticulumScan';
import { runSteppedProfileScan } from '@/renderer/lib/radioProfileScan/steppedScan';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import { useProfileScanRunner } from './useProfileScanRunner';

export interface ReticulumProfileScanOptions {
  proxyGet: ReticulumProxyGet;
  proxyPut: ReticulumProxyPut;
  activate: ReticulumScanActivate;
  resetKey?: string;
  scanActive?: boolean;
}

export function useReticulumProfileScan({
  proxyGet,
  proxyPut,
  activate,
  resetKey,
  scanActive,
}: ReticulumProfileScanOptions) {
  const {
    start: runScan,
    cancel,
    running,
    progress,
    result,
    error,
  } = useProfileScanRunner({ resetKey, active: scanActive });
  const optsRef = useRef({ proxyGet, proxyPut, activate });

  useEffect(() => {
    optsRef.current = { proxyGet, proxyPut, activate };
  }, [proxyGet, proxyPut, activate]);

  const start = useCallback(
    (interfaceId: string, profiles: readonly RegionalRadioProfile[], dwellMs: number) =>
      runScan((signal, onProgress) => {
        const current = optsRef.current;
        const driver = createReticulumScanDriver({
          interfaceId,
          proxyGet: current.proxyGet,
          proxyPut: current.proxyPut,
          activate: current.activate,
        });
        return runSteppedProfileScan({
          profiles,
          dwellMs,
          driver,
          signal,
          onProgress,
        });
      }, `reticulum:${interfaceId}`),
    [runScan],
  );

  return { running, progress, result, error, start, cancel };
}
