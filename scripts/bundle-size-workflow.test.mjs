// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { planCiTests } from './ci-test-scope.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = load(
  fs.readFileSync(path.join(ROOT, '.github/workflows/bundle-size.yaml'), 'utf8'),
);
const job = workflow.jobs['bundle-size'];
const command = job.steps
  .find((step) => step.name === 'Validate production main bundle')
  .run.trim();
// Read the budget from the suite the workflow runs, so a budget change there cannot leave
// these fixtures testing a stale limit.
const budgetMatch = /const MAIN_BUNDLE_SIZE_BUDGET_BYTES = (\d+) \* 1024;/.exec(
  fs.readFileSync(path.join(ROOT, 'scripts/esbuild-main-build.test.mjs'), 'utf8'),
);
if (!budgetMatch) {
  throw new Error('MAIN_BUNDLE_SIZE_BUDGET_BYTES not found in scripts/esbuild-main-build.test.mjs');
}
const MAIN_BUNDLE_SIZE_BUDGET_BYTES = Number(budgetMatch[1]) * 1024;

describe('pre-commit main bundle gate', () => {
  const hook = fs.readFileSync(path.join(ROOT, '.githooks/pre-commit'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  it('exposes check:main-bundle as the same vitest command as CI', () => {
    expect(pkg.scripts['check:main-bundle']).toBe(command);
  });

  it('path-gates check:main-bundle for src/main and esbuild main-build scripts', () => {
    expect(hook).toContain("pnpm run check:main-bundle || fail 'pnpm run check:main-bundle'");
    expect(hook).toContain(
      '^(src/main/|scripts/esbuild-main-build(\\.mjs|\\.test\\.mjs)|scripts/esbuild-main-externals\\.mjs)',
    );
    expect(hook).toContain(
      'pre-commit: skip check:main-bundle (no main/esbuild bundle paths staged)',
    );
  });
});

describe('always-on bundle workflow', () => {
  it('runs for all PR targets and changes, including draft and retarget events', () => {
    expect(workflow.on.pull_request).toEqual({
      types: [
        'opened',
        'synchronize',
        'reopened',
        'edited',
        'ready_for_review',
        'converted_to_draft',
      ],
    });
    expect(workflow.on).not.toHaveProperty('pull_request_target');
    expect(workflow.on).toHaveProperty('merge_group');
    expect(workflow.on).toHaveProperty('workflow_dispatch');
    expect(workflow.on.push).toEqual({ branches: ['main'] });
  });

  it.each([
    [[], 'skip'],
    [['docs/ci-cd.md'], 'skip'],
    [['src/main/link-preview.ts'], 'related'],
    [['src/renderer/App.tsx'], 'related'],
    [['.github/workflows/bundle-size.yaml'], 'full'],
  ])('runs independently of scope selection for %j (%s)', (paths, mode) => {
    expect(planCiTests('pull_request', paths).mode).toBe(mode);
    expect(job).not.toHaveProperty('needs');
    expect(job).not.toHaveProperty('if');
    expect(job.steps.every((step) => !Object.hasOwn(step, 'if'))).toBe(true);
    expect(command).toBe(
      'pnpm exec vitest run --project main scripts/esbuild-main-build.test.mjs --coverage.enabled=false --reporter=default',
    );
  });

  it('uses the shared frozen toolchain on the merge ref with read-only fork-safe permissions', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(job).not.toHaveProperty('permissions');
    expect(job).not.toHaveProperty('secrets');
    expect(job).not.toHaveProperty('environment');
    expect(job.steps).toHaveLength(3);
    expect(job.steps[0]).toEqual({
      uses: 'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803',
      with: { 'persist-credentials': false },
    });
    expect(job.steps[1]).toEqual({ uses: './.github/actions/setup-node-pnpm' });
    expect(JSON.stringify(workflow)).not.toMatch(
      /secrets\.|pull_request\.head\.repo|continue-on-error/,
    );
  });

  it('skips the lazy Electron binary download during the frozen install', () => {
    // The bundle check builds with esbuild only; no Electron binary or native addon is needed.
    // Job-level env reaches composite-action steps, so the shared install honors the skip flag
    // and a flaky Electron release CDN cannot fail this gate.
    expect(job.env).toEqual({ MESHTASTIC_SKIP_ELECTRON_REBUILD: '1' });
    const setupAction = load(
      fs.readFileSync(path.join(ROOT, '.github/actions/setup-node-pnpm/action.yaml'), 'utf8'),
    );
    const installStep = setupAction.runs.steps.find(
      (step) => step.run === 'pnpm install --frozen-lockfile',
    );
    expect(installStep).toBeDefined();
    expect(installStep).not.toHaveProperty('env');
  });

  it.each([
    ['under budget', 110_000, 0],
    ['over budget', MAIN_BUNDLE_SIZE_BUDGET_BYTES, 1],
    ['missing suite', null, 1],
  ])(
    'the actual command fails closed with %s and empty related selection',
    (_label, bytes, status) => {
      const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-bundle-ci-'));
      try {
        fs.symlinkSync(
          path.join(ROOT, 'node_modules'),
          path.join(fixture, 'node_modules'),
          'junction',
        );
        fs.writeFileSync(path.join(fixture, 'package.json'), '{"type":"module"}');
        fs.writeFileSync(
          path.join(fixture, 'vitest.config.mts'),
          `export default { test: { projects: [{ test: { name: 'main', include: ['scripts/**/*.test.mjs'], maxWorkers: 1 } }] } };`,
        );
        fs.mkdirSync(path.join(fixture, 'scripts'));
        if (bytes !== null) {
          for (const file of [
            'scripts/esbuild-main-build.test.mjs',
            'scripts/esbuild-main-build.mjs',
            'scripts/esbuild-main-externals.mjs',
          ]) {
            fs.copyFileSync(path.join(ROOT, file), path.join(fixture, file));
          }
          for (const directory of ['src/main/translation/vendor', 'src/main/ai/vendor']) {
            fs.mkdirSync(path.join(fixture, directory), { recursive: true });
            for (const file of fs.readdirSync(path.join(ROOT, directory))) {
              if (/^(LICENSE.*\.txt|README\.md)$/.test(file)) {
                fs.copyFileSync(
                  path.join(ROOT, directory, file),
                  path.join(fixture, directory, file),
                );
              }
            }
          }
          fs.writeFileSync(
            path.join(fixture, 'src/main/index.ts'),
            `export const payload = ${JSON.stringify('x'.repeat(bytes))};`,
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/translation/bergamotWorkerEntry.ts'),
            `export const payload = ${JSON.stringify('x'.repeat(11_000))};`,
          );
          // Sibling Catch up / catalog chunks that esbuild-main-build always emits.
          fs.mkdirSync(path.join(fixture, 'src/shared'), { recursive: true });
          fs.mkdirSync(path.join(fixture, 'src/main/ai/local'), { recursive: true });
          fs.writeFileSync(
            path.join(fixture, 'src/shared/aiSummaryPrompt.ts'),
            `export function buildAiSummaryPrompt() {\n  return ${JSON.stringify('x'.repeat(1_100))};\n}\n`,
          );
          fs.writeFileSync(
            path.join(fixture, 'src/shared/aiFollowUpPrompt.ts'),
            `export function buildAiFollowUpPrompt() {\n  return ${JSON.stringify('x'.repeat(1_100))};\n}\n`,
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ai/local/modelCatalogData.ts'),
            `export const AI_LOCAL_MODELS = ${JSON.stringify('x'.repeat(1_100))};\n`,
          );
          fs.mkdirSync(path.join(fixture, 'src/main/ai'), { recursive: true });
          // Fixed ASCII pad only — do not embed JSON.stringify into generated source
          // (CodeQL js/bad-code-sanitization).
          const nativeRuntimePad = 'x'.repeat(1_100);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ai/nativeRuntime.ts'),
            [
              'export function ensureMlxHelper() {',
              `  return '${nativeRuntimePad}';`,
              '}',
              '',
            ].join('\n'),
          );
          // Sibling Catch-up / log prompt prepare chunk (esbuild-main-build entry).
          const summarizePreparePad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ai/summarizePromptPrepare.ts'),
            [
              'export function prepareSummarizePrompt() {',
              `  return '${summarizePreparePad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const identityHydrationPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/identityHydrationSnapshot.ts'),
            [
              'export function readMeshtasticIdentityHydration() {',
              `  return '${identityHydrationPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.mkdirSync(path.join(fixture, 'src/main/ipc'), { recursive: true });
          const wardrivePad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/wardrive-handlers.ts'),
            [
              'export function registerWardriveHandlers() {',
              `  return '${wardrivePad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/wardrive-handlers-fallback.ts'),
            ['export function registerWardriveIpcFallbackHandlers() {}', ''].join('\n'),
          );
          const teamRosterPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/team-roster-handlers.ts'),
            [
              'export function registerTeamRosterIpcHandlers() {',
              // Keep the measured-index exclusion assertion happy (DDL lives here, not index.js).
              `  return 'CREATE TABLE IF NOT EXISTS team_members ${teamRosterPad}';`,
              '}',
              'export function ensureTeamRosterTables() {}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/team-roster-handlers-fallback.ts'),
            [
              'export const TEAM_ROSTER_IPC_CHANNELS = [];',
              'export function registerTeamRosterIpcFallbackHandlers() {}',
              '',
            ].join('\n'),
          );
          const quantlinksPad = 'x'.repeat(400);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/quantlinks-handlers.ts'),
            [
              'export function registerQuantlinksIpcHandlers() {',
              `  return 'quantlinks:call ${quantlinksPad}';`,
              '}',
              'export async function stopQuantlinksSidecarManager() {}',
              '',
            ].join('\n'),
          );
          const meshProfilePad = 'x'.repeat(400);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/mesh-profile-handlers.ts'),
            [
              'export function registerMeshProfileHandlers() {',
              `  return '${meshProfilePad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const localApiPad = 'x'.repeat(400);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/local-api-handlers.ts'),
            [
              'export function registerLocalApiIpcHandlers() {',
              `  return () => '${localApiPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const environmentTelemetryPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/environment-telemetry-handlers.ts'),
            [
              'export function registerEnvironmentTelemetryIpcHandlers() {',
              `  return 'INSERT INTO node_environment_telemetry ${environmentTelemetryPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/environment-telemetry-handlers-fallback.ts'),
            ['export function registerEnvironmentTelemetryIpcFallbackHandlers() {}', ''].join('\n'),
          );
          const beaconPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/beacon-handlers.ts'),
            [
              'export function registerBeaconIpcHandlers() {',
              // Keep the measured-index exclusion assertion happy (the feed lives here, not index.js).
              `  return 'beacon:connect [main/beacon-feed] ${beaconPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.mkdirSync(path.join(fixture, 'src/main/offline-maps'), { recursive: true });
          fs.mkdirSync(path.join(fixture, 'src/main/geo'), { recursive: true });
          fs.writeFileSync(
            path.join(fixture, 'src/main/offline-maps/pmtiles-service.ts'),
            [
              'export async function inspectPmtilesFile() { return null; }',
              'export async function readPmtilesTile() { return null; }',
              'export async function closePmtilesFile() {}',
              'export async function disposePmtilesReader() {}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/geo/boundary-service.ts'),
            [
              'export function configureBoundaryPacks() {}',
              'export async function inspectBoundaryPack() { return null; }',
              'export async function installBoundaryPack() { return null; }',
              'export async function listBoundaryPacks() { return []; }',
              'export async function removeBoundaryPack() { return false; }',
              'export async function locatePoint() { return null; }',
              'export function disposeBoundaryPacks() {}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/geo-boundary-handlers.ts'),
            ['export function registerGeoBoundaryIpcHandlers() {}', ''].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/geo-handlers.ts'),
            ['export function registerGeoIpcHandlers() {}', ''].join('\n'),
          );
          const gattPairingPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/gatt-pairing-handlers.ts'),
            [
              'export function registerGattPairingIpcHandlers() {',
              `  return 'gatt:pair bootstrap ${gattPairingPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const reachCheckPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/reach-check-handlers.ts'),
            [
              'export function registerReachCheckIpcHandlers() {',
              `  return 'reachCheck:bootstrap ${reachCheckPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const connectionPreflightPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/connection-preflight-handlers.ts'),
            [
              'export function registerConnectionPreflightIpcHandlers() {',
              `  return 'connDiag:bootstrap ${connectionPreflightPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const heapSnapshotPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/heap-snapshot-handlers.ts'),
            [
              'export function registerHeapSnapshotIpcHandlers() {',
              `  return 'app:captureRendererHeapSnapshot ${heapSnapshotPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const appDataCleanupPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/app-data-cleanup-handlers.ts'),
            [
              'export function registerAppDataCleanupIpcHandlers() {',
              `  return 'appData:cleanupSummary ${appDataCleanupPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const satellitePanelPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/satellite-panel-handlers.ts'),
            [
              'export function registerSatellitePanelHandlers() {',
              `  return 'satellitePanel:open ${satellitePanelPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const trayUnreadPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/trayUnreadDot.ts'),
            [
              'export const UNREAD_DOT_RING_RGB = { r: 1, g: 1, b: 1 };',
              'export function paintTrayUnreadDot() {',
              `  return '${trayUnreadPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const scheduledBroadcastsPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/scheduledBroadcastsIntervalRebuild.ts'),
            [
              'export function ensureScheduledBroadcastsTable() {',
              // Keep the measured-index exclusion assertion happy (DDL lives here, not index.js).
              `  return 'CREATE TABLE IF NOT EXISTS scheduled_broadcasts ${scheduledBroadcastsPad}';`,
              '}',
              'export function rebuildScheduledBroadcastsIntervalCheckIfNeeded() {}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/chat-history-export.ts'),
            [
              'export function parseChatHistoryExportRequest() { return {}; }',
              'export function loadChatHistoryRows() { return []; }',
              'export function formatChatHistoryExport() { return ""; }',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/meshtasticNodeRenumber.ts'),
            [
              'export function meshtasticNodePublicKeyHexOrNull() { return null; }',
              'export function migrateMeshtasticNodeNumInDb() { return { migrated: false, messagesUpdated: 0 }; }',
              '',
            ].join('\n'),
          );
          const mqttWaypointPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/mqttPublishWaypointValidation.ts'),
            [
              'export function validateMqttPublishWaypointArgs() {',
              `  return 'waypoint.geofenceRadius invalid ${mqttWaypointPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const notificationSoundPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/notificationSoundPlayWav.ts'),
            [
              'export async function playNotificationSoundWav() {}',
              'export function registerNotificationSoundPlayWavIpc() {',
              `  return 'MESH_NOTIF_WAV ${notificationSoundPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const nodeUpsertPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/nodeUpsert.ts'),
            [
              'export const NODE_UPSERT_SQL = "INSERT INTO nodes";',
              'export function toNodeUpsertParams() { return {}; }',
              'export function saveNodeRowOn() {}',
              'export function saveNodesBatchOn() {',
              `  return { saved: 0, dropped: 0, marker: 'nodes.source = \\'mqtt\\' AND excluded.source = \\'rf\\' ${nodeUpsertPad}' };`,
              '}',
              '',
            ].join('\n'),
          );
          const mqttNodeUpdateCoalescePad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/mqttNodeUpdateCoalesce.ts'),
            [
              'export const MQTT_NODE_UPDATE_COALESCE_MS = 75;',
              'export function isMqttLastHeardOnlyCoalescable() { return false; }',
              'export function forwardMqttNodeUpdateCoalesced() {}',
              'export function flushMqttNodeUpdateCoalesce() {',
              `  return 'mqtt-node-update-coalesce ${mqttNodeUpdateCoalescePad}';`,
              '}',
              '',
            ].join('\n'),
          );
          // Mozilla translation CDN pins sibling — keep measured-index exclusion assertion happy.
          const translationManifestPad = 'x'.repeat(12_000);
          fs.writeFileSync(
            path.join(fixture, 'src/main/translation/translationManifest.ts'),
            [
              'export const TRANSLATION_ENGINE = { id: "engine", license: "MPL-2.0", assets: [] };',
              'export const TRANSLATION_MODEL_PACKS = [];',
              'export const TRANSLATION_MANIFEST = [TRANSLATION_ENGINE];',
              `export const TRANSLATION_MANIFEST_PAD = 'https://firefox-settings-attachments ${translationManifestPad}';`,
              '',
            ].join('\n'),
          );
          const meshcomDbPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/meshcom-db-handlers.ts'),
            [
              'export function registerMeshcomDbIpcHandlers() {',
              `  return 'CREATE TABLE IF NOT EXISTS meshcom_messages ${meshcomDbPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/meshcom-db-handlers-fallback.ts'),
            ['export function registerMeshcomDbIpcFallbackHandlers() {}', ''].join('\n'),
          );
          const reticulumDbPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/reticulum-db-handlers.ts'),
            [
              'export function registerReticulumDbIpcHandlers() {',
              // Marker asserted by esbuild-main-build.test.mjs (sibling chunk ownership).
              `  return 'db:markStaleReticulumOutbound ${reticulumDbPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/reticulum-db-handlers-fallback.ts'),
            ['export function registerReticulumDbIpcFallbackHandlers() {}', ''].join('\n'),
          );
          const tcpBridgePad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/tcp-bridge.ts'),
            [
              'export function registerTcpBridgeIpcHandlers() {',
              `  return 'meshcore:tcp-connect ${tcpBridgePad}';`,
              '}',
              'export function destroyRegisteredTcpBridgeSockets() {}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/tcp-bridge-fallback.ts'),
            ['export function registerTcpBridgeIpcFallbackHandlers() {}', ''].join('\n'),
          );
          const loadTcpPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/loadTcpBridge.ts'),
            [
              'export async function loadTcpBridge() {',
              `  return 'loadTcpBridge ${loadTcpPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          const udpBridgePad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/udp-bridge.ts'),
            [
              'export function registerUdpBridgeIpcHandlers() {',
              `  return 'meshcom:udp-connect ${udpBridgePad}';`,
              '}',
              'export function destroyRegisteredUdpBridgeSockets() {}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/udp-bridge-fallback.ts'),
            ['export function registerUdpBridgeIpcFallbackHandlers() {}', ''].join('\n'),
          );
          const loadUdpPad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/ipc/loadMeshcomUdpBridge.ts'),
            [
              'export async function loadMeshcomUdpBridge() {',
              `  return 'loadMeshcomUdpBridge ${loadUdpPad}';`,
              '}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/reticulum-sidecar-dev-ensure.ts'),
            ['export async function ensureDevSidecarBinaryImpl() {}', ''].join('\n'),
          );
          const crashBundlePad = 'x'.repeat(200);
          fs.writeFileSync(
            path.join(fixture, 'src/main/crash-report-bundle.ts'),
            [
              'export function createCrashReportBundleSync() {',
              `  return 'createCrashReportBundleSync ${crashBundlePad}';`,
              '}',
              'export function buildCrashReportUrlFromPrepared() {',
              "  return 'https://github.com/Colorado-Mesh/mesh-client/issues/new';",
              '}',
              'export function extractRecentLogLinesFromMemory() {',
              '  return [];',
              '}',
              '',
            ].join('\n'),
          );
          const meshcoreAdapterPad = 'x'.repeat(400);
          fs.writeFileSync(
            path.join(fixture, 'src/main/meshcore-mqtt-adapter.ts'),
            [
              'export class MeshcoreMqttAdapter {',
              '  connect() {',
              `    return 'MeshcoreMqttAdapter ${meshcoreAdapterPad}';`,
              '  }',
              '}',
              '',
            ].join('\n'),
          );
          const meshcorePoolPad = 'x'.repeat(600);
          fs.writeFileSync(
            path.join(fixture, 'src/main/meshcore-mqtt-pool.ts'),
            [
              // Pull adapter into the sibling metafile (esbuild-main-build.test asserts this).
              "import { MeshcoreMqttAdapter } from './meshcore-mqtt-adapter';",
              'export { MeshcoreMqttAdapter };',
              'export class MeshcoreMqttPool {',
              '  publishAnalyzer() {',
              `    return 'MeshcoreMqttPool publishAnalyzer ${meshcorePoolPad}';`,
              '  }',
              '}',
              '',
            ].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/meshtastic-mqtt-feed-pool.ts'),
            [
              'export class MeshtasticFeedPool {',
              '  publish() {',
              "    return 'MeshtasticFeedPool publish';",
              '  }',
              '}',
              '',
            ].join('\n'),
          );
          // Updater manifest/client sibling entries emitted by esbuild-main-build.
          fs.writeFileSync(
            path.join(fixture, 'src/main/updateManifest.ts'),
            ['export function verifySignedUpdateManifest() {}', ''].join('\n'),
          );
          fs.writeFileSync(
            path.join(fixture, 'src/main/updater.ts'),
            ['export function initUpdater() {}', ''].join('\n'),
          );
          const fetchLinkPreviewPad = 'x'.repeat(400);
          fs.writeFileSync(
            path.join(fixture, 'src/main/fetchLinkPreview.ts'),
            [
              'export async function fetchLinkPreview() {',
              `  return '${fetchLinkPreviewPad}';`,
              '}',
              '',
            ].join('\n'),
          );
        }

        // Existing shard artifacts must remain untouched, even under CI defaults.
        const artifacts = [
          'coverage/sentinel',
          'test-results/junit.xml',
          '.vitest-reports/blob.json',
        ];
        for (const file of artifacts) {
          fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
          fs.writeFileSync(path.join(fixture, file), 'existing shard report');
        }
        // Run vitest via node — not `pnpm exec`. A temp fixture with a stub
        // package.json + symlinked root node_modules makes `pnpm exec` reconcile
        // against empty deps (ERR_PNPM_IGNORED_BUILDS / Packages: -N). The workflow
        // command string is still asserted above; this exercises the same vitest argv.
        const vitestArgs = command.replace(/^pnpm exec /, '').split(/\s+/);
        const result = spawnSync(
          process.execPath,
          [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), ...vitestArgs.slice(1)],
          {
            cwd: fixture,
            encoding: 'utf8',
            timeout: 60_000,
            env: { ...process.env, CI: 'true', VITEST_MODE: 'related', VITEST_PATHS_JSON: '[]' },
          },
        );
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
        expect(result.error, output).toBeUndefined();
        expect(result.status, output).toBe(status);
        if (bytes === null) expect(output).toContain('No test files found');
        else {
          expect(output).toContain('scripts/esbuild-main-build.test.mjs');
          if (status !== 0) {
            expect(output).toContain('keeps the minified main bundle under the size budget');
            expect(output).toContain(String(MAIN_BUNDLE_SIZE_BUDGET_BYTES));
            expect(output).toContain('Main process bundle over budget');
            expect(output).toContain('sibling esbuild entry');
            expect(output).toContain('esbuild-main-externals.mjs');
            expect(output).toContain('build:main:minify-meta');
            expect(output).toContain('unless the human developer explicitly');
            expect(output).toContain('never bump the budget on their own');
          }
        }
        for (const file of artifacts) {
          expect(fs.readFileSync(path.join(fixture, file), 'utf8')).toBe('existing shard report');
        }
      } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
