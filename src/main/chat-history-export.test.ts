import { describe, expect, it } from 'vitest';

import {
  type ChatHistoryExportRow,
  formatChatHistoryExport,
  loadChatHistoryRows,
} from './chat-history-export';
import type { NodeSqliteDB } from './db-compat';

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
