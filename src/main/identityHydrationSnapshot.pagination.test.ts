// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import {
  IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
  IDENTITY_HYDRATION_NODE_LIMIT_MAX,
} from '../shared/identityNodeHydrationLimits';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import {
  readMeshcoreIdentityHydration,
  readMeshtasticIdentityHydration,
  readNodesTableForHydration,
} from './identityHydrationSnapshot';

describe('identity hydration node pagination', () => {
  let db: NodeSqliteDB | undefined;

  afterEach(() => {
    db?.close();
    db = undefined;
  });

  function openDb(): NodeSqliteDB {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    return db;
  }

  function seedNodes(d: NodeSqliteDB, count: number): void {
    const insert = d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (@node_id, 'N', 'n', 'T', 50, 0, @last_heard, 0, 'rf')`,
    );
    for (let i = 1; i <= count; i++) {
      insert.run({ node_id: i, last_heard: i });
    }
  }

  it('applies IDENTITY_HYDRATION_INITIAL_NODE_LIMIT when nodeLimit is omitted', () => {
    const d = openDb();
    const overDefault = IDENTITY_HYDRATION_INITIAL_NODE_LIMIT + 25;
    seedNodes(d, overDefault);
    const rows = readNodesTableForHydration(d, undefined) as { node_id: number }[];
    expect(rows).toHaveLength(IDENTITY_HYDRATION_INITIAL_NODE_LIMIT);
    expect(rows[0]?.node_id).toBe(overDefault);
    expect(rows.at(-1)?.node_id).toBe(overDefault - IDENTITY_HYDRATION_INITIAL_NODE_LIMIT + 1);
  });

  it('orders by last_heard DESC and honors an explicit nodeLimit', () => {
    const d = openDb();
    seedNodes(d, 12);
    const rows = readNodesTableForHydration(d, 3) as { node_id: number; last_heard: number }[];
    expect(rows.map((r) => r.node_id)).toEqual([12, 11, 10]);
  });

  it('clamps nodeLimit to IDENTITY_HYDRATION_NODE_LIMIT_MAX', () => {
    const d = openDb();
    seedNodes(d, 5);
    const rows = readNodesTableForHydration(d, IDENTITY_HYDRATION_NODE_LIMIT_MAX + 999);
    expect(rows).toHaveLength(5);
  });

  it('passes nodeLimit through Meshtastic and MeshCore identity hydration snapshots', () => {
    const d = openDb();
    seedNodes(d, 8);
    const mt = readMeshtasticIdentityHydration(d, 'offline-meshtastic', 1, 2);
    expect(mt.nodes).toHaveLength(2);
    const mc = readMeshcoreIdentityHydration(d, 'offline-meshcore', { nodeLimit: 4 });
    expect(mc.nodes).toHaveLength(4);
  });

  it('always includes favorited and meshcore-sourced rows with the newest page', () => {
    const d = openDb();
    seedNodes(d, IDENTITY_HYDRATION_INITIAL_NODE_LIMIT + 10);
    d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (900001, 'Fav', 'F', 'T', 50, 0, 1, 1, 'rf')`,
    ).run();
    d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (900002, 'Room', 'R', 'T', 50, 0, 2, 0, 'meshcore')`,
    ).run();
    const rows = readNodesTableForHydration(d, undefined) as { node_id: number }[];
    const ids = new Set(rows.map((r) => r.node_id));
    expect(ids.has(900001)).toBe(true);
    expect(ids.has(900002)).toBe(true);
    expect(rows.length).toBeGreaterThanOrEqual(IDENTITY_HYDRATION_INITIAL_NODE_LIMIT);
  });

  it('does not let MeshCore contact-type labels fill the Meshtastic page', () => {
    const d = openDb();
    const insert = d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (@node_id, 'N', 'n', @hw_model, 50, 0, @last_heard, 0, 'rf')`,
    );
    insert.run({ node_id: 1, hw_model: 'T-Beam', last_heard: 1 });
    insert.run({ node_id: 2, hw_model: 'T-Echo', last_heard: 2 });
    insert.run({ node_id: 10, hw_model: 'Chat', last_heard: 100 });
    insert.run({ node_id: 11, hw_model: 'Repeater', last_heard: 101 });
    insert.run({ node_id: 12, hw_model: 'Room', last_heard: 102 });
    insert.run({ node_id: 13, hw_model: 'Sensor', last_heard: 103 });
    const mt = readMeshtasticIdentityHydration(d, 'offline-meshtastic', 1, 2);
    expect((mt.nodes as { node_id: number }[]).map((row) => row.node_id)).toEqual([2, 1]);
    const mc = readMeshcoreIdentityHydration(d, 'offline-meshcore', { nodeLimit: 2 });
    expect((mc.nodes as { node_id: number }[]).map((row) => row.node_id)).toEqual([13, 12]);
  });

  it('listableOnly keeps older meshcore-sourced hardware rows and still drops contact labels', () => {
    const d = openDb();
    const insert = d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (@node_id, 'N', 'n', @hw_model, 50, 0, @last_heard, 0, @source)`,
    );
    insert.run({ node_id: 1, hw_model: 'T-Beam', last_heard: 100, source: 'rf' });
    insert.run({ node_id: 2, hw_model: 'T-Echo', last_heard: 1, source: 'meshcore' });
    insert.run({ node_id: 3, hw_model: 'Chat', last_heard: 90, source: 'meshcore' });
    const rows = readNodesTableForHydration(d, 1, { listableOnly: true }) as {
      node_id: number;
    }[];
    expect(rows.map((row) => row.node_id)).toEqual([1, 2]);
  });
});
