import type { MeshProtocol } from '../shared/meshProtocol';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';

export const MT_MC_IDENTITY_MAX_LEN = 128;

export function offlineIdentityIdForMtMcProtocol(protocol: 'meshtastic' | 'meshcore'): string {
  return protocol === 'meshtastic' ? OFFLINE_MESHTASTIC_IDENTITY_ID : OFFLINE_MESHCORE_IDENTITY_ID;
}

export function clampMtMcIdentityId(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return raw.trim().slice(0, MT_MC_IDENTITY_MAX_LEN);
}

export function requireMtMcIdentityId(raw: unknown, channel: string): string {
  const id = clampMtMcIdentityId(raw);
  if (!id) throw new Error(`${channel}: identityId required`);
  return id;
}

/** Match rows still at the v56 default until claim or persist stamps them. */
export function mtMcIdentityMatchSql(column = 'identity_id'): string {
  return `(${column} = @identity_id OR (${column} = '' AND @identity_id = @offline_identity_id))`;
}

/** Positional `?` form for legacy `db.prepare(...).all(...)` call sites. */
export function mtMcIdentityMatchSqlPositional(column = 'identity_id'): string {
  return `(${column} = ? OR (${column} = '' AND ? = ?))`;
}

/**
 * Stamp legacy rows (`identity_id = ''`) for Meshtastic/MeshCore chat tables with the offline
 * (Home) bucket, which is where {@link mtMcIdentityMatchSql} already reads them. Any other
 * identity (a travel mesh profile, a live radio) claims nothing, so a profile that hydrates
 * first cannot take Home's history or rows a later merge adds.
 */
export function claimLegacyMtMcIdentityOn(
  db: NodeSqliteDB,
  protocol: MeshProtocol,
  identityId: string,
): { messages: number; contacts: number } {
  if (!identityId || (protocol !== 'meshtastic' && protocol !== 'meshcore')) {
    return { messages: 0, contacts: 0 };
  }
  if (identityId !== offlineIdentityIdForMtMcProtocol(protocol)) {
    return { messages: 0, contacts: 0 };
  }
  if (protocol === 'meshtastic') {
    const messages = Number(
      db.prepareOnce(`UPDATE messages SET identity_id = ? WHERE identity_id = ''`).run(identityId)
        .changes,
    );
    return { messages, contacts: 0 };
  }
  const messages = Number(
    db
      .prepareOnce(`UPDATE meshcore_messages SET identity_id = ? WHERE identity_id = ''`)
      .run(identityId).changes,
  );
  const contacts = Number(
    db
      .prepareOnce(`UPDATE meshcore_contacts SET identity_id = ? WHERE identity_id = ''`)
      .run(identityId).changes,
  );
  return { messages, contacts };
}

/** One-time v56: stamp empty identity buckets to offline slots so fresh upgrades are readable before claim. */
export function backfillV56MtMcOfflineIdentityIds(db: NodeSqliteDB): void {
  db.prepareOnce(`UPDATE messages SET identity_id = ? WHERE identity_id = ''`).run(
    OFFLINE_MESHTASTIC_IDENTITY_ID,
  );
  db.prepareOnce(`UPDATE meshcore_messages SET identity_id = ? WHERE identity_id = ''`).run(
    OFFLINE_MESHCORE_IDENTITY_ID,
  );
  db.prepareOnce(`UPDATE meshcore_contacts SET identity_id = ? WHERE identity_id = ''`).run(
    OFFLINE_MESHCORE_IDENTITY_ID,
  );
}
