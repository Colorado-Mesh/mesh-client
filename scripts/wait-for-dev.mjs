// Poll until Vite and Electron bundles (main + preload + translation worker) are ready before launching Electron.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const HOST = 'localhost';
const PORT = 5173;
const INTERVAL_MS = 300;

export const DEV_ELECTRON_BUNDLE_PATHS = {
  main: path.join(projectRoot, 'dist-electron/main/index.js'),
  preload: path.join(projectRoot, 'dist-electron/preload/index.js'),
  translation: path.join(projectRoot, 'dist-electron/main/translation-worker.js'),
  summaryPrompt: path.join(projectRoot, 'dist-electron/main/ai-summary-prompt.js'),
  followUpPrompt: path.join(projectRoot, 'dist-electron/main/ai-follow-up-prompt.js'),
  summarizePromptPrepare: path.join(
    projectRoot,
    'dist-electron/main/ai-summarize-prompt-prepare.js',
  ),
  localModels: path.join(projectRoot, 'dist-electron/main/ai-local-models.js'),
  nativeAiRuntime: path.join(projectRoot, 'dist-electron/main/ai-native-runtime.js'),
  identityHydration: path.join(projectRoot, 'dist-electron/main/identity-hydration.js'),
  quantlinks: path.join(projectRoot, 'dist-electron/main/quantlinks-handlers.js'),
  teamRoster: path.join(projectRoot, 'dist-electron/main/team-roster-handlers.js'),
  teamRosterFallback: path.join(projectRoot, 'dist-electron/main/team-roster-handlers-fallback.js'),
  environmentTelemetry: path.join(
    projectRoot,
    'dist-electron/main/environment-telemetry-handlers.js',
  ),
  environmentTelemetryFallback: path.join(
    projectRoot,
    'dist-electron/main/environment-telemetry-handlers-fallback.js',
  ),
  gattPairing: path.join(projectRoot, 'dist-electron/main/gatt-pairing-handlers.js'),
  reachCheck: path.join(projectRoot, 'dist-electron/main/reach-check-handlers.js'),
  connectionPreflight: path.join(
    projectRoot,
    'dist-electron/main/connection-preflight-handlers.js',
  ),
  tcpBridge: path.join(projectRoot, 'dist-electron/main/tcp-bridge.js'),
  tcpBridgeLoader: path.join(projectRoot, 'dist-electron/main/loadTcpBridge.js'),
  tcpBridgeFallback: path.join(projectRoot, 'dist-electron/main/tcp-bridge-fallback.js'),
  beacon: path.join(projectRoot, 'dist-electron/main/beacon-handlers.js'),
  heapSnapshot: path.join(projectRoot, 'dist-electron/main/heap-snapshot-handlers.js'),
  appDataCleanup: path.join(projectRoot, 'dist-electron/main/app-data-cleanup-handlers.js'),
  satellitePanel: path.join(projectRoot, 'dist-electron/main/satellite-panel-handlers.js'),
  trayUnreadDot: path.join(projectRoot, 'dist-electron/main/tray-unread-dot.js'),
  scheduledBroadcastsRebuild: path.join(
    projectRoot,
    'dist-electron/main/scheduled-broadcasts-interval-rebuild.js',
  ),
  chatHistoryExport: path.join(projectRoot, 'dist-electron/main/chat-history-export.js'),
  meshtasticNodeRenumber: path.join(projectRoot, 'dist-electron/main/meshtastic-node-renumber.js'),
  mqttPublishWaypointValidation: path.join(
    projectRoot,
    'dist-electron/main/mqtt-publish-waypoint-validation.js',
  ),
  meshcoreMqttPool: path.join(projectRoot, 'dist-electron/main/meshcore-mqtt-pool.js'),
  meshtasticFeedPool: path.join(projectRoot, 'dist-electron/main/meshtastic-mqtt-feed-pool.js'),
  notificationSoundPlayWav: path.join(
    projectRoot,
    'dist-electron/main/notification-sound-play-wav.js',
  ),
  nodeUpsert: path.join(projectRoot, 'dist-electron/main/node-upsert.js'),
  mqttNodeUpdateCoalesce: path.join(projectRoot, 'dist-electron/main/mqtt-node-update-coalesce.js'),
  meshcomDb: path.join(projectRoot, 'dist-electron/main/meshcom-db-handlers.js'),
  meshcomDbFallback: path.join(projectRoot, 'dist-electron/main/meshcom-db-handlers-fallback.js'),
  reticulumDb: path.join(projectRoot, 'dist-electron/main/reticulum-db-handlers.js'),
  reticulumDbFallback: path.join(
    projectRoot,
    'dist-electron/main/reticulum-db-handlers-fallback.js',
  ),
  udpBridge: path.join(projectRoot, 'dist-electron/main/udp-bridge.js'),
  udpBridgeLoader: path.join(projectRoot, 'dist-electron/main/loadMeshcomUdpBridge.js'),
  udpBridgeFallback: path.join(projectRoot, 'dist-electron/main/udp-bridge-fallback.js'),
  translationManifest: path.join(projectRoot, 'dist-electron/main/translation-manifest.js'),
  wardrive: path.join(projectRoot, 'dist-electron/main/wardrive-handlers.js'),
  wardriveFallback: path.join(projectRoot, 'dist-electron/main/wardrive-handlers-fallback.js'),
  meshProfile: path.join(projectRoot, 'dist-electron/main/mesh-profile-handlers.js'),
  localApi: path.join(projectRoot, 'dist-electron/main/local-api-handlers.js'),
  reticulumDevEnsure: path.join(projectRoot, 'dist-electron/main/reticulum-sidecar-dev-ensure.js'),
  pmtiles: path.join(projectRoot, 'dist-electron/main/pmtiles-service.js'),
  updateManifest: path.join(projectRoot, 'dist-electron/main/update-manifest.js'),
  updater: path.join(projectRoot, 'dist-electron/main/updater.js'),
  fetchLinkPreview: path.join(projectRoot, 'dist-electron/main/fetch-link-preview.js'),
  geoBoundaryService: path.join(projectRoot, 'dist-electron/main/geo-boundary-service.js'),
  geoBoundaryHandlers: path.join(projectRoot, 'dist-electron/main/geo-boundary-handlers.js'),
  geoHandlers: path.join(projectRoot, 'dist-electron/main/geo-handlers.js'),
  crashReportBundle: path.join(projectRoot, 'dist-electron/main/crash-report-bundle.js'),
};

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number | undefined}
 */
function devBundleNotBeforeMs(env = process.env) {
  const raw = env.MESH_DEV_BUNDLE_NOT_BEFORE_MS;
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * @param {Record<string, string>} [paths]
 * @param {typeof fs.statSync} [statSync]
 * @param {number | undefined} [notBeforeMs] reject bundles last written before this (stale pmtiles)
 */
export function areElectronBundlesReady(
  paths = DEV_ELECTRON_BUNDLE_PATHS,
  statSync = fs.statSync,
  notBeforeMs,
) {
  for (const filePath of Object.values(paths)) {
    try {
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size <= 0) return false;
      if (
        typeof notBeforeMs === 'number' &&
        typeof stat.mtimeMs === 'number' &&
        stat.mtimeMs < notBeforeMs
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/** @param {string} host @param {number} port */
function isVitePortOpen(host = HOST, port = PORT) {
  return new Promise((resolve) => {
    const socket = net.connect(port, host);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/**
 * @param {{
 *   host?: string;
 *   port?: number;
 *   intervalMs?: number;
 *   paths?: Record<string, string>;
 *   isPortOpen?: (host: string, port: number) => Promise<boolean>;
 *   statSync?: typeof fs.statSync;
 *   sleep?: (ms: number) => Promise<void>;
 *   notBeforeMs?: number;
 * }} [options]
 */
export async function waitForDevReady(options = {}) {
  const {
    host = HOST,
    port = PORT,
    intervalMs = INTERVAL_MS,
    paths = DEV_ELECTRON_BUNDLE_PATHS,
    isPortOpen = isVitePortOpen,
    statSync = fs.statSync,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    notBeforeMs = devBundleNotBeforeMs(),
  } = options;

  for (;;) {
    const viteUp = await isPortOpen(host, port);
    const bundlesReady = areElectronBundlesReady(paths, statSync, notBeforeMs);
    if (viteUp && bundlesReady) return;
    await sleep(intervalMs);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void waitForDevReady().then(() => process.exit(0));
}
