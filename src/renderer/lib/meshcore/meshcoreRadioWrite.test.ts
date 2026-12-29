import { describe, expect, it, vi } from 'vitest';

import type { MeshCoreConnection, MeshCoreSelfInfo } from './meshcoreHookTypes';
import {
  applyMeshcoreRadioParamsWithToken,
  createMeshcoreRadioWriteToken,
  type MeshcoreRadioParamsWrite,
} from './meshcoreRadioWrite';

const original: MeshcoreRadioParamsWrite = {
  freq: 915_000_000,
  bw: 250_000,
  sf: 10,
  cr: 5,
  txPower: 17,
};

const operator: MeshcoreRadioParamsWrite = {
  freq: 920_000_000,
  bw: 125_000,
  sf: 9,
  cr: 5,
  txPower: 14,
};

function makeBindings() {
  const connRef = { current: null as MeshCoreConnection | null };
  const setupGenerationRef = { current: 3 };
  const selfInfoRef = {
    current: {
      radioFreq: original.freq,
      radioBw: original.bw,
      radioSf: original.sf,
      radioCr: original.cr,
      txPower: original.txPower,
    } as MeshCoreSelfInfo,
  };
  const setSelfInfo = vi.fn(
    (updater: (prev: MeshCoreSelfInfo | null) => MeshCoreSelfInfo | null) => {
      selfInfoRef.current = updater(selfInfoRef.current)!;
    },
  );
  return { connRef, setupGenerationRef, selfInfoRef, setSelfInfo };
}

describe('MeshCore radio writes', () => {
  it('rejects a scan write when an operator write won the race', async () => {
    let resolveOperator!: () => void;
    const setRadioParams = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveOperator = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const conn = {
      setRadioParams,
      setTxPower: vi.fn().mockResolvedValue(undefined),
    } as unknown as MeshCoreConnection;
    const bindings = makeBindings();
    bindings.connRef.current = conn;
    const token = createMeshcoreRadioWriteToken(conn, 3);
    expect(token).not.toBeNull();
    if (!token) return;

    const operatorPromise = applyMeshcoreRadioParamsWithToken(token, operator, bindings);
    const scanPromise = applyMeshcoreRadioParamsWithToken(
      token,
      {
        freq: 910_525_000,
        bw: 62_500,
        sf: 7,
        cr: 5,
        txPower: 17,
      },
      bindings,
      original,
    );
    await Promise.resolve();
    expect(setRadioParams).toHaveBeenCalledTimes(1);

    resolveOperator();
    await operatorPromise;
    await expect(scanPromise).rejects.toThrow('refusing to overwrite newer settings');
    expect(setRadioParams).toHaveBeenCalledTimes(1);
    expect(bindings.selfInfoRef.current.radioFreq).toBe(operator.freq);
  });

  it('rejects a scan write when the expected settings do not match', async () => {
    const conn = {
      setRadioParams: vi.fn().mockResolvedValue(undefined),
      setTxPower: vi.fn().mockResolvedValue(undefined),
    } as unknown as MeshCoreConnection;
    const bindings = makeBindings();
    bindings.connRef.current = conn;
    const token = createMeshcoreRadioWriteToken(conn, 3);
    if (!token) throw new Error('token missing');
    bindings.selfInfoRef.current = {
      ...bindings.selfInfoRef.current,
      radioFreq: 920_000_000,
    };

    await expect(
      applyMeshcoreRadioParamsWithToken(
        token,
        { freq: 910_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
        bindings,
        original,
      ),
    ).rejects.toThrow('refusing to overwrite newer settings');
    expect(conn.setRadioParams).not.toHaveBeenCalled();
  });

  it('treats firmware kHz self-info as matching Hz expected scan params', async () => {
    const conn = {
      setRadioParams: vi.fn().mockResolvedValue(undefined),
      setTxPower: vi.fn().mockResolvedValue(undefined),
    } as unknown as MeshCoreConnection;
    const bindings = makeBindings();
    bindings.connRef.current = conn;
    bindings.selfInfoRef.current = {
      ...bindings.selfInfoRef.current,
      radioFreq: 910_525,
      radioBw: 250,
    };
    const token = createMeshcoreRadioWriteToken(conn, 3);
    if (!token) throw new Error('token missing');
    await applyMeshcoreRadioParamsWithToken(
      token,
      { freq: 869_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
      bindings,
      { freq: 910_525_000, bw: 250_000, sf: 10, cr: 5, txPower: 17 },
    );
    expect(conn.setRadioParams).toHaveBeenCalledWith(869_525, 62_500, 7, 5);
  });
});
