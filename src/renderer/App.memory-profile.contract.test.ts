/**
 * Constrained + compact shell may release heavy map/games keep-alive; chat/peers stay mounted.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const TEST_DIR = import.meta.dirname ?? __dirname;
const SOURCE = readFileSync(join(TEST_DIR, 'App.tsx'), 'utf-8');

describe('App memory profile shell wiring (source contract)', () => {
  it('resolves constrained profile from COI samples and releases heavy panels on compact shell', () => {
    expect(SOURCE).toContain('resolveMemoryProfile');
    expect(SOURCE).toContain('releaseHeavyPanelsWhenParked');
    expect(SOURCE).toContain("memoryProfile === 'constrained' && shellCompact");
    expect(SOURCE).toContain('memoryRelief');
  });

  it('still keeps chat and peers on visit flags when constrained', () => {
    expect(SOURCE).toContain('visitedChatProtocols');
    expect(SOURCE).toContain('peersTabVisited');
    expect(SOURCE).toContain('(activeOnReticulumPeers || peersTabVisited)');
    expect(SOURCE).toContain('<ChatSurface');
  });

  it('allows map/games keep-alive skip under releaseHeavyPanelsWhenParked', () => {
    expect(SOURCE).toContain('mapParkedKeepAlive');
    expect(SOURCE).toContain('gamesTabVisited && !releaseHeavyPanelsWhenParked');
    expect(SOURCE).toContain(
      "visitedMapProtocols.has('reticulum') && !releaseHeavyPanelsWhenParked",
    );
  });

  it('keeps parked map publishers mounted while their pop-out is open', () => {
    expect(SOURCE).toContain('useSatellitePanelOpenSlots()');
    expect(SOURCE).toContain("openSatelliteSlots.has('reticulumMap')");
    expect(SOURCE).toContain('openSatelliteSlots.has(`mapOverview:${mapProtocol}`)');
    expect(SOURCE).toContain('openSatelliteSlots.has(`mapRadar:${mapProtocol}`)');
  });

  it('keeps raw nodeStore buckets out of App closure-captured values', () => {
    expect(SOURCE).not.toContain('s.nodes[');
    expect(SOURCE).not.toContain('const meshtasticNodes = useNodeStore');
    expect(SOURCE).toContain('useIdentityNodeViews(meshtasticIdentityId)');
    expect(SOURCE).toContain('useFavoriteNodeIds(meshtasticIdentityId)');
  });
});
