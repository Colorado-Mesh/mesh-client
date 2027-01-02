import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import type { MeshcoreTraceRoutePrimeConn } from './meshcoreTraceRoutePrime';

const pendingReads = new WeakMap<object, Promise<MeshCoreContactRaw[]>>();

/**
 * The contact list for a ping. meshcore.js keeps a `getContacts()` open until the radio ends a
 * list, also after the caller stopped waiting, and the end of any list ends every open read with
 * what came in since that read started. So pings on one connection share a read until it ends, and
 * a second one cannot get half a list. The read may never end: give each call its own time limit.
 */
export function readMeshcoreContactsForPing(
  conn: Pick<MeshcoreTraceRoutePrimeConn, 'getContacts'>,
): Promise<MeshCoreContactRaw[]> {
  const pending = pendingReads.get(conn);
  if (pending) return pending;
  const read = conn.getContacts();
  pendingReads.set(conn, read);
  const forget = () => pendingReads.delete(conn);
  void read.then(forget, forget);
  return read;
}

/** The connection as the route lookup of a ping uses it, with the contact read shared. */
export function meshcorePingPrimeConn(
  conn: MeshcoreTraceRoutePrimeConn,
): MeshcoreTraceRoutePrimeConn {
  return {
    getContacts: () => readMeshcoreContactsForPing(conn),
    sendFloodAdvert: () => conn.sendFloodAdvert(),
    on: (event, cb) => {
      conn.on(event, cb);
    },
    off: (event, cb) => {
      conn.off(event, cb);
    },
  };
}
