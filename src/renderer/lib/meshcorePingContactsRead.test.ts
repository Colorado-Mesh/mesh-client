import { describe, expect, it, vi } from 'vitest';

import { meshcorePingPrimeConn, readMeshcoreContactsForPing } from './meshcorePingContactsRead';
import type { MeshcoreTraceRoutePrimeConn } from './meshcoreTraceRoutePrime';

function makeConn() {
  const reads: { resolve: (contacts: []) => void; reject: (reason: Error) => void }[] = [];
  return {
    reads,
    getContacts: vi.fn(
      () =>
        new Promise<[]>((resolve, reject) => {
          reads.push({ resolve, reject });
        }),
    ),
    sendFloodAdvert: vi.fn<MeshcoreTraceRoutePrimeConn['sendFloodAdvert']>(() => Promise.resolve()),
    on: vi.fn<MeshcoreTraceRoutePrimeConn['on']>(),
    off: vi.fn<MeshcoreTraceRoutePrimeConn['off']>(),
  };
}

describe('readMeshcoreContactsForPing', () => {
  it('asks the radio once while a read is pending, for priming as well', async () => {
    const conn = makeConn();
    const list: [] = [];

    const refresh = readMeshcoreContactsForPing(conn);
    const primed = meshcorePingPrimeConn(conn).getContacts();
    expect(conn.getContacts).toHaveBeenCalledTimes(1);

    conn.reads[0].resolve(list);
    expect(await refresh).toBe(list);
    expect(await primed).toBe(list);
  });

  it.each(['resolve', 'reject'] as const)('asks again after the read ended: %s', async (end) => {
    const conn = makeConn();
    const first = readMeshcoreContactsForPing(conn);
    if (end === 'resolve') conn.reads[0].resolve([]);
    else conn.reads[0].reject(new Error('link lost'));
    await first.catch(() => undefined);

    void readMeshcoreContactsForPing(conn);

    expect(conn.getContacts).toHaveBeenCalledTimes(2);
  });

  it('does not wait for the pending read of another connection', () => {
    const before = makeConn();
    const after = makeConn();
    void readMeshcoreContactsForPing(before);

    void readMeshcoreContactsForPing(after);

    expect(after.getContacts).toHaveBeenCalledTimes(1);
  });
});

describe('meshcorePingPrimeConn', () => {
  it('passes everything else to the connection', async () => {
    const conn = makeConn();
    const primeConn = meshcorePingPrimeConn(conn);
    const onPath = vi.fn();

    primeConn.on(129, onPath);
    primeConn.off(129, onPath);
    await primeConn.sendFloodAdvert();

    expect(conn.on).toHaveBeenCalledWith(129, onPath);
    expect(conn.off).toHaveBeenCalledWith(129, onPath);
    expect(conn.sendFloodAdvert).toHaveBeenCalledTimes(1);
  });
});
