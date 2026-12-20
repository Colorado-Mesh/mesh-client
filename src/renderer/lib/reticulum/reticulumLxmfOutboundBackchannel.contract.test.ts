/**
 * Source contract: outbound Direct-link backchannel must be wired so peer replies
 * that arrive on mesh-client-initiated reusable links reach Chat (not only LinkProof Ack).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(__dirname, '../../../..');
const LIVE = join(REPO_ROOT, 'reticulum-sidecar/src/stack/live.rs');
const OUTBOUND = join(REPO_ROOT, 'reticulum-sidecar/src/stack/lxmf_outbound.rs');
const DELIVERY = join(REPO_ROOT, 'reticulum-sidecar/src/stack/lxmf_delivery.rs');
const LXMF_LINK = join(REPO_ROOT, '.rsstack/rsLXMF/crates/lxmf-core/src/delivery_links.rs');

describe('reticulum LXMF outbound Direct backchannel contracts', () => {
  it('sidecar outbound driver exposes set_inbound_packet_sender', () => {
    const source = readFileSync(OUTBOUND, 'utf8');
    expect(source).toMatch(/pub fn set_inbound_packet_sender\s*\(/);
    expect(source).toContain('self.link_delivery.set_inbound_packet_sender(tx)');
  });

  it('live stack start installs backchannel near LxmfOutboundDriver::new', () => {
    const source = readFileSync(LIVE, 'utf8');
    expect(source).toContain('LxmfOutboundDriver::new');
    expect(source).toContain('spawn_lxmf_outbound_backchannel');
    expect(source).toMatch(/set_inbound_packet_sender\s*\(\s*spawn_lxmf_outbound_backchannel\s*\(/);
  });

  it('lxmf_delivery spawns outbound-link backchannel consumer into shared unpack path', () => {
    const source = readFileSync(DELIVERY, 'utf8');
    expect(source).toContain('fn spawn_lxmf_outbound_backchannel');
    expect(source).toContain('LXMF outbound-link backchannel packet');
    expect(source).toContain('handle_link_delivered_data');
    expect(source).toContain('OUTBOUND_BACKCHANNEL_CAPACITY');
    expect(source).toMatch(
      /mpsc::channel::<\(Vec<u8>, \[u8; 16\]\)>\(OUTBOUND_BACKCHANNEL_CAPACITY\)/,
    );
  });

  it.skipIf(!existsSync(LXMF_LINK))(
    'sibling DeliveryLinks forwards peer packets only when the inbound sender is set',
    () => {
      const source = readFileSync(LXMF_LINK, 'utf8');
      expect(source).toMatch(/pub fn set_inbound_packet_sender\s*\(/);
      expect(source).toContain('if let Some(tx) = read(&self.packets).as_ref()');
      expect(source).toMatch(/tx\.send\(\(data,\s*link_id\)\)/);
    },
  );
});
