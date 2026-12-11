import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(new URL('./sendChatOnIdentity.ts', import.meta.url), 'utf8');

describe('sendChatOnIdentity MeshCore wire identity contract', () => {
  it('passes the stored timestamp to every chat-parent send path', () => {
    expect(SOURCE).toContain('meshcoreSendTimestampSec');
    expect(SOURCE.match(/timestampSec: meshcoreSendTimestampSec/g) ?? []).toHaveLength(4);
  });

  it('preserves the exact wire text for reaction hashing', () => {
    expect(SOURCE).toContain('meshcoreWireText: resolvedOutbound.wireText');
  });
});
