import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'path';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { appChunkBudgetPlugin } from './scripts/app-chunk-budget.mjs';
import { beaconPreviewPlugin } from './scripts/beacon-preview-plugin.mjs';

/** Emscripten glue fetches `orlp-ed25519.wasm` relative to the page; it is not inlined by Vite. */
const ORLP_WASM_NAME = 'orlp-ed25519.wasm';
const ORLP_WASM_SRC = path.resolve(
  import.meta.dirname,
  `node_modules/@michaelhart/meshcore-decoder/lib/${ORLP_WASM_NAME}`,
);

function meshcoreOrlpWasmPlugin(): import('vite').Plugin {
  return {
    name: 'meshcore-orlp-wasm',
    configureServer(server) {
      if (!existsSync(ORLP_WASM_SRC)) return;
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0] ?? '';
        if (url === `/${ORLP_WASM_NAME}` || url.endsWith(`/${ORLP_WASM_NAME}`)) {
          try {
            const buf = readFileSync(ORLP_WASM_SRC);
            res.setHeader('Content-Type', 'application/wasm');
            res.setHeader('Cache-Control', 'public, max-age=31536000');
            res.end(buf);
          } catch {
            res.statusCode = 404;
            res.end();
          }
          return;
        }
        next();
      });
    },
    writeBundle() {
      if (!existsSync(ORLP_WASM_SRC)) return;
      const buf = readFileSync(ORLP_WASM_SRC);
      // Next to index.html (relative URL "orlp-ed25519.wasm" from document)
      writeFileSync(path.resolve(import.meta.dirname, 'dist/renderer', ORLP_WASM_NAME), buf);
      // Some Emscripten builds resolve WASM relative to the JS chunk in assets/
      writeFileSync(path.resolve(import.meta.dirname, 'dist/renderer/assets', ORLP_WASM_NAME), buf);
    },
  };
}
export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
    meshcoreOrlpWasmPlugin(),
    appChunkBudgetPlugin(),
    beaconPreviewPlugin(),
  ],
  worker: {
    format: 'es',
  },
  define: {
    // Polyfill bare `process` — browser contexts don't have this global.
    // @meshtastic/transport-web-serial's bundled core accesses process?.version and
    // process.cwd() without browser-guarding, causing ReferenceError in the renderer.
    // esbuild specificity: dotted-path defines (process.type below) take precedence
    // over the bare identifier for their specific access pattern.
    process: JSON.stringify({
      type: 'renderer',
      env: {},
      version: '',
      versions: {},
      platform: '',
      browser: true,
    }),
    // meshcore-decoder's Emscripten glue sets ENVIRONMENT_IS_NODE using (process.type != "renderer").
    // In Vite dev, process.type is often undefined, so undefined != "renderer" is true and the glue
    // wrongly takes the Node branch (require("fs")) — browser error: cannot resolve module "fs".
    // Electron's renderer already has process.type === "renderer"; this matches that.
    'process.type': JSON.stringify('renderer'),
  },
  root: path.resolve(import.meta.dirname, 'src/renderer'),
  base: './',
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: false,
    // Production: omit source maps (smaller bundle). For crash symbolication use
    // sourcemap: 'hidden' and exclude *.map from electron-builder artifacts.
    // Advisory for non-App chunks (shared boot / locale / vendor). The App entry still
    // fails the build above 1000 kB (appChunkBudgetPlugin). Electron renderer; not a
    // public web cold-load budget.
    chunkSizeWarningLimit: 1200,
    // Vite 8: multipage HTML entries belong on rolldownOptions.input (rollupOptions.input
    // is ignored once rolldownOptions is set). Stubs for Node built-ins stay in resolve.alias —
    // do not list them as externals (bare `import "stream"` etc. break in the renderer).
    rolldownOptions: {
      input: {
        index: path.resolve(import.meta.dirname, 'src/renderer/index.html'),
        migration: path.resolve(import.meta.dirname, 'src/renderer/migration.html'),
        liveMap: path.resolve(import.meta.dirname, 'src/renderer/live-map.html'),
        satellitePanel: path.resolve(import.meta.dirname, 'src/renderer/satellite-panel.html'),
      },
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](react-dom|react)([\\/]|$)/,
              priority: 40,
            },
            {
              // lucide-react-motion ships one 2.7 MB barrel module (every icon is defined at
              // top level, so unused icons cannot tree-shake). Its own chunk keeps it out of
              // `connection-runtime` and parallel-loads it with the shell.
              name: 'lucide-motion',
              test: /node_modules[\\/]lucide-react-motion/,
              priority: 32,
            },
            {
              // Motion 14 (motion-dom + framer-motion) is imported by the connect/status
              // icons; left in `connection-runtime` it pushed that chunk past the 1200 kB
              // advisory after the 12 -> 14 upgrade. Split it into its own parallel chunk.
              name: 'motion',
              test: /node_modules[\\/](motion|motion-dom|motion-utils|framer-motion)([\\/]|$)/,
              priority: 35,
            },
            {
              name: 'recharts',
              test: /node_modules[\\/](recharts|d3-|victory-)/,
              priority: 30,
            },
            {
              name: 'leaflet',
              test: /node_modules[\\/](leaflet|react-leaflet|@react-leaflet)([\\/]|$)/,
              priority: 30,
            },
            {
              name: 'meshtastic',
              test: /node_modules[\\/](@meshtastic|protobufjs)([\\/]|$)/,
              priority: 30,
            },
            {
              // Package id is `@liamcottle/meshcore.js` — match the package prefix, not a path end.
              name: 'meshcore',
              test: /node_modules[\\/]@liamcottle[\\/]meshcore/,
              priority: 30,
            },
            {
              name: 'meshcore-decoder',
              test: /node_modules[\\/]@michaelhart[\\/]meshcore-decoder/,
              priority: 30,
            },
            {
              name: 'esptool-js',
              test: /node_modules[\\/]esptool-js/,
              priority: 30,
            },
            {
              // Shared connect/protocol stack. Name must not contain a protocol token —
              // Electron console sourceId is the chunk filename, and log protocol stamping
              // falls back to LOG_SOURCE_PROTOCOL_RE on that path.
              name: 'connection-runtime',
              test: /[\\/](ConnectionDriver|protocolRegistry|MeshCoreProtocol|MeshCoreTransport|MeshtasticProtocol)\.[tj]sx?$/,
              priority: 25,
            },
            {
              // Shared advert-scope wire helpers are imported by the MeshCore runtime and the
              // header/Radio UI; keeping them out of the runtime shell keeps the latter under
              // the 1200 kB advisory limit.
              name: 'advert-scope',
              test: /[\\/]meshcoreDefaultFloodScope\.ts$/,
              priority: 24,
            },
            {
              // Trace path helpers have almost no imports of their own and are shared by the
              // MeshCore runtime, the packet receive path and the Repeaters tab. Split out for
              // the same limit.
              name: 'trace-path',
              test: /[\\/]meshcoreRepeaterTracePath\.ts$/,
              priority: 24,
            },
            {
              // Radio write-binding and scan-ownership helpers are imported by the MeshCore
              // runtime; keeping them in their own small chunk keeps the runtime shell under
              // the 1200 kB advisory limit.
              name: 'radio-write',
              test: /[\\/]lib[\\/](meshcore[\\/]meshcoreRadioWrite|radioProfileScan[\\/]scanOwnership)\.ts$/,
              priority: 24,
            },
            {
              // Mesh Beacon codecs/detection are shared by App, the protocol runtimes, and chat
              // UI; keep them together so they do not tip protocol-runtimes-config over budget.
              name: 'mesh-beacon',
              test: /[\\/](lib[\\/]meshtastic[\\/]meshBeacon\w*|stores[\\/]meshBeaconStore|shared[\\/]meshBeaconMessage)\.[tj]sx?$/,
              priority: 24,
            },
            {
              // The bundled English catalog has no imports. Kept inside the MeshCore runtime
              // shell, every new string pushed that chunk toward the 1200 kB limit.
              name: 'default-locale',
              test: /[\\/]locales[\\/]en[\\/]translation\.json$/,
              priority: 24,
            },
            {
              // The MeshCore runtime shell alone is the largest single renderer module; keeping
              // it in its own chunk keeps every protocol chunk under the 1200 kB advisory limit.
              name: 'protocol-runtimes-config',
              test: /[\\/]runtime[\\/]useMeshcoreRuntime\.ts$/,
              priority: 23,
            },
            {
              // Keep the per-protocol runtime shells out of App-*.js (1000 kB entry budget).
              // They are needed at startup, but as a separate chunk they load in parallel and
              // keep App parseable without the ~550 kB of runtime code.
              name: 'protocol-runtimes',
              test: /[\\/]runtime[\\/](useMeshtasticRuntime|useReticulumRuntime)\.ts$/,
              priority: 22,
            },
            {
              // Keep AI summary orchestration out of App-*.js (1000 kB entry budget).
              name: 'ai-summary',
              test: /[\\/](aiSummaryStore|aiSummaryPrompt|aiFollowUpPrompt|aiFollowUpContext|aiFollowUpFocus|aiMultiPassSummary|aiSummaryScope)\.[tj]sx?$/,
              priority: 21,
            },
            {
              // Keep chat outbox/ack plumbing out of App-*.js (1000 kB entry budget).
              name: 'chat-runtime',
              test: /[\\/](useChatOutbox|networkAckAwait|unifiedInbox|chatMqttHybridSend|autoResendController)\.[tj]sx?$/,
              priority: 21,
            },
            {
              // Keep peer transport/voice helpers out of App-*.js (1000 kB entry budget).
              name: 'peer-network',
              test: /[\\/]lib[\\/]reticulum[\\/]/,
              priority: 21,
            },
            {
              // MECP reference codec + app adapter/messages/ACK are shared by chat, incidents,
              // TAK and every protocol runtime; a dedicated chunk keeps protocol-runtimes-config
              // under the 1200 kB advisory limit after adopting `@mecp/mecp`.
              name: 'mecp-codec',
              test: /(?:node_modules[\\/]@mecp[\\/]mecp[\\/]|[\\/]lib[\\/]mecp[\\/](?:engine[\\/]|mecpMessages\.ts$|mecpAck\.ts$))/,
              priority: 24,
            },
            {
              // Keep emergency/MECP handling out of App-*.js (1000 kB entry budget).
              name: 'emergency',
              test: /[\\/](useMecpAlertWatcher|mecpRebroadcast|mecpComposeRoles|mecpBlockStore|mecpAckTracker)\.[tj]sx?$/,
              priority: 21,
            },
            {
              // Keep TAK relay helpers out of App-*.js (1000 kB entry budget).
              name: 'tak-relay',
              test: /(?:[\\/]lib[\\/]tak[\\/].*|[\\/](?:useTakInboundChat|takNodeFeed)\.[tj]sx?)$/,
              priority: 21,
            },
            {
              // Keep shell widgets / startup helpers out of App-*.js (1000 kB entry budget).
              name: 'app-widgets',
              test: /[\\/](FirstRunProtocolPicker|FirmwareUpdateNotifier|GlobalInstantTooltip|GlobalScanQrControl|HelpTooltip|InactiveProtocolNotifier|LanguageSelector|MeshcoreFloodAdvertHeaderButton|MeshcoreWaitingMessagesHeaderIndicator|ProtocolAutoConnectCoordinator|ProtocolSwitcher|RadioChatSyncButton|RemoteAdminErrorNotifier|ReticulumPeerDetailErrorBoundary|ReticulumStackAutostartCoordinator|ReticulumTxBufferingHeaderIndicator|RetryableLazy|ScanQrDisclosure|ServiceAnnouncementStrip|UpdateStatusIndicator|UnseenEmergencyBanner|ConfirmModal|AppRail|BottomNav|QuitButton|SectionHeader|useRrcStartupAutoConnect|useTakServer|useTakNodeReplicator|useOperationalAlerts|useProtocolRfAutoConnect|useProtocolConnection|useContactGroups|useMeshClientDeepLink|useEmergencyOutboxDrain|firmwareCheck|meshcoreRegionDiscovery|meshcoreRegionDiscoveryStorage|protocolRuntimeAdapters|connectionHistoryStorage|connectionHeaderStatus|connectionPanelLabels|appTabMappings|lazyTabPanels|chatSignalReport|globalInstantTooltip|deviceFirmwareBoards|meshcomCallsignWatchlist)\.[tj]sx?$/,
              priority: 21,
            },
            {
              // Keep chat weather-forecast parsing out of App-*.js (1000 kB entry budget).
              name: 'weather-forecast',
              test: /[\\/](weatherForecastParse|weatherForecastIngest|weatherForecastStore|weatherForecastArea|useWeatherForecastIngest)\.[tj]sx?$/,
              priority: 20,
            },
            {
              // Keep MeshCom runtime shell out of App-*.js (1000 kB entry budget).
              name: 'meshcom-runtime',
              test: /[\\/](useMeshcomRuntime|openMeshComTransport|useMeshcomDeviceCommands|meshcomSession|meshcomProtocolLoader|meshcomIdentitySignature)\.[tj]sx?$/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      // Node built-ins imported by transitive deps (e.g. @meshtastic/core 2.6.7 via
      // @meshtastic/transport-web-serial). Listing them as rollup externals emits bare
      // `import "os"` etc. which the browser rejects. Redirect to renderer-safe stubs instead.
      fs: path.resolve(import.meta.dirname, 'src/renderer/shims/node-fs-stub.ts'),
      os: path.resolve(import.meta.dirname, 'src/renderer/shims/node-os-stub.ts'),
      path: path.resolve(import.meta.dirname, 'src/renderer/shims/node-path-stub.ts'),
      util: path.resolve(import.meta.dirname, 'src/renderer/shims/node-util-stub.ts'),
      stream: path.resolve(import.meta.dirname, 'src/renderer/shims/node-stream-stub.ts'),
      child_process: path.resolve(
        import.meta.dirname,
        'src/renderer/shims/node-child-process-stub.ts',
      ),
      net: path.resolve(import.meta.dirname, 'src/renderer/shims/node-net-stub.ts'),
      events: path.resolve(import.meta.dirname, 'src/renderer/shims/node-events-stub.ts'),
    },
  },
  server: {
    port: 5173,
    // Enable SharedArrayBuffer for multi-thread bundled Catch up under `pnpm run dev`
    // (http://localhost). Packaged builds use the same headers after verified origin migration.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
});
