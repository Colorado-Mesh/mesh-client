/**
 * Source contract: per-protocol Chat keep-alive (avoids remount after idle protocol switches).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadRuntimeSource } from './lib/sourceContractTestHelpers';

const TEST_DIR = import.meta.dirname ?? __dirname;
const SOURCE = readFileSync(join(TEST_DIR, 'App.tsx'), 'utf-8');
const COMMIT = readFileSync(join(TEST_DIR, 'lib/protocolSwitchCommit.ts'), 'utf-8');

describe('App Chat keep-alive (regression)', () => {
  it('tracks visitedChatProtocols and does not clear Chat on protocol switch', () => {
    expect(SOURCE).toContain('visitedChatProtocols');
    expect(SOURCE).toContain('setVisitedChatProtocols');
    expect(SOURCE).toMatch(
      /activePanelIndex !== CHAT_PANEL_INDEX \|\| visitedChatProtocols\.has\(protocol\)/,
    );
    expect(SOURCE).not.toContain('setChatTabVisited');
    expect(SOURCE).not.toContain('flags.chat');
    expect(COMMIT).toContain('Chat is intentionally omitted');
    expect(COMMIT).not.toMatch(/chat:\s*(true|false)/);
  });

  it('renders one ChatSurface per visited enabled protocol without key={protocol} remount', () => {
    expect(SOURCE).toMatch(/REGISTERED_MESH_PROTOCOLS\.filter\(\(chatProtocol\) => \{/);
    expect(SOURCE).toMatch(/enabledProtocols\.includes\(chatProtocol\)/);
    expect(SOURCE).toMatch(/visitedChatProtocols\.has\(chatProtocol\)/);
    expect(SOURCE).toMatch(/activePanelIndex === CHAT_PANEL_INDEX && chatProtocol === protocol/);
    expect(SOURCE).toContain('key={chatProtocol}');
    const chatBlock = SOURCE.slice(
      SOURCE.indexOf('visitedChatProtocols.size > 0) && ('),
      SOURCE.indexOf('id={`panel-${GAMES_PANEL_INDEX}`}'),
    );
    expect(chatBlock).toContain('<ChatSurface');
    expect(chatBlock).not.toContain('key={protocol}');
  });

  it('does not re-arm startup hydrate on every protocol switch', () => {
    expect(SOURCE).toContain('hydrateActiveProtocolRef');
    expect(SOURCE).toContain('const activeProtocol = hydrateActiveProtocolRef.current;');
    const depsStart = SOURCE.indexOf('refreshReticulumAllFromDb,\n  ]);');
    expect(depsStart).toBeGreaterThan(-1);
    // Hydrate effect deps must not list `protocol` (ref carries active-first ordering).
    const depsBlock = SOURCE.slice(depsStart - 220, depsStart + 40);
    expect(depsBlock).toContain('startupPruneDone');
    expect(depsBlock).not.toMatch(/\bprotocol\b/);
  });

  it('keeps Meshtastic waypoint geofences active from Meshtastic identity and position', () => {
    expect(SOURCE).toContain('active: Boolean(meshtasticIdentityId)');
    expect(SOURCE).toContain('ourPosition: meshtasticOurPosition');
    expect(SOURCE).not.toMatch(
      /useWaypointGeofenceWatcher\(\{\s*active: protocol === 'meshtastic'/,
    );
    const runtime = loadRuntimeSource('useMeshtasticRuntime.ts');
    expect(runtime).toContain("if (getStoredMeshProtocol() !== 'meshtastic')");
    expect(runtime).toMatch(
      /if \(getStoredMeshProtocol\(\) !== 'meshtastic'\) \{[\s\S]*setOurPosition\(pos\)/,
    );
  });
});
