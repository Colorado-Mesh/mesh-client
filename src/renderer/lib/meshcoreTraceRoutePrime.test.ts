import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  computeMeshcoreTracePrimeAggregateTimeoutMs,
  computeMeshcoreTracePrimeWaitMs,
  MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS,
  MESHCORE_TRACE_PRIME_MAX_ROUNDS,
  MESHCORE_TRACE_PRIME_WAIT_BASE_MS,
  MESHCORE_TRACE_PRIME_WAIT_CAP_MS,
  MESHCORE_TRACE_PRIME_WAIT_PER_HOP_MS,
} from '@/renderer/hooks/meshcore/meshcoreHookPreamble';

import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import {
  meshcoreTracePrimeFloodWhenForPing,
  meshcoreTracePrimeFloodWhenForRoomLogin,
  primeMeshcoreTraceRoute,
  primeMeshcoreTraceRouteWithFallback,
} from './meshcoreTraceRoutePrime';
import { pubkeyToNodeId } from './meshcoreUtils';

const REMOTE_PUBKEY = (() => {
  const b = new Uint8Array(32);
  b[0] = 0x33;
  b[31] = 0x44;
  return b;
})();
const REMOTE_NODE_ID = pubkeyToNodeId(REMOTE_PUBKEY);

describe('computeMeshcoreTracePrimeWaitMs', () => {
  it('scales with hop count and caps at 45s', () => {
    expect(computeMeshcoreTracePrimeWaitMs(0)).toBe(MESHCORE_TRACE_PRIME_WAIT_BASE_MS);
    expect(computeMeshcoreTracePrimeWaitMs(2)).toBe(
      MESHCORE_TRACE_PRIME_WAIT_BASE_MS + 2 * MESHCORE_TRACE_PRIME_WAIT_PER_HOP_MS,
    );
    expect(computeMeshcoreTracePrimeWaitMs(10)).toBe(MESHCORE_TRACE_PRIME_WAIT_CAP_MS);
  });
});

describe('computeMeshcoreTracePrimeAggregateTimeoutMs', () => {
  it('passive strategy covers pre/post getContacts plus PathUpdated wait', () => {
    const wait1 = computeMeshcoreTracePrimeWaitMs(1);
    expect(computeMeshcoreTracePrimeAggregateTimeoutMs(1, 1, 'passive')).toBe(
      2 * MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS + wait1,
    );
    const wait3 = computeMeshcoreTracePrimeWaitMs(3);
    expect(computeMeshcoreTracePrimeAggregateTimeoutMs(3, 1, 'passive')).toBe(
      2 * MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS + wait3,
    );
  });
});

describe('primeMeshcoreTraceRoute', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers PathUpdated listener before sendFloodAdvert resolves', async () => {
    const callOrder: string[] = [];
    const listeners = new Map<number, Set<(...args: unknown[]) => void>>();

    const conn = {
      on: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        if (event === 129) {
          callOrder.push('on129');
          const set = listeners.get(129) ?? new Set();
          set.add(cb);
          listeners.set(129, set);
        }
      }),
      off: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(cb);
      }),
      sendFloodAdvert: vi.fn(() => {
        callOrder.push('sendFloodAdvert');
        return Promise.resolve();
      }),
      getContacts: vi.fn(() => Promise.resolve([])),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const primePromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: 1,
      strategy: 'flood',
    });

    await vi.runOnlyPendingTimersAsync();
    await primePromise;

    expect(callOrder.indexOf('on129')).toBeLessThan(callOrder.indexOf('sendFloodAdvert'));
    expect(conn.sendFloodAdvert).toHaveBeenCalledTimes(1);
  });

  it('breaks early when getContacts returns a usable multi-hop path', async () => {
    const usablePath = new Uint8Array([0x11, 0x22, 0x33]);
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() =>
        Promise.resolve([
          {
            publicKey: REMOTE_PUBKEY,
            outPath: usablePath,
            outPathLen: 2,
            type: 2,
            advName: 'RPT',
            lastAdvert: 1,
            advLat: 0,
            advLon: 0,
            flags: 0,
          },
        ]),
      ),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: MESHCORE_TRACE_PRIME_MAX_ROUNDS,
      strategy: 'flood',
    });

    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;

    expect(result.path).toEqual(usablePath);
    expect(conn.sendFloodAdvert).toHaveBeenCalledTimes(1);
    expect(outPathMapRef.get(REMOTE_NODE_ID)).toEqual(usablePath);
  });

  it('uses outPathMapRef populated during flood advert when getContacts is empty', async () => {
    const usablePath = new Uint8Array([0xaa, 0xbb]);
    const listeners = new Map<number, Set<(...args: unknown[]) => void>>();
    let floodAdvertStarted = false;

    const conn = {
      on: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      }),
      off: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(cb);
      }),
      sendFloodAdvert: vi.fn(() => {
        floodAdvertStarted = true;
        listeners.get(129)?.forEach((cb) => {
          cb({ publicKey: REMOTE_PUBKEY });
        });
        return Promise.resolve();
      }),
      getContacts: vi.fn(() => {
        expect(floodAdvertStarted).toBe(true);
        return Promise.resolve([]);
      }),
    };

    const outPathMapRef = new Map<number, Uint8Array>([[REMOTE_NODE_ID, usablePath]]);
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: 1,
      strategy: 'flood',
    });

    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;

    expect(result.path).toEqual(usablePath);
  });

  it('runs a second flood round when the first yields no usable path', async () => {
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() => Promise.resolve([])),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const waitMs = computeMeshcoreTracePrimeWaitMs(2);
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: MESHCORE_TRACE_PRIME_MAX_ROUNDS,
      strategy: 'flood',
    });

    await vi.advanceTimersByTimeAsync(waitMs * MESHCORE_TRACE_PRIME_MAX_ROUNDS);
    const result = await resultPromise;

    expect(result.path).toBeUndefined();
    expect(conn.sendFloodAdvert).toHaveBeenCalledTimes(MESHCORE_TRACE_PRIME_MAX_ROUNDS);
  });

  it('continues to round 2 when sendFloodAdvert rejects on the first round', async () => {
    let floodRound = 0;
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => {
        floodRound += 1;
        if (floodRound === 1) {
          return Promise.reject(new Error('flood rejected'));
        }
        return Promise.resolve(undefined);
      }),
      getContacts: vi.fn(() => Promise.resolve([])),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const waitMs = computeMeshcoreTracePrimeWaitMs(2);
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: MESHCORE_TRACE_PRIME_MAX_ROUNDS,
      strategy: 'flood',
    });

    await vi.advanceTimersByTimeAsync(waitMs * MESHCORE_TRACE_PRIME_MAX_ROUNDS);
    await resultPromise;

    expect(conn.sendFloodAdvert).toHaveBeenCalledTimes(MESHCORE_TRACE_PRIME_MAX_ROUNDS);
  });

  it('falls back to outPathMapRef when getContacts throws', async () => {
    const usablePath = new Uint8Array([0x11, 0x22, 0x33]);
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() => Promise.reject(new Error('radio busy'))),
    };

    const outPathMapRef = new Map<number, Uint8Array>([[REMOTE_NODE_ID, usablePath]]);
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: 1,
    });

    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;

    expect(result.path).toEqual(usablePath);
    expect(conn.getContacts).toHaveBeenCalledTimes(1);
  });

  it('continues promptly when PathUpdated 129 arrives during wait', async () => {
    const listeners = new Map<number, Set<(...args: unknown[]) => void>>();
    const usablePath = new Uint8Array([0x11, 0x22]);
    const waitMs = computeMeshcoreTracePrimeWaitMs(2);

    const conn = {
      on: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      }),
      off: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(cb);
      }),
      sendFloodAdvert: vi.fn(() => {
        listeners.get(129)?.forEach((cb) => {
          cb({ publicKey: REMOTE_PUBKEY });
        });
        return Promise.resolve(undefined);
      }),
      getContacts: vi.fn(() =>
        Promise.resolve([
          {
            publicKey: REMOTE_PUBKEY,
            outPath: new Uint8Array([0x11, 0x22, 0, 0]),
            outPathLen: 1,
            type: 2,
            advName: 'RPT',
            lastAdvert: 1,
            advLat: 0,
            advLon: 0,
            flags: 0,
          },
        ]),
      ),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: 1,
    });

    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;

    expect(result.path).toEqual(usablePath);
    expect(vi.getTimerCount()).toBe(0);
    expect(waitMs).toBeGreaterThan(0);
  });

  it('propagates radioContactPathLen from matching contact', async () => {
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() =>
        Promise.resolve([
          {
            publicKey: REMOTE_PUBKEY,
            outPath: new Uint8Array([0x11, 0x22, 0, 0]),
            outPathLen: 1,
            type: 2,
            advName: 'RPT',
            lastAdvert: 1,
            advLat: 0,
            advLon: 0,
            flags: 0,
          },
        ]),
      ),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: 1,
    });

    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;

    expect(result.radioContactPathLen).toBe(1);
    expect(result.path).toEqual(new Uint8Array([0x11, 0x22]));
  });

  // The caller expects three hops, from a count that does not belong to the learned route.
  it.each([
    { name: '1-byte hashes', outPathLen: 0x02, route: [0x11, 0x22], hashSizeBytes: 1 as const },
    { name: '2-byte hashes', outPathLen: 0x42, route: [1, 2, 3, 4], hashSizeBytes: 2 as const },
    {
      name: 'another hash size',
      outPathLen: 0x43,
      route: [1, 2, 3, 4, 5, 6],
      hashSizeBytes: 1 as const,
    },
  ])(
    'stops when the radio has a route, whatever hop count was expected: $name',
    async ({ outPathLen, route, hashSizeBytes }) => {
      const outPath = new Uint8Array(64);
      outPath.set(route);
      const conn = {
        on: vi.fn(),
        off: vi.fn(),
        sendFloodAdvert: vi.fn(() => Promise.resolve()),
        getContacts: vi.fn(() =>
          Promise.resolve([
            {
              publicKey: REMOTE_PUBKEY,
              type: 2,
              advName: 'RC',
              flags: 0,
              lastAdvert: 0,
              advLat: 0,
              advLon: 0,
              outPath,
              outPathLen,
            } satisfies MeshCoreContactRaw,
          ]),
        ),
      };
      const prime = primeMeshcoreTraceRoute({
        conn,
        nodeId: REMOTE_NODE_ID,
        pubKey: REMOTE_PUBKEY,
        hopsAway: 3,
        outPathMapRef: new Map(),
        strategy: 'flood',
        hashSizeBytes,
      });
      await vi.runAllTimersAsync();

      expect((await prime).metrics).toMatchObject({ rounds: 1, usableAfterPrime: true });

      // Nothing to wait for when the first read already has the route.
      conn.getContacts.mockClear();
      const passive = primeMeshcoreTraceRoute({
        conn,
        nodeId: REMOTE_NODE_ID,
        pubKey: REMOTE_PUBKEY,
        hopsAway: 3,
        outPathMapRef: new Map(),
        strategy: 'passive',
        hashSizeBytes,
      });
      await vi.runAllTimersAsync();
      await passive;
      expect(conn.getContacts).toHaveBeenCalledTimes(1);
    },
  );

  it('goes on when the radio lists the contact as direct and only an old path is at hand', async () => {
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve()),
      getContacts: vi.fn(() =>
        Promise.resolve([
          {
            publicKey: REMOTE_PUBKEY,
            type: 2,
            advName: 'RC',
            flags: 0,
            lastAdvert: 0,
            advLat: 0,
            advLon: 0,
            outPath: new Uint8Array(64),
            outPathLen: 0x40,
          } satisfies MeshCoreContactRaw,
        ]),
      ),
    };
    const prime = primeMeshcoreTraceRoute({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 3,
      outPathMapRef: new Map(),
      existingPath: new Uint8Array([1, 2, 3, 4]),
      strategy: 'flood',
      hashSizeBytes: 2,
    });
    await vi.runAllTimersAsync();

    expect((await prime).metrics).toMatchObject({ rounds: 2, usableAfterPrime: false });
  });

  it('passive strategy waits for 129 without sendFloodAdvert', async () => {
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() => Promise.resolve([])),
    };
    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRoute({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      strategy: 'passive',
    });
    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;
    expect(conn.sendFloodAdvert).not.toHaveBeenCalled();
    expect(result.metrics?.strategy).toBe('passive');
  });

  it('passive strategy registers PathUpdated listener before getContacts', async () => {
    const callOrder: string[] = [];
    const listeners = new Map<number, Set<(...args: unknown[]) => void>>();

    const conn = {
      on: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        if (event === 129) {
          callOrder.push('on129');
          const set = listeners.get(129) ?? new Set();
          set.add(cb);
          listeners.set(129, set);
        }
      }),
      off: vi.fn((event: number, cb: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(cb);
      }),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() => {
        callOrder.push('getContacts');
        return Promise.resolve([]);
      }),
    };

    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRoute({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      strategy: 'passive',
    });

    await vi.runOnlyPendingTimersAsync();
    await resultPromise;

    expect(callOrder.indexOf('on129')).toBeLessThan(callOrder.indexOf('getContacts'));
    expect(conn.sendFloodAdvert).not.toHaveBeenCalled();
  });

  it('returns map path when aggregate timeout fires', async () => {
    const aggregateMs = computeMeshcoreTracePrimeAggregateTimeoutMs(2, 1, 'flood');
    const mapPath = new Uint8Array([0x11, 0x22]);
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn((): Promise<MeshCoreContactRaw[]> => new Promise(() => {})),
    };

    const outPathMapRef = new Map<number, Uint8Array>([[REMOTE_NODE_ID, mapPath]]);
    const resultPromise = primeMeshcoreTraceRoute({
      conn: conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      maxRounds: 1,
      strategy: 'flood',
    });

    await vi.advanceTimersByTimeAsync(aggregateMs + 1);
    const result = await resultPromise;

    expect(result.path).toEqual(mapPath);
    expect(result.radioContactPathLen).toBeNull();
  });
});

describe('primeMeshcoreTraceRouteWithFallback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createPassiveConn() {
    return {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() => Promise.resolve([])),
    };
  }

  it('skips flood round when floodWhen returns false', async () => {
    const conn = createPassiveConn();
    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRouteWithFallback({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      initialStrategy: 'passive',
      floodWhen: () => false,
    });
    await vi.runOnlyPendingTimersAsync();
    await resultPromise;
    expect(conn.sendFloodAdvert).not.toHaveBeenCalled();
  });

  it('runs flood round when floodWhen returns true', async () => {
    const conn = createPassiveConn();
    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRouteWithFallback({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      initialStrategy: 'passive',
      floodWhen: () => true,
    });
    const passiveAgg = computeMeshcoreTracePrimeAggregateTimeoutMs(2, 1, 'passive');
    const floodAgg = computeMeshcoreTracePrimeAggregateTimeoutMs(
      2,
      MESHCORE_TRACE_PRIME_MAX_ROUNDS,
      'flood',
    );
    await vi.advanceTimersByTimeAsync(passiveAgg + floodAgg + 1);
    const result = await resultPromise;
    expect(conn.sendFloodAdvert).toHaveBeenCalled();
    expect(result.metrics?.strategy).toBe('flood');
  });

  it('returns early when isAborted before flood escalation', async () => {
    const conn = createPassiveConn();
    const outPathMapRef = new Map<number, Uint8Array>();
    let abortAfterPassive = false;
    const resultPromise = primeMeshcoreTraceRouteWithFallback({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      initialStrategy: 'passive',
      floodWhen: () => {
        abortAfterPassive = true;
        return true;
      },
      isAborted: () => abortAfterPassive,
    });
    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;
    expect(conn.sendFloodAdvert).not.toHaveBeenCalled();
    expect(result.metrics?.strategy).toBe('passive');
  });

  it('carries primed path into flood round as existingPath', async () => {
    const usablePath = new Uint8Array([0x11, 0x22]);
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      sendFloodAdvert: vi.fn(() => Promise.resolve(undefined)),
      getContacts: vi.fn(() =>
        Promise.resolve([
          {
            publicKey: REMOTE_PUBKEY,
            outPath: usablePath,
            outPathLen: 2,
            type: 2,
            advName: 'RPT',
            lastAdvert: 1,
            advLat: 0,
            advLon: 0,
            flags: 0,
          },
        ]),
      ),
    };
    const outPathMapRef = new Map<number, Uint8Array>();
    const resultPromise = primeMeshcoreTraceRouteWithFallback({
      conn,
      nodeId: REMOTE_NODE_ID,
      pubKey: REMOTE_PUBKEY,
      hopsAway: 2,
      outPathMapRef,
      initialStrategy: 'passive',
      floodWhen: () => false,
    });
    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;
    expect(result.path).toEqual(usablePath);
  });
});

describe('meshcoreTracePrimeFloodWhen helpers', () => {
  it('meshcoreTracePrimeFloodWhenForPing escalates 1-hop when 129 missing', () => {
    expect(
      meshcoreTracePrimeFloodWhenForPing({ path129Received: false } as never, 1, false, 'passive'),
    ).toBe(true);
    expect(
      meshcoreTracePrimeFloodWhenForPing({ path129Received: true } as never, 1, false, 'passive'),
    ).toBe(false);
    expect(
      meshcoreTracePrimeFloodWhenForPing({ path129Received: false } as never, 1, false, 'flood'),
    ).toBe(false);
  });

  it('meshcoreTracePrimeFloodWhenForPing escalates 2-hop when synthesis unavailable', () => {
    expect(meshcoreTracePrimeFloodWhenForPing(undefined, 2, false)).toBe(true);
    expect(meshcoreTracePrimeFloodWhenForPing(undefined, 2, true)).toBe(false);
  });

  it('meshcoreTracePrimeFloodWhenForRoomLogin escalates when unusable after prime on 2+ hops', () => {
    expect(meshcoreTracePrimeFloodWhenForRoomLogin({ usableAfterPrime: false } as never, 2)).toBe(
      true,
    );
    expect(meshcoreTracePrimeFloodWhenForRoomLogin({ usableAfterPrime: true } as never, 2)).toBe(
      false,
    );
    expect(meshcoreTracePrimeFloodWhenForRoomLogin({ usableAfterPrime: false } as never, 1)).toBe(
      false,
    );
  });
});
