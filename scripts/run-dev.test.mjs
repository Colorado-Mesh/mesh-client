import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { buildDevConcurrentlyArgs, resolveDevExitCode, runDev } from './run-dev.mjs';
import { DEV_ELECTRON_BUNDLE_PATHS } from './wait-for-dev.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('run-dev', () => {
  it('buildDevConcurrentlyArgs kills siblings when electron exits and uses direct esbuild', () => {
    const args = buildDevConcurrentlyArgs();
    expect(args).toContain('-k');
    expect(args).toContain('command-electron');
    expect(args.some((arg) => arg.startsWith('esbuild src/main/index.ts'))).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/preload/index.ts'))).toBe(true);
    expect(
      args.some((arg) => arg.startsWith('esbuild src/main/translation/bergamotWorkerEntry.ts')),
    ).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/shared/aiSummaryPrompt.ts'))).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/shared/aiFollowUpPrompt.ts'))).toBe(true);
    expect(
      args.some((arg) => arg.startsWith('esbuild src/main/ai/local/modelCatalogData.ts')),
    ).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/main/ai/nativeRuntime.ts'))).toBe(true);
    expect(
      args.some((arg) => arg.startsWith('esbuild src/main/identityHydrationSnapshot.ts')),
    ).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/main/ipc/team-roster-handlers.ts'))).toBe(
      true,
    );
    expect(
      args.some((arg) => arg.startsWith('esbuild src/main/ipc/team-roster-handlers-fallback.ts')),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/environment-telemetry-handlers.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/environment-telemetry-handlers-fallback.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/main/ipc/reach-check-handlers.ts'))).toBe(
      true,
    );
    expect(args.some((arg) => arg.startsWith('esbuild src/main/trayUnreadDot.ts'))).toBe(true);
    expect(
      args.some((arg) => arg.startsWith('esbuild src/main/scheduledBroadcastsIntervalRebuild.ts')),
    ).toBe(true);
    expect(
      args.some((arg) => arg.startsWith('esbuild src/main/mqttPublishWaypointValidation.ts')),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/meshcore-mqtt-pool.ts') &&
          arg.includes('--external:electron') &&
          arg.includes('--external:mqtt'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/meshtastic-mqtt-feed-pool.ts') &&
          arg.includes('--external:electron') &&
          arg.includes('--external:mqtt'),
      ),
    ).toBe(true);
    expect(args.some((arg) => arg.startsWith('esbuild src/main/notificationSoundPlayWav.ts'))).toBe(
      true,
    );
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/nodeUpsert.ts') && arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/meshcom-db-handlers.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/meshcom-db-handlers-fallback.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/reticulum-db-handlers.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/reticulum-db-handlers-fallback.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(
      args.some(
        (arg) =>
          arg.startsWith('esbuild src/main/ipc/udp-bridge.ts') &&
          arg.includes('--external:electron'),
      ),
    ).toBe(true);
    expect(args).toContain('vite');
    expect(args.some((arg) => arg.includes('wait-for-dev.mjs'))).toBe(true);
    expect(args.some((arg) => arg.startsWith('pnpm run'))).toBe(false);
  });

  it('buildDevConcurrentlyArgs names every command, so -s command-electron watches electron', () => {
    const args = buildDevConcurrentlyArgs();
    const namesAt = args.indexOf('--names');
    const names = args[namesAt + 1].split(',');
    const commands = args.slice(namesAt + 2);
    expect(names).toHaveLength(commands.length);
    expect(new Set(names).size).toBe(names.length);
    expect(names[commands.indexOf('vite')]).toBe('vite');
    expect(names.at(-1)).toBe('electron');
    expect(commands.at(-1)).toContain('electron .');
    const reachCheckAt = commands.findIndex((arg) =>
      arg.startsWith('esbuild src/main/ipc/reach-check-handlers.ts'),
    );
    expect(names[reachCheckAt]).toBe('reachcheck');
    const beaconAt = commands.findIndex(
      (arg) =>
        arg.startsWith('esbuild src/main/ipc/beacon-handlers.ts') &&
        arg.includes('--outfile=dist-electron/main/beacon-handlers.js') &&
        arg.includes('--external:electron') &&
        arg.includes('--external:ws'),
    );
    expect(beaconAt).toBeGreaterThanOrEqual(0);
    expect(names[beaconAt]).toBe('beacon');
  });

  it.each([
    ['src/main/ipc/wardrive-handlers.ts', 'wardrive-handlers.js', ['electron'], 'wardrive'],
    [
      'src/main/ipc/wardrive-handlers-fallback.ts',
      'wardrive-handlers-fallback.js',
      ['electron'],
      'wardrivefb',
    ],
    [
      'src/main/ipc/heap-snapshot-handlers.ts',
      'heap-snapshot-handlers.js',
      ['electron'],
      'heapsnap',
    ],
    [
      'src/main/ipc/app-data-cleanup-handlers.ts',
      'app-data-cleanup-handlers.js',
      ['electron'],
      'appdatacleanup',
    ],
    [
      'src/main/ipc/satellite-panel-handlers.ts',
      'satellite-panel-handlers.js',
      ['electron'],
      'satpanel',
    ],
    ['src/main/ipc/mesh-profile-handlers.ts', 'mesh-profile-handlers.js', [], 'meshprofile'],
    ['src/main/ipc/local-api-handlers.ts', 'local-api-handlers.js', ['electron', 'ws'], 'localapi'],
    ['src/main/ipc/tcp-bridge.ts', 'tcp-bridge.js', ['electron', 'ws'], 'tcpbridge'],
    ['src/main/ipc/loadTcpBridge.ts', 'loadTcpBridge.js', ['electron'], 'tcpbridgeloader'],
    ['src/main/ipc/tcp-bridge-fallback.ts', 'tcp-bridge-fallback.js', ['electron'], 'tcpbridgefb'],
    [
      'src/main/ipc/loadMeshcomUdpBridge.ts',
      'loadMeshcomUdpBridge.js',
      ['electron'],
      'udpbridgeloader',
    ],
    ['src/main/ipc/udp-bridge-fallback.ts', 'udp-bridge-fallback.js', ['electron'], 'udpbridgefb'],
    [
      'src/main/translation/translationManifest.ts',
      'translation-manifest.js',
      [],
      'translationmanifest',
    ],
    [
      'src/main/mqttNodeUpdateCoalesce.ts',
      'mqtt-node-update-coalesce.js',
      ['electron'],
      'mqttcoalesce',
    ],
    [
      'src/main/reticulum-sidecar-dev-ensure.ts',
      'reticulum-sidecar-dev-ensure.js',
      ['electron'],
      'retdevensure',
    ],
    ['src/main/updateManifest.ts', 'update-manifest.js', [], 'updatemanifest'],
    ['src/main/updater.ts', 'updater.js', ['electron', 'electron-updater'], 'updater'],
    ['src/main/crash-report-bundle.ts', 'crash-report-bundle.js', [], 'crashbundle'],
  ])(
    'builds %s beside index.js with the same externals as the packaged build',
    (entry, outfile, externals, name) => {
      const args = buildDevConcurrentlyArgs();
      const namesAt = args.indexOf('--names');
      const names = args[namesAt + 1].split(',');
      const commands = args.slice(namesAt + 2);
      const at = commands.findIndex((arg) => arg.startsWith(`esbuild ${entry} `));
      expect(at).toBeGreaterThanOrEqual(0);
      const command = commands[at];
      expect(command).toContain(`--outfile=dist-electron/main/${outfile}`);
      expect(command).toContain('--watch');
      const usedExternals = [...command.matchAll(/--external:(\S+)/g)].map((m) => m[1]).sort();
      expect(usedExternals).toEqual([...externals].sort());
      expect(names[at]).toBe(name);
    },
  );

  it('builds every sibling that wait-for-dev gates on', () => {
    const args = buildDevConcurrentlyArgs();
    const built = new Set(
      args.flatMap((arg) =>
        [...arg.matchAll(/--outfile=dist-electron\/main\/([A-Za-z0-9._-]+\.js)/g)].map((m) => m[1]),
      ),
    );
    const waited = Object.values(DEV_ELECTRON_BUNDLE_PATHS).map((p) => path.basename(p));
    expect(waited.filter((name) => !built.has(name))).toEqual([]);
  });

  it('builds and waits for every production main sibling', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'scripts/esbuild-main-build.mjs'), 'utf8');
    const siblings = [
      ...source.matchAll(/outfile:\s*path\.join\(path\.dirname\(outfile\),\s*'([^']+\.js)'\)/g),
    ].map((m) => m[1]);
    expect(siblings).toContain('fetch-link-preview.js');
    const args = buildDevConcurrentlyArgs();
    const built = new Set(
      args.flatMap((arg) =>
        [...arg.matchAll(/--outfile=dist-electron\/main\/([A-Za-z0-9._-]+\.js)/g)].map((m) => m[1]),
      ),
    );
    const waited = new Set(Object.values(DEV_ELECTRON_BUNDLE_PATHS).map((p) => path.basename(p)));
    expect(siblings.filter((name) => !built.has(name))).toEqual([]);
    expect(siblings.filter((name) => !waited.has(name))).toEqual([]);
  });

  it('wait-for-dev gates on every bundle built by run-dev', () => {
    const args = buildDevConcurrentlyArgs();
    const built = new Set(
      args.flatMap((arg) =>
        [...arg.matchAll(/--outfile=(dist-electron\/[^\s]+\.js)/g)].map((m) =>
          m[1].replaceAll('\\', '/'),
        ),
      ),
    );
    const waited = new Set(
      Object.values(DEV_ELECTRON_BUNDLE_PATHS).map((p) =>
        path.relative(REPO_ROOT, p).replaceAll('\\', '/'),
      ),
    );
    expect([...built].filter((file) => !waited.has(file))).toEqual([]);
  });

  it('resolveDevExitCode treats intentional signals as success', () => {
    expect(resolveDevExitCode(null, 'SIGINT')).toBe(0);
    expect(resolveDevExitCode(null, 'SIGTERM')).toBe(0);
    expect(resolveDevExitCode(0, null)).toBe(0);
    expect(resolveDevExitCode(1, null)).toBe(1);
  });

  it('resolveDevExitCode reports unexpected termination signals as failure', () => {
    expect(resolveDevExitCode(null, 'SIGKILL')).toBe(1);
    expect(resolveDevExitCode(null, 'SIGSEGV')).toBe(1);
    expect(resolveDevExitCode(null, 'SIGABRT')).toBe(1);
  });

  it('runDev exits on pnpm preflight failure without spawning concurrently', () => {
    const exitFn = vi.fn();
    const spawnFn = vi.fn();
    runDev([], {
      assertPnpmMeetsRepoRequirement: () => 1,
      spawn: spawnFn,
      exit: exitFn,
    });
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('drops a stale pmtiles bundle and stamps the readiness clock before watchers start', () => {
    const exitFn = vi.fn();
    const spawnFn = vi.fn(() => ({ on: () => {} }));
    const clearStalePmtiles = vi.fn();
    runDev([], {
      assertPnpmMeetsRepoRequirement: () => 0,
      spawn: spawnFn,
      exit: exitFn,
      clearStalePmtiles,
    });
    expect(clearStalePmtiles).toHaveBeenCalledTimes(1);
    const env = spawnFn.mock.calls[0][2].env;
    expect(Number(env.MESH_DEV_BUNDLE_NOT_BEFORE_MS)).toBeGreaterThan(0);
  });
});
