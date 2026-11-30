// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  MESHCORE_CONTACT_TYPE_ROOM,
  MESHCORE_ROOM_MESSAGE_CHANNEL,
} from '../shared/meshcoreContactHwLabels';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import {
  clearMeshcoreRepeatersOn,
  clearMeshcoreRoomsOn,
  deleteMeshcoreContactOn,
  markAllMeshcoreContactsOffRadioOn,
  type MeshcoreContactUpsertParams,
  saveMeshcoreContactsBatchOn,
  updateMeshcoreContactFavoritedOn,
} from './database';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

const HOME = OFFLINE_MESHCORE_IDENTITY_ID;
const TRAVEL = 'mp:travel:mc';
const REPEATER = 2;

function pubkey(nodeId: number): string {
  return nodeId.toString(16).padStart(64, '0');
}

function contactRow(nodeId: number, synced: string | null = null): MeshcoreContactUpsertParams {
  return {
    node_id: nodeId,
    public_key: pubkey(nodeId),
    adv_name: `Node ${nodeId}`,
    contact_type: 1,
    last_advert: null,
    adv_lat: null,
    adv_lon: null,
    last_snr: null,
    last_rssi: null,
    nickname: null,
    contact_flags: 0,
    hops_away: null,
    on_radio: 1,
    last_synced_from_radio: synced,
  };
}

describe('MeshCore contact writes stay inside one mesh profile', () => {
  let db: NodeSqliteDB;

  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
  });

  afterEach(() => {
    db.close();
  });

  function insertContact(identity: string, nodeId: number, type: number, onRadio = 1): void {
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, favorited, on_radio)
       VALUES (?, ?, ?, ?, 0, ?)`,
    ).run(identity, nodeId, pubkey(nodeId), type, onRadio);
  }

  function contactsOf(
    identity: string,
  ): { node_id: number; on_radio: number; favorited: number }[] {
    return db
      .prepareOnce(
        'SELECT node_id, on_radio, favorited FROM meshcore_contacts WHERE identity_id = ? ORDER BY node_id',
      )
      .all(identity) as { node_id: number; on_radio: number; favorited: number }[];
  }

  it('saves a radio contact batch under the identity it is given, with its snapshot reset', () => {
    insertContact(HOME, 1, 1, 1);
    insertContact(TRAVEL, 2, 1, 1);
    saveMeshcoreContactsBatchOn(
      db,
      [contactRow(3, '2026-01-01T00:00:02.000Z')],
      '2026-01-01T00:00:01.000Z',
      TRAVEL,
    );
    // The travel radio's address book lands under travel, and only travel's stale rows reset.
    expect(contactsOf(TRAVEL)).toEqual([
      { node_id: 2, on_radio: 0, favorited: 0 },
      { node_id: 3, on_radio: 1, favorited: 0 },
    ]);
    expect(contactsOf(HOME)).toEqual([{ node_id: 1, on_radio: 1, favorited: 0 }]);
  });

  it('resets only the given identity when a radio snapshot holds no contacts', () => {
    insertContact(HOME, 1, 1, 1);
    insertContact(TRAVEL, 2, 1, 1);
    saveMeshcoreContactsBatchOn(db, [], '2026-01-01T00:00:01.000Z', TRAVEL);
    expect(contactsOf(TRAVEL)).toEqual([{ node_id: 2, on_radio: 0, favorited: 0 }]);
    expect(contactsOf(HOME)).toEqual([{ node_id: 1, on_radio: 1, favorited: 0 }]);
  });

  it('creates a favorite row for a contact with no saved row', () => {
    expect(() => updateMeshcoreContactFavoritedOn(db, TRAVEL, 7, true, pubkey(7))).not.toThrow();
    expect(contactsOf(TRAVEL)).toEqual([{ node_id: 7, on_radio: 0, favorited: 1 }]);
  });

  it('favorites a node in the given profile only', () => {
    insertContact(HOME, 7, 1);
    insertContact(TRAVEL, 7, 1);
    updateMeshcoreContactFavoritedOn(db, TRAVEL, 7, true, pubkey(7));
    expect(contactsOf(TRAVEL)[0].favorited).toBe(1);
    expect(contactsOf(HOME)[0].favorited).toBe(0);
  });

  it('clears repeaters of the given profile only', () => {
    insertContact(HOME, 10, REPEATER);
    insertContact(TRAVEL, 11, REPEATER);
    expect(clearMeshcoreRepeatersOn(db, TRAVEL).changes).toBe(1);
    expect(contactsOf(HOME).map((r) => r.node_id)).toEqual([10]);
    expect(contactsOf(TRAVEL)).toEqual([]);
  });

  it('marks contacts off the radio in the given profile only', () => {
    insertContact(HOME, 1, 1, 1);
    insertContact(TRAVEL, 2, 1, 1);
    markAllMeshcoreContactsOffRadioOn(db, TRAVEL);
    expect(contactsOf(HOME)[0].on_radio).toBe(1);
    expect(contactsOf(TRAVEL)[0].on_radio).toBe(0);
  });

  function insertRoomPost(identity: string, roomId: number, payload: string): void {
    db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, 77, 'Alice', ?, ?, 1700000000000, 'acked', ?)`,
    ).run(identity, payload, MESHCORE_ROOM_MESSAGE_CHANNEL, roomId);
  }

  function postsOf(identity: string): string[] {
    return (
      db
        .prepareOnce('SELECT payload FROM meshcore_messages WHERE identity_id = ? ORDER BY payload')
        .all(identity) as { payload: string }[]
    ).map((r) => r.payload);
  }

  it('clears rooms and their posts in the given profile only', () => {
    const room = 0x1001;
    insertContact(HOME, room, MESHCORE_CONTACT_TYPE_ROOM);
    insertContact(TRAVEL, room, MESHCORE_CONTACT_TYPE_ROOM);
    insertRoomPost(HOME, room, 'home post');
    insertRoomPost(TRAVEL, room, 'travel post');
    expect(clearMeshcoreRoomsOn(db, TRAVEL).changes).toBe(1);
    expect(contactsOf(HOME).map((r) => r.node_id)).toEqual([room]);
    expect(postsOf(HOME)).toEqual(['home post']);
    expect(contactsOf(TRAVEL)).toEqual([]);
    expect(postsOf(TRAVEL)).toEqual([]);
  });

  it('deletes one room contact and its posts in the given profile only', () => {
    const room = 0x1002;
    insertContact(HOME, room, MESHCORE_CONTACT_TYPE_ROOM);
    insertContact(TRAVEL, room, MESHCORE_CONTACT_TYPE_ROOM);
    insertRoomPost(HOME, room, 'home post');
    insertRoomPost(TRAVEL, room, 'travel post');
    expect(deleteMeshcoreContactOn(db, TRAVEL, room).changes).toBe(1);
    expect(postsOf(HOME)).toEqual(['home post']);
    expect(postsOf(TRAVEL)).toEqual([]);
  });
});
