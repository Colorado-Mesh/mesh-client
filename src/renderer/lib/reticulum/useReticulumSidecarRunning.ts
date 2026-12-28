import { useEffect, useState } from 'react';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type { ReticulumSidecarStatus } from '@/shared/reticulum-types';

/** Lightweight read-only subscription to whether the Reticulum sidecar process is running. */
export function useReticulumSidecarRunning(): boolean {
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let disposed = false;
    const apply = (status: Pick<ReticulumSidecarStatus, 'running'> | null | undefined) => {
      if (!disposed) setRunning(status?.running === true);
    };
    const refresh = () => {
      void window.electronAPI.reticulum
        .getStatus()
        .then(apply)
        .catch((e: unknown) => {
          console.debug('[useReticulumSidecarRunning] getStatus ' + errLikeToLogString(e));
          apply(null);
        });
    };
    const off = window.electronAPI.reticulum.onStatus((status) => {
      apply(status);
    });
    refresh();
    return () => {
      disposed = true;
      off();
    };
  }, []);

  return running;
}
