import { create } from 'zustand';

import type { MeshCoreSelfInfo } from '../lib/meshcore/meshcoreHookTypes';
import type { MeshcoreMqttConnectFailure } from '../lib/meshcoreMqttConnect';
import type { MeshcoreObserverAnalyzerId } from '../lib/meshcoreObserverSettings';
import type { ConnectionStatus, MeshCoreLocalStats } from '../lib/types';

/** What the observer reads about the connected radio. */
export interface MeshcoreObserverRadioView {
  status: ConnectionStatus;
  selfInfo:
    | (Pick<MeshCoreSelfInfo, 'publicKey'> &
        Partial<Pick<MeshCoreSelfInfo, 'name' | 'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr'>>)
    | null;
  firmwareVersion?: string;
  manufacturerModel?: string;
  localStats: MeshCoreLocalStats | null;
  /** True for a companion that closed its TCP link; the app may still show it as configured. */
  isLinkClosed: () => boolean;
}

/**
 * `off`: switched off. `setup`: area or analyzer missing. `radio`: no MeshCore radio connected.
 * `key`: the radio has not shared the key that signs the login. `running`: observing.
 */
export type MeshcoreObserverPhase = 'off' | 'setup' | 'radio' | 'key' | 'running';

interface MeshcoreObserverStoreState {
  radio: MeshcoreObserverRadioView | null;
  phase: MeshcoreObserverPhase;
  /** Why an analyzer is not connected, until it is. */
  failures: Partial<Record<MeshcoreObserverAnalyzerId, MeshcoreMqttConnectFailure>>;
}

const INITIAL: MeshcoreObserverStoreState = { radio: null, phase: 'off', failures: {} };

export const useMeshcoreObserverStore = create<MeshcoreObserverStoreState>()(() => INITIAL);

/** @internal */
export function resetMeshcoreObserverStoreForTests(): void {
  useMeshcoreObserverStore.setState(INITIAL, true);
}
