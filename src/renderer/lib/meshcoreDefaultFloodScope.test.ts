import { describe, expect, it, vi } from 'vitest';

import { bytesToHex, hexToBytesExactOrThrow } from '../../shared/hexBytes';
import {
  buildClearMeshcoreDefaultFloodScopeFrame,
  buildGetMeshcoreDefaultFloodScopeFrame,
  buildSetMeshcoreDefaultFloodScopeFrame,
  decodeMeshcoreDefaultFloodScopeReply,
  isMeshcoreDefaultFloodScopeSupported,
  isValidMeshcoreDefaultFloodScopeName,
  type MeshcoreDefaultFloodScope,
  meshcoreDefaultFloodScopeKeyFromName,
  normalizeMeshcoreDefaultFloodScopeName,
  readMeshcoreDefaultFloodScope,
  setMeshcoreDefaultFloodScopeOnRadio,
} from './meshcoreDefaultFloodScope';

const OK = new Uint8Array([0]);
const ERR = new Uint8Array([1, 6]);

function makeReply(scope: MeshcoreDefaultFloodScope | null): Uint8Array {
  if (!scope) return new Uint8Array([28]);
  const frame = new Uint8Array(48);
  frame[0] = 28;
  frame.set(new TextEncoder().encode(scope.name), 1);
  frame.set(hexToBytesExactOrThrow(scope.keyHex, 16), 32);
  return frame;
}

function makeConn(opts: {
  scope?: MeshcoreDefaultFloodScope | null;
  rejectSet?: Uint8Array;
  onSend?: (frame: Uint8Array, emit: (event: string | number, value: unknown) => void) => void;
}) {
  const listeners = new Map<string | number, Set<(...args: unknown[]) => void>>();
  const emit = (event: string | number, value: unknown) => {
    listeners.get(event)?.forEach((cb) => {
      cb(value);
    });
  };
  const initialScope: MeshcoreDefaultFloodScope | null =
    opts.scope === undefined
      ? { name: 'no-oslo', keyHex: bytesToHex(new Uint8Array(16).fill(1)) }
      : opts.scope;
  const state: { scope: MeshcoreDefaultFloodScope | null } = { scope: initialScope };
  const conn = {
    on(event: string | number, cb: (...args: unknown[]) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(cb);
      listeners.set(event, set);
    },
    off(event: string | number, cb: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(cb);
    },
    once: vi.fn(),
    sendToRadioFrame: vi.fn((frame: Uint8Array) => {
      if (opts.onSend) {
        opts.onSend(frame, emit);
        return Promise.resolve();
      }
      if (frame[0] === 64) {
        queueMicrotask(() => {
          emit('rx', makeReply(state.scope));
        });
      } else if (frame[0] === 63) {
        if (opts.rejectSet) {
          queueMicrotask(() => {
            emit('rx', opts.rejectSet);
          });
          return Promise.resolve();
        }
        if (frame.length < 48) {
          state.scope = null;
        } else {
          const nameBytes = frame.subarray(1, 32);
          const nul = nameBytes.indexOf(0);
          const name = new TextDecoder().decode(nul >= 0 ? nameBytes.subarray(0, nul) : nameBytes);
          state.scope = { name, keyHex: bytesToHex(frame.subarray(32, 48)) };
        }
        queueMicrotask(() => {
          emit('rx', OK);
        });
      }
      return Promise.resolve();
    }),
  };
  return { conn, emit, state };
}

describe('meshcoreDefaultFloodScope names', () => {
  it('normalizes plain names and strips an optional leading hash', () => {
    expect(normalizeMeshcoreDefaultFloodScopeName('  no-oslo  ')).toBe('no-oslo');
    expect(normalizeMeshcoreDefaultFloodScopeName('#no-oslo')).toBe('no-oslo');
    expect(normalizeMeshcoreDefaultFloodScopeName('   ')).toBe('');
  });

  it.each(['no-oslo', '#no-oslo', 'no-0301', 'us-co', 'a'.repeat(30)])(
    'accepts valid public name %s',
    (name) => {
      expect(isValidMeshcoreDefaultFloodScopeName(name)).toBe(true);
    },
  );

  it.each(['', '#', '*', '$private', '#$private', 'a'.repeat(31), 'bad\u0000name', 'line\nbreak'])(
    'rejects invalid name %j',
    (name) => {
      expect(isValidMeshcoreDefaultFloodScopeName(name)).toBe(false);
    },
  );

  it('enforces the 30-byte UTF-8 limit rather than string length', () => {
    expect(isValidMeshcoreDefaultFloodScopeName('ø'.repeat(15))).toBe(true);
    expect(isValidMeshcoreDefaultFloodScopeName('ø'.repeat(16))).toBe(false);
  });

  it('derives the public-region key with a leading hash and gates protocol v11', async () => {
    const key = await meshcoreDefaultFloodScopeKeyFromName('no-oslo');
    expect(key).toBeInstanceOf(Uint8Array);
    expect(key?.length).toBe(16);
    const sameKey = await meshcoreDefaultFloodScopeKeyFromName('#no-oslo');
    expect(bytesToHex(key!)).toBe(bytesToHex(sameKey!));
    expect(await meshcoreDefaultFloodScopeKeyFromName('$private')).toBeNull();
    expect(isMeshcoreDefaultFloodScopeSupported(10)).toBe(false);
    expect(isMeshcoreDefaultFloodScopeSupported(11)).toBe(true);
    expect(isMeshcoreDefaultFloodScopeSupported(null)).toBe(false);
  });
});

describe('meshcoreDefaultFloodScope frames', () => {
  it('builds GET, CLEAR and SET frames', async () => {
    expect(Array.from(buildGetMeshcoreDefaultFloodScopeFrame())).toEqual([64]);
    expect(Array.from(buildClearMeshcoreDefaultFloodScopeFrame())).toEqual([63]);
    const key = (await meshcoreDefaultFloodScopeKeyFromName('no-oslo'))!;
    const frame = buildSetMeshcoreDefaultFloodScopeFrame('#no-oslo', key);
    expect(frame).toHaveLength(48);
    expect(frame[0]).toBe(63);
    expect(new TextDecoder().decode(frame.subarray(1, 32)).replace(/\0+$/, '')).toBe('no-oslo');
    expect(frame.subarray(32, 48)).toEqual(key);
    expect(() => buildSetMeshcoreDefaultFloodScopeFrame('bad name', key)).toThrow();
    expect(() => buildSetMeshcoreDefaultFloodScopeFrame('$private', key)).toThrow();
    expect(() => buildSetMeshcoreDefaultFloodScopeFrame('no-oslo', key.subarray(0, 8))).toThrow();
  });

  it('decodes empty and populated DEFAULT_FLOOD_SCOPE replies', () => {
    expect(decodeMeshcoreDefaultFloodScopeReply(makeReply(null))).toBeNull();
    expect(decodeMeshcoreDefaultFloodScopeReply(new Uint8Array([28]))).toBeNull();
    const reply = makeReply({ name: 'no-oslo', keyHex: '07'.repeat(16) });
    expect(decodeMeshcoreDefaultFloodScopeReply(reply)).toEqual({
      name: 'no-oslo',
      keyHex: '07'.repeat(16),
    });
    expect(() => decodeMeshcoreDefaultFloodScopeReply(new Uint8Array([28, 0, 0]))).toThrow();
    expect(() => decodeMeshcoreDefaultFloodScopeReply(new Uint8Array([28, 110, 111]))).toThrow();
    expect(() => decodeMeshcoreDefaultFloodScopeReply(new Uint8Array([0]))).toThrow();
  });
});

describe('meshcoreDefaultFloodScope transport', () => {
  it('reads and parses the persisted scope', async () => {
    const { conn, state } = makeConn({ scope: null });
    expect(await readMeshcoreDefaultFloodScope(conn, 100)).toBeNull();
    state.scope = { name: 'no-oslo', keyHex: '07'.repeat(16) };
    expect(await readMeshcoreDefaultFloodScope(conn, 100)).toEqual(state.scope);
  });

  it('sets a plain name with the derived key and verifies by re-reading', async () => {
    const { conn, state } = makeConn({ scope: null });
    const applied = await setMeshcoreDefaultFloodScopeOnRadio(conn, 'no-oslo', 100);
    expect(applied?.name).toBe('no-oslo');
    expect(state.scope?.name).toBe('no-oslo');
    expect(state.scope?.keyHex).toBe(
      bytesToHex((await meshcoreDefaultFloodScopeKeyFromName('no-oslo'))!),
    );
    expect(conn.sendToRadioFrame).toHaveBeenCalledTimes(2);
  });

  it('clears the scope with a short SET frame', async () => {
    const { conn, state } = makeConn({
      scope: { name: 'no-oslo', keyHex: '07'.repeat(16) },
    });
    expect(await setMeshcoreDefaultFloodScopeOnRadio(conn, '', 100)).toBeNull();
    expect(state.scope).toBeNull();
    expect(Array.from(conn.sendToRadioFrame.mock.calls[0][0])).toEqual([63]);
  });

  it('rejects invalid names without sending', async () => {
    const { conn } = makeConn({});
    await expect(setMeshcoreDefaultFloodScopeOnRadio(conn, '$private', 100)).rejects.toThrow(
      /Invalid/,
    );
    expect(conn.sendToRadioFrame).not.toHaveBeenCalled();
  });

  it('rejects a radio Err reply', async () => {
    const { conn } = makeConn({ rejectSet: ERR });
    await expect(setMeshcoreDefaultFloodScopeOnRadio(conn, 'no-oslo', 100)).rejects.toThrow(
      /code 6/,
    );
  });

  it('fails when the read-back does not match the requested scope', async () => {
    const { conn } = makeConn({
      scope: { name: 'stale', keyHex: '08'.repeat(16) },
      onSend(frame, emit) {
        if (frame[0] === 63)
          queueMicrotask(() => {
            emit('rx', OK);
          });
        if (frame[0] === 64)
          queueMicrotask(() => {
            emit('rx', makeReply({ name: 'stale', keyHex: '08'.repeat(16) }));
          });
      },
    });
    await expect(setMeshcoreDefaultFloodScopeOnRadio(conn, 'no-oslo', 100)).rejects.toThrow(
      /did not apply/,
    );
  });
});
