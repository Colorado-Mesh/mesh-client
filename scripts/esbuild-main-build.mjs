#!/usr/bin/env node
/**
 * Build the Electron main process with shared external package list.
 * Usage: node scripts/esbuild-main-build.mjs [--minify] [--metafile=path]
 *
 * When MESH_CLIENT_BUILD_INFO is set (CI packaging), embeds it via esbuild define
 * as __MESH_CLIENT_BUILD_INFO__ for src/shared/buildInfo.ts.
 *
 * Uses the esbuild JS API (not a direct spawn of bin/esbuild). On Windows, postinstall leaves
 * bin/esbuild as a Node shim — execFile of that path fails with no stdout (EINVAL).
 */
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { MAIN_ESBUILD_EXTERNALS } from './esbuild-main-externals.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

// pmtiles is bundled into pmtiles-service.js; BSD-3-Clause requires shipping this notice.
// Keep the upstream text verbatim (https://github.com/protomaps/PMTiles/blob/main/LICENSE).
const PMTILES_LICENSE = `The below license (BSD-3) applies to the reference implementations in this repository.

The PMTiles specification itself is public domain, or CC0 where applicable.

Sample tilesets available in this repository are subject to their own license terms.

---

Copyright 2021 Protomaps LLC

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
`;

/**
 * @param {string[]} argv
 * @returns {{ minify: boolean, metafilePath: string | null }}
 */
export function parseEsbuildMainBuildArgs(argv) {
  let minify = false;
  /** @type {string | null} */
  let metafilePath = null;
  for (const arg of argv) {
    if (arg === '--minify') {
      minify = true;
      continue;
    }
    if (arg.startsWith('--metafile=')) {
      metafilePath = arg.slice('--metafile='.length);
      continue;
    }
    throw new Error(`Unknown esbuild-main-build argument: ${arg}`);
  }
  return { minify, metafilePath };
}

/**
 * @param {{
 *   minify?: boolean
 *   metafilePath?: string | null
 *   buildInfoRaw?: string
 *   absWorkingDir?: string
 *   outfile?: string
 * }} [opts]
 */
export async function buildMainProcess(opts = {}) {
  const minify = opts.minify === true;
  const metafilePath = opts.metafilePath ?? null;
  const buildInfoRaw = opts.buildInfoRaw ?? process.env.MESH_CLIENT_BUILD_INFO ?? '';
  const absWorkingDir = opts.absWorkingDir ?? projectRoot;
  const outfile = opts.outfile ?? 'dist-electron/main/index.js';

  const result = await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/index.ts'],
    bundle: true,
    platform: 'node',
    outfile,
    external: [...MAIN_ESBUILD_EXTERNALS],
    format: 'cjs',
    define: {
      __MESH_CLIENT_BUILD_INFO__: JSON.stringify(buildInfoRaw),
      // Drop Vitest-only Catch up prompt imports from the production main bundle.
      'process.env.VITEST': 'undefined',
    },
    minify,
    metafile: Boolean(metafilePath),
    logLevel: 'info',
  });

  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/translation/bergamotWorkerEntry.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'translation-worker.js'),
    minify,
    logLevel: 'info',
  });

  // Keep Catch up prompt text out of the measured main `index.js` budget.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/shared/aiSummaryPrompt.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'ai-summary-prompt.js'),
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/shared/aiFollowUpPrompt.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'ai-follow-up-prompt.js'),
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ai/summarizePromptPrepare.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'ai-summarize-prompt-prepare.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Offline model catalog (HF pins) — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ai/local/modelCatalogData.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'ai-local-models.js'),
    minify,
    logLevel: 'info',
  });
  // OS AI / MLX Metal ensure+spawn — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ai/nativeRuntime.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'ai-native-runtime.js'),
    minify,
    logLevel: 'info',
  });
  // Combined identity hydration SQL — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/identityHydrationSnapshot.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'identity-hydration.js'),
    minify,
    logLevel: 'info',
  });
  // Mesh profile IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/mesh-profile-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'mesh-profile-handlers.js'),
    minify,
    logLevel: 'info',
  });
  // Local API HTTP/IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/local-api-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'local-api-handlers.js'),
    external: ['electron', 'ws'],
    minify,
    logLevel: 'info',
  });
  // Wardrive IPC (+ fflate zip export) — keep out of measured main `index.js`.
  // electron must stay external: bundling the npm launcher stub makes registration
  // throw "Electron failed to install correctly" and fall back to unavailable stubs.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/wardrive-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'wardrive-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/wardrive-handlers-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'wardrive-handlers-fallback.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Team roster IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/team-roster-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'team-roster-handlers.js'),
    minify,
    logLevel: 'info',
  });
  // Team roster IPC failure stubs — sibling chunk loaded only when the primary bundle fails.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/team-roster-handlers-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'team-roster-handlers-fallback.js'),
    minify,
    logLevel: 'info',
  });
  // Quantlinks integration — keep sidecar manager and handlers out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/quantlinks-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'quantlinks-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Environment telemetry IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/environment-telemetry-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'environment-telemetry-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Environment telemetry IPC failure stubs — sibling chunk loaded only when the primary bundle fails.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/environment-telemetry-handlers-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'environment-telemetry-handlers-fallback.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Signed update manifest verifier — keep crypto/fetch/validation out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/updateManifest.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'update-manifest.js'),
    minify,
    logLevel: 'info',
  });
  // Updater state/IPC handlers — keep out of measured main `index.js`; DB and
  // IPC-sender singletons are injected from index so no duplicate module state.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/updater.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'electron-updater'],
    outfile: path.join(path.dirname(outfile), 'updater.js'),
    define: {
      // Drop Vitest-only static verifier fallback from the updater sibling.
      'process.env.VITEST': 'undefined',
    },
    minify,
    logLevel: 'info',
  });
  // Regional map (Beacon/CoreScope) client + IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/beacon-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'beacon-handlers.js'),
    // Same externals as index.js (ws loads from node_modules, as before the move).
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    logLevel: 'info',
  });

  // PMTiles offline-map reader — keep the library and range reader out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/offline-maps/pmtiles-service.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'pmtiles-service.js'),
    // undici stays external (same as index.js). The pinned custom-XYZ fetch lives in this sibling.
    external: ['electron', 'undici'],
    minify,
    logLevel: 'info',
  });

  // Offline place-boundary packs — SQLite + WKB + point-in-polygon, out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/geo/boundary-service.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'geo-boundary-service.js'),
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    logLevel: 'info',
  });

  // Boundary-pack IPC (dialog/pending/import) — also outside the measured main bundle.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/geo-boundary-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'geo-boundary-handlers.js'),
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    logLevel: 'info',
  });

  // Place lookup + boundary IPC entry — lazy-loaded by geo-ipc-loader.ts.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/geo-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'geo-handlers.js'),
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    logLevel: 'info',
  });

  // Panel pop-out windows — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/satellite-panel-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'satellite-panel-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });

  // Renderer heap snapshot (CDP HeapProfiler) IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/heap-snapshot-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'heap-snapshot-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });

  // App-data storage cleanup scan/delete IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/app-data-cleanup-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'app-data-cleanup-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });

  // In-app BLE pairing IPC (Windows / Linux) — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/gatt-pairing-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'gatt-pairing-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });

  // MeshCore reach check IPC + HTTPS client — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/reach-check-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'reach-check-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Connection preflight (read-only OS/host probes for the troubleshooter) — keep out of `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/connection-preflight-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'connection-preflight-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // MeshCore / Meshtastic / MeshCom TCP bridges (+ subnet-mismatch warn) — keep out of measured `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/tcp-bridge.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'tcp-bridge.js'),
    external: ['electron', 'ws'],
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/loadTcpBridge.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'loadTcpBridge.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/tcp-bridge-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'tcp-bridge-fallback.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Tray unread BGRA overlay — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/trayUnreadDot.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'tray-unread-dot.js'),
    minify,
    logLevel: 'info',
  });
  // Database-backed chat history export — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/chat-history-export.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'chat-history-export.js'),
    minify,
    logLevel: 'info',
  });
  // Meshtastic node-renumber SQL — keep out of measured main `index.js`.
  // Externalize electron: log-service imports `app`; bundling the npm launcher breaks packaged main.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/meshtasticNodeRenumber.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'meshtastic-node-renumber.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });

  // Scheduled-broadcasts interval CHECK strip — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/scheduledBroadcastsIntervalRebuild.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'scheduled-broadcasts-interval-rebuild.js'),
    minify,
    logLevel: 'info',
  });
  // MeshCore MQTT multi-broker pool (chat + analyzer feeds) — keep out of measured main `index.js`.
  const meshcoreMqttPoolOutfile = path.join(path.dirname(outfile), 'meshcore-mqtt-pool.js');
  const meshcoreMqttPoolResult = await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/meshcore-mqtt-pool.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: meshcoreMqttPoolOutfile,
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    metafile: Boolean(metafilePath),
    logLevel: 'info',
  });
  if (metafilePath && meshcoreMqttPoolResult.metafile) {
    const poolMetaPath = path.resolve(
      absWorkingDir,
      path.dirname(outfile),
      'meshcore-mqtt-pool.meta.json',
    );
    fs.mkdirSync(path.dirname(poolMetaPath), { recursive: true });
    fs.writeFileSync(poolMetaPath, JSON.stringify(meshcoreMqttPoolResult.metafile));
  }
  // Meshtastic publish-only MQTT uplink feeds (mqtt.meshtastic.liamcottle.net, etc.) — keep out of `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/meshtastic-mqtt-feed-pool.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'meshtastic-mqtt-feed-pool.js'),
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    logLevel: 'info',
  });
  // MQTT publishWaypoint arg validation (incl. 2.8 geofence) — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/mqttPublishWaypointValidation.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'mqtt-publish-waypoint-validation.js'),
    minify,
    logLevel: 'info',
  });
  // Windows notification SoundPlayer (#1487) — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/notificationSoundPlayWav.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'notification-sound-play-wav.js'),
    minify,
    logLevel: 'info',
  });
  // Link preview fetch (undici pinned agent, HTML/image caching) — keep out of measured `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/fetchLinkPreview.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'fetch-link-preview.js'),
    external: [...MAIN_ESBUILD_EXTERNALS],
    minify,
    logLevel: 'info',
  });
  // Shared nodes upsert SQL + batch helpers — keep out of measured main `index.js`.
  // Externalize electron: meshtasticNodeRenumber → log-service imports `app`; bundling the
  // npm launcher into this sibling makes require() run install.js / throw in packaged main.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/nodeUpsert.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'node-upsert.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Meshtastic MQTT last_heard node-update coalesce — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/mqttNodeUpdateCoalesce.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'mqtt-node-update-coalesce.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Mozilla translation CDN pins — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/translation/translationManifest.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'translation-manifest.js'),
    minify,
    logLevel: 'info',
  });
  // MeshCom SQLite IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/meshcom-db-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'meshcom-db-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // MeshCom SQLite IPC failure stubs — sibling chunk loaded only when the primary bundle fails.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/meshcom-db-handlers-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'meshcom-db-handlers-fallback.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Reticulum SQLite IPC — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/reticulum-db-handlers.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'reticulum-db-handlers.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Reticulum SQLite IPC failure stubs — sibling chunk loaded only when the primary bundle fails.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/reticulum-db-handlers-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'reticulum-db-handlers-fallback.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // MeshCom EXTUDP bridge — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/udp-bridge.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'udp-bridge.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/loadMeshcomUdpBridge.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'loadMeshcomUdpBridge.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/ipc/udp-bridge-fallback.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'udp-bridge-fallback.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Unpackaged Reticulum dev cargo/patch/feature inspection — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/reticulum-sidecar-dev-ensure.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'reticulum-sidecar-dev-ensure.js'),
    external: ['electron'],
    minify,
    logLevel: 'info',
  });
  // Public-safe crash bundle zip builder & GitHub issue formatter — keep out of measured main `index.js`.
  await esbuild.build({
    absWorkingDir,
    entryPoints: ['src/main/crash-report-bundle.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(path.dirname(outfile), 'crash-report-bundle.js'),
    minify,
    logLevel: 'info',
  });

  const noticeDirectory = path.resolve(
    absWorkingDir,
    path.dirname(outfile),
    'translation-licenses',
  );
  fs.mkdirSync(noticeDirectory, { recursive: true });
  for (const notice of ['LICENSE-MPL-2.0.txt', 'LICENSE-fastText.txt', 'README.md']) {
    fs.copyFileSync(
      path.resolve(absWorkingDir, 'src/main/translation/vendor', notice),
      path.join(noticeDirectory, notice),
    );
  }

  const aiNoticeDirectory = path.resolve(absWorkingDir, path.dirname(outfile), 'ai-licenses');
  fs.mkdirSync(aiNoticeDirectory, { recursive: true });
  for (const notice of ['LICENSE-wllama.txt', 'LICENSE-llama-cpp.txt']) {
    fs.copyFileSync(
      path.resolve(absWorkingDir, 'src/main/ai/vendor', notice),
      path.join(aiNoticeDirectory, notice),
    );
  }

  // pmtiles is bundled into pmtiles-service.js; BSD-3-Clause requires shipping its notice.
  const pmtilesNoticeDirectory = path.resolve(
    absWorkingDir,
    path.dirname(outfile),
    'pmtiles-licenses',
  );
  fs.mkdirSync(pmtilesNoticeDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(pmtilesNoticeDirectory, 'LICENSE-pmtiles.txt'),
    PMTILES_LICENSE,
    'utf8',
  );

  if (metafilePath && result.metafile) {
    const outPath = path.resolve(absWorkingDir, metafilePath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(result.metafile));
  }

  return result;
}

async function main() {
  const { minify, metafilePath } = parseEsbuildMainBuildArgs(process.argv.slice(2));
  await buildMainProcess({ minify, metafilePath });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
