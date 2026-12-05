#!/usr/bin/env node
/**
 * Local-only helper: print how to seed a temporary scale fixture directory.
 * Does not write into the app userData DB. Not used by CI.
 *
 *   node scripts/perf/seed-scale-fixture.mjs [count]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const count = Math.min(
  Math.max(1, Number.parseInt(process.argv[2] ?? '10000', 10) || 10_000),
  100_000,
);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-scale-fixture-'));
const metaPath = path.join(dir, 'meta.json');
const rows = [];
for (let i = 0; i < count; i++) {
  rows.push({
    node_id: i + 1,
    long_name: `Scale Node ${i}`,
    short_name: `S${i % 10000}`,
    last_heard: Math.floor(Date.now() / 1000) - i,
  });
}
fs.writeFileSync(metaPath, JSON.stringify({ count, createdAt: new Date().toISOString() }, null, 2));
fs.writeFileSync(path.join(dir, 'nodes.json'), `${JSON.stringify(rows)}\n`);
console.log(
  JSON.stringify(
    {
      dir,
      count,
      nodesPath: path.join(dir, 'nodes.json'),
      note: 'Temporary fixture for local hydrate/list experiments; not wired into Electron.',
    },
    null,
    2,
  ),
);
