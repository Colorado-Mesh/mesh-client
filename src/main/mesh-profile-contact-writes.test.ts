// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import {
  clearAllProfilesChatHistoryOn,
  countMeshcoreContactsOnRadioOn,
  deleteMeshcoreContactsWithoutPubkeyOn,
  forgetMeshcoreContactAdvertOn,
  getMeshcoreContactByIdOn,
  markMeshcoreContactOffRadioOn,
  offloadAllMeshcoreContactsOn,
  updateMeshcoreContactAdvertOn,
  updateMeshcoreContactLastRfOn,
  updateMeshcoreContactNicknameOn,
  updateMeshcoreContactRfTransportOn,
  updateMeshcoreContactTypeOn,
  updateMeshcoreMessageStatusByKeyOn,
  updateMeshcoreMessageStatusOn,
} from './database';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

const HOME = OFFLINE_MESHCORE_IDENTITY_ID;
const TRAVEL = 'mp:travel:mc';
const NODE = 7;
const STUB_MIN = 0xa0000000;
const STUB_MAX = 0xafffffff;

function pubkey(nodeId: number): string {
  return nodeId.toString(16).padStart(64, '0');
}

interface ContactRow {
  nickname: string | null;
  contact_type: number;
  last_advert: number | null;
  adv_lat: number | null;
  adv_name: string | null;
  last_snr: number | null;
  last_rf_transport_scope: number | null;
  on_radio: number;
}

describe('MeshCore contact and message updates stay inside one mesh profile', () => {
  let db: NodeSqliteDB;

  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
  });

  afterEach(() => {
    db.close();
  });

  function insertContact(identity: string, nodeId: number, publicKey = pubkey(nodeId)): void {
    db.prepareOnce(
      `INSERT INTO meshcore_contacts
         (identity_id, node_id, public_key, adv_name, contact_type, last_advert, adv_lat, adv_lon, on_radio)
       VALUES (?, ?, ?, 'old', 1, 100, 1.5, 2.5, 1)`,
    ).run(identity, nodeId, publicKey);
  }

  function contactOf(identity: string, nodeId = NODE): ContactRow | undefined {
    return db
      .prepareOnce('SELECT * FROM meshcore_contacts WHERE identity_id = ? AND node_id = ?')
      .get(identity, nodeId) as ContactRow | undefined;
  }

  beforeEach(() => {
    insertContact(HOME, NODE);
    insertContact(TRAVEL, NODE);
  });

  it('sets the nickname in the given profile only', () => {
    updateMeshcoreContactNicknameOn(db, TRAVEL, NODE, 'Base');
    expect(contactOf(TRAVEL)?.nickname).toBe('Base');
    expect(contactOf(HOME)?.nickname).toBeNull();
  });

  it('sets RF transport codes in the given profile only', () => {
    updateMeshcoreContactRfTransportOn(db, TRAVEL, NODE, 12, 34);
    expect(contactOf(TRAVEL)?.last_rf_transport_scope).toBe(12);
    expect(contactOf(HOME)?.last_rf_transport_scope).toBeNull();
  });

  it('updates the advert in the given profile only, and never moves last_advert back', () => {
    updateMeshcoreContactAdvertOn(db, TRAVEL, NODE, 200, 3.5, 4.5, 'new');
    expect(contactOf(TRAVEL)).toMatchObject({ last_advert: 200, adv_lat: 3.5, adv_name: 'new' });
    expect(contactOf(HOME)).toMatchObject({ last_advert: 100, adv_lat: 1.5, adv_name: 'old' });
    updateMeshcoreContactAdvertOn(db, TRAVEL, NODE, 150, 3.5, 4.5);
    expect(contactOf(TRAVEL)).toMatchObject({ last_advert: 200, adv_name: 'new' });
  });

  it('forgets the advert in the given profile only', () => {
    forgetMeshcoreContactAdvertOn(db, TRAVEL, NODE, true);
    expect(contactOf(TRAVEL)).toMatchObject({ last_advert: null, adv_lat: null });
    expect(contactOf(HOME)).toMatchObject({ last_advert: 100, adv_lat: 1.5 });
  });

  it('sets the contact type in the given profile only', () => {
    updateMeshcoreContactTypeOn(db, TRAVEL, NODE, 2);
    expect(contactOf(TRAVEL)?.contact_type).toBe(2);
    expect(contactOf(HOME)?.contact_type).toBe(1);
  });

  it('records last RF in the given profile only', () => {
    updateMeshcoreContactLastRfOn(db, TRAVEL, NODE, 5.5, -90, 1, 300);
    expect(contactOf(TRAVEL)).toMatchObject({ last_snr: 5.5, last_advert: 300 });
    expect(contactOf(HOME)).toMatchObject({ last_snr: null, last_advert: 100 });
  });

  it('offloads, counts and marks off-radio in the given profile only', () => {
    insertContact(TRAVEL, 8);
    expect(countMeshcoreContactsOnRadioOn(db, TRAVEL)).toBe(2);
    expect(markMeshcoreContactOffRadioOn(db, TRAVEL, pubkey(8)).changes).toBe(1);
    expect(contactOf(HOME, NODE)?.on_radio).toBe(1);
    expect(countMeshcoreContactsOnRadioOn(db, TRAVEL)).toBe(1);
    expect(offloadAllMeshcoreContactsOn(db, TRAVEL)).toBe(1);
    expect(contactOf(TRAVEL)?.on_radio).toBe(0);
    expect(contactOf(HOME)?.on_radio).toBe(1);
    expect(countMeshcoreContactsOnRadioOn(db, HOME)).toBe(1);
  });

  it("reads the given profile's row for a contact", () => {
    offloadAllMeshcoreContactsOn(db, HOME);
    expect(getMeshcoreContactByIdOn(db, TRAVEL, NODE)?.on_radio).toBe(1);
    expect(getMeshcoreContactByIdOn(db, HOME, NODE)?.on_radio).toBe(0);
    expect(getMeshcoreContactByIdOn(db, 'mp:other:mc', NODE)).toBeUndefined();
    expect(getMeshcoreContactByIdOn(db, null, NODE)?.public_key).toBe(pubkey(NODE));
  });

  it('reads the type, name, flags and star of a contact', () => {
    db.prepareOnce(
      `UPDATE meshcore_contacts SET adv_name = 'Hill', contact_type = 2, contact_flags = 5, favorited = 1
       WHERE identity_id = ?`,
    ).run(TRAVEL);
    expect(getMeshcoreContactByIdOn(db, TRAVEL, NODE)).toMatchObject({
      adv_name: 'Hill',
      contact_type: 2,
      contact_flags: 5,
      favorited: 1,
    });
  });

  it('deletes contacts without a public key in the given profile only, sparing chat stubs', () => {
    insertContact(HOME, 9, '');
    insertContact(TRAVEL, 9, '');
    insertContact(TRAVEL, STUB_MIN + 1, '');
    expect(deleteMeshcoreContactsWithoutPubkeyOn(db, TRAVEL, STUB_MIN, STUB_MAX)).toEqual({
      deleted: 1,
      excludedStubCount: 1,
    });
    expect(contactOf(TRAVEL, 9)).toBeUndefined();
    expect(contactOf(TRAVEL, STUB_MIN + 1)).toBeDefined();
    expect(contactOf(HOME, 9)).toBeDefined();
  });

  function insertMessage(identity: string, packetId: number | null, payload: string): void {
    db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp, status, packet_id)
       VALUES (?, 1, ?, 0, 1700000000000, 'sending', ?)`,
    ).run(identity, payload, packetId);
  }

  function statusOf(identity: string): string[] {
    return (
      db
        .prepareOnce('SELECT status FROM meshcore_messages WHERE identity_id = ? ORDER BY id')
        .all(identity) as { status: string }[]
    ).map((r) => r.status);
  }

  it('sets a message status by packet id in the given profile only', () => {
    insertMessage(HOME, 0x80, 'hi');
    insertMessage(TRAVEL, 0x80, 'hi');
    expect(updateMeshcoreMessageStatusOn(db, TRAVEL, 0x80, 'acked').changes).toBe(1);
    expect(statusOf(TRAVEL)).toEqual(['acked']);
    expect(statusOf(HOME)).toEqual(['sending']);
  });

  it('sets a message status by natural key in the given profile only', () => {
    insertMessage(HOME, null, 'post');
    insertMessage(TRAVEL, null, 'post');
    const key = { senderId: 1, timestamp: 1700000000000, channelIdx: 0, payload: 'post' };
    expect(updateMeshcoreMessageStatusByKeyOn(db, TRAVEL, key, 'acked').changes).toBe(1);
    expect(statusOf(TRAVEL)).toEqual(['acked']);
    expect(statusOf(HOME)).toEqual(['sending']);
  });

  it("Clear All Local Data clears every profile's history for the protocol only", () => {
    insertMessage(HOME, 1, 'home');
    insertMessage(TRAVEL, 2, 'travel');
    db.prepareOnce(
      "INSERT INTO messages (identity_id, payload, timestamp) VALUES ('mt-home', 'mt', 1)",
    ).run();
    expect(clearAllProfilesChatHistoryOn(db, 'meshcore').changes).toBe(4);
    expect(statusOf(HOME)).toEqual([]);
    expect(statusOf(TRAVEL)).toEqual([]);
    expect(contactOf(HOME)).toBeUndefined();
    expect(contactOf(TRAVEL)).toBeUndefined();
    const mtCount = () =>
      (db.prepareOnce('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
    expect(mtCount()).toBe(1);
    expect(clearAllProfilesChatHistoryOn(db, 'meshtastic').changes).toBe(1);
    expect(mtCount()).toBe(0);

    db.prepareOnce(
      `INSERT INTO meshcom_messages (identity_id, text, channel_idx, timestamp)
       VALUES ('offline-meshcom', 'ALL', 0, 1), ('other-meshcom', 'DM', -1, 2)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcom_contacts (callsign, identity_id, node_id)
       VALUES ('N0CALL', 'offline-meshcom', 1), ('N0PEER', 'other-meshcom', 2)`,
    ).run();
    expect(clearAllProfilesChatHistoryOn(db, 'meshcom').changes).toBe(4);
    expect(
      (db.prepareOnce('SELECT COUNT(*) AS n FROM meshcom_messages').get() as { n: number }).n,
    ).toBe(0);
    expect(
      (db.prepareOnce('SELECT COUNT(*) AS n FROM meshcom_contacts').get() as { n: number }).n,
    ).toBe(0);

    db.prepareOnce(
      `INSERT INTO reticulum_messages
         (identity_id, sender_id, sender_name, payload, timestamp, message_hash)
       VALUES ('rns-a', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'a', 'hi', 1, 'h1')`,
    ).run();
    db.prepareOnce(
      `INSERT INTO rrc_messages (message_id, hub_hash, room, body, timestamp, kind)
       VALUES ('m1', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'lobby', 'yo', 1, 'msg')`,
    ).run();
    db.prepareOnce(
      `INSERT INTO reticulum_destinations (destination_hash, display_name, last_heard, favorited)
       VALUES ('cccccccccccccccccccccccccccccccc', 'Peer', 1, 0)`,
    ).run();
    expect(clearAllProfilesChatHistoryOn(db, 'reticulum').changes).toBe(3);
    expect(
      (db.prepareOnce('SELECT COUNT(*) AS n FROM reticulum_messages').get() as { n: number }).n,
    ).toBe(0);
    expect(
      (db.prepareOnce('SELECT COUNT(*) AS n FROM rrc_messages').get() as { n: number }).n,
    ).toBe(0);
    expect(
      (db.prepareOnce('SELECT COUNT(*) AS n FROM reticulum_destinations').get() as { n: number }).n,
    ).toBe(0);
  });

  it('updates Home rows saved before identities existed when the identity is Home', () => {
    db.prepareOnce('UPDATE meshcore_contacts SET identity_id = ? WHERE identity_id = ?').run(
      '',
      HOME,
    );
    updateMeshcoreContactNicknameOn(db, HOME, NODE, 'Legacy');
    expect(contactOf('')?.nickname).toBe('Legacy');
    expect(contactOf(TRAVEL)?.nickname).toBeNull();
  });
});
