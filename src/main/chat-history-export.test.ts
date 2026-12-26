import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type ChatHistoryExportRow,
  formatChatHistoryExport,
  loadChatHistoryRows,
} from './chat-history-export';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

function fakeDb(rows: Record<string, unknown>[]): NodeSqliteDB {
  return {
    prepareOnce: () => ({ all: () => rows }),
  } as unknown as NodeSqliteDB;
}

const mtRows = [
  {
    id: 1,
    sentinel: 0,
    identity_id: 'id',
    sender_id: 5,
    sender_name: 'Peer',
    payload: 'channel one',
    channel: 1,
    timestamp: 1000,
    to_node: 0xffffffff,
  },
  {
    id: 2,
    identity_id: 'id',
    sender_id: 5,
    sender_name: 'Peer',
    payload: 'direct hello',
    channel: 0,
    timestamp: 2000,
    to_node: 9,
  },
  {
    id: 3,
    identity_id: 'id',
    sender_id: 9,
    sender_name: 'Peer',
    payload: 'direct reply',
    channel: 0,
    timestamp: 3000,
    to_node: 1,
  },
];

describe('chat history export', () => {
  it('filters Meshtastic channel and DM scopes from database rows', () => {
    const db = fakeDb(mtRows);
    const channel = loadChatHistoryRows(db, {
      protocol: 'meshtastic',
      identityId: 'id',
      scope: { kind: 'channel', channel: 1 },
    });
    expect(channel.map((r) => r.payload)).toEqual(['channel one']);
    const dm = loadChatHistoryRows(db, {
      protocol: 'meshtastic',
      identityId: 'id',
      scope: { kind: 'dm', peerNodeId: 9 },
    });
    expect(dm.map((r) => r.payload)).toEqual(['direct hello', 'direct reply']);
    const range = loadChatHistoryRows(db, {
      protocol: 'meshtastic',
      identityId: 'id',
      scope: { kind: 'all' },
      fromTs: 1500,
      toTs: 2500,
    });
    expect(range.map((r) => r.payload)).toEqual(['direct hello']);
  });

  it('formats JSONL, CSV, and text with metadata', () => {
    const rows: ChatHistoryExportRow[] = [
      {
        protocol: 'meshtastic',
        id: 1,
        timestamp: 1000,
        receivedAt: 1100,
        senderId: 5,
        senderName: 'Peer, "A"',
        channel: 1,
        to: 0xffffffff,
        peer: '5',
        payload: 'line "one"',
        status: 'acked',
        transport: 'rf',
        deliveryMethod: null,
      },
    ];
    expect(formatChatHistoryExport(rows, 'jsonl')).toContain('"deliveryMethod":null');
    const csv = formatChatHistoryExport(rows, 'csv');
    expect(csv).toContain('"Peer, ""A"""');
    expect(csv).toContain('"line ""one"""');
    expect(formatChatHistoryExport(rows, 'txt')).toContain('Peer, "A" (ch1): line "one"');
  });

  it('neutralizes spreadsheet formula prefixes in CSV string cells', () => {
    const dangerous = ['=WEBSERVICE("https://evil")', '+1+1', '-2+3', '@SUM(A1)', '\t=1'];
    for (const payload of dangerous) {
      const row: ChatHistoryExportRow = {
        protocol: 'meshtastic',
        id: 1,
        timestamp: 1000,
        receivedAt: 1000,
        senderId: '=1+1',
        senderName: '=HYPERLINK("https://evil")',
        channel: 0,
        to: '=cmd',
        peer: '+peer',
        payload,
        status: 'acked',
        transport: 'rf',
        deliveryMethod: null,
      };
      const csv = formatChatHistoryExport([row], 'csv');
      const lines = csv.split('\n');
      expect(lines[1]).toContain("'=1+1");
      expect(lines[1]).toContain("'=HYPERLINK");
      expect(lines[1]).toContain("'=cmd");
      expect(lines[1]).toContain("'+peer");
      expect(lines[1]).toContain(`'${payload.replaceAll('"', '""')}`);
    }
  });
});

describe('chat history export sqlite scopes', () => {
  let db: NodeSqliteDB;
  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
  });
  afterEach(() => {
    db.close();
  });

  it('reads MeshCom rows from the offline persist slot', () => {
    db.prepareOnce(
      `INSERT INTO meshcom_messages (identity_id, from_call, to_call_or_group, text, channel_idx, timestamp)
       VALUES ('offline-meshcom', 'N0PEER', '*', 'persisted', 0, 100)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcom_messages (identity_id, from_call, to_call_or_group, text, channel_idx, timestamp)
       VALUES ('id-live-session', 'N0PEER', '*', 'live', 0, 110)`,
    ).run();
    expect(
      loadChatHistoryRows(db, {
        protocol: 'meshcom',
        identityId: 'id-live-session',
        scope: { kind: 'all' },
      }).map((r) => r.payload),
    ).toEqual(['persisted']);
  });

  it('includes Meshtastic channel rows with to_node = 0', () => {
    db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, to_node)
       VALUES ('offline-meshtastic', 5, 'Peer', 'zero dest', 1, 1000, 0)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, to_node)
       VALUES ('offline-meshtastic', 5, 'Peer', 'dm', 1, 1001, 9)`,
    ).run();
    expect(
      loadChatHistoryRows(db, {
        protocol: 'meshtastic',
        identityId: 'offline-meshtastic',
        scope: { kind: 'channel', channel: 1 },
      }).map((r) => r.payload),
    ).toEqual(['zero dest']);
  });

  it('scopes MeshCore channel and DM export with the logical channel classifier', () => {
    db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, to_node)
       VALUES ('offline-meshcore', 5, 'Peer', 'legacy dm', 2, 1000, 9)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, to_node)
       VALUES ('offline-meshcore', 5, 'Peer', 'group', 2, 1001, 4294967295)`,
    ).run();
    expect(
      loadChatHistoryRows(db, {
        protocol: 'meshcore',
        identityId: 'offline-meshcore',
        scope: { kind: 'channel', channel: 2 },
      }).map((r) => r.payload),
    ).toEqual(['group']);
    expect(
      loadChatHistoryRows(db, {
        protocol: 'meshcore',
        identityId: 'offline-meshcore',
        scope: { kind: 'dm', peerNodeId: 9 },
      }).map((r) => r.payload),
    ).toEqual(['legacy dm']);
  });
});
