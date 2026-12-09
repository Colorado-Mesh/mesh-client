// @vitest-environment jsdom
/**
 * Room BBS login must recover an evicted/missing radio contact the same way repeater
 * login and Room Status/Ping already do: re-add it, then retry SendLogin once.
 */
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshcoreRuntime.ts');

describe('useMeshcoreRuntime room login contact restore', () => {
  it('restores a missing radio contact and retries SendLogin', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body.length).toBeGreaterThan(0);
    expect(body).toContain('restoreRadioContact');
    expect(body).toContain('addMeshcoreNodeContactToRadio');
    expect(body).toContain('noteRadioContactReadded');
  });

  it('recovers the contact when the sync_since catch-up reset failed', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body).toContain("'catch-up-reset'");
    expect(body).toContain("=== 'failed'");
  });
});
