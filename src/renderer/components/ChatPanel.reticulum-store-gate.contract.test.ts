/**
 * Keep-alive ChatPanels must not subscribe to high-churn Reticulum announce stores
 * unless the Reticulum Chat surface is active.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const TEST_DIR = import.meta.dirname ?? __dirname;
const SOURCE = readFileSync(join(TEST_DIR, 'ChatPanel.tsx'), 'utf-8');

describe('ChatPanel Reticulum store gate (source contract)', () => {
  it('gates activity, peersRevision, and appearance subscriptions on live Reticulum Chat', () => {
    expect(SOURCE).toContain("const reticulumChatLive = protocol === 'reticulum' && isActive;");
    expect(SOURCE).toMatch(
      /useReticulumIdentityActivityStore\(\(s\) =>\s*reticulumChatLive \? s\.byDestination : EMPTY_RETICULUM_ACTIVITY_BY_DESTINATION,/,
    );
    expect(SOURCE).toMatch(
      /useReticulumPeerStore\(\(s\) =>\s*reticulumChatLive \? s\.peersRevision : 0,/,
    );
    expect(SOURCE).toMatch(
      /reticulumChatLive \? s\.peerAppearanceByHash : EMPTY_RETICULUM_PEER_APPEARANCES/,
    );
    expect(SOURCE).not.toMatch(/useReticulumIdentityActivityStore\(\s*\(s\) => s\.byDestination,/);
    expect(SOURCE).not.toContain('useReticulumPeerStore((s) => s.peersRevision)');
    expect(SOURCE).not.toContain('useReticulumPeerStore((s) => s.peerAppearanceByHash)');
  });
});
