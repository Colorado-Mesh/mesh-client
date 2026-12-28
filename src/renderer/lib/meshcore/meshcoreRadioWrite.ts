import { normalizeMeshCoreError } from '../../hooks/meshcore/meshcoreHookPreamble';
import { errLikeToLogString } from '../errLikeToLogString';
import type {
  MeshCoreConnection,
  MeshcoreRadioWriteToken,
  MeshCoreSelfInfo,
} from './meshcoreHookTypes';

export interface MeshcoreRadioParamsWrite {
  freq: number;
  bw: number;
  sf: number;
  cr: number;
  txPower: number;
}

export interface MeshcoreRadioWriteBindings {
  connRef: { current: MeshCoreConnection | null };
  setupGenerationRef: { current: number };
  selfInfoRef: { current: MeshCoreSelfInfo | null };
  setSelfInfo: (updater: (prev: MeshCoreSelfInfo | null) => MeshCoreSelfInfo | null) => void;
}

export function createMeshcoreRadioWriteToken(
  conn: MeshCoreConnection | null,
  setupGeneration: number,
): MeshcoreRadioWriteToken | null {
  return conn ? { connection: conn, setupGeneration } : null;
}

export function readMeshcoreRadioParams(
  selfInfo: MeshCoreSelfInfo | null,
): Pick<MeshCoreSelfInfo, 'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'> | null {
  if (!selfInfo) return null;
  return {
    radioFreq: selfInfo.radioFreq,
    radioBw: selfInfo.radioBw,
    radioSf: selfInfo.radioSf,
    radioCr: selfInfo.radioCr,
    txPower: selfInfo.txPower,
  };
}

export async function applyMeshcoreRadioParamsWithToken(
  token: MeshcoreRadioWriteToken,
  p: MeshcoreRadioParamsWrite,
  bindings: MeshcoreRadioWriteBindings,
): Promise<void> {
  const conn = token.connection as MeshCoreConnection;
  const assertOwnedConnection = (): void => {
    if (
      bindings.connRef.current !== conn ||
      bindings.setupGenerationRef.current !== token.setupGeneration
    ) {
      throw new Error('MeshCore radio connection changed; aborting radio settings write');
    }
  };
  assertOwnedConnection();
  try {
    // MeshCore protocol: freq as UInt32 in kHz (910525 = 910.525 MHz), bw in Hz.
    const freqKhz = Math.round(p.freq / 1000);
    await conn.setRadioParams(freqKhz, p.bw, p.sf, p.cr);
  } catch (e) {
    console.error('mcL1263 [useMeshcoreRuntime] setRadioParams threw: ' + errLikeToLogString(e));
    throw normalizeMeshCoreError(
      e,
      'Failed to apply radio settings. The device may not support changing radio parameters over this connection.',
    );
  }
  assertOwnedConnection();
  const modemRadio = {
    radioFreq: p.freq,
    radioBw: p.bw,
    radioSf: p.sf,
    radioCr: p.cr,
  };
  if (bindings.selfInfoRef.current) {
    bindings.selfInfoRef.current = { ...bindings.selfInfoRef.current, ...modemRadio };
  }
  bindings.setSelfInfo((prev) => (prev ? { ...prev, ...modemRadio } : prev));
  try {
    await conn.setTxPower(p.txPower);
  } catch (e) {
    console.error('mcL1264 [useMeshcoreRuntime] setTxPower threw: ' + errLikeToLogString(e));
    throw normalizeMeshCoreError(
      e,
      'Failed to set TX power. The device may not support changing it over this connection.',
    );
  }
  assertOwnedConnection();
  if (bindings.selfInfoRef.current) {
    bindings.selfInfoRef.current = { ...bindings.selfInfoRef.current, txPower: p.txPower };
  }
  bindings.setSelfInfo((prev) => (prev ? { ...prev, txPower: p.txPower } : prev));
}
