import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(new URL('./loadMqttNodeUpdateCoalesce.ts', import.meta.url), 'utf8');

describe('loadMqttNodeUpdateCoalesce (source contract)', () => {
  it('loads mqtt-node-update-coalesce.js sibling in production', () => {
    expect(SOURCE).toContain("path.join(__dirname, 'mqtt-node-update-coalesce.js')");
    expect(SOURCE).toContain('forwardMqttNodeUpdateCoalescedViaSibling');
  });
});
