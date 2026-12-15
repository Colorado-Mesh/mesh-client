/**
 * Source contract: Reticulum Peers tab keep-alive (avoids remount + full path-table dump).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const TEST_DIR = import.meta.dirname ?? __dirname;
const SOURCE = readFileSync(join(TEST_DIR, 'App.tsx'), 'utf-8');
const COMMIT = readFileSync(join(TEST_DIR, 'lib/protocolSwitchCommit.ts'), 'utf-8');

describe('App Peers tab keep-alive (regression)', () => {
  it('tracks peersTabVisited and keeps ReticulumPeerListPanel and NodeListPanel mounted as siblings', () => {
    expect(SOURCE).toContain('peersTabVisited');
    expect(SOURCE).toContain('setPeersTabVisited(true)');
    expect(SOURCE).toContain('nodeListTabVisited');
    expect(SOURCE).toContain('setNodeListTabVisited(true)');
    expect(SOURCE).toContain('(activeOnReticulumPeers || peersTabVisited)');
    expect(SOURCE).toContain('(showReticulumPeersPanel || showLoraNodesPanel) && (');
    expect(SOURCE).toContain('isActive={activeOnReticulumPeers}');
    expect(SOURCE).toContain('onSoftRefresh={reticulumPanelActions.requestSoftRefresh}');
  });

  it('preserves peersTabVisited and Reticulum panel visit flags across protocol switches', () => {
    // Protocol commits apply the helper's flags without clearing previously visited
    // Reticulum/LoRa keep-alive panels so MT/MC/CM ↔ RN switches do not unmount/remount them.
    // Chat is excluded from those flags (per-protocol visitedChatProtocols).
    expect(SOURCE).toContain('visitFlagsForProtocolCommit');
    expect(SOURCE).toContain('setPeersTabVisited(flags.peers)');
    expect(SOURCE).not.toContain('setChatTabVisited(flags.chat)');
    expect(COMMIT).not.toContain('CLEARED_VISIT_FLAGS');
    expect(COMMIT).toContain('const base: ProtocolVisitFlags = { ...current };');
  });

  it('keeps ReticulumMapPanel mounted once visited and scopes Reticulum peer-count subscription', () => {
    expect(SOURCE).toContain('activeOnReticulumMap ||');
    expect(SOURCE).toContain(
      "visitedMapProtocols.has('reticulum') && !releaseHeavyPanelsWhenParked",
    );
    expect(SOURCE).toContain('isActive={activeOnReticulumMap}');
    expect(SOURCE).toMatch(
      /useReticulumPeerStore\(\(s\) =>\s*protocol === 'reticulum' \? s\.peers\.size : 0,?\s*\)/,
    );
    expect(SOURCE).toMatch(/onSend=\{latest_chatOnSendByProtocolRef\.current\[chatProtocol\]\}/);
    expect(SOURCE).toMatch(
      /onResend=\{\s*latest_chatOnResendByProtocolRef\.current\[chatProtocol\]\s*\}/,
    );
  });
});
