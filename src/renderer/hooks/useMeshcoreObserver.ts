import { useEffect } from 'react';

import { errLikeToLogString } from '../lib/errLikeToLogString';
import {
  isMeshcoreObserverEnabled,
  MESHCORE_OBSERVER_CHANGED_EVENT,
  meshcoreObserverProfileIdFromEvent,
} from '../lib/meshcoreObserverFlags';
import {
  type MeshcoreObserverRadioView,
  useMeshcoreObserverStore,
} from '../stores/meshcoreObserverStore';

export interface MeshcoreObserverRuntime {
  state: Pick<MeshcoreObserverRadioView, 'status' | 'firmwareVersion' | 'manufacturerModel'>;
  selfInfo: MeshcoreObserverRadioView['selfInfo'];
  meshcoreLocalStats: MeshcoreObserverRadioView['localStats'];
  isRadioLinkClosed: MeshcoreObserverRadioView['isLinkClosed'];
}

/**
 * Keep the connected MeshCore radio available to the observer, and start the observer when it is
 * (or gets) turned on. Mount once, in App. Off by default, and then nothing more is loaded.
 */
export function useMeshcoreObserver(runtime: MeshcoreObserverRuntime): void {
  const { selfInfo, meshcoreLocalStats: localStats, isRadioLinkClosed: isLinkClosed } = runtime;
  const { status, firmwareVersion, manufacturerModel } = runtime.state;

  useEffect(() => {
    useMeshcoreObserverStore.setState({
      radio: { status, selfInfo, firmwareVersion, manufacturerModel, localStats, isLinkClosed },
    });
  }, [status, selfInfo, firmwareVersion, manufacturerModel, localStats, isLinkClosed]);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let state: 'idle' | 'loading' | 'started' | 'unmounted' = 'idle';
    const startWhenEnabled = (event?: Event) => {
      if (state !== 'idle' || !isMeshcoreObserverEnabled()) return;
      const profileId = event ? meshcoreObserverProfileIdFromEvent(event) : undefined;
      state = 'loading';
      void import('../lib/meshcoreObserverEngine')
        .then(({ startMeshcoreObserver }) => {
          if (state === 'unmounted') return;
          state = 'started';
          stop = startMeshcoreObserver(profileId);
        })
        .catch((e: unknown) => {
          if (state === 'loading') state = 'idle';
          console.warn('mcL1665 [useMeshcoreObserver] load failed ' + errLikeToLogString(e));
        });
    };
    startWhenEnabled();
    window.addEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, startWhenEnabled);
    return () => {
      state = 'unmounted';
      window.removeEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, startWhenEnabled);
      stop?.();
    };
  }, []);
}
