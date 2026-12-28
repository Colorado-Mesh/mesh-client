import { useCallback, useEffect, useRef } from 'react';

import {
  createReticulumScanDriver,
  type ReticulumProxyGet,
  type ReticulumProxyPut,
} from '@/renderer/lib/radioProfileScan/reticulumScan';
import { runSteppedProfileScan } from '@/renderer/lib/radioProfileScan/steppedScan';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import { useProfileScanRunner } from './useProfileScanRunner';

export interface ReticulumProfileScanOptions {
  proxyGet: ReticulumProxyGet;
  proxyPut: ReticulumProxyPut;
}

export function useReticulumProfileScan({ proxyGet, proxyPut }: ReticulumProfileScanOptions) {
  const { start: runScan, cancel, running, progress, result, error } = useProfileScanRunner();
  const optsRef = useRef({ proxyGet, proxyPut });

  useEffect(() => {
    optsRef.current = { proxyGet, proxyPut };
  }, [proxyGet, proxyPut]);

  const start = useCallback(
    (interfaceId: string, profiles: readonly RegionalRadioProfile[], dwellMs: number) =>
      runScan((signal, onProgress) => {
        const current = optsRef.current;
        const driver = createReticulumScanDriver({
          interfaceId,
          proxyGet: current.proxyGet,
          proxyPut: current.proxyPut,
        });
        return runSteppedProfileScan({
          profiles,
          dwellMs,
          driver,
          signal,
          onProgress,
        });
      }),
    [runScan],
  );

  return { running, progress, result, error, start, cancel };
}
