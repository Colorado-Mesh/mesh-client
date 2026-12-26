import { meshCoreRegionKeyFromName } from '@/shared/meshcoreRfPacketParse';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { bytesToHex } from '../../shared/hexBytes';
import { runMeshcoreCompanionRequest } from './meshcoreCompanionRequestQueue';
import type { MeshcoreRadioConnection } from './meshcoreRepeaterRpcCommon';
import {
  MC_CMD_GET_DEFAULT_FLOOD_SCOPE,
  MC_CMD_SET_DEFAULT_FLOOD_SCOPE,
  MC_RESP_DEFAULT_FLOOD_SCOPE,
  MC_RESP_ERR,
  MC_RESP_OK,
} from './meshcoreWireCodes';

/** Companion protocol version (`deviceQuery().firmwareVer`) that added default flood scope. */
const MESHCORE_DEFAULT_FLOOD_SCOPE_MIN_PROTOCOL_VER = 11;

/** Firmware stores the default scope name in char[31], NUL-terminated. */
const MESHCORE_DEFAULT_FLOOD_SCOPE_NAME_MAX_BYTES = 30;

const MESHCORE_DEFAULT_FLOOD_SCOPE_TIMEOUT_MS = 5 * MS_PER_SECOND;

/** Distinct error when the active radio connection was superseded during verification. */
const MESHCORE_DEFAULT_FLOOD_SCOPE_SUPERSEDED_MESSAGE =
  'Connection changed before flood advert scope verification completed';

const NAME_FIELD_BYTES = 31;
const KEY_BYTES = 16;
const REPLY_FIELD_BYTES = 1 + NAME_FIELD_BYTES + KEY_BYTES;

/** Persisted radio default flood scope: the label the radio stores plus its 16-byte transport key. */
export interface MeshcoreDefaultFloodScope {
  name: string;
  keyHex: string;
}

export function isMeshcoreDefaultFloodScopeSupported(
  firmwareVer: number | null | undefined,
): boolean {
  return (
    typeof firmwareVer === 'number' &&
    Number.isFinite(firmwareVer) &&
    firmwareVer >= MESHCORE_DEFAULT_FLOOD_SCOPE_MIN_PROTOCOL_VER
  );
}

/**
 * Normalize a public region name for the radio default scope: plain names (e.g. `no-oslo`)
 * are stored without a leading `#`, matching repeater region names and MeshNO conventions.
 */
export function normalizeMeshcoreDefaultFloodScopeName(input: string): string {
  const trimmed = input.trim();
  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
}

/** Public region name without `#`; `*`/`$` private names and control characters are rejected. */
export function isValidMeshcoreDefaultFloodScopeName(input: string): boolean {
  const name = normalizeMeshcoreDefaultFloodScopeName(input);
  if (
    !name ||
    name === '*' ||
    name.startsWith('$') ||
    name.startsWith('#') ||
    name.startsWith('*')
  ) {
    return false;
  }
  if (/[\s\p{Cc}]/u.test(name)) return false;
  return new TextEncoder().encode(name).length <= MESHCORE_DEFAULT_FLOOD_SCOPE_NAME_MAX_BYTES;
}

/**
 * Transport key for a public region name. Firmware's implicit auto-hashtag regions hash
 * `#` + name even when the region was configured without a leading `#`.
 */
export async function meshcoreDefaultFloodScopeKeyFromName(
  input: string,
): Promise<Uint8Array | null> {
  if (!isValidMeshcoreDefaultFloodScopeName(input)) return null;
  const name = normalizeMeshcoreDefaultFloodScopeName(input);
  return meshCoreRegionKeyFromName(`#${name}`);
}

export function buildGetMeshcoreDefaultFloodScopeFrame(): Uint8Array {
  return Uint8Array.from([MC_CMD_GET_DEFAULT_FLOOD_SCOPE]);
}

export function buildClearMeshcoreDefaultFloodScopeFrame(): Uint8Array {
  return Uint8Array.from([MC_CMD_SET_DEFAULT_FLOOD_SCOPE]);
}

export function buildSetMeshcoreDefaultFloodScopeFrame(input: string, key: Uint8Array): Uint8Array {
  if (!isValidMeshcoreDefaultFloodScopeName(input)) {
    throw new Error('Invalid MeshCore default flood scope name');
  }
  if (key.length !== KEY_BYTES) {
    throw new Error(`MeshCore default flood scope key must be ${KEY_BYTES} bytes`);
  }
  const nameBytes = new TextEncoder().encode(normalizeMeshcoreDefaultFloodScopeName(input));
  const frame = new Uint8Array(REPLY_FIELD_BYTES);
  frame[0] = MC_CMD_SET_DEFAULT_FLOOD_SCOPE;
  frame.set(nameBytes, 1);
  frame.set(key, 1 + NAME_FIELD_BYTES);
  return frame;
}

/** Decode RESP_CODE_DEFAULT_FLOOD_SCOPE (28): `[28]` = none, `[28][name 31][key 16]` = set. */
export function decodeMeshcoreDefaultFloodScopeReply(
  frame: Uint8Array,
): MeshcoreDefaultFloodScope | null {
  if (frame.length === 0 || frame[0] !== MC_RESP_DEFAULT_FLOOD_SCOPE) {
    throw new Error('Not a MeshCore default flood scope reply');
  }
  if (frame.length === 1) return null;
  if (frame.length !== REPLY_FIELD_BYTES) {
    throw new Error('Malformed MeshCore default flood scope reply');
  }
  const nameField = frame.subarray(1, 1 + NAME_FIELD_BYTES);
  const nul = nameField.indexOf(0);
  const nameBytes = nul >= 0 ? nameField.subarray(0, nul) : nameField;
  const name = new TextDecoder().decode(nameBytes);
  if (!name) throw new Error('Malformed MeshCore default flood scope reply');
  const keyHex = bytesToHex(frame.subarray(1 + NAME_FIELD_BYTES, REPLY_FIELD_BYTES));
  return { name, keyHex };
}

function toFrameBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (
    Array.isArray(value) &&
    value.every(
      (byte) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255,
    )
  ) {
    return Uint8Array.from(value);
  }
  return null;
}

function errorCodeFromFrame(frame: Uint8Array): number | undefined {
  return frame.length >= 2 ? frame[1] : undefined;
}

function readOnce(
  conn: MeshcoreRadioConnection,
  timeoutMs: number,
): Promise<MeshcoreDefaultFloodScope | null> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.off('rx', onRx);
      fn();
    };
    const onRx = (raw: unknown): void => {
      const frame = toFrameBytes(raw);
      if (!frame) return;
      if (frame[0] === MC_RESP_DEFAULT_FLOOD_SCOPE) {
        try {
          const parsed = decodeMeshcoreDefaultFloodScopeReply(frame);
          finish(() => {
            resolve(parsed);
          });
        } catch (error) {
          // catch-no-log-ok malformed reply is forwarded to the awaiting read promise
          finish(() => {
            reject(error instanceof Error ? error : new Error(String(error)));
          });
        }
      } else if (frame[0] === MC_RESP_ERR) {
        const code = errorCodeFromFrame(frame);
        finish(() => {
          reject(
            new Error(
              `Radio rejected default flood scope read${code !== undefined ? ` (code ${code})` : ''}`,
            ),
          );
        });
      }
    };
    const timer = setTimeout(() => {
      finish(() => {
        reject(new Error('Default flood scope read timed out'));
      });
    }, timeoutMs);
    conn.on('rx', onRx);
    void Promise.resolve()
      .then(() => conn.sendToRadioFrame(buildGetMeshcoreDefaultFloodScopeFrame()))
      .catch((error: unknown) => {
        finish(() => {
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
  });
}

function setOnce(
  conn: MeshcoreRadioConnection,
  frame: Uint8Array,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.off('rx', onRx);
      fn();
    };
    const onRx = (raw: unknown): void => {
      const reply = toFrameBytes(raw);
      if (!reply) return;
      if (reply[0] === MC_RESP_OK) {
        finish(() => {
          resolve();
        });
      } else if (reply[0] === MC_RESP_ERR) {
        const code = errorCodeFromFrame(reply);
        finish(() => {
          reject(
            new Error(
              `Radio rejected default flood scope write${code !== undefined ? ` (code ${code})` : ''}`,
            ),
          );
        });
      }
    };
    const timer = setTimeout(() => {
      finish(() => {
        reject(new Error('Default flood scope write timed out'));
      });
    }, timeoutMs);
    conn.on('rx', onRx);
    void Promise.resolve()
      .then(() => conn.sendToRadioFrame(frame))
      .catch((error: unknown) => {
        finish(() => {
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
  });
}

/** Error used when the active radio connection was superseded during scope verification. */
export function meshcoreDefaultFloodScopeSupersededError(): Error {
  return new Error(MESHCORE_DEFAULT_FLOOD_SCOPE_SUPERSEDED_MESSAGE);
}

/** True when a scope operation was rejected because its radio connection was superseded. */
export function isMeshcoreDefaultFloodScopeSupersededError(error: unknown): boolean {
  return (
    error instanceof Error && error.message === MESHCORE_DEFAULT_FLOOD_SCOPE_SUPERSEDED_MESSAGE
  );
}

async function requireCurrentConnection<T>(
  run: () => Promise<T>,
  isCurrent: () => boolean,
): Promise<T> {
  try {
    const result = await run();
    if (!isCurrent()) {
      throw meshcoreDefaultFloodScopeSupersededError();
    }
    return result;
  } catch (e) {
    if (!isCurrent()) {
      if (isMeshcoreDefaultFloodScopeSupersededError(e)) {
        throw e;
      }
      throw new Error(MESHCORE_DEFAULT_FLOOD_SCOPE_SUPERSEDED_MESSAGE, { cause: e });
    }
    throw e;
  }
}

/** Mutable per-runtime record of the connection whose scope was last verified. */
export interface MeshcoreDefaultFloodScopeVerification {
  conn: MeshcoreRadioConnection | null;
}

/** Scope fields managed on the protocol runtime's device state. */
export interface MeshcoreFloodScopeStatePatch {
  meshcoreDefaultFloodScope?: MeshcoreDefaultFloodScope | null;
  meshcoreDefaultFloodScopeVerified?: boolean;
}

function setScopeState<S extends MeshcoreFloodScopeStatePatch>(
  setState: (updater: (prev: S) => S) => void,
  scope: MeshcoreDefaultFloodScope | null,
  verified: boolean,
): void {
  setState((prev) => ({
    ...prev,
    meshcoreDefaultFloodScope: verified ? scope : undefined,
    meshcoreDefaultFloodScopeVerified: verified,
  }));
}

async function runScopeUpdate<S extends MeshcoreFloodScopeStatePatch>(
  conn: MeshcoreRadioConnection,
  verification: MeshcoreDefaultFloodScopeVerification,
  isCurrent: () => boolean,
  setState: (updater: (prev: S) => S) => void,
  run: () => Promise<MeshcoreDefaultFloodScope | null>,
): Promise<void> {
  try {
    const scope = await run();
    verification.conn = conn;
    setScopeState(setState, scope, true);
  } catch (e) {
    if (isCurrent()) {
      verification.conn = null;
      setScopeState(setState, null, false);
    }
    throw e;
  }
}

/** Reset scope state for a new connection, then read it when companion firmware supports it. */
export async function loadMeshcoreDefaultFloodScopeForConnection<
  S extends MeshcoreFloodScopeStatePatch,
>(
  conn: MeshcoreRadioConnection,
  supported: boolean,
  verification: MeshcoreDefaultFloodScopeVerification,
  isCurrent: () => boolean,
  read: () => Promise<MeshcoreDefaultFloodScope | null>,
  setState: (updater: (prev: S) => S) => void,
): Promise<void> {
  if (!isCurrent()) return;
  verification.conn = null;
  setScopeState(setState, null, false);
  if (!supported) return;
  try {
    const scope = await read();
    if (!isCurrent()) return;
    verification.conn = conn;
    setScopeState(setState, scope, true);
  } catch (e) {
    if (isCurrent()) {
      verification.conn = null;
      setScopeState(setState, null, false);
    }
    throw e;
  }
}

/** Read the default flood scope, failing distinctly if the active connection was superseded. */
function readMeshcoreDefaultFloodScopeChecked(
  conn: MeshcoreRadioConnection,
  isCurrent: () => boolean,
): Promise<MeshcoreDefaultFloodScope | null> {
  return requireCurrentConnection(() => readMeshcoreDefaultFloodScope(conn), isCurrent);
}

/** Write the default flood scope, failing distinctly if the active connection was superseded. */
function setMeshcoreDefaultFloodScopeChecked(
  conn: MeshcoreRadioConnection,
  input: string | null,
  isCurrent: () => boolean,
): Promise<MeshcoreDefaultFloodScope | null> {
  return requireCurrentConnection(
    () => setMeshcoreDefaultFloodScopeOnRadio(conn, input),
    isCurrent,
  );
}

/** Re-read the scope once per connection before a flood advert when it is not verified yet. */
export async function ensureMeshcoreDefaultFloodScopeForConnection<
  S extends MeshcoreFloodScopeStatePatch,
>(
  conn: MeshcoreRadioConnection,
  supported: boolean,
  verification: MeshcoreDefaultFloodScopeVerification,
  isCurrent: () => boolean,
  setState: (updater: (prev: S) => S) => void,
): Promise<void> {
  if (!supported || verification.conn === conn) return;
  await runScopeUpdate(conn, verification, isCurrent, setState, () =>
    readMeshcoreDefaultFloodScopeChecked(conn, isCurrent),
  );
}

/** Write the scope, updating verification state only for the still-current connection. */
export async function setMeshcoreDefaultFloodScopeForConnection<
  S extends MeshcoreFloodScopeStatePatch,
>(
  conn: MeshcoreRadioConnection,
  input: string | null,
  verification: MeshcoreDefaultFloodScopeVerification,
  isCurrent: () => boolean,
  setState: (updater: (prev: S) => S) => void,
): Promise<void> {
  await runScopeUpdate(conn, verification, isCurrent, setState, () =>
    setMeshcoreDefaultFloodScopeChecked(conn, input, isCurrent),
  );
}

/** Read the persisted radio default flood scope (firmware v1.15+). */
export function readMeshcoreDefaultFloodScope(
  conn: MeshcoreRadioConnection,
  timeoutMs = MESHCORE_DEFAULT_FLOOD_SCOPE_TIMEOUT_MS,
): Promise<MeshcoreDefaultFloodScope | null> {
  return runMeshcoreCompanionRequest(conn, () => readOnce(conn, timeoutMs));
}

/**
 * Persist the radio default flood scope and read it back to verify. Empty input clears it.
 * The key is derived as SHA-256("#" + name) first 16 bytes, matching firmware public regions.
 */
export function setMeshcoreDefaultFloodScopeOnRadio(
  conn: MeshcoreRadioConnection,
  input: string | null,
  timeoutMs = MESHCORE_DEFAULT_FLOOD_SCOPE_TIMEOUT_MS,
): Promise<MeshcoreDefaultFloodScope | null> {
  const normalized = input == null ? '' : normalizeMeshcoreDefaultFloodScopeName(input);
  if (normalized && !isValidMeshcoreDefaultFloodScopeName(normalized)) {
    return Promise.reject(new Error('Invalid MeshCore default flood scope name'));
  }
  return runMeshcoreCompanionRequest(conn, async () => {
    let frame: Uint8Array;
    let expectedKeyHex: string | null = null;
    if (!normalized) {
      frame = buildClearMeshcoreDefaultFloodScopeFrame();
    } else {
      const key = await meshcoreDefaultFloodScopeKeyFromName(normalized);
      if (!key) throw new Error('Invalid MeshCore default flood scope name');
      expectedKeyHex = bytesToHex(key);
      frame = buildSetMeshcoreDefaultFloodScopeFrame(normalized, key);
    }
    await setOnce(conn, frame, timeoutMs);
    const applied = await readOnce(conn, timeoutMs);
    if (!normalized) {
      if (applied) throw new Error('MeshCore default flood scope did not clear');
      return null;
    }
    if (
      !applied ||
      normalizeMeshcoreDefaultFloodScopeName(applied.name) !== normalized ||
      applied.keyHex !== expectedKeyHex
    ) {
      throw new Error('MeshCore default flood scope did not apply');
    }
    return applied;
  });
}
