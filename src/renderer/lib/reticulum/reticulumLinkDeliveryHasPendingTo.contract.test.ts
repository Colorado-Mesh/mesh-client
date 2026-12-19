import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(__dirname, '../../../..');
const OUTBOUND = join(REPO_ROOT, 'reticulum-sidecar/src/stack/lxmf_outbound.rs');
const OVERLAY_LIST = join(REPO_ROOT, 'scripts/lib/ratspeak-overlay-apply-list.sh');
const UPDATE_SCRIPT = join(REPO_ROOT, 'scripts/update.sh');
const PATCH = join(
  REPO_ROOT,
  'reticulum-sidecar/patches/rsLXMF-link-delivery-has-pending-to.patch',
);
const APPLY_SCRIPT = join(REPO_ROOT, 'scripts/apply-rsLXMF-link-delivery-has-pending-to.sh');

describe('reticulum DeliveryLinks in-flight PN serialization contracts', () => {
  it('sidecar serializes deposits against in-flight work for the same PN', () => {
    const source = readFileSync(OUTBOUND, 'utf8');
    expect(source).toMatch(/has_inflight_delivery_to\s*\(/);
    expect(source).toContain('propagation_link_state');
  });

  it('rsLXMF 1.6.1 sunset the has_pending_to overlay', () => {
    expect(existsSync(PATCH)).toBe(false);
    expect(existsSync(APPLY_SCRIPT)).toBe(false);
    const overlayList = readFileSync(OVERLAY_LIST, 'utf8');
    expect(overlayList).not.toContain('apply-rsLXMF-link-delivery-has-pending-to.sh');
    const update = readFileSync(UPDATE_SCRIPT, 'utf8');
    expect(update).not.toContain('rsLXMF-link-delivery-has-pending-to.patch');
  });
});
