import { MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS } from '@/renderer/hooks/meshcore/meshcoreHookPreamble';

import { errLikeToLogString } from './errLikeToLogString';
import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import type { MeshcoreTraceRoutePrimeConn } from './meshcoreTraceRoutePrime';

const openReads = new WeakMap<
  object,
  { contacts: Promise<MeshCoreContactRaw[]>; askedAt: number }
>();

/**
 * The contact list for a ping. meshcore.js keeps a `getContacts()` open until the radio ends a
 * list, also after the caller stopped waiting, and the end of any list ends every open read with
 * what came in since that read started. So pings on one connection share a read until it ends, and
 * a second one cannot get half a list. When the request or the end of its list got lost, a later
 * ping asks the radio again. The read may never end: give each call its own time limit.
 */
export function readMeshcoreContactsForPing(
  conn: Pick<MeshcoreTraceRoutePrimeConn, 'getContacts'>,
): Promise<MeshCoreContactRaw[]> {
  const open = openReads.get(conn);
  if (open) {
    if (Date.now() - open.askedAt >= MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS) {
      open.askedAt = Date.now();
      // The list that ends next also ends the open read, which then has all of it. A read that
      // starts here would miss what a slow list brought so far.
      void conn.getContacts().catch((e: unknown) => {
        console.debug('[meshcorePingContactsRead] asking again failed ' + errLikeToLogString(e));
      });
    }
    return open.contacts;
  }
  // Newest first: the open read has a contact twice when the radio was asked again.
  const contacts = conn.getContacts().then((list) => list.toReversed());
  openReads.set(conn, { contacts, askedAt: Date.now() });
  const forget = () => openReads.delete(conn);
  void contacts.then(forget, forget);
  return contacts;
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
