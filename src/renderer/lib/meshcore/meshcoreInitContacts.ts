/**
 * initConn contact dump with stall detection.
 *
 * meshcore.js `getContacts()` resolves only on EndOfContacts and has no timeout, so one dropped
 * BLE notify frame hangs it forever. Track Contact frames as progress, fail fast on an idle gap,
 * and retry the dump once on the same link before the caller tears the transport down.
 *
 * The idle timer rejects the wrapper and drops its listener, but it does not abort
 * `getContacts()`. The retry waits until that promise settles. If it is still running after the
 * stall grace window, the stall error is rethrown so the caller tears the link down promptly
 * instead of starting a second dump (or idling until the total cap).
 */

import type { MeshCoreContactRaw } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import {
  MESHCORE_INIT_CONTACTS_IDLE_TIMEOUT_MS,
  MESHCORE_INIT_CONTACTS_STALL_GRACE_MS,
} from '@/renderer/lib/timeConstants';

/** meshcore.js `Constants.ResponseCodes.ContactsStart`: how many contacts the radio will send. */
export const MESHCORE_RESPONSE_CONTACTS_START = 2;
/** meshcore.js `Constants.ResponseCodes.Contact`. */
export const MESHCORE_RESPONSE_CONTACT = 3;

export interface MeshcoreInitContactsConn {
  on(event: string | number, cb: (...args: unknown[]) => void): void;
  off(event: string | number, cb: (...args: unknown[]) => void): void;
  getContacts(): Promise<MeshCoreContactRaw[]>;
}

const completeLists = new WeakSet<MeshCoreContactRaw[]>();

/** Only a complete contact list shows which contacts are no longer on the radio. */
export function isCompleteMeshcoreContactList(contacts: MeshCoreContactRaw[]): boolean {
  return completeLists.has(contacts);
}

/**
 * `getContacts()` ends at the next EndOfContacts. It also resolves when a frame got lost, or with
 * the rest of a list that was already on its way. Such a list is not complete.
 */
export async function getMeshcoreContacts(
  conn: MeshcoreInitContactsConn,
): Promise<MeshCoreContactRaw[]> {
  let announced = Infinity;
  const onStart = (start: unknown): void => {
    announced = (start as { count: number }).count;
  };
  conn.on(MESHCORE_RESPONSE_CONTACTS_START, onStart);
  try {
    const contacts = await conn.getContacts();
    if (contacts.length >= announced) completeLists.add(contacts);
    else {
      console.debug(
        `[meshcoreInitContacts] incomplete contact list: ${contacts.length} of ${announced}`,
      );
    }
    return contacts;
  } finally {
    conn.off(MESHCORE_RESPONSE_CONTACTS_START, onStart);
  }
}

export interface FetchMeshcoreContactsForInitOpts {
  /** Hard cap across both attempts. */
  totalTimeoutMs: number;
  idleTimeoutMs?: number;
  /** After an idle stall, max wait for the stalled dump to settle before rethrowing the stall. */
  stallGraceMs?: number;
  onStallRetry?: (info: { contactsBeforeStall: number; idleTimeoutMs: number }) => void;
  /** When true after a stall, skip the retry so a superseded setup never re-dumps on its old conn. */
  isCancelled?: () => boolean;
}

export class MeshcoreContactsStallError extends Error {
  readonly contactsBeforeStall: number;

  constructor(idleTimeoutMs: number, contactsBeforeStall: number) {
    super(
      `getContacts stalled after ${idleTimeoutMs}ms idle (${contactsBeforeStall} contacts received)`,
    );
    this.name = 'MeshcoreContactsStallError';
    this.contactsBeforeStall = contactsBeforeStall;
  }
}

export class MeshcoreContactsTimeoutError extends Error {
  constructor(totalTimeoutMs: number) {
    super(`getContacts timed out after ${totalTimeoutMs}ms`);
    this.name = 'MeshcoreContactsTimeoutError';
  }
}

interface ContactsAttempt {
  result: Promise<MeshCoreContactRaw[]>;
  /** Resolves when this attempt's `getContacts()` settles, even after an idle reject. */
  dumpSettled: Promise<void>;
}

function runAttempt(
  conn: MeshcoreInitContactsConn,
  idleTimeoutMs: number,
  totalTimeoutMs: number,
  deadline: number,
): ContactsAttempt {
  let markDumpSettled: () => void = () => {};
  const dumpSettled = new Promise<void>((resolve) => {
    markDumpSettled = resolve;
  });
  const result = new Promise<MeshCoreContactRaw[]>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      markDumpSettled();
      reject(new MeshcoreContactsTimeoutError(totalTimeoutMs));
      return;
    }
    let received = 0;
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      settled = true;
      conn.off(MESHCORE_RESPONSE_CONTACT, onContact);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      clearTimeout(totalTimer);
    };
    const fail = (err: Error): void => {
      if (settled) return;
      cleanup();
      reject(err);
    };
    const armIdle = (): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        fail(new MeshcoreContactsStallError(idleTimeoutMs, received));
      }, idleTimeoutMs);
    };
    function onContact(): void {
      if (settled) return;
      received += 1;
      armIdle();
    }

    conn.on(MESHCORE_RESPONSE_CONTACT, onContact);
    const totalTimer = setTimeout(() => {
      fail(new MeshcoreContactsTimeoutError(totalTimeoutMs));
    }, remaining);
    armIdle();

    getMeshcoreContacts(conn).then(
      (contacts) => {
        markDumpSettled();
        if (settled) return;
        cleanup();
        resolve(contacts);
      },
      (e: unknown) => {
        markDumpSettled();
        fail(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
  return { result, dumpSettled };
}

/** True when `getContacts()` settled before `deadline`. */
function waitForDumpOrDeadline(dumpSettled: Promise<void>, deadline: number): Promise<boolean> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (settled: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(settled);
    };
    const timer = setTimeout(() => {
      finish(false);
    }, remaining);
    void dumpSettled.then(() => {
      finish(true);
    });
  });
}

/** Fetch the radio contact list for initConn; one same-link retry after an idle stall. */
export async function fetchMeshcoreContactsForInit(
  conn: MeshcoreInitContactsConn,
  opts: FetchMeshcoreContactsForInitOpts,
): Promise<MeshCoreContactRaw[]> {
  const idleTimeoutMs = opts.idleTimeoutMs ?? MESHCORE_INIT_CONTACTS_IDLE_TIMEOUT_MS;
  const deadline = Date.now() + opts.totalTimeoutMs;
  const first = runAttempt(conn, idleTimeoutMs, opts.totalTimeoutMs, deadline);
  try {
    return await first.result;
  } catch (e) {
    if (!(e instanceof MeshcoreContactsStallError) || opts.isCancelled?.()) throw e;
    const stallGraceMs = opts.stallGraceMs ?? MESHCORE_INIT_CONTACTS_STALL_GRACE_MS;
    const graceDeadline = Math.min(deadline, Date.now() + stallGraceMs);
    const dumped = await waitForDumpOrDeadline(first.dumpSettled, graceDeadline);
    if (opts.isCancelled?.()) throw e;
    if (deadline - Date.now() <= 0) {
      throw new MeshcoreContactsTimeoutError(opts.totalTimeoutMs);
    }
    if (!dumped) throw e;
    opts.onStallRetry?.({ contactsBeforeStall: e.contactsBeforeStall, idleTimeoutMs });
    return await runAttempt(conn, idleTimeoutMs, opts.totalTimeoutMs, deadline).result;
  }
}
