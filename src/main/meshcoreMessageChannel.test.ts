// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { meshcoreMessageChannelIndex } from '../shared/meshcoreMessageChannel';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import { selectMeshcoreMessagesForHydration } from './meshcoreHydrationSelect';
import {
  clearMeshcoreMessagesByChannel,
  MESHCORE_MESSAGE_CHANNEL_SQL,
  type MeshcoreMessageRowParams,
  persistMeshcoreMessage,
  persistMeshcoreMessagesBatch,
  validateMeshcoreMessageLocalOrder,
} from './meshcoreMessageChannel';

describe.each(['linux', 'darwin', 'win32'])('MeshCore message clearing on %s', () => {
  it('accepts absent legacy order or a safe integer and rejects invalid IPC order values', () => {
    for (const order of [undefined, null, 0, 1700000000576001, Number.MAX_SAFE_INTEGER]) {
      expect(() => {
        validateMeshcoreMessageLocalOrder(order);
      }).not.toThrow();
    }
    for (const order of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, '1', {}]) {
      expect(() => {
        validateMeshcoreMessageLocalOrder(order);
      }).toThrow('local_order must be a non-negative safe integer');
    }
  });

  function fixture() {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const rows = [
      { payload: 'incoming DM', channel: -1, to: 1, room: null },
      { payload: 'legacy sent DM', channel: 0, to: 2, room: null },
      { payload: 'other selected channel DM', channel: 7, to: 3, room: null },
      { payload: 'new sent DM', channel: -1, to: 4, room: null },
      { payload: 'inbound unknown recipient', channel: -1, to: 0, room: null },
      { payload: 'public channel', channel: 0, to: null, room: null },
      { payload: 'broadcast sentinel', channel: 0, to: 0xffffffff, room: null },
      { payload: 'unknown channel recipient', channel: 0, to: 0, room: null },
      { payload: 'another group', channel: 7, to: null, room: null },
      { payload: 'room post', channel: -2, to: 5, room: null },
      { payload: 'room metadata', channel: 0, to: 5, room: 5 },
    ];
    for (const row of rows) {
      db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id,payload,channel_idx,to_node,room_server_id,timestamp) VALUES (1,?,?,?,?,1)',
      ).run(row.payload, row.channel, row.to, row.room);
    }
    return { db, rows };
  }

  it('clears both directions of all DMs, including legacy group-channel sends, preserving groups and rooms', () => {
    const { db } = fixture();
    try {
      expect(clearMeshcoreMessagesByChannel(db, OFFLINE_MESHCORE_IDENTITY_ID, -1, 1).changes).toBe(
        5,
      );
      const remaining = db.prepareOnce('SELECT payload FROM meshcore_messages ORDER BY id').all();
      expect(remaining).toEqual([
        { payload: 'public channel' },
        { payload: 'broadcast sentinel' },
        { payload: 'unknown channel recipient' },
        { payload: 'another group' },
        { payload: 'room post' },
        { payload: 'room metadata' },
      ]);
    } finally {
      db.close();
    }
  });

  it('clearing public history preserves DMs and room rows stored under that old channel', () => {
    const { db } = fixture();
    try {
      expect(clearMeshcoreMessagesByChannel(db, OFFLINE_MESHCORE_IDENTITY_ID, 0, 1).changes).toBe(
        3,
      );
      expect(db.prepareOnce('SELECT COUNT(*) AS n FROM meshcore_messages').get()).toEqual({ n: 8 });
      expect(
        db
          .prepareOnce("SELECT payload FROM meshcore_messages WHERE payload = 'legacy sent DM'")
          .get(),
      ).toEqual({ payload: 'legacy sent DM' });
    } finally {
      db.close();
    }
  });

  it('re-saves a legacy DM in place and retains its first local order through ACK updates', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const row: MeshcoreMessageRowParams = {
      sender_id: 1,
      sender_name: null,
      payload: 'command',
      channel_idx: -1,
      timestamp: 1700000000576,
      local_order: 1700000000576000,
      status: 'pending',
      packet_id: 10,
      emoji: null,
      reply_id: null,
      to_node: 2,
      received_via: null,
      rx_packet_fingerprint: null,
      reply_preview_text: null,
      reply_preview_sender: null,
      rx_hops: null,
      rx_path_hash_bytes: null,
      room_server_id: null,
    };
    try {
      const legacy = db
        .prepareOnce(
          'INSERT INTO meshcore_messages (sender_id,payload,channel_idx,to_node,timestamp,status) VALUES (1,?,0,2,?,?)',
        )
        .run(row.payload, row.timestamp, 'pending');
      expect(persistMeshcoreMessage(db, row).changes).toBe(1);
      expect(
        persistMeshcoreMessage(db, {
          ...row,
          local_order: row.local_order! + 1000,
          status: 'acked',
          packet_id: 11,
        }).changes,
      ).toBe(1);
      expect(
        db
          .prepareOnce('SELECT id,channel_idx,local_order,status,packet_id FROM meshcore_messages')
          .all(),
      ).toEqual([
        {
          id: Number(legacy.lastInsertRowid),
          channel_idx: 0,
          local_order: row.local_order,
          status: 'acked',
          packet_id: 11,
        },
      ]);
      expect(clearMeshcoreMessagesByChannel(db, OFFLINE_MESHCORE_IDENTITY_ID, -1, 1).changes).toBe(
        1,
      );

      const anonymousLegacy = db
        .prepareOnce(
          'INSERT INTO meshcore_messages (sender_id,payload,channel_idx,to_node,timestamp,status) VALUES (NULL,?,0,2,?,?)',
        )
        .run(row.payload, row.timestamp, 'pending');
      const anonymousRow = {
        ...row,
        sender_id: null,
        local_order: Number(anonymousLegacy.lastInsertRowid),
      };
      expect(persistMeshcoreMessage(db, anonymousRow).changes).toBe(1);
      expect(persistMeshcoreMessage(db, { ...anonymousRow, status: 'acked' }).changes).toBe(1);
      expect(
        db.prepareOnce('SELECT id,channel_idx,local_order,status FROM meshcore_messages').all(),
      ).toEqual([
        {
          id: Number(anonymousLegacy.lastInsertRowid),
          channel_idx: 0,
          local_order: anonymousRow.local_order,
          status: 'acked',
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('persists a new DM once and preserves its first local order when replayed', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const row: MeshcoreMessageRowParams = {
      sender_id: 2,
      sender_name: null,
      payload: 'response',
      channel_idx: -1,
      timestamp: 1700000000000,
      local_order: 1700000000576001,
      status: 'acked',
      packet_id: null,
      emoji: null,
      reply_id: null,
      to_node: 1,
      received_via: 'rf',
      rx_packet_fingerprint: null,
      reply_preview_text: null,
      reply_preview_sender: null,
      rx_hops: null,
      rx_path_hash_bytes: null,
      room_server_id: null,
    };
    try {
      expect(persistMeshcoreMessage(db, row).changes).toBe(1);
      expect(
        persistMeshcoreMessage(db, { ...row, local_order: row.local_order! + 1 }).changes,
      ).toBe(1);
      expect(db.prepareOnce('SELECT channel_idx,local_order FROM meshcore_messages').all()).toEqual(
        [{ channel_idx: -1, local_order: row.local_order }],
      );
      const anonymousRow = { ...row, sender_id: null };
      expect(persistMeshcoreMessage(db, anonymousRow).changes).toBe(1);
      expect(persistMeshcoreMessage(db, { ...anonymousRow, rx_hops: 2 }).changes).toBe(1);
      expect(
        persistMeshcoreMessage(db, {
          ...anonymousRow,
          local_order: row.local_order! + 1,
          rx_hops: 3,
        }).changes,
      ).toBe(0);
      expect(
        db
          .prepareOnce('SELECT local_order,rx_hops FROM meshcore_messages WHERE sender_id IS NULL')
          .all(),
      ).toEqual([{ local_order: row.local_order, rx_hops: 2 }]);
      expect(
        persistMeshcoreMessage(db, {
          ...anonymousRow,
          rx_hops: 2,
          rx_path_hash_bytes: 2,
        }).changes,
      ).toBe(1);
      expect(
        db
          .prepareOnce(
            'SELECT rx_hops,rx_path_hash_bytes FROM meshcore_messages WHERE sender_id IS NULL',
          )
          .all(),
      ).toEqual([{ rx_hops: 2, rx_path_hash_bytes: 2 }]);
    } finally {
      db.close();
    }
  });

  it('keeps identical messages for different recipients separate across legacy and canonical DM channels', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const row: MeshcoreMessageRowParams = {
      sender_id: 1,
      sender_name: null,
      payload: 'command',
      channel_idx: -1,
      timestamp: 1700000000576,
      local_order: 1700000000576000,
      status: 'pending',
      packet_id: null,
      emoji: null,
      reply_id: null,
      to_node: 2,
      received_via: null,
      rx_packet_fingerprint: null,
      reply_preview_text: null,
      reply_preview_sender: null,
      rx_hops: null,
      rx_path_hash_bytes: null,
      room_server_id: null,
    };
    try {
      const legacy = db
        .prepareOnce(
          'INSERT INTO meshcore_messages (sender_id,payload,channel_idx,timestamp,to_node,status) VALUES (1,?,0,?,2,?)',
        )
        .run(row.payload, row.timestamp, 'pending');
      expect(persistMeshcoreMessage(db, { ...row, to_node: 3, status: 'acked' }).changes).toBe(1);
      expect(persistMeshcoreMessage(db, { ...row, status: 'acked' }).changes).toBe(1);
      expect(persistMeshcoreMessage(db, { ...row, to_node: 4 }).changes).toBe(1);
      expect(
        db
          .prepareOnce('SELECT id,channel_idx,to_node,status FROM meshcore_messages ORDER BY id')
          .all(),
      ).toEqual([
        { id: Number(legacy.lastInsertRowid), channel_idx: 0, to_node: 2, status: 'acked' },
        { id: Number(legacy.lastInsertRowid) + 1, channel_idx: -1, to_node: 3, status: 'acked' },
        { id: Number(legacy.lastInsertRowid) + 2, channel_idx: -1, to_node: 4, status: 'pending' },
      ]);
      const anonymous = { ...row, sender_id: null };
      expect(persistMeshcoreMessage(db, anonymous).changes).toBe(1);
      expect(persistMeshcoreMessage(db, { ...anonymous, to_node: 3 }).changes).toBe(1);
      expect(persistMeshcoreMessage(db, anonymous).changes).toBe(1);
      expect(
        db
          .prepareOnce('SELECT to_node FROM meshcore_messages WHERE sender_id IS NULL ORDER BY id')
          .all(),
      ).toEqual([{ to_node: 2 }, { to_node: 3 }]);
    } finally {
      db.close();
    }
  });

  it('repairs a missing DM recipient only when the first local order identifies that observation', () => {
    for (const recipient of [null, 0]) {
      for (const legacy of [true, false]) {
        const db = new NodeSqliteDB(':memory:');
        runSchemaUpgrade(db);
        try {
          const inserted = db
            .prepareOnce(
              `INSERT INTO meshcore_messages(sender_id,payload,channel_idx,timestamp,to_node,local_order)
            VALUES (1,'response',-1,1700000000000,?,?)`,
            )
            .run(recipient, legacy ? null : 100);
          const localOrder = legacy ? Number(inserted.lastInsertRowid) : 100;
          const row: MeshcoreMessageRowParams = {
            sender_id: 1,
            sender_name: null,
            payload: 'response',
            channel_idx: -1,
            timestamp: 1700000000000,
            local_order: localOrder,
            status: 'acked',
            packet_id: null,
            emoji: null,
            reply_id: null,
            to_node: 2,
            received_via: null,
            rx_packet_fingerprint: null,
            reply_preview_text: null,
            reply_preview_sender: null,
            rx_hops: null,
            rx_path_hash_bytes: null,
            room_server_id: null,
          };
          expect(persistMeshcoreMessage(db, row).changes).toBe(1);
          expect(
            db.prepareOnce('SELECT id,to_node,local_order FROM meshcore_messages').all(),
          ).toEqual([
            { id: Number(inserted.lastInsertRowid), to_node: 2, local_order: localOrder },
          ]);
          db.prepareOnce('UPDATE meshcore_messages SET to_node = ?').run(recipient);
          expect(persistMeshcoreMessage(db, { ...row, local_order: localOrder + 1 }).changes).toBe(
            1,
          );
          expect(
            db.prepareOnce('SELECT to_node,local_order FROM meshcore_messages ORDER BY id').all(),
          ).toEqual([
            { to_node: recipient, local_order: localOrder },
            { to_node: 2, local_order: localOrder + 1 },
          ]);
        } finally {
          db.close();
        }
      }
    }
  });

  it('channel choices and channel loads use the same classification as persistence and clearing', () => {
    const { db, rows } = fixture();
    try {
      const classified = db
        .prepareOnce(
          `SELECT ${MESHCORE_MESSAGE_CHANNEL_SQL} AS channel FROM meshcore_messages ORDER BY id`,
        )
        .all() as { channel: number }[];
      expect(classified.map((row) => row.channel)).toEqual(
        rows.map((row) => meshcoreMessageChannelIndex(row.channel, row.to, row.room)),
      );
      expect(
        db
          .prepareOnce(
            `SELECT DISTINCT ${MESHCORE_MESSAGE_CHANNEL_SQL} AS channel FROM meshcore_messages ORDER BY channel`,
          )
          .all(),
      ).toEqual([{ channel: -2 }, { channel: -1 }, { channel: 0 }, { channel: 7 }]);
      expect(
        db
          .prepareOnce(
            `SELECT COUNT(*) AS n FROM meshcore_messages WHERE ${MESHCORE_MESSAGE_CHANNEL_SQL} = -1`,
          )
          .get(),
      ).toEqual({ n: 5 });
    } finally {
      db.close();
    }
  });

  it('clears this radio and unscoped history, and keeps another radio', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      const insert = db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id,payload,channel_idx,timestamp,radio_node_id) VALUES (1,?,3,1,?)',
      );
      insert.run('unscoped', null);
      insert.run('this radio', 7);
      insert.run('other radio', 8);
      db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id,payload,channel_idx,timestamp,radio_node_id) VALUES (1,?,4,1,7)',
      ).run('other channel');
      expect(clearMeshcoreMessagesByChannel(db, OFFLINE_MESHCORE_IDENTITY_ID, 3, 7).changes).toBe(
        2,
      );
      expect(db.prepareOnce('SELECT payload FROM meshcore_messages ORDER BY id').all()).toEqual([
        { payload: 'other radio' },
        { payload: 'other channel' },
      ]);
      expect(clearMeshcoreMessagesByChannel(db, OFFLINE_MESHCORE_IDENTITY_ID, 3, 0).changes).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });

  it('does not delete another profile, and empty identity_id matches only the offline id', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      const insert = db.prepareOnce(
        'INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp, radio_node_id) VALUES (?, 1, ?, 3, 1, NULL)',
      );
      insert.run('', 'legacy home');
      insert.run(OFFLINE_MESHCORE_IDENTITY_ID, 'home');
      insert.run('mp:travel:mc', 'travel');
      expect(clearMeshcoreMessagesByChannel(db, 'mp:travel:mc', 3, 7).changes).toBe(1);
      expect(
        (
          db.prepareOnce('SELECT payload FROM meshcore_messages ORDER BY id').all() as {
            payload: string;
          }[]
        ).map((row) => row.payload),
      ).toEqual(['legacy home', 'home']);
      expect(clearMeshcoreMessagesByChannel(db, OFFLINE_MESHCORE_IDENTITY_ID, 3, 7).changes).toBe(
        2,
      );
    } finally {
      db.close();
    }
  });

  it('stamps radio_node_id on insert and does not scope an existing row on update', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      const row: MeshcoreMessageRowParams = {
        sender_id: 1,
        sender_name: 'A',
        payload: 'hi',
        channel_idx: 0,
        timestamp: 10,
        local_order: 1,
        status: 'acked',
        packet_id: null,
        emoji: null,
        reply_id: null,
        to_node: null,
        received_via: 'rf',
        rx_packet_fingerprint: null,
        reply_preview_text: null,
        reply_preview_sender: null,
        rx_hops: null,
        rx_path_hash_bytes: null,
        room_server_id: null,
      };
      expect(persistMeshcoreMessage(db, row).changes).toBe(1);
      expect(
        persistMeshcoreMessage(db, { ...row, payload: 'new', radio_node_id: 42 }).changes,
      ).toBe(1);
      expect(
        persistMeshcoreMessage(db, { ...row, sender_name: 'B', radio_node_id: 42 }).changes,
      ).toBe(1);
      expect(
        db
          .prepareOnce(
            'SELECT payload, sender_name, radio_node_id FROM meshcore_messages ORDER BY id',
          )
          .all(),
      ).toEqual([
        { payload: 'hi', sender_name: 'B', radio_node_id: null },
        { payload: 'new', sender_name: 'A', radio_node_id: 42 },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('MeshCore message receipt time', () => {
  const row: MeshcoreMessageRowParams = {
    sender_id: 7,
    sender_name: 'Peer',
    payload: 'late clock',
    channel_idx: 0,
    timestamp: 1_700_000_000_000,
    local_order: null,
    status: 'acked',
    packet_id: null,
    emoji: null,
    reply_id: null,
    to_node: null,
    received_via: 'rf',
    rx_packet_fingerprint: null,
    reply_preview_text: null,
    reply_preview_sender: null,
    rx_hops: null,
    rx_path_hash_bytes: null,
    room_server_id: null,
    received_at: 1_700_007_200_000,
  };

  it('stores the first receipt and keeps it when the same row is saved again', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      expect(persistMeshcoreMessage(db, row).changes).toBe(1);
      expect(
        persistMeshcoreMessage(db, { ...row, rx_hops: 2, received_at: 1_700_009_000_000 }).changes,
      ).toBe(1);
      expect(db.prepareOnce('SELECT received_at, rx_hops FROM meshcore_messages').all()).toEqual([
        { received_at: 1_700_007_200_000, rx_hops: 2 },
      ]);
    } finally {
      db.close();
    }
  });

  it('backfills receipt when a legacy row had none and keeps an existing receipt', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp) VALUES (7, ?, ?, 0, ?)',
      ).run('Peer', 'late clock', row.timestamp);
      expect(persistMeshcoreMessage(db, { ...row, rx_hops: 2 }).changes).toBe(1);
      expect(db.prepareOnce('SELECT received_at, rx_hops FROM meshcore_messages').all()).toEqual([
        { received_at: row.received_at, rx_hops: 2 },
      ]);
      expect(
        persistMeshcoreMessage(db, { ...row, received_at: 1_800_000_000_000, rx_hops: 3 }).changes,
      ).toBe(1);
      expect(db.prepareOnce('SELECT received_at, rx_hops FROM meshcore_messages').all()).toEqual([
        { received_at: row.received_at, rx_hops: 3 },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('MeshCore message that the radio hears after MQTT', () => {
  const RADIO_TIME = 1_700_000_000_000;
  const MQTT_TIME = RADIO_TIME + 347;
  const mqttCopy: MeshcoreMessageRowParams = {
    sender_id: 7,
    sender_name: 'Peer',
    payload: 'hello',
    channel_idx: 0,
    timestamp: MQTT_TIME,
    local_order: null,
    status: 'acked',
    packet_id: null,
    emoji: null,
    reply_id: null,
    to_node: null,
    received_via: 'mqtt',
    rx_packet_fingerprint: null,
    reply_preview_text: null,
    reply_preview_sender: null,
    rx_hops: null,
    rx_path_hash_bytes: null,
    room_server_id: null,
    received_at: RADIO_TIME + 900,
  };
  /** What the chat saves once the radio has the message too: the radio's time, the first receipt. */
  const merged: MeshcoreMessageRowParams = {
    ...mqttCopy,
    timestamp: RADIO_TIME,
    received_via: 'both',
    packet_id: 99,
    rx_packet_fingerprint: 'fingerprint',
    reply_preview_text: 'text',
    reply_preview_sender: 'sender',
    rx_hops: 2,
    rx_path_hash_bytes: 2,
    meshcore_wire_text: 'Peer: hello',
  };
  const reaction: MeshcoreMessageRowParams = {
    ...mqttCopy,
    sender_id: 8,
    payload: '👍',
    emoji: 0x1f44d,
    timestamp: RADIO_TIME + 4_000,
    received_at: RADIO_TIME + 4_100,
    reply_id: MQTT_TIME,
  };

  function savedRows(rows: MeshcoreMessageRowParams[]) {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      persistMeshcoreMessagesBatch(db, rows);
      return db
        .prepareOnce('SELECT * FROM meshcore_messages ORDER BY id')
        .all<MeshcoreMessageRowParams>();
    } finally {
      db.close();
    }
  }

  it.each([
    ['known', 7],
    ['unknown', null],
  ])('keeps one row, with all that the radio adds (%s sender)', (_sender, sender_id) => {
    const rows = savedRows([
      { ...mqttCopy, sender_id },
      { ...merged, sender_id },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...merged, sender_id });
  });

  it.each([
    ['known', 7],
    ['unknown', null],
  ])('keeps one row when the MQTT copy is saved last (%s sender)', (_sender, sender_id) => {
    const rows = savedRows([
      { ...merged, sender_id, received_via: 'rf' },
      { ...mqttCopy, sender_id },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...merged, sender_id });
  });

  it.each([
    ['was received at another time', { received_at: RADIO_TIME + 5_000 }],
    ['has no receipt time', { received_at: null }],
    ['has another sender', { sender_id: 8 }],
    ['has another text', { payload: 'hello again' }],
    ['is in another channel', { channel_idx: 1 }],
    ['has another recipient', { to_node: 9 }],
    ['is in another mesh profile', { identity_id: 'travel' }],
    // Chat gives the second of two equal reactions in one second the receipt of the first.
    ['answers another message', { reply_id: RADIO_TIME - 8_000 }],
  ])('saves a message of its own when it %s', (_what, other) => {
    expect(savedRows([mqttCopy, { ...merged, ...other }]).map((row) => row.timestamp)).toEqual([
      MQTT_TIME,
      RADIO_TIME,
    ]);
  });

  it('leaves an older row without a receipt time alone', () => {
    const older = { ...mqttCopy, timestamp: RADIO_TIME + 900, received_at: null };
    expect(savedRows([older, merged])).toHaveLength(2);
  });

  it('keeps the reactions and replies that were saved before the radio had the message', () => {
    const reply = { ...reaction, payload: 'hi', emoji: null, received_at: RADIO_TIME + 5_000 };
    const links = savedRows([mqttCopy, reaction, reply, merged]).map((row) => row.reply_id);
    expect(links).toEqual([null, RADIO_TIME, RADIO_TIME]);
  });

  it('keeps a reply that arrived before its message', () => {
    // Chat links it once the MQTT copy is there. It keeps its own, earlier receipt.
    const early = { ...reaction, payload: 'hi', emoji: null, received_at: RADIO_TIME + 800 };
    const rows = savedRows([{ ...early, reply_id: null }, mqttCopy, early, merged]);
    expect(rows.map((row) => [row.payload, row.reply_id, row.received_at])).toEqual([
      ['hi', RADIO_TIME, RADIO_TIME + 800],
      ['hello', null, RADIO_TIME + 900],
    ]);
  });

  it.each([
    ['in another channel', { channel_idx: 1 }],
    ['in another mesh profile', { identity_id: 'travel' }],
    ['to another message', { reply_id: MQTT_TIME + 1 }],
  ])('leaves a reaction %s alone', (_where, other) => {
    const kept = { ...reaction, ...other };
    expect(savedRows([mqttCopy, kept, merged])[1].reply_id).toBe(kept.reply_id);
  });

  it.each([
    ['leaves the links alone when another message has the same time', {}, MQTT_TIME],
    ['moves the links past a message in another channel', { channel_idx: 1 }, RADIO_TIME],
    ['moves the links past another mesh profile', { identity_id: 'travel' }, RADIO_TIME],
  ])('%s', (_what, where, reply_id) => {
    const other = { ...mqttCopy, sender_id: 9, received_at: RADIO_TIME + 950, ...where };
    expect(savedRows([mqttCopy, other, reaction, merged])[2].reply_id).toBe(reply_id);
  });

  it('keeps an equal text that was sent more than 30 seconds later as a message of its own', () => {
    const later = { ...merged, timestamp: MQTT_TIME + 30_001 };
    expect(savedRows([mqttCopy, later]).map((row) => row.timestamp)).toEqual([
      MQTT_TIME,
      later.timestamp,
    ]);
    const within = { ...merged, timestamp: MQTT_TIME + 30_000 };
    expect(savedRows([mqttCopy, within]).map((row) => row.timestamp)).toEqual([within.timestamp]);
  });

  it('takes the time of a later copy from the radio', () => {
    const rows = savedRows([mqttCopy, { ...merged, timestamp: RADIO_TIME + 1_000 }, merged]);
    expect(rows.map((row) => row.timestamp)).toEqual([RADIO_TIME]);
  });

  it('saves into the row that already has the time of the radio', () => {
    const other = { ...mqttCopy, timestamp: RADIO_TIME, received_at: RADIO_TIME + 5_000 };
    const rows = savedRows([mqttCopy, other, merged]);
    expect(rows.map((row) => [row.timestamp, row.rx_hops])).toEqual([
      [MQTT_TIME, null],
      [RADIO_TIME, 2],
    ]);
  });

  it('leaves the links alone when the MQTT copy is saved last', () => {
    const toRadioTime = { ...reaction, reply_id: RADIO_TIME };
    expect(savedRows([merged, toRadioTime, mqttCopy])[1].reply_id).toBe(RADIO_TIME);
  });

  it('saves the rest of a batch when another row already has the time of the radio', () => {
    const unknown = { sender_id: null };
    const other = { ...merged, ...unknown, received_at: RADIO_TIME + 5_000 };
    const next = { ...mqttCopy, payload: 'next', received_at: RADIO_TIME + 6_000 };
    const rows = savedRows([
      { ...mqttCopy, ...unknown },
      reaction,
      other,
      { ...merged, ...unknown },
      next,
    ]);
    expect(rows.map((row) => [row.payload, row.timestamp, row.reply_id])).toEqual([
      ['hello', MQTT_TIME, null],
      ['👍', reaction.timestamp, MQTT_TIME],
      ['hello', RADIO_TIME, null],
      ['next', MQTT_TIME, null],
    ]);
  });
});

describe('selectMeshcoreMessagesForHydration', () => {
  it('ranks the global window by receipt time, not row id alone', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp, received_at) VALUES (1, ?, 0, 1000, 9000)',
      ).run('older-id-newer-receipt');
      db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp, received_at) VALUES (1, ?, 0, 5000, 1000)',
      ).run('newer-id-older-receipt');

      const rows = selectMeshcoreMessagesForHydration(db, 'offline-meshcore', {
        globalLimit: 1,
        perChannelLimit: 1,
        roomLimit: 1,
      });
      expect(rows.map((row) => String(row.payload))).toEqual(['older-id-newer-receipt']);
    } finally {
      db.close();
    }
  });

  it('keeps quiet channel rows outside the global newest window', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      const insert = db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp) VALUES (1, ?, ?, ?)',
      );
      for (let i = 0; i < 20; i += 1) {
        insert.run(`public-${i}`, 0, 1_000 + i);
      }
      insert.run('emergency-old', 1, 500);
      insert.run('room-old', -2, 400);
      db.prepareOnce('UPDATE meshcore_messages SET room_server_id = 99 WHERE payload = ?').run(
        'room-old',
      );

      const rows = selectMeshcoreMessagesForHydration(db, 'offline-meshcore', {
        globalLimit: 5,
        perChannelLimit: 2,
        roomLimit: 2,
      });
      const payloads = rows.map((row) => String(row.payload));
      // Newest ids are room + emergency + recent Public; quiet emergency still loads via per-channel.
      expect(payloads).toContain('emergency-old');
      expect(payloads).toContain('room-old');
      expect(payloads).toContain('public-19');
      expect(payloads.filter((p) => p.startsWith('public-')).length).toBeGreaterThanOrEqual(2);
    } finally {
      db.close();
    }
  });

  it('applies the higher room cap while capping other logical channels', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      const insert = db.prepareOnce(
        'INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp, room_server_id) VALUES (1, ?, ?, ?, ?)',
      );
      for (let i = 0; i < 8; i += 1) {
        insert.run(`room-${i}`, -2, 2_000 + i, 55);
      }
      for (let i = 0; i < 8; i += 1) {
        insert.run(`ch1-${i}`, 1, 3_000 + i, null);
      }

      const rows = selectMeshcoreMessagesForHydration(db, 'offline-meshcore', {
        globalLimit: 1,
        perChannelLimit: 3,
        roomLimit: 6,
      });
      const room = rows.filter((row) => String(row.payload).startsWith('room-'));
      const ch1 = rows.filter((row) => String(row.payload).startsWith('ch1-'));
      expect(room).toHaveLength(6);
      expect(ch1).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it('persists and hydrates the MeshCore wire text for reaction hashing', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      persistMeshcoreMessage(db, {
        identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
        sender_id: 1,
        sender_name: 'Me',
        payload: 'hello',
        meshcore_wire_text: '@[Bob] hello',
        channel_idx: 0,
        timestamp: 1_700_000_000_000,
        local_order: null,
        status: 'acked',
        packet_id: null,
        emoji: null,
        reply_id: null,
        to_node: null,
        received_via: null,
        rx_packet_fingerprint: null,
        reply_preview_text: null,
        reply_preview_sender: null,
        rx_hops: null,
        rx_path_hash_bytes: null,
        room_server_id: null,
      });
      const [row] = selectMeshcoreMessagesForHydration(db, OFFLINE_MESHCORE_IDENTITY_ID);
      expect(row?.meshcore_wire_text).toBe('@[Bob] hello');
    } finally {
      db.close();
    }
  });
});
