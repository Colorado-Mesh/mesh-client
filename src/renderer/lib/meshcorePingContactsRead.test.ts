import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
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

    const refresh = readMeshcoreContactsForPing(conn);
    const primed = meshcorePingPrimeConn(conn).getContacts();
    expect(conn.getContacts).toHaveBeenCalledTimes(1);

    conn.reads[0].resolve([]);
    expect(await refresh).toEqual([]);
    expect(await primed).toBe(await refresh);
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

/** A connection that reads like meshcore.js: the end of any list ends every open read. */
function makeListingConn() {
  const open: { contacts: MeshCoreContactRaw[]; resolve: (list: MeshCoreContactRaw[]) => void }[] =
    [];
  return {
    getContacts: vi.fn(
      () =>
        new Promise<MeshCoreContactRaw[]>((resolve) => {
          open.push({ contacts: [], resolve });
        }),
    ),
    deliver: (contact: MeshCoreContactRaw) => {
      for (const read of open) read.contacts.push(contact);
    },
    end: () => {
      for (const read of open.splice(0)) read.resolve(read.contacts);
    },
  };
}

function contactAt(key: number, outPathLen: number): MeshCoreContactRaw {
  return {
    publicKey: new Uint8Array(32).fill(key),
    type: 2,
    advName: 'DEN-RC',
    lastAdvert: 0,
    advLat: 0,
    advLon: 0,
    flags: 0,
    outPathLen,
  };
}

describe('readMeshcoreContactsForPing when a list does not end', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks the radio again after 20 seconds, and not before', async () => {
    vi.useFakeTimers();
    const conn = makeListingConn();
    void readMeshcoreContactsForPing(conn);

    vi.advanceTimersByTime(19_999);
    void readMeshcoreContactsForPing(conn);
    expect(conn.getContacts).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    void readMeshcoreContactsForPing(conn);
    void readMeshcoreContactsForPing(conn);
    expect(conn.getContacts).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(20_000);
    const last = readMeshcoreContactsForPing(conn);
    expect(conn.getContacts).toHaveBeenCalledTimes(3);
    conn.deliver(contactAt(1, 0));
    conn.end();
    expect(await last).toHaveLength(1);
  });

  it('gets all of a slow list, also what came in before it asked again', async () => {
    vi.useFakeTimers();
    const conn = makeListingConn();
    void readMeshcoreContactsForPing(conn);
    const early = contactAt(1, 1);
    conn.deliver(early);

    vi.advanceTimersByTime(30_000);
    const second = readMeshcoreContactsForPing(conn);
    const late = contactAt(2, 1);
    conn.deliver(late);
    conn.end();

    expect(await second).toEqual(expect.arrayContaining([early, late]));
  });

  it('puts what the radio said last about a contact first', async () => {
    vi.useFakeTimers();
    const conn = makeListingConn();
    void readMeshcoreContactsForPing(conn);
    conn.deliver(contactAt(1, 1));

    vi.advanceTimersByTime(30_000);
    const second = readMeshcoreContactsForPing(conn);
    conn.deliver(contactAt(1, 2));
    conn.end();

    expect((await second)[0].outPathLen).toBe(2);
  });

  it('keeps waiting for the open read when the radio cannot be asked again', async () => {
    vi.useFakeTimers();
    let requests = 0;
    let end: (list: MeshCoreContactRaw[]) => void = () => undefined;
    // No vi.fn() here: it would handle the rejection itself.
    const conn = {
      getContacts: () => {
        requests++;
        return requests === 1
          ? new Promise<MeshCoreContactRaw[]>((resolve) => {
              end = resolve;
            })
          : Promise.reject(new Error('write failed'));
      },
    };
    void readMeshcoreContactsForPing(conn);
    vi.advanceTimersByTime(30_000);

    const second = readMeshcoreContactsForPing(conn);
    await vi.advanceTimersByTimeAsync(0);
    end([contactAt(1, 1)]);

    expect(requests).toBe(2);
    expect(await second).toHaveLength(1);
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
