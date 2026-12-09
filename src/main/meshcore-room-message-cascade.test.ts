// @vitest-environment node
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MESHCORE_CONTACT_TYPE_ROOM,
  MESHCORE_ROOM_MESSAGE_CHANNEL,
} from '../shared/meshcoreContactHwLabels';
import { MESHCORE_DM_MESSAGE_CHANNEL } from '../shared/meshcoreMessageChannel';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import { joinUnderRoot } from '../shared/pathUnderRoot';
import {
  clearMeshcoreRoomsOn,
  deleteMeshcoreContactOn,
  deleteMeshcoreContactsByAgeOn,
  deleteMeshcoreContactsNeverAdvertisedOn,
  deleteMeshcoreMessagesForRoomServerIds,
  deleteOrphanMeshcoreRoomMessagesOn,
  deleteUnresolvedMeshcoreRoomMessageOn,
  pruneMeshcoreContactsByCountOn,
} from './database';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

const ROOM_PUBKEY = 'aa'.repeat(32);
const OTHER_PUBKEY = 'bb'.repeat(32);

describe('meshcore room message cascade SQL', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
    dir = undefined;
  });

  it('deletes room BBS rows for pruned room server ids and orphans', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-room-cascade-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
    ).run(0x1001, ROOM_PUBKEY, MESHCORE_CONTACT_TYPE_ROOM, 1_700_000_000);
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
    ).run(0x2002, OTHER_PUBKEY, 1, 1_700_000_000);

    const insertMsg = db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, 'acked', ?)`,
    );
    insertMsg.run(
      0x3003,
      'Alice',
      'hi room',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_100_000,
      0x1001,
    );
    insertMsg.run(
      0x3003,
      'Alice',
      'orphan',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_200_000,
      0x9999,
    );
    insertMsg.run(0x3003, 'Alice', 'channel', 0, 1_700_000_300_000, null);

    expect(deleteMeshcoreMessagesForRoomServerIds(db, [0x1001])).toBe(1);
    expect(
      (
        db
          .prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages WHERE room_server_id = 0x1001')
          .get() as { c: number }
      ).c,
    ).toBe(0);

    db.prepareOnce('DELETE FROM meshcore_contacts WHERE node_id = 0x1001').run();
    expect(deleteOrphanMeshcoreRoomMessagesOn(db, OFFLINE_MESHCORE_IDENTITY_ID)).toBe(1);
    expect(
      (db.prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages').get() as { c: number }).c,
    ).toBe(1);

    db.close();
  });

  it('deletes only the unresolved Unknown room copy', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-room-unknown-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    const insert = db.prepareOnce(
      `INSERT INTO meshcore_messages
        (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, ?, 'acked', ?)`,
    );
    insert.run(
      OFFLINE_MESHCORE_IDENTITY_ID,
      null,
      'Unknown',
      'same text',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_500_000,
      0x1001,
    );
    insert.run(
      OFFLINE_MESHCORE_IDENTITY_ID,
      0x41,
      'Bob',
      'same text',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_500_000,
      0x1001,
    );
    insert.run(
      OFFLINE_MESHCORE_IDENTITY_ID,
      null,
      'Unknown',
      'other',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_500_000,
      0x1001,
    );
    expect(
      deleteUnresolvedMeshcoreRoomMessageOn(db, OFFLINE_MESHCORE_IDENTITY_ID, {
        roomServerId: 0x1001,
        timestamp: 1_700_000_500_000,
        payload: 'same text',
      }).changes,
    ).toBe(1);
    expect(
      db
        .prepareOnce(
          'SELECT sender_name, payload FROM meshcore_messages ORDER BY payload, sender_name',
        )
        .all(),
    ).toEqual([
      { sender_name: 'Unknown', payload: 'other' },
      { sender_name: 'Bob', payload: 'same text' },
    ]);
    db.close();
  });

  it('a profile contact delete does not remove another profile’s orphan room posts', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-orphan-identity-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    const travelId = 'mp:travel:mc';
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES (?, ?, ?, ?, ?, 0, 0)`,
    ).run(
      OFFLINE_MESHCORE_IDENTITY_ID,
      0x1001,
      ROOM_PUBKEY,
      MESHCORE_CONTACT_TYPE_ROOM,
      1_700_000_000,
    );
    const insertMsg = db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, ?, 'acked', ?)`,
    );
    insertMsg.run(
      OFFLINE_MESHCORE_IDENTITY_ID,
      0x3003,
      'Alice',
      'home orphan',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_100_000,
      0x9999,
    );
    insertMsg.run(
      travelId,
      0x3003,
      'Alice',
      'travel orphan',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1_700_000_200_000,
      0x9999,
    );

    expect(deleteMeshcoreContactOn(db, OFFLINE_MESHCORE_IDENTITY_ID, 0x1001).changes).toBe(1);
    const remaining = db
      .prepareOnce('SELECT identity_id, payload FROM meshcore_messages ORDER BY id')
      .all() as { identity_id: string; payload: string }[];
    expect(remaining).toEqual([{ identity_id: travelId, payload: 'travel orphan' }]);

    db.close();
  });

  it('never-advertised prune does not delete another profile’s orphan room posts', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-prune-identity-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    const travelId = 'mp:travel:mc';
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES (?, ?, ?, 1, NULL, 0, 0)`,
    ).run(OFFLINE_MESHCORE_IDENTITY_ID, 0x2002, OTHER_PUBKEY);
    const insertMsg = db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, ?, 'acked', ?)`,
    );
    insertMsg.run(
      OFFLINE_MESHCORE_IDENTITY_ID,
      1,
      'Alice',
      'home orphan',
      MESHCORE_ROOM_MESSAGE_CHANNEL,
      1,
      0x9999,
    );
    insertMsg.run(travelId, 1, 'Alice', 'travel orphan', MESHCORE_ROOM_MESSAGE_CHANNEL, 2, 0x9999);

    expect(deleteMeshcoreContactsNeverAdvertisedOn(db)).toBe(1);
    expect(
      (db.prepareOnce('SELECT payload FROM meshcore_messages').all() as { payload: string }[]).map(
        (row) => row.payload,
      ),
    ).toEqual(['travel orphan']);

    db.close();
  });

  it('deleteMeshcoreContactOn cascades room messages in one transaction', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-contact-on-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
    ).run(0x1001, ROOM_PUBKEY, MESHCORE_CONTACT_TYPE_ROOM, 1_700_000_000);
    db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, 'acked', ?)`,
    ).run(0x3003, 'Alice', 'hi room', MESHCORE_ROOM_MESSAGE_CHANNEL, 1_700_000_100_000, 0x1001);

    expect(deleteMeshcoreContactOn(db, 'offline-meshcore', 0x1001).changes).toBe(1);
    expect(
      (db.prepareOnce('SELECT COUNT(*) as c FROM meshcore_contacts').get() as { c: number }).c,
    ).toBe(0);
    expect(
      (db.prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages').get() as { c: number }).c,
    ).toBe(0);

    db.close();
  });

  it('clearMeshcoreRoomsOn cascades BBS rows for all cleared rooms', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-clear-rooms-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const keptPubkey = 'cc'.repeat(32);
    const insertContact = db.prepareOnce(
      `INSERT INTO meshcore_contacts (node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES (?, ?, ?, ?, ?, 0)`,
    );
    insertContact.run(0x1001, ROOM_PUBKEY, MESHCORE_CONTACT_TYPE_ROOM, 1_700_000_000, 0);
    insertContact.run(0x1002, 'dd'.repeat(32), MESHCORE_CONTACT_TYPE_ROOM, 1_700_000_000, 1);
    insertContact.run(0x2002, OTHER_PUBKEY, 1, 1_700_000_000, 0);
    insertContact.run(0x3003, keptPubkey, MESHCORE_CONTACT_TYPE_ROOM, 1_700_000_000, 0);
    db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, 'acked', ?)`,
    ).run(0x4004, 'Alice', 'room a', MESHCORE_ROOM_MESSAGE_CHANNEL, 1_700_000_100_000, 0x1001);
    db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, ?, ?, ?, 'acked', ?)`,
    ).run(0x4004, 'Alice', 'room c', MESHCORE_ROOM_MESSAGE_CHANNEL, 1_700_000_200_000, 0x3003);

    expect(clearMeshcoreRoomsOn(db, 'offline-meshcore').changes).toBe(2);
    expect(
      (db.prepareOnce('SELECT COUNT(*) as c FROM meshcore_contacts').get() as { c: number }).c,
    ).toBe(2);
    expect(
      (db.prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages').get() as { c: number }).c,
    ).toBe(0);

    db.close();
  });

  it('clearMeshcoreRoomsOn removes legacy DM-shaped room rows for cleared room ids', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-clear-legacy-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    const ROOM = 0x1001;
    const CHAT_PEER = 0x2002;
    const SELF = 0x3003;
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
    ).run(ROOM, ROOM_PUBKEY, MESHCORE_CONTACT_TYPE_ROOM, 1_700_000_000);
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
    ).run(CHAT_PEER, OTHER_PUBKEY, 1, 1_700_000_000);
    const insertMessage = db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id, to_node)
       VALUES (?, ?, ?, ?, ?, 'acked', ?, ?)`,
    );
    insertMessage.run(
      SELF,
      'Me',
      'legacy room post',
      MESHCORE_DM_MESSAGE_CHANNEL,
      1_700_000_100_000,
      null,
      ROOM,
    );
    insertMessage.run(
      CHAT_PEER,
      'Bob',
      'hello',
      MESHCORE_DM_MESSAGE_CHANNEL,
      1_700_000_200_000,
      null,
      SELF,
    );

    expect(clearMeshcoreRoomsOn(db, 'offline-meshcore').changes).toBe(1);
    expect(
      (
        db
          .prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages WHERE to_node = ?')
          .get(ROOM) as { c: number }
      ).c,
    ).toBe(0);
    expect(
      (
        db
          .prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages WHERE to_node = ?')
          .get(SELF) as { c: number }
      ).c,
    ).toBe(1);

    db.close();
  });

  it('deleteMeshcoreContactOn keeps ordinary DMs when removing a Chat contact', () => {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-mc-contact-chat-dm-'));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    const CHAT_PEER = 0x2002;
    const SELF = 0x3003;
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
    ).run(CHAT_PEER, OTHER_PUBKEY, 1, 1_700_000_000);
    db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id, to_node)
       VALUES (?, ?, ?, ?, ?, 'acked', ?, ?)`,
    ).run(CHAT_PEER, 'Bob', 'hello', MESHCORE_DM_MESSAGE_CHANNEL, 1_700_000_200_000, null, SELF);

    expect(deleteMeshcoreContactOn(db, 'offline-meshcore', CHAT_PEER).changes).toBe(1);
    expect(
      (db.prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages').get() as { c: number }).c,
    ).toBe(1);

    db.close();
  });

  describe('automatic prunes keep rooms that hold posts', () => {
    const ROOM_WITH_POSTS = 0x1001;
    const ROOM_WITHOUT_POSTS = 0x1002;
    // Older builds stored some room traffic the DM way: room_server_id NULL, the room as
    // to_node (our post) or sender_id (the room's post).
    const ROOM_WITH_DM_SHAPED_SEND = 0x1003;
    const ROOM_WITH_DM_SHAPED_RECEIVE = 0x1004;
    const CHAT_CONTACT = 0x2002;
    const CHAT_CONTACT_WITH_DM = 0x2003;
    const SELF_NODE = 0x3003;
    const KEPT = [ROOM_WITH_POSTS, ROOM_WITH_DM_SHAPED_SEND, ROOM_WITH_DM_SHAPED_RECEIVE];
    const PRUNED_COUNT = 3;
    const nowSec = Math.floor(Date.now() / 1000);
    const sixtyDaysAgo = nowSec - 60 * 86_400;

    function openDb(prefix: string, lastAdvert: number | null): NodeSqliteDB {
      dir = mkdtempSync(joinUnderRoot(tmpdir(), prefix));
      const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
      db.pragma('journal_mode = WAL');
      runSchemaUpgrade(db);
      const insertContact = db.prepareOnce(
        `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
       VALUES ('offline-meshcore', ?, ?, ?, ?, 0, 0)`,
      );
      insertContact.run(ROOM_WITH_POSTS, ROOM_PUBKEY, MESHCORE_CONTACT_TYPE_ROOM, lastAdvert);
      insertContact.run(
        ROOM_WITHOUT_POSTS,
        'cc'.repeat(32),
        MESHCORE_CONTACT_TYPE_ROOM,
        lastAdvert,
      );
      insertContact.run(
        ROOM_WITH_DM_SHAPED_SEND,
        'dd'.repeat(32),
        MESHCORE_CONTACT_TYPE_ROOM,
        lastAdvert,
      );
      insertContact.run(
        ROOM_WITH_DM_SHAPED_RECEIVE,
        'ee'.repeat(32),
        MESHCORE_CONTACT_TYPE_ROOM,
        lastAdvert,
      );
      insertContact.run(CHAT_CONTACT, OTHER_PUBKEY, 1, lastAdvert);
      insertContact.run(CHAT_CONTACT_WITH_DM, 'ff'.repeat(32), 1, lastAdvert);
      const insertMessage = db.prepareOnce(
        `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status, room_server_id, to_node)
         VALUES (?, ?, ?, ?, ?, 'acked', ?, ?)`,
      );
      insertMessage.run(
        SELF_NODE,
        'Alice',
        'hi room',
        MESHCORE_ROOM_MESSAGE_CHANNEL,
        1_700_000_100_000,
        ROOM_WITH_POSTS,
        null,
      );
      insertMessage.run(
        SELF_NODE,
        'Alice',
        'old post',
        MESHCORE_DM_MESSAGE_CHANNEL,
        1_700_000_200_000,
        null,
        ROOM_WITH_DM_SHAPED_SEND,
      );
      insertMessage.run(
        ROOM_WITH_DM_SHAPED_RECEIVE,
        'Bot',
        'old room stats',
        MESHCORE_DM_MESSAGE_CHANNEL,
        1_700_000_300_000,
        null,
        SELF_NODE,
      );
      insertMessage.run(
        CHAT_CONTACT_WITH_DM,
        'Bob',
        'hello',
        MESHCORE_DM_MESSAGE_CHANNEL,
        1_700_000_400_000,
        null,
        SELF_NODE,
      );
      return db;
    }

    function dmShapedRowCount(db: NodeSqliteDB): number {
      return (
        db
          .prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages WHERE room_server_id IS NULL')
          .get() as { c: number }
      ).c;
    }

    function contactIds(db: NodeSqliteDB): number[] {
      return (
        db.prepareOnce('SELECT node_id FROM meshcore_contacts ORDER BY node_id').all() as {
          node_id: number;
        }[]
      ).map((r) => r.node_id);
    }

    function roomPostCount(db: NodeSqliteDB): number {
      return (
        db
          .prepareOnce('SELECT COUNT(*) as c FROM meshcore_messages WHERE room_server_id = ?')
          .get(ROOM_WITH_POSTS) as { c: number }
      ).c;
    }

    it('never-advertised prune', () => {
      const db = openDb('mesh-mc-prune-never-', null);
      expect(deleteMeshcoreContactsNeverAdvertisedOn(db)).toBe(PRUNED_COUNT);
      expect(contactIds(db)).toEqual(KEPT);
      expect(roomPostCount(db)).toBe(1);
      expect(dmShapedRowCount(db)).toBe(3);
      db.close();
    });

    it('age prune', () => {
      const db = openDb('mesh-mc-prune-age-', sixtyDaysAgo);
      expect(deleteMeshcoreContactsByAgeOn(db, 30)).toBe(PRUNED_COUNT);
      expect(contactIds(db)).toEqual(KEPT);
      expect(roomPostCount(db)).toBe(1);
      expect(dmShapedRowCount(db)).toBe(3);
      db.close();
    });

    it('count cap prune', () => {
      const db = openDb('mesh-mc-prune-cap-', sixtyDaysAgo);
      expect(pruneMeshcoreContactsByCountOn(db, 1)).toBe(PRUNED_COUNT);
      expect(contactIds(db)).toEqual(KEPT);
      expect(roomPostCount(db)).toBe(1);
      expect(dmShapedRowCount(db)).toBe(3);
      db.close();
    });

    it('count cap prune does not delete another identity when one identity overflows', () => {
      const db = openDb('mesh-mc-prune-cap-iso-', sixtyDaysAgo);
      const homeId = 'offline-meshcore';
      const travelId = 'mp:chicago:mc';
      // Flood travel identity with deletable contacts past the Home identity's count.
      const insertTravel = db.prepareOnce(
        `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type, last_advert, favorited, on_radio)
         VALUES (?, ?, ?, 1, ?, 0, 0)`,
      );
      for (let i = 0; i < 20; i++) {
        const hexByte = (i % 256).toString(16).padStart(2, '0');
        insertTravel.run(travelId, 0x9000 + i, hexByte.repeat(32), sixtyDaysAgo);
      }
      const homeBefore = (
        db
          .prepareOnce('SELECT COUNT(*) as c FROM meshcore_contacts WHERE identity_id = ?')
          .get(homeId) as { c: number }
      ).c;
      expect(pruneMeshcoreContactsByCountOn(db, homeBefore)).toBeGreaterThan(0);
      expect(
        (
          db
            .prepareOnce('SELECT COUNT(*) as c FROM meshcore_contacts WHERE identity_id = ?')
            .get(homeId) as { c: number }
        ).c,
      ).toBe(homeBefore);
      expect(
        (
          db
            .prepareOnce('SELECT COUNT(*) as c FROM meshcore_contacts WHERE identity_id = ?')
            .get(travelId) as { c: number }
        ).c,
      ).toBe(homeBefore);
      db.close();
    });
  });
});
