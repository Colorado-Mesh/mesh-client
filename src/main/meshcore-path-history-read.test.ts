// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import { MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT } from '../shared/meshcorePathHistoryLimits';
import { readAllMeshcorePathHistory } from './database';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

describe('readAllMeshcorePathHistory', () => {
  let db: NodeSqliteDB | undefined;

  afterEach(() => {
    db?.close();
    db = undefined;
  });

  it('keeps the newest rows when the table is past the read limit', () => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const insert = db.prepareOnce(
      `INSERT INTO meshcore_path_history
         (node_id, path_hash, hop_count, path_bytes, created_at, updated_at)
       VALUES (?, ?, 1, '[]', ?, ?)`,
    );
    const extra = MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT + 1;
    db.transaction(() => {
      for (let nodeId = 1; nodeId <= extra; nodeId++) {
        insert.run(nodeId, `p${nodeId}`, nodeId, nodeId);
      }
    })();
    const rows = readAllMeshcorePathHistory(db);
    expect(rows).toHaveLength(MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT);
    expect(rows[0]?.node_id).toBe(extra);
    expect(rows.some((row) => row.node_id === 1)).toBe(false);
    expect(rows[1]?.node_id).toBe(extra - 1);
  });
});
