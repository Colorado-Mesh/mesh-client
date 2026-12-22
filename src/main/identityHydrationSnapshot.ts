/**
 * Combined SQLite snapshots for cold identity hydration (one IPC round-trip per protocol).
 * Production ships this as sibling `identity-hydration.js` so it stays out of measured index.js.
 */

import type { IpcMain } from 'electron';

import { clampQueryLimit } from '../shared/clampQueryLimit';
import {
  IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
  IDENTITY_HYDRATION_NODE_LIMIT_MAX,
} from '../shared/identityNodeHydrationLimits';
import { parseMeshBeaconMessageMeta } from '../shared/meshBeaconMessage';
import { effectiveMessageTimestampMs } from '../shared/messageTimestampSkew';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import { sanitizeUnicodeReactionScalar } from '../shared/reactionEmoji';
import {
  readListableMeshcoreSourceNodes,
  readMeshtasticListableNodesPage,
} from './countNodeListRows';
import type { NodeSqliteDB } from './db-compat';
import {
  type MeshcoreHydrationLoadLimits,
  selectMeshcoreMessagesForHydration,
} from './meshcoreHydrationSelect';
import { mtMcIdentityMatchSql, requireMtMcIdentityId } from './mtMcIdentityDb';

export { type MeshcoreHydrationLoadLimits, selectMeshcoreMessagesForHydration };

const MESHTASTIC_MESSAGE_COLUMNS = `id, sender_id, sender_name, payload, channel, timestamp,
         packet_id AS packetId, status, error, emoji, reply_id AS replyId, to_node,
         mqtt_status AS mqttStatus, received_via AS receivedVia,
         reply_preview_text AS replyPreviewText, reply_preview_sender AS replyPreviewSender,
         rx_hops AS rxHops, via_store_forward AS viaStoreForward,
         radio_node_id AS radioNodeId, channel_key AS channelKey, received_at AS receivedAt,
         mesh_beacon AS meshBeacon, local_outbound AS localOutbound`;

function mapMeshtasticMessageRow(r: Record<string, unknown>): Record<string, unknown> {
  const {
    to_node,
    emoji: emojiRaw,
    viaStoreForward: viaSfRaw,
    meshBeacon: meshBeaconRaw,
    localOutbound: localOutboundRaw,
    ...rest
  } = r;
  const emoji =
    emojiRaw != null ? (sanitizeUnicodeReactionScalar(emojiRaw) ?? undefined) : undefined;
  const viaStoreForward = viaSfRaw === 1 || viaSfRaw === true;
  const meshBeacon = parseMeshBeaconMessageMeta(meshBeaconRaw);
  return {
    ...rest,
    emoji,
    to: to_node ?? undefined,
    ...(viaStoreForward ? { viaStoreForward: true } : {}),
    ...(meshBeacon ? { meshBeacon } : {}),
    ...(localOutboundRaw === 1 || localOutboundRaw === true ? { localOutbound: true } : {}),
  };
}

/**
 * Newest Meshtastic chat rows, newest first. "Newest" is by receipt (`received_at`), not by a
 * radio's `timestamp`: a packet stamped by another radio's clock (MQTT gateway, Store & Forward)
 * must not fall out of the window it arrived in. Rows saved before receipt times were kept, and
 * rows copied in by a database merge, keep their `timestamp` as the key.
 */
export function readMeshtasticMessages(
  db: NodeSqliteDB,
  identityId: string,
  channel?: unknown,
  limit?: unknown,
): Record<string, unknown>[] {
  const safeLimit = clampQueryLimit(limit, { default: 1000, max: 10000 });
  const identityMatch = mtMcIdentityMatchSql();
  const identityBind = {
    identity_id: identityId,
    offline_identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID,
  };
  let rows: Record<string, unknown>[];
  if (channel != null) {
    const ch = Number(channel);
    if (!Number.isFinite(ch) || ch < 0) throw new Error('Invalid non-negative integer');
    rows = db
      .prepareOnce(
        `SELECT ${MESHTASTIC_MESSAGE_COLUMNS} FROM messages WHERE ${identityMatch} AND channel = @channel ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT @limit`,
      )
      .all<Record<string, unknown>>({ ...identityBind, channel: ch >>> 0, limit: safeLimit });
  } else {
    rows = db
      .prepareOnce(
        `SELECT ${MESHTASTIC_MESSAGE_COLUMNS} FROM messages WHERE ${identityMatch} ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT @limit`,
      )
      .all<Record<string, unknown>>({ ...identityBind, limit: safeLimit });
  }
  return rows.map(mapMeshtasticMessageRow);
}

/**
 * Newest rows from `nodes`, optional LIMIT, always merged with protected rows (favourited and
 * MeshCore-sourced). Later pages / `ensureNodeRecordFromDb` should upsert (not replace) so live
 * RF rows and protected nodes stay available after staged cold start.
 */
export function readNodesTableForHydration(
  db: NodeSqliteDB,
  nodeLimit?: unknown,
  opts?: { listableOnly?: boolean },
): unknown[] {
  const limit = clampQueryLimit(nodeLimit, {
    default: IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
    max: IDENTITY_HYDRATION_NODE_LIMIT_MAX,
  });
  // Meshtastic cold start must not spend the page on Chat/Repeater/Room/Sensor rows the
  // renderer drops. MeshCore hydration still reads those rows (hop overlay).
  if (opts?.listableOnly) {
    const page = readMeshtasticListableNodesPage(db, limit);
    const sourced = readListableMeshcoreSourceNodes(db);
    if (sourced.length === 0) return page;
    const pageIds = new Set(page.map((row) => row.node_id));
    const out: { node_id: number }[] = [...page];
    for (const row of sourced) {
      if (!pageIds.has(row.node_id)) out.push(row);
    }
    return out;
  }
  const recent = db
    .prepareOnce('SELECT * FROM nodes ORDER BY last_heard DESC, node_id DESC LIMIT @limit')
    .all<{ node_id: number }>({ limit });
  const protectedRows = db
    .prepareOnce(`SELECT * FROM nodes WHERE COALESCE(favorited, 0) = 1 OR source = 'meshcore'`)
    .all<{ node_id: number }>();
  if (protectedRows.length === 0) return recent;
  // Keep newest-first order for the page, then append protected-only rows.
  const recentIds = new Set(recent.map((r) => r.node_id));
  const out: { node_id: number }[] = [...recent];
  for (const row of protectedRows) {
    if (!recentIds.has(row.node_id)) out.push(row);
  }
  return out;
}

/** One-shot Meshtastic cold hydrate: nodes + MeshCore contact hops + newest messages. */
export function readMeshtasticIdentityHydration(
  db: NodeSqliteDB,
  identityId: string,
  messageLimit?: number,
  nodeLimit?: unknown,
): {
  nodes: unknown[];
  meshcoreContacts: unknown[];
  messages: unknown[];
} {
  const nodes = readNodesTableForHydration(db, nodeLimit, { listableOnly: true });
  // Hop-overlay contacts are stored under the MeshCore identity bucket (paired offline slots).
  const meshcoreContacts = db
    .prepareOnce(`SELECT * FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()}`)
    .all({
      identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
      offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
    });
  return {
    nodes,
    meshcoreContacts,
    messages: readMeshtasticMessages(db, identityId, undefined, messageLimit),
  };
}

/** One-shot MeshCore cold hydrate: contacts + nodes + hop history + fair message window. */
export function readMeshcoreIdentityHydration(
  db: NodeSqliteDB,
  identityId: string,
  limits?: {
    globalLimit?: number;
    perChannelLimit?: number;
    roomLimit?: number;
    nodeLimit?: number;
  },
): {
  contacts: unknown[];
  nodes: unknown[];
  hopHistory: unknown[];
  messages: unknown[];
} {
  const contacts = db
    .prepareOnce(`SELECT * FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()}`)
    .all({
      identity_id: identityId,
      offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
    });
  const nodes = readNodesTableForHydration(db, limits?.nodeLimit);
  const hopHistory = db.prepareOnce('SELECT * FROM meshcore_hop_history').all();
  const rows = selectMeshcoreMessagesForHydration(db, identityId, {
    globalLimit: clampQueryLimit(limits?.globalLimit, { default: 500, max: 10000 }),
    perChannelLimit: clampQueryLimit(limits?.perChannelLimit, { default: 100, max: 10000 }),
    roomLimit: clampQueryLimit(limits?.roomLimit, { default: 200, max: 10000 }),
  });
  return {
    contacts,
    nodes,
    hopHistory,
    messages: rows.map((row) => ({
      ...row,
      timestamp: effectiveMessageTimestampMs(Number(row.timestamp)),
    })),
  };
}

export interface IdentityHydrationIpcDeps {
  ipcMain: IpcMain;
  assertIpcSender: (event: unknown, channel: string) => void;
  getDbForIpc: (channel: string) => NodeSqliteDB | null;
  finishDbIpcHandler: (channel: string, err: unknown) => void;
  /** `wasDatabaseCreatedThisLaunch` from database.ts (first-run setup, issue #1542). */
  wasDatabaseCreatedThisLaunch: () => boolean;
}

/** Register batched identity-hydration IPC (called from main after sibling load). */
export function registerIdentityHydrationIpcHandlers(deps: IdentityHydrationIpcDeps): void {
  const { ipcMain, assertIpcSender, getDbForIpc, finishDbIpcHandler } = deps;

  // Lives in this sibling (not index.js) to keep the measured main bundle under budget. Lets the
  // renderer offer first-run protocol setup only on a fresh install.
  ipcMain.handle('db:wasCreatedThisLaunch', (event) => {
    assertIpcSender(event, 'db:wasCreatedThisLaunch');
    return deps.wasDatabaseCreatedThisLaunch();
  });

  ipcMain.handle(
    'db:getMessages',
    (event, identityId: unknown, channel?: unknown, limit: unknown = 200) => {
      try {
        assertIpcSender(event, 'db:getMessages');
        const db = getDbForIpc('db:getMessages');
        if (!db) return [];
        const identity = requireMtMcIdentityId(identityId, 'db:getMessages');
        return readMeshtasticMessages(db, identity, channel, limit);
      } catch (err) {
        finishDbIpcHandler('db:getMessages', err);
      }
    },
  );

  ipcMain.handle(
    'db:getMeshtasticIdentityHydration',
    (event, identityId: unknown, messageLimit?: number, nodeLimit?: number) => {
      try {
        assertIpcSender(event, 'db:getMeshtasticIdentityHydration');
        const db = getDbForIpc('db:getMeshtasticIdentityHydration');
        if (!db) return { nodes: [], meshcoreContacts: [], messages: [] };
        const identity = requireMtMcIdentityId(identityId, 'db:getMeshtasticIdentityHydration');
        return readMeshtasticIdentityHydration(db, identity, messageLimit, nodeLimit);
      } catch (err) {
        finishDbIpcHandler('db:getMeshtasticIdentityHydration', err);
      }
    },
  );

  ipcMain.handle(
    'db:getMeshcoreIdentityHydration',
    (
      event,
      identityId: unknown,
      limits?: {
        globalLimit?: number;
        perChannelLimit?: number;
        roomLimit?: number;
        nodeLimit?: number;
      },
    ) => {
      try {
        assertIpcSender(event, 'db:getMeshcoreIdentityHydration');
        const db = getDbForIpc('db:getMeshcoreIdentityHydration');
        if (!db) return { contacts: [], nodes: [], hopHistory: [], messages: [] };
        const identity = requireMtMcIdentityId(identityId, 'db:getMeshcoreIdentityHydration');
        return readMeshcoreIdentityHydration(db, identity, limits);
      } catch (err) {
        finishDbIpcHandler('db:getMeshcoreIdentityHydration', err);
      }
    },
  );
}
