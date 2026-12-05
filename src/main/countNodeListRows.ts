/**
 * Cheap COUNT(*) helpers for the Nodes/Contacts list partial-hydrate banner.
 * Must match what each protocol's list can actually load into memory.
 */

import { MESHCORE_CONTACT_HW_LABELS } from '../shared/meshcoreContactHwLabels';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { mtMcIdentityMatchSql } from './mtMcIdentityDb';

export type NodeListCountProtocol = 'meshtastic' | 'meshcore';

/**
 * Meshtastic Node Database ignores MeshCore contact-type labels that were
 * incorrectly persisted via `db.saveNode` (same filter as
 * `buildMeshtasticNodeMapFromDbRows`).
 */
export function countMeshtasticListableNodes(db: NodeSqliteDB): number {
  const placeholders = MESHCORE_CONTACT_HW_LABELS.map(() => '?').join(', ');
  const row = db
    .prepareOnce(
      `SELECT COUNT(*) AS count FROM nodes
       WHERE hw_model IS NULL OR TRIM(hw_model) = '' OR hw_model NOT IN (${placeholders})`,
    )
    .get(...MESHCORE_CONTACT_HW_LABELS) as { count: number } | undefined;
  return typeof row?.count === 'number' ? row.count : 0;
}

/** MeshCore Contacts list is driven by `meshcore_contacts`, not the shared nodes table. */
export function countMeshcoreListableContacts(db: NodeSqliteDB, identityId: string): number {
  const row = db
    .prepareOnce(`SELECT COUNT(*) AS count FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()}`)
    .get({
      identity_id: identityId,
      offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
    }) as { count: number } | undefined;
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
