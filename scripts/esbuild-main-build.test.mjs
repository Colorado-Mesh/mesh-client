import fs, { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { buildMainProcess, parseEsbuildMainBuildArgs } from './esbuild-main-build.mjs';

/**
 * Live traffic pop-out window handlers add ~6.2 KiB. Direct `ip-address` was removed in favor
 * of `src/shared/ipLiteral.ts` (~33 KiB savings). Scheduled Broadcasts IPC/claim CAS adds ~9 KiB.
 * Internet weather (Open-Meteo / RainViewer / NEXRAD protocol + IPC) adds ~18 KiB.
 * Terrain LOS elevation (Open-Meteo sample + SRTM HGT offline DEM IPC) adds ~6 KiB
 * (HGT offset reader + clearance/bulge math follow-ups).
 * Catch up summary / follow-up prompt text ships as sibling `ai-summary-prompt.js` and
 * `ai-follow-up-prompt.js`; summarize prompt dispatch (incl. log Analyze with AI) as
 * `ai-summarize-prompt-prepare.js`; the offline model catalog as `ai-local-models.js`; OS AI / MLX
 * Metal ensure+spawn as `ai-native-runtime.js`; combined identity hydration SQL as
 * `identity-hydration.js` (not in index.js). Thin install-path checks stay in index.js for
 * sync status. Keep HF catalog / prompt / native runtime / identity hydration in siblings.
 * Fair MeshCore chat hydration SQL (`selectMeshcoreMessagesForHydration`) adds a small
 * window-function query so quiet group channels are not crowded out of the newest-N load.
 * Ratspeak 1.4 enablement (`attachments_json` on reticulum messages + IPC coalesce) nudged
 * the minified main past 797 KiB.
 * Local KML/KMZ/GeoJSON map overlay import (safe XML subset + KMZ mkdtemp extract) adds ~10 KiB.
 * Tray unread BGRA/halo paint ships as sibling `tray-unread-dot.js` (not in index.js).
 * Scheduled Broadcasts create + legacy interval-CHECK strip ships as sibling
 * `scheduled-broadcasts-interval-rebuild.js` (not in index.js).
 * Environment telemetry IPC/SQL ships as sibling `environment-telemetry-handlers.js`
 * (not in index.js).
 * In-app BLE pairing IPC ships as sibling `gatt-pairing-handlers.js` (not in index.js).
 * MeshCore reach check IPC and its HTTPS client ship as sibling `reach-check-handlers.js`
 * (not in index.js).
 * Regional map (Beacon/CoreScope) client and its IPC ship as sibling `beacon-handlers.js`
 * (not in index.js): 11,991 B off index.js (838,334 to 826,343 on the reach check branch),
 * after the reach check branch merged with main measured 838,886 B, 230 B over 819 KiB.
 * MQTT publishWaypoint arg validation (2.8 geofence fields) ships as sibling
 * `mqtt-publish-waypoint-validation.js` (not in index.js).
 * Windows notification SoundPlayer (#1487) ships as sibling
 * `notification-sound-play-wav.js`; index.js keeps Chromium audio-service flags plus a
 * thin sync loader (~+1 KiB).
 * Mozilla translation CDN pins ship as sibling `translation-manifest.js` (not in index.js).
 * Coalesced `db:saveNodes` / shared nodes upsert SQL ships as sibling `node-upsert.js`
 * (not in index.js).
 * Transient MQTT errno codes `EADDRNOTAVAIL` / `EHOSTDOWN` (macOS interface address loss)
 * tipped the minified main past 811 KiB (~+14 B); budget +1 KiB.
 * MeshCore `rx_path_hash_bytes` message column (schema + persist SQL) tipped the minified
 * main past 812 KiB (~+29 B after coerce inlining); budget +1 KiB.
 * Reticulum SQLite IPC ships as sibling `reticulum-db-handlers.js` (and fallback stubs).
 * MeshCom (CM) fourth protocol: SQLite IPC ships as sibling `meshcom-db-handlers.js` and
 * EXTUDP as `udp-bridge.js` (not in index.js). Remaining schema/TAK/BLE glue still tipped
 * the minified main past 815 KiB; budget +3 KiB.
 * TCP bridges (+ local subnet mismatch warn) ship as sibling `tcp-bridge.js` (not in index.js).
 * MeshCom durable `chatLastRead:meshcom` (+ migration) tipped the minified main past 816 KiB
 * (~+31 B after collapsing reset rows via Object.values); budget +1 KiB.
 * MeshCom BLE host-Signal scan-RSSI seed (proxy map + connect emit + scan timeout IPC)
 * tipped the minified main past 817 KiB (~+0.9 KiB after helper trim); budget +1 KiB.
 * Windows Update Build Revision (UBR) OS tag for support-bundle manifests / runtime logs
 * tipped the minified main past 818 KiB (~+0.6 KiB); budget +1 KiB (sibling loader would
 * cost more than the helper).
 * Shared `pathUnderRoot` containment helpers stay in index.js (sibling chunk costs more);
 * keep that module compact so the budget remains 819 KiB — do not raise without an
 * explicit developer ask (see AGENTS.md Bundle CI).
 * MeshCore MQTT multi-broker pool (chat + publish-only analyzer feeds) ships as sibling
 * `meshcore-mqtt-pool.js`; index.js keeps the thin `loadMeshcoreMqttPool` loader and event wiring.
 * Signed update manifest verification (crypto, fetch, validation) ships as sibling
 * `update-manifest.js`; updater state/IPC handlers ship as sibling `updater.js` with
 * DB/IPC-sender singletons injected; index.js keeps only thin loaders.
 */
const MAIN_BUNDLE_SIZE_BUDGET_BYTES = 819 * 1024;

/**
 * AI / contributor remediation when measured `index.js` exceeds the budget.
 * Prefer sibling chunks and externals; never raise the budget unless the developer asks.
 * @param {number} size
 * @returns {string}
 */
export function formatMainBundleOverBudgetMessage(size) {
  const sizeKiB = (size / 1024).toFixed(1);
  const budgetKiB = (MAIN_BUNDLE_SIZE_BUDGET_BYTES / 1024).toFixed(0);
  return [
    `Main process bundle over budget: ${size} bytes (${sizeKiB} KiB); limit is ${MAIN_BUNDLE_SIZE_BUDGET_BYTES} bytes (${budgetKiB} KiB).`,
    '',
    'AI / contributor remediation (do these in order — do not raise the budget first):',
    '1. Move bulky or new main-process code into a sibling esbuild entry in scripts/esbuild-main-build.mjs',
    '   (existing pattern: ai-summary-prompt.js, identity-hydration.js, tray-unread-dot.js,',
    '   scheduled-broadcasts-interval-rebuild.js, team-roster-handlers.js,',
    '   environment-telemetry-handlers.js, notification-sound-play-wav.js, node-upsert.js,',
    '   translation-manifest.js, meshcom-db-handlers.js, reticulum-db-handlers.js, udp-bridge.js, tcp-bridge.js) so it is NOT counted',
    '   in the measured dist-electron/main/index.js budget.',
    '2. Prefer marking large deps as external in scripts/esbuild-main-externals.mjs when safe',
    '   (same pattern as undici/ws).',
    '3. Analyze composition: pnpm run build:main:minify-meta then inspect dist-electron/main/meta.json',
    '   (upload to https://esbuild.github.io/analyze/).',
    '4. Do NOT raise MAIN_BUNDLE_SIZE_BUDGET_BYTES unless the human developer explicitly',
    '   asks you to. Agents must stop and prompt — never bump the budget on their own,',
    '   even after exhausting (1)-(3). If raised by request: document the KiB delta + reason',
    '   in the comment block above that constant and in the PR body.',
  ].join('\n');
}

function expectMainBundleSize(outfile) {
  const { size } = fs.statSync(outfile);
  expect(size).toBeGreaterThan(100_000);
  if (size >= MAIN_BUNDLE_SIZE_BUDGET_BYTES) {
    throw new Error(formatMainBundleOverBudgetMessage(size));
  }
}

describe('esbuild-main-build', () => {
  /** @type {string | null} */
  let tempDir = null;

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('parses minify and metafile flags', () => {
    expect(parseEsbuildMainBuildArgs(['--minify'])).toEqual({
      minify: true,
      metafilePath: null,
    });
    expect(parseEsbuildMainBuildArgs(['--metafile=dist-electron/main/metafile.json'])).toEqual({
      minify: false,
      metafilePath: 'dist-electron/main/metafile.json',
    });
    expect(
      parseEsbuildMainBuildArgs(['--minify', '--metafile=dist-electron/main/meta.json']),
    ).toEqual({
      minify: true,
      metafilePath: 'dist-electron/main/meta.json',
    });
  });

  it('rejects unknown CLI flags', () => {
    expect(() => parseEsbuildMainBuildArgs(['--watch'])).toThrow(/Unknown/);
  });

  it.each([
    [100_001, true],
    [MAIN_BUNDLE_SIZE_BUDGET_BYTES - 1, true],
    [MAIN_BUNDLE_SIZE_BUDGET_BYTES, false],
    [MAIN_BUNDLE_SIZE_BUDGET_BYTES + 1, false],
    [0, false],
    [100_000, false],
  ])('enforces the strict budget for a %i-byte fixture (accepted: %s)', (bytes, accepted) => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-main-budget-'));
    const outfile = path.join(tempDir, 'index.js');
    fs.writeFileSync(outfile, Buffer.alloc(bytes));
    if (accepted) expectMainBundleSize(outfile);
    else expect(() => expectMainBundleSize(outfile)).toThrow();
  });

  it('emits AI remediation text when over budget', () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-main-budget-msg-'));
    const outfile = path.join(tempDir, 'index.js');
    const overBytes = MAIN_BUNDLE_SIZE_BUDGET_BYTES + 1;
    fs.writeFileSync(outfile, Buffer.alloc(overBytes));
    expect(() => expectMainBundleSize(outfile)).toThrow(
      formatMainBundleOverBudgetMessage(overBytes),
    );
    const message = formatMainBundleOverBudgetMessage(overBytes);
    expect(message).toContain('Main process bundle over budget');
    expect(message).toContain('sibling esbuild entry');
    expect(message).toContain('esbuild-main-externals.mjs');
    expect(message).toContain('build:main:minify-meta');
    expect(message).toContain('unless the human developer explicitly');
    expect(message).toContain('never bump the budget on their own');
  });

  it('uses the esbuild JS API instead of spawning bin/esbuild (Windows shim)', () => {
    const src = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'esbuild-main-build.mjs'),
      'utf8',
    );
    // Regression: spawnSync(require.resolve('esbuild/bin/esbuild')) fails on win32 where
    // postinstall leaves bin/esbuild as a Node shim (maybeOptimizePackage skips win32).
    expect(src).toContain("from 'esbuild'");
    expect(src).toMatch(/\besbuild\.build\s*\(/);
    expect(src).not.toMatch(/\bspawnSync\s*\(/);
    expect(src).not.toContain("require.resolve('esbuild/bin/esbuild')");
    expect(src).not.toMatch(/\bchild_process\b/);
  });

  it(
    'keeps the minified main bundle under the size budget (undici/ws external)',
    { timeout: 60_000 },
    async () => {
      tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-main-bundle-'));
      const outfile = path.join(tempDir, 'index.js');
      const indexMetaPath = path.join(tempDir, 'index.meta.json');
      await buildMainProcess({ minify: true, outfile, metafilePath: indexMetaPath });
      const summaryPromptBytes = fs.readFileSync(path.join(tempDir, 'ai-summary-prompt.js'));
      expect(summaryPromptBytes.length).toBeGreaterThan(1_000);
      expect(summaryPromptBytes.toString('utf8')).toContain('buildAiSummaryPrompt');
      const followUpPromptBytes = fs.readFileSync(path.join(tempDir, 'ai-follow-up-prompt.js'));
      expect(followUpPromptBytes.length).toBeGreaterThan(1_000);
      expect(followUpPromptBytes.toString('utf8')).toContain('buildAiFollowUpPrompt');
      const summarizePrepareBytes = fs.readFileSync(
        path.join(tempDir, 'ai-summarize-prompt-prepare.js'),
      );
      expect(summarizePrepareBytes.length).toBeGreaterThan(500);
      expect(summarizePrepareBytes.toString('utf8')).toContain('prepareSummarizePrompt');
      const localModelsBytes = fs.readFileSync(path.join(tempDir, 'ai-local-models.js'));
      expect(localModelsBytes.length).toBeGreaterThan(1_000);
      expect(localModelsBytes.toString('utf8')).toContain('AI_LOCAL_MODELS');
      const nativeRuntimeBytes = fs.readFileSync(path.join(tempDir, 'ai-native-runtime.js'));
      expect(nativeRuntimeBytes.length).toBeGreaterThan(1_000);
      expect(nativeRuntimeBytes.toString('utf8')).toContain('ensureMlxHelper');
      const identityHydrationBytes = fs.readFileSync(path.join(tempDir, 'identity-hydration.js'));
      expect(identityHydrationBytes.length).toBeGreaterThan(500);
      expect(identityHydrationBytes.toString('utf8')).toContain('readMeshtasticIdentityHydration');
      const teamRosterBytes = fs.readFileSync(path.join(tempDir, 'team-roster-handlers.js'));
      expect(teamRosterBytes.length).toBeGreaterThan(500);
      expect(teamRosterBytes.toString('utf8')).toContain('registerTeamRosterIpcHandlers');
      const teamRosterFallbackBytes = fs.readFileSync(
        path.join(tempDir, 'team-roster-handlers-fallback.js'),
      );
      expect(teamRosterFallbackBytes.length).toBeGreaterThan(200);
      expect(teamRosterFallbackBytes.toString('utf8')).toContain(
        'registerTeamRosterIpcFallbackHandlers',
      );
      const wardriveBytes = fs.readFileSync(path.join(tempDir, 'wardrive-handlers.js'));
      expect(wardriveBytes.length).toBeGreaterThan(500);
      expect(wardriveBytes.toString('utf8')).toContain('registerWardriveHandlers');
      // electron must stay external — bundling the npm launcher breaks wardrive IPC load.
      expect(wardriveBytes.toString('utf8')).not.toContain('Downloading Electron');
      expect(wardriveBytes.toString('utf8')).not.toContain('install.js');
      const quantlinksSource = fs.readFileSync(
        path.join(tempDir, 'quantlinks-handlers.js'),
        'utf8',
      );
      expect(quantlinksSource).toContain('quantlinks:call');
      expect(quantlinksSource).not.toContain('install.js');
      const wardriveFallbackBytes = fs.readFileSync(
        path.join(tempDir, 'wardrive-handlers-fallback.js'),
      );
      expect(wardriveFallbackBytes.length).toBeGreaterThan(200);
      expect(wardriveFallbackBytes.toString('utf8')).toContain(
        'registerWardriveIpcFallbackHandlers',
      );
      const environmentTelemetryBytes = fs.readFileSync(
        path.join(tempDir, 'environment-telemetry-handlers.js'),
      );
      expect(environmentTelemetryBytes.length).toBeGreaterThan(500);
      expect(environmentTelemetryBytes.toString('utf8')).toContain(
        'registerEnvironmentTelemetryIpcHandlers',
      );
      const environmentTelemetryFallbackBytes = fs.readFileSync(
        path.join(tempDir, 'environment-telemetry-handlers-fallback.js'),
      );
      expect(environmentTelemetryFallbackBytes.length).toBeGreaterThan(200);
      expect(environmentTelemetryFallbackBytes.toString('utf8')).toContain(
        'registerEnvironmentTelemetryIpcFallbackHandlers',
      );
      const gattPairingBytes = fs.readFileSync(path.join(tempDir, 'gatt-pairing-handlers.js'));
      expect(gattPairingBytes.length).toBeGreaterThan(500);
      expect(gattPairingBytes.toString('utf8')).toContain('registerGattPairingIpcHandlers');
      const reachCheckBytes = fs.readFileSync(path.join(tempDir, 'reach-check-handlers.js'));
      expect(reachCheckBytes.length).toBeGreaterThan(500);
      expect(reachCheckBytes.toString('utf8')).toContain('registerReachCheckIpcHandlers');
      const connectionPreflightBytes = fs.readFileSync(
        path.join(tempDir, 'connection-preflight-handlers.js'),
      );
      expect(connectionPreflightBytes.length).toBeGreaterThan(500);
      expect(connectionPreflightBytes.toString('utf8')).toContain(
        'registerConnectionPreflightIpcHandlers',
      );
      const tcpBridgeBytes = fs.readFileSync(path.join(tempDir, 'tcp-bridge.js'));
      expect(tcpBridgeBytes.length).toBeGreaterThan(500);
      expect(tcpBridgeBytes.toString('utf8')).toContain('registerTcpBridgeIpcHandlers');
      const tcpBridgeLoaderBytes = fs.readFileSync(path.join(tempDir, 'loadTcpBridge.js'));
      expect(tcpBridgeLoaderBytes.length).toBeGreaterThan(200);
      expect(tcpBridgeLoaderBytes.toString('utf8')).toContain('loadTcpBridge');
      const heapSnapshotBytes = fs.readFileSync(path.join(tempDir, 'heap-snapshot-handlers.js'));
      expect(heapSnapshotBytes.length).toBeGreaterThan(500);
      expect(heapSnapshotBytes.toString('utf8')).toContain('registerHeapSnapshotIpcHandlers');
      const appDataCleanupBytes = fs.readFileSync(
        path.join(tempDir, 'app-data-cleanup-handlers.js'),
      );
      expect(appDataCleanupBytes.length).toBeGreaterThan(500);
      expect(appDataCleanupBytes.toString('utf8')).toContain('registerAppDataCleanupIpcHandlers');
      const satellitePanelBytes = fs.readFileSync(
        path.join(tempDir, 'satellite-panel-handlers.js'),
      );
      expect(satellitePanelBytes.length).toBeGreaterThan(500);
      expect(satellitePanelBytes.toString('utf8')).toContain('registerSatellitePanelHandlers');
      expect(satellitePanelBytes.toString('utf8')).not.toContain('Downloading Electron');
      const beaconBytes = fs.readFileSync(path.join(tempDir, 'beacon-handlers.js'));
      expect(beaconBytes.length).toBeGreaterThan(500);
      expect(beaconBytes.toString('utf8')).toContain('registerBeaconIpcHandlers');
      expect(beaconBytes.toString('utf8')).toContain('[main/beacon-feed]');
      // ws stays external, as in index.js: the packaged app loads node_modules/ws.
      expect(beaconBytes.toString('utf8')).not.toContain('permessage-deflate');
      const trayUnreadDotBytes = fs.readFileSync(path.join(tempDir, 'tray-unread-dot.js'));
      expect(trayUnreadDotBytes.length).toBeGreaterThan(200);
      expect(trayUnreadDotBytes.toString('utf8')).toContain('paintTrayUnreadDot');
      const scheduledBroadcastsRebuildBytes = fs.readFileSync(
        path.join(tempDir, 'scheduled-broadcasts-interval-rebuild.js'),
      );
      expect(scheduledBroadcastsRebuildBytes.length).toBeGreaterThan(200);
      expect(scheduledBroadcastsRebuildBytes.toString('utf8')).toContain(
        'ensureScheduledBroadcastsTable',
      );
      expect(scheduledBroadcastsRebuildBytes.toString('utf8')).toContain(
        'rebuildScheduledBroadcastsIntervalCheckIfNeeded',
      );
      const mqttWaypointValidationBytes = fs.readFileSync(
        path.join(tempDir, 'mqtt-publish-waypoint-validation.js'),
      );
      expect(mqttWaypointValidationBytes.length).toBeGreaterThan(200);
      expect(mqttWaypointValidationBytes.toString('utf8')).toContain(
        'validateMqttPublishWaypointArgs',
      );
      expect(mqttWaypointValidationBytes.toString('utf8')).toContain('geofenceRadius');
      const notificationSoundPlayWavBytes = fs.readFileSync(
        path.join(tempDir, 'notification-sound-play-wav.js'),
      );
      expect(notificationSoundPlayWavBytes.length).toBeGreaterThan(200);
      expect(notificationSoundPlayWavBytes.toString('utf8')).toContain('playNotificationSoundWav');
      expect(notificationSoundPlayWavBytes.toString('utf8')).toContain(
        'registerNotificationSoundPlayWavIpc',
      );
      expect(notificationSoundPlayWavBytes.toString('utf8')).toContain('MESH_NOTIF_WAV');
      const nodeUpsertBytes = fs.readFileSync(path.join(tempDir, 'node-upsert.js'));
      expect(nodeUpsertBytes.length).toBeGreaterThan(200);
      expect(nodeUpsertBytes.toString('utf8')).toContain('saveNodesBatchOn');
      expect(nodeUpsertBytes.toString('utf8')).toContain(
        "nodes.source = 'mqtt' AND excluded.source = 'rf'",
      );
      // electron must stay external — bundling the npm launcher breaks db:saveNodes in packaged main.
      expect(nodeUpsertBytes.toString('utf8')).not.toContain('path.txt');
      expect(nodeUpsertBytes.toString('utf8')).not.toContain('Downloading Electron');
      expect(nodeUpsertBytes.toString('utf8')).not.toContain('install.js');
      const mqttNodeCoalesceBytes = fs.readFileSync(
        path.join(tempDir, 'mqtt-node-update-coalesce.js'),
      );
      expect(mqttNodeCoalesceBytes.length).toBeGreaterThan(200);
      expect(mqttNodeCoalesceBytes.toString('utf8')).toContain('isMqttLastHeardOnlyCoalescable');
      const meshcomDbBytes = fs.readFileSync(path.join(tempDir, 'meshcom-db-handlers.js'));
      expect(meshcomDbBytes.length).toBeGreaterThan(500);
      expect(meshcomDbBytes.toString('utf8')).toContain('registerMeshcomDbIpcHandlers');
      const meshcomDbFallbackBytes = fs.readFileSync(
        path.join(tempDir, 'meshcom-db-handlers-fallback.js'),
      );
      expect(meshcomDbFallbackBytes.length).toBeGreaterThan(200);
      expect(meshcomDbFallbackBytes.toString('utf8')).toContain(
        'registerMeshcomDbIpcFallbackHandlers',
      );
      const reticulumDbBytes = fs.readFileSync(path.join(tempDir, 'reticulum-db-handlers.js'));
      expect(reticulumDbBytes.length).toBeGreaterThan(500);
      expect(reticulumDbBytes.toString('utf8')).toContain('registerReticulumDbIpcHandlers');
      const reticulumDbFallbackBytes = fs.readFileSync(
        path.join(tempDir, 'reticulum-db-handlers-fallback.js'),
      );
      expect(reticulumDbFallbackBytes.length).toBeGreaterThan(200);
      expect(reticulumDbFallbackBytes.toString('utf8')).toContain(
        'registerReticulumDbIpcFallbackHandlers',
      );
      const udpBridgeBytes = fs.readFileSync(path.join(tempDir, 'udp-bridge.js'));
      expect(udpBridgeBytes.length).toBeGreaterThan(200);
      expect(udpBridgeBytes.toString('utf8')).toContain('registerUdpBridgeIpcHandlers');
      const meshcoreMqttPoolBytes = fs.readFileSync(path.join(tempDir, 'meshcore-mqtt-pool.js'));
      expect(meshcoreMqttPoolBytes.length).toBeGreaterThan(500);
      expect(meshcoreMqttPoolBytes.toString('utf8')).toContain('MeshcoreMqttPool');
      expect(meshcoreMqttPoolBytes.toString('utf8')).toContain('publishAnalyzer');
      const meshtasticFeedPoolBytes = fs.readFileSync(
        path.join(tempDir, 'meshtastic-mqtt-feed-pool.js'),
      );
      expect(meshtasticFeedPoolBytes.length).toBeGreaterThan(200);
      expect(meshtasticFeedPoolBytes.toString('utf8')).toContain('MeshtasticFeedPool');
      // Adapter (+ MeshCom MQTT) contributes bytes to the sibling metafile, not index.js.
      const poolMeta = JSON.parse(
        fs.readFileSync(path.join(tempDir, 'meshcore-mqtt-pool.meta.json'), 'utf8'),
      );
      const indexMeta = JSON.parse(fs.readFileSync(indexMetaPath, 'utf8'));
      const adapterInPool = Object.entries(poolMeta.inputs).find(([inputPath]) =>
        inputPath.replace(/\\/g, '/').includes('src/main/meshcore-mqtt-adapter'),
      );
      expect(adapterInPool?.[1]?.bytes).toBeGreaterThan(0);
      expect(
        Object.keys(indexMeta.inputs).some((inputPath) =>
          inputPath.replace(/\\/g, '/').includes('src/main/meshcore-mqtt-adapter'),
        ),
      ).toBe(false);
      const indexSource = fs.readFileSync(outfile, 'utf8');
      expect(indexSource).not.toContain('waypoint.geofenceRadius invalid');
      expect(mqttWaypointValidationBytes.toString('utf8')).toContain(
        'waypoint.geofenceRadius invalid',
      );
      // Windows SoundPlayer path lives in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain('MESH_NOTIF_WAV');
      expect(indexSource).not.toContain('mesh-notif-sound-');
      // Regional map (Beacon/CoreScope) client and its IPC live in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain('[main/beacon-feed]');
      expect(indexSource).not.toContain('beacon:connect');
      // Team roster DDL lives in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain('CREATE TABLE IF NOT EXISTS team_members');
      expect(teamRosterBytes.toString('utf8')).toContain('CREATE TABLE IF NOT EXISTS team_members');
      // Tray unread AA/halo paint lives in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain('UNREAD_DOT_RING_RGB');
      expect(trayUnreadDotBytes.toString('utf8')).toContain('UNREAD_DOT_RING_RGB');
      // Scheduled Broadcasts DDL lives in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain('CREATE TABLE IF NOT EXISTS scheduled_broadcasts');
      expect(scheduledBroadcastsRebuildBytes.toString('utf8')).toContain(
        'CREATE TABLE IF NOT EXISTS scheduled_broadcasts',
      );
      // Nodes upsert SQL lives in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain("nodes.source = 'mqtt' AND excluded.source = 'rf'");
      expect(nodeUpsertBytes.toString('utf8')).toContain(
        "nodes.source = 'mqtt' AND excluded.source = 'rf'",
      );
      // Reticulum SQLite IPC lives in the sibling chunk, not measured index.js.
      expect(indexSource).not.toContain('db:markStaleReticulumOutbound');
      expect(reticulumDbBytes.toString('utf8')).toContain('db:markStaleReticulumOutbound');
      // Crash bundle zip builder lives in the sibling chunk, not measured index.js.
      const crashReportBundleBytes = fs.readFileSync(path.join(tempDir, 'crash-report-bundle.js'));
      expect(crashReportBundleBytes.length).toBeGreaterThan(100);
      expect(crashReportBundleBytes.toString('utf8')).toContain('createCrashReportBundleSync');
      expect(indexSource).not.toContain('mesh-client-crash-report-');
      expect(indexSource).not.toContain('Crash bundle contains non-public entry');
      // Mozilla translation CDN pins live in the sibling chunk, not measured index.js.
      const translationManifestBytes = fs.readFileSync(
        path.join(tempDir, 'translation-manifest.js'),
      );
      expect(translationManifestBytes.length).toBeGreaterThan(10_000);
      expect(translationManifestBytes.toString('utf8')).toContain(
        'https://firefox-settings-attachments',
      );
      expect(indexSource).not.toContain('https://firefox-settings-attachments');
      expect(indexSource).not.toContain('qwen2.5-1.5b-instruct-q4_k_m.gguf');
      expect(indexSource).not.toContain('Missing Metal Toolchain');
      expect(indexSource).not.toContain('discoverXcodeDeveloperDir');
      const worker = path.join(tempDir, 'translation-worker.js');
      const workerBytes = fs.readFileSync(worker);
      expect(workerBytes.length).toBeGreaterThan(10_000);
      expect(workerBytes.toString('utf8')).not.toContain('https://firefox-settings-attachments');
      const noticeDirectory = path.join(tempDir, 'translation-licenses');
      expect(fs.readFileSync(path.join(noticeDirectory, 'LICENSE-fastText.txt'), 'utf8')).toContain(
        'Copyright (c) 2016-present, Facebook, Inc.',
      );
      expect(fs.readFileSync(path.join(noticeDirectory, 'LICENSE-fastText.txt'), 'utf8')).toContain(
        'Permission is hereby granted',
      );
      expect(fs.readFileSync(path.join(noticeDirectory, 'LICENSE-MPL-2.0.txt'), 'utf8')).toContain(
        'Mozilla Public License Version 2.0',
      );
      expect(fs.readFileSync(path.join(noticeDirectory, 'README.md'), 'utf8')).toContain(
        '48d55cf7ec80093903e2ef7f58b61a84a22ef716',
      );
      for (const notice of ['LICENSE-wllama.txt', 'LICENSE-llama-cpp.txt'])
        expect(fs.readFileSync(path.join(tempDir, 'ai-licenses', notice), 'utf8')).toContain(
          'Permission is hereby granted',
        );
      expectMainBundleSize(outfile);
    },
  );
});
