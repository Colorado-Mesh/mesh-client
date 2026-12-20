/**
 * Cheap COUNT(*) helpers for the Nodes/Contacts list partial-hydrate banner.
 * Must match what each protocol's list can actually load into memory.
 */

import { MESHCORE_CONTACT_HW_LABELS } from '../shared/meshcoreContactHwLabels';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { mtMcIdentityMatchSql } from './mtMcIdentityDb';

export type NodeListCountProtocol = 'meshtastic' | 'meshcore';

/** Rows the Meshtastic node list can show. Excludes MeshCore contact-type `hw_model` labels. */
function meshtasticListableHwModelSql(): { sql: string; binds: readonly string[] } {
  const placeholders = MESHCORE_CONTACT_HW_LABELS.map(() => '?').join(', ');
  return {
    sql: `(hw_model IS NULL OR TRIM(hw_model) = '' OR hw_model NOT IN (${placeholders}))`,
    binds: MESHCORE_CONTACT_HW_LABELS,
  };
}

export function countMeshtasticListableNodes(db: NodeSqliteDB): number {
  const { sql, binds } = meshtasticListableHwModelSql();
  const row = db
    .prepareOnce(`SELECT COUNT(*) AS count FROM nodes WHERE ${sql}`)
    .get<{ count: number }>(...binds);
  return typeof row?.count === 'number' ? row.count : 0;
}

/**
 * Newest listable Meshtastic nodes, plus any older favorited listable row the page missed.
 * MeshCore contact-type labels are excluded here so they cannot fill the LIMIT and hide real nodes.
 */
/**
 * Listable rows stored with `source = 'meshcore'` (hop/position overlay), excluding
 * Chat/Repeater/Room/Sensor labels. Used by the Meshtastic cold snapshot only.
 */
export function readListableMeshcoreSourceNodes(db: NodeSqliteDB): { node_id: number }[] {
  const { sql, binds } = meshtasticListableHwModelSql();
  return db
    .prepareOnce(`SELECT * FROM nodes WHERE source = 'meshcore' AND ${sql}`)
    .all<{ node_id: number }>(...binds);
}

export function readMeshtasticListableNodesPage(
  db: NodeSqliteDB,
  limit: number,
): { node_id: number }[] {
  const { sql, binds } = meshtasticListableHwModelSql();
  const recent = db
    .prepareOnce(`SELECT * FROM nodes WHERE ${sql} ORDER BY last_heard DESC, node_id DESC LIMIT ?`)
    .all<{ node_id: number }>(...binds, limit);
  const favorites = db
    .prepareOnce(`SELECT * FROM nodes WHERE COALESCE(favorited, 0) = 1 AND ${sql}`)
    .all<{ node_id: number }>(...binds);
  if (favorites.length === 0) return recent;
  const recentIds = new Set(recent.map((row) => row.node_id));
  const out: { node_id: number }[] = [...recent];
  for (const row of favorites) {
    if (!recentIds.has(row.node_id)) out.push(row);
  }
  return out;
}

/** MeshCore Contacts list is driven by `meshcore_contacts`, not the shared nodes table. */
export function countMeshcoreListableContacts(db: NodeSqliteDB, identityId: string): number {
  const row = db
    .prepareOnce(`SELECT COUNT(*) AS count FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()}`)
    .get<{ count: number }>({
      identity_id: identityId,
      offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
    });
  return typeof row?.count === 'number' ? row.count : 0;
}

export function countNodeListRows(
  db: NodeSqliteDB,
  protocol: NodeListCountProtocol,
  identityId?: string,
): number {
  if (protocol === 'meshcore') {
    return countMeshcoreListableContacts(db, identityId ?? OFFLINE_MESHCORE_IDENTITY_ID);
  }
  return countMeshtasticListableNodes(db);
}
