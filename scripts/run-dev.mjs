#!/usr/bin/env node
/**
 * Dev orchestrator: runs main/preload esbuild watch, Vite, and Electron via concurrently.
 * Uses direct esbuild/vite binaries (not nested `pnpm run`) so signal shutdown does not
 * produce pnpm ELIFECYCLE noise when Electron exits or the terminal sends SIGINT.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mainEsbuildExternalArgs } from './esbuild-main-externals.mjs';
import { assertPnpmMeetsRepoRequirement } from './check-package-manager.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

/** @param {number | null} code @param {NodeJS.Signals | null} signal */
export function resolveDevExitCode(code, signal) {
  if (signal === 'SIGINT' || signal === 'SIGTERM') return 0;
  if (signal === null && code === 0) return 0;
  return code ?? 1;
}

export function buildDevConcurrentlyArgs() {
  const mainBuild = `esbuild src/main/index.ts --bundle --platform=node --outfile=dist-electron/main/index.js ${mainEsbuildExternalArgs().join(' ')} --format=cjs --define:process.env.VITEST=undefined --watch`;
  const preloadBuild =
    'esbuild src/preload/index.ts --bundle --platform=node --outfile=dist-electron/preload/index.js --external:electron --format=cjs --watch';
  const translationBuild =
    'esbuild src/main/translation/bergamotWorkerEntry.ts --bundle --platform=node --outfile=dist-electron/main/translation-worker.js --format=cjs --watch';
  const summaryPromptBuild =
    'esbuild src/shared/aiSummaryPrompt.ts --bundle --platform=node --outfile=dist-electron/main/ai-summary-prompt.js --format=cjs --watch';
  const followUpPromptBuild =
    'esbuild src/shared/aiFollowUpPrompt.ts --bundle --platform=node --outfile=dist-electron/main/ai-follow-up-prompt.js --format=cjs --watch';
  const summarizePromptPrepareBuild =
    'esbuild src/main/ai/summarizePromptPrepare.ts --bundle --platform=node --outfile=dist-electron/main/ai-summarize-prompt-prepare.js --external:electron --format=cjs --watch';
  const localModelsBuild =
    'esbuild src/main/ai/local/modelCatalogData.ts --bundle --platform=node --outfile=dist-electron/main/ai-local-models.js --format=cjs --watch';
  const nativeAiRuntimeBuild =
    'esbuild src/main/ai/nativeRuntime.ts --bundle --platform=node --outfile=dist-electron/main/ai-native-runtime.js --format=cjs --watch';
  const identityHydrationBuild =
    'esbuild src/main/identityHydrationSnapshot.ts --bundle --platform=node --outfile=dist-electron/main/identity-hydration.js --format=cjs --watch';
  const quantlinksBuild =
    'esbuild src/main/ipc/quantlinks-handlers.ts --bundle --platform=node --outfile=dist-electron/main/quantlinks-handlers.js --external:electron --format=cjs --watch';
  const teamRosterBuild =
    'esbuild src/main/ipc/team-roster-handlers.ts --bundle --platform=node --outfile=dist-electron/main/team-roster-handlers.js --format=cjs --watch';
  const teamRosterFallbackBuild =
    'esbuild src/main/ipc/team-roster-handlers-fallback.ts --bundle --platform=node --outfile=dist-electron/main/team-roster-handlers-fallback.js --format=cjs --watch';
  const environmentTelemetryBuild =
    'esbuild src/main/ipc/environment-telemetry-handlers.ts --bundle --platform=node --outfile=dist-electron/main/environment-telemetry-handlers.js --external:electron --format=cjs --watch';
  const environmentTelemetryFallbackBuild =
    'esbuild src/main/ipc/environment-telemetry-handlers-fallback.ts --bundle --platform=node --outfile=dist-electron/main/environment-telemetry-handlers-fallback.js --external:electron --format=cjs --watch';
  const gattPairingBuild =
    'esbuild src/main/ipc/gatt-pairing-handlers.ts --bundle --platform=node --outfile=dist-electron/main/gatt-pairing-handlers.js --external:electron --format=cjs --watch';
  const reachCheckBuild =
    'esbuild src/main/ipc/reach-check-handlers.ts --bundle --platform=node --outfile=dist-electron/main/reach-check-handlers.js --external:electron --format=cjs --watch';
  const connectionPreflightBuild =
    'esbuild src/main/ipc/connection-preflight-handlers.ts --bundle --platform=node --outfile=dist-electron/main/connection-preflight-handlers.js --external:electron --format=cjs --watch';
  const tcpBridgeBuild =
    'esbuild src/main/ipc/tcp-bridge.ts --bundle --platform=node --outfile=dist-electron/main/tcp-bridge.js --external:electron --external:ws --format=cjs --watch';
  const tcpBridgeLoaderBuild =
    'esbuild src/main/ipc/loadTcpBridge.ts --bundle --platform=node --outfile=dist-electron/main/loadTcpBridge.js --external:electron --format=cjs --watch';
  const tcpBridgeFallbackBuild =
    'esbuild src/main/ipc/tcp-bridge-fallback.ts --bundle --platform=node --outfile=dist-electron/main/tcp-bridge-fallback.js --external:electron --format=cjs --watch';
  const beaconBuild =
    'esbuild src/main/ipc/beacon-handlers.ts --bundle --platform=node --outfile=dist-electron/main/beacon-handlers.js --external:electron --external:ws --format=cjs --watch';
  const heapSnapshotBuild =
    'esbuild src/main/ipc/heap-snapshot-handlers.ts --bundle --platform=node --outfile=dist-electron/main/heap-snapshot-handlers.js --external:electron --format=cjs --watch';
  const appDataCleanupBuild =
    'esbuild src/main/ipc/app-data-cleanup-handlers.ts --bundle --platform=node --outfile=dist-electron/main/app-data-cleanup-handlers.js --external:electron --format=cjs --watch';
  const satellitePanelBuild =
    'esbuild src/main/ipc/satellite-panel-handlers.ts --bundle --platform=node --outfile=dist-electron/main/satellite-panel-handlers.js --external:electron --format=cjs --watch';
  const trayUnreadDotBuild =
    'esbuild src/main/trayUnreadDot.ts --bundle --platform=node --outfile=dist-electron/main/tray-unread-dot.js --format=cjs --watch';
  const scheduledBroadcastsRebuildBuild =
    'esbuild src/main/scheduledBroadcastsIntervalRebuild.ts --bundle --platform=node --outfile=dist-electron/main/scheduled-broadcasts-interval-rebuild.js --format=cjs --watch';
  const chatHistoryExportBuild =
    'esbuild src/main/chat-history-export.ts --bundle --platform=node --outfile=dist-electron/main/chat-history-export.js --format=cjs --watch';
  const meshtasticNodeRenumberBuild =
    'esbuild src/main/meshtasticNodeRenumber.ts --bundle --platform=node --outfile=dist-electron/main/meshtastic-node-renumber.js --external:electron --format=cjs --watch';
  const mqttWaypointValidationBuild =
    'esbuild src/main/mqttPublishWaypointValidation.ts --bundle --platform=node --outfile=dist-electron/main/mqtt-publish-waypoint-validation.js --format=cjs --watch';
  const meshcoreMqttPoolBuild =
    'esbuild src/main/meshcore-mqtt-pool.ts --bundle --platform=node --outfile=dist-electron/main/meshcore-mqtt-pool.js --external:electron --external:mqtt --format=cjs --watch';
  const meshtasticFeedPoolBuild =
    'esbuild src/main/meshtastic-mqtt-feed-pool.ts --bundle --platform=node --outfile=dist-electron/main/meshtastic-mqtt-feed-pool.js --external:electron --external:mqtt --format=cjs --watch';
  const notificationSoundPlayWavBuild =
    'esbuild src/main/notificationSoundPlayWav.ts --bundle --platform=node --outfile=dist-electron/main/notification-sound-play-wav.js --format=cjs --watch';
  const nodeUpsertBuild =
    'esbuild src/main/nodeUpsert.ts --bundle --platform=node --outfile=dist-electron/main/node-upsert.js --external:electron --format=cjs --watch';
  const mqttNodeUpdateCoalesceBuild =
    'esbuild src/main/mqttNodeUpdateCoalesce.ts --bundle --platform=node --outfile=dist-electron/main/mqtt-node-update-coalesce.js --external:electron --format=cjs --watch';
  const meshcomDbBuild =
    'esbuild src/main/ipc/meshcom-db-handlers.ts --bundle --platform=node --outfile=dist-electron/main/meshcom-db-handlers.js --external:electron --format=cjs --watch';
  const meshcomDbFallbackBuild =
    'esbuild src/main/ipc/meshcom-db-handlers-fallback.ts --bundle --platform=node --outfile=dist-electron/main/meshcom-db-handlers-fallback.js --external:electron --format=cjs --watch';
  const reticulumDbBuild =
    'esbuild src/main/ipc/reticulum-db-handlers.ts --bundle --platform=node --outfile=dist-electron/main/reticulum-db-handlers.js --external:electron --format=cjs --watch';
  const reticulumDbFallbackBuild =
    'esbuild src/main/ipc/reticulum-db-handlers-fallback.ts --bundle --platform=node --outfile=dist-electron/main/reticulum-db-handlers-fallback.js --external:electron --format=cjs --watch';
  const udpBridgeBuild =
    'esbuild src/main/ipc/udp-bridge.ts --bundle --platform=node --outfile=dist-electron/main/udp-bridge.js --external:electron --format=cjs --watch';
  const udpBridgeLoaderBuild =
    'esbuild src/main/ipc/loadMeshcomUdpBridge.ts --bundle --platform=node --outfile=dist-electron/main/loadMeshcomUdpBridge.js --external:electron --format=cjs --watch';
  const udpBridgeFallbackBuild =
    'esbuild src/main/ipc/udp-bridge-fallback.ts --bundle --platform=node --outfile=dist-electron/main/udp-bridge-fallback.js --external:electron --format=cjs --watch';
  const translationManifestBuild =
    'esbuild src/main/translation/translationManifest.ts --bundle --platform=node --outfile=dist-electron/main/translation-manifest.js --format=cjs --watch';
  // Externals match scripts/esbuild-main-build.mjs for each sibling entry.
  const wardriveBuild =
    'esbuild src/main/ipc/wardrive-handlers.ts --bundle --platform=node --outfile=dist-electron/main/wardrive-handlers.js --external:electron --format=cjs --watch';
  const wardriveFallbackBuild =
    'esbuild src/main/ipc/wardrive-handlers-fallback.ts --bundle --platform=node --outfile=dist-electron/main/wardrive-handlers-fallback.js --external:electron --format=cjs --watch';
  const meshProfileBuild =
    'esbuild src/main/ipc/mesh-profile-handlers.ts --bundle --platform=node --outfile=dist-electron/main/mesh-profile-handlers.js --format=cjs --watch';
  const localApiBuild =
    'esbuild src/main/ipc/local-api-handlers.ts --bundle --platform=node --outfile=dist-electron/main/local-api-handlers.js --external:electron --external:ws --format=cjs --watch';
  const reticulumDevEnsureBuild =
    'esbuild src/main/reticulum-sidecar-dev-ensure.ts --bundle --platform=node --outfile=dist-electron/main/reticulum-sidecar-dev-ensure.js --external:electron --format=cjs --watch';
  const pmtilesBuild =
    'esbuild src/main/offline-maps/pmtiles-service.ts --bundle --platform=node --outfile=dist-electron/main/pmtiles-service.js --external:electron --external:undici --format=cjs --watch';
  const updateManifestBuild =
    'esbuild src/main/updateManifest.ts --bundle --platform=node --outfile=dist-electron/main/update-manifest.js --format=cjs --watch';
  const updaterBuild =
    'esbuild src/main/updater.ts --bundle --platform=node --outfile=dist-electron/main/updater.js --external:electron --external:electron-updater --format=cjs --define:process.env.VITEST=undefined --watch';
  const fetchLinkPreviewBuild = `esbuild src/main/fetchLinkPreview.ts --bundle --platform=node --outfile=dist-electron/main/fetch-link-preview.js ${mainEsbuildExternalArgs().join(' ')} --format=cjs --watch`;
  const geoBoundaryServiceBuild = `esbuild src/main/geo/boundary-service.ts --bundle --platform=node --outfile=dist-electron/main/geo-boundary-service.js ${mainEsbuildExternalArgs().join(' ')} --format=cjs --watch`;
  const geoBoundaryHandlersBuild = `esbuild src/main/ipc/geo-boundary-handlers.ts --bundle --platform=node --outfile=dist-electron/main/geo-boundary-handlers.js ${mainEsbuildExternalArgs().join(' ')} --format=cjs --watch`;
  const geoHandlersBuild = `esbuild src/main/ipc/geo-handlers.ts --bundle --platform=node --outfile=dist-electron/main/geo-handlers.js ${mainEsbuildExternalArgs().join(' ')} --format=cjs --watch`;
  const crashReportBundleBuild =
    'esbuild src/main/crash-report-bundle.ts --bundle --platform=node --outfile=dist-electron/main/crash-report-bundle.js --format=cjs --watch';
  const electronLaunch =
    'node scripts/wait-for-dev.mjs && VITE_DEV_SERVER_URL=http://localhost:5173 ELECTRON_ENABLE_SECURITY_WARNINGS=1 electron .';

  return [
    '-k',
    '-s',
    'command-electron',
    '--names',
    'main,preload,translation,summary,followup,sumprep,models,nativeai,identity,quantlinks,teamroster,rosterfb,envtel,envtelfb,gattpair,reachcheck,connpreflight,tcpbridge,tcpbridgeloader,tcpbridgefb,beacon,heapsnap,appdatacleanup,satpanel,traydot,schedbc,chathexport,mtrenumber,mqttwp,mcpool,mtfeedpool,notifwav,nodeupsert,mqttcoalesce,meshcomdb,meshcomdbfb,reticulumdb,reticulumdbfb,udpbridge,udpbridgeloader,udpbridgefb,translationmanifest,wardrive,wardrivefb,meshprofile,localapi,retdevensure,pmtiles,updatemanifest,updater,linkpreview,geosvc,geoboundary,geohandlers,crashbundle,vite,electron',
    mainBuild,
    preloadBuild,
    translationBuild,
    summaryPromptBuild,
    followUpPromptBuild,
    summarizePromptPrepareBuild,
    localModelsBuild,
    nativeAiRuntimeBuild,
    identityHydrationBuild,
    quantlinksBuild,
    teamRosterBuild,
    teamRosterFallbackBuild,
    environmentTelemetryBuild,
    environmentTelemetryFallbackBuild,
    gattPairingBuild,
    reachCheckBuild,
    connectionPreflightBuild,
    tcpBridgeBuild,
    tcpBridgeLoaderBuild,
    tcpBridgeFallbackBuild,
    beaconBuild,
    heapSnapshotBuild,
    appDataCleanupBuild,
    satellitePanelBuild,
    trayUnreadDotBuild,
    scheduledBroadcastsRebuildBuild,
    chatHistoryExportBuild,
    meshtasticNodeRenumberBuild,
    mqttWaypointValidationBuild,
    meshcoreMqttPoolBuild,
    meshtasticFeedPoolBuild,
    notificationSoundPlayWavBuild,
    nodeUpsertBuild,
    mqttNodeUpdateCoalesceBuild,
    meshcomDbBuild,
    meshcomDbFallbackBuild,
    reticulumDbBuild,
    reticulumDbFallbackBuild,
    udpBridgeBuild,
    udpBridgeLoaderBuild,
    udpBridgeFallbackBuild,
    translationManifestBuild,
    wardriveBuild,
    wardriveFallbackBuild,
    meshProfileBuild,
    localApiBuild,
    reticulumDevEnsureBuild,
    pmtilesBuild,
    updateManifestBuild,
    updaterBuild,
    fetchLinkPreviewBuild,
    geoBoundaryServiceBuild,
    geoBoundaryHandlersBuild,
    geoHandlersBuild,
    crashReportBundleBuild,
    'vite',
    electronLaunch,
  ];
}

/** Drop a previous pmtiles sibling so wait-for-dev cannot treat it as this run's build. */
export function clearStaleDevPmtilesBundle(rmSync = fs.rmSync) {
  rmSync(path.join(projectRoot, 'dist-electron/main/pmtiles-service.js'), { force: true });
}

export function runDev(argv = process.argv.slice(2), options = {}) {
  const assertPm = options.assertPnpmMeetsRepoRequirement ?? assertPnpmMeetsRepoRequirement;
  const spawnFn = options.spawn ?? spawn;
  const exitFn = options.exit ?? ((code) => process.exit(code));
  const clearStale = options.clearStalePmtiles ?? clearStaleDevPmtilesBundle;

  if (argv.length > 0) {
    console.error('[run-dev] Unexpected arguments:', argv.join(' '));
    exitFn(1);
    return;
  }

  const pmExit = assertPm({ repoRoot: projectRoot });
  if (pmExit !== 0) {
    exitFn(pmExit);
    return;
  }

  const concurrentlyBin = path.join(projectRoot, 'node_modules', '.bin', 'concurrently');
  const notBeforeMs = Date.now();
  clearStale();
  const child = spawnFn(concurrentlyBin, buildDevConcurrentlyArgs(), {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, MESH_DEV_BUNDLE_NOT_BEFORE_MS: String(notBeforeMs) },
  });

  child.on('error', (err) => {
    console.error('[run-dev] Failed to start concurrently:', err);
    exitFn(1);
  });

  child.on('exit', (code, signal) => {
    exitFn(resolveDevExitCode(code, signal));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runDev();
}
