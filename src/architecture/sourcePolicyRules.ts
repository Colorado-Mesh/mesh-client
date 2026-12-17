/**
 * Declarative source-policy rules for the Vitest registry walker.
 * Prefer this over a new `scripts/check-*.mjs` for file-local / small-glob invariants.
 * Suppress with `// source-policy-ok <rule-id> <reason>` on the violating line (forbid)
 * or anywhere in the file (require).
 *
 * Cross-file “every lazy export must mount in App.tsx” is not expressible as a
 * per-file regex; that invariant lives in `lazyPanelsMounted.test.ts`.
 */
export interface SourcePolicyRule {
  id: string;
  /** Paths relative to repo root (glob or exact). */
  include: string[];
  exclude?: string[];
  /** When set, forbid/require apply only if this matches the file contents. */
  when?: RegExp;
  /** Fail if this matches (unless suppressed on that line). */
  forbid?: RegExp;
  /** Fail if this does not match when the file is included (and `when` passes). */
  require?: RegExp;
  message: string;
}

export const SOURCE_POLICY_RULES: SourcePolicyRule[] = [
  {
    id: 'translation-no-bundled-models',
    include: ['src/main/**/*.ts', 'src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    forbid: /(?:from\s*|import\s*\()\s*['"][^'"]+\.(?:wasm|bin|spm|ftz)[?'"]/,
    message:
      'Translation binaries must be downloaded after opt-in, never imported into the installer',
  },
  {
    id: 'runtime-tests-use-loadRuntimeSource',
    include: ['src/renderer/runtime/**/*.test.ts', 'src/renderer/runtime/**/*.contract.test.ts'],
    forbid: /readFileSync\s*\(\s*join\([^)]*use(?:Meshtastic|Meshcore|Reticulum)Runtime\.ts/,
    message: 'Use loadRuntimeSource() from sourceContractTestHelpers',
  },
  {
    id: 'runtime-disabled-stub-uses-inert-base',
    include: ['src/renderer/runtime/*RuntimeDisabledStub.ts'],
    require: /createInertProtocolRuntimeBase/,
    message:
      'Disabled/pre-live runtime stubs must spread createInertProtocolRuntimeBase() so App paint adapters never see missing Maps/arrays',
  },
  {
    id: 'chat-export-incremental-cap',
    include: ['src/main/chatExportFormat.ts'],
    forbid: /formatChatExportLinesWithTotalCap[\s\S]*?formatChatExportLines\s*\(/,
    require: /byteLength \+ nextBytes/,
    message: 'Total export cap must be enforced per line before append',
  },
  {
    id: 'axe-tests-hydrate-theme-colors',
    include: ['src/renderer/**/*.test.tsx'],
    when: /\baxe\s*\(/,
    require: /hydrateAxeThemeColors/,
    message: 'Call hydrateAxeThemeColors() before axe() so contrast checks use real theme tokens',
  },
  {
    id: 'tak-never-transmits-to-rf',
    include: [
      'src/main/tak/**/*.ts',
      'src/main/tak-server-manager.ts',
      'src/main/ipc/tak-handlers.ts',
    ],
    exclude: ['src/main/**/*.test.ts'],
    forbid:
      /from\s*['"][^'"]*(?:gatt-sidecar|serial|mqtt|meshcore|meshtastic|reticulum|radio|ble-)[^'"]*['"]/i,
    message:
      'TAK only receives what the mesh heard; TAK code must not import radio, MQTT, or sidecar send paths',
  },
  {
    id: 'meshtastic-protocol-rxtime-via-helper',
    include: ['src/renderer/lib/protocols/MeshtasticProtocol.ts'],
    require: /meshtasticPacketRxTimeMs/,
    forbid: /rxTime\s*\*\s*1000/,
    message:
      'SDK PacketMetadata.rxTime is Date (ms); use meshtasticPacketRxTimeMs — never rxTime * 1000',
  },
  {
    id: 'pnpm-lockfile-single-document',
    include: ['pnpm-lock.yaml'],
    forbid: /^\s*packageManagerDependencies:/m,
    message:
      'pnpm-lock.yaml must be a single YAML document; the env document hides every dependency from GitHub Dependabot (pnpm/pnpm#13805)',
  },
  {
    id: 'pnpm-workspace-pm-on-fail-ignore',
    include: ['pnpm-workspace.yaml'],
    require: /^pmOnFail:\s*ignore\s*$/m,
    message:
      'Keep pmOnFail: ignore so pnpm does not write the env lockfile document Dependabot cannot parse',
  },
  {
    id: 'emcomm-mecp-compose-default-off',
    include: ['src/renderer/lib/defaultAppSettings.ts'],
    require: /mecpComposeEnabled:\s*false/,
    message: 'mecpComposeEnabled must default false (EMCOMM safety S14)',
  },
  {
    id: 'renderer-no-window-prompt',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
    forbid: /\b(?:window|globalThis)\s*\.\s*prompt\s*\(|(?<!\bfunction\s+)(?<![.\w$])prompt\s*\(/,
    message:
      'window.prompt() is unsupported in Electron and silently returns null; use PromptModal instead',
  },
  {
    id: 'renderer-clipboard-via-helper',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: [
      'src/renderer/**/*.test.ts',
      'src/renderer/**/*.test.tsx',
      'src/renderer/lib/writeClipboardText.ts',
    ],
    forbid: /\bnavigator\.clipboard\.writeText\b/,
    message:
      'Copy with writeClipboardText() (lib/writeClipboardText.ts) or CopyButton: sandboxed Electron renderers often reject navigator.clipboard, and the helper uses the preload clipboard IPC',
  },
  {
    id: 'renderer-font-size-in-rem',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
    forbid: /(?<![\w-])text-\[[\d.]+px\]/,
    message:
      'Use a rem text token (text-2xs, text-label, text-meta, text-control, text-body, text-title) so App > Appearance > Text size scales it; px font sizes do not scale',
  },
  {
    id: 'renderer-no-low-contrast-gray-text',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
    forbid: /(?<![\w-])text-(?:ink|zinc|gray|slate)-500(?![\w/-])/,
    message:
      'ink-500 text is under 4.5:1 on the dark surfaces; use text-muted (themeable, passes 4.5:1)',
  },
  {
    id: 'renderer-ink-neutrals',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
    forbid:
      /\b(?:bg|text|border|border-[trblxyse]|ring|ring-offset|divide|outline|fill|stroke|placeholder|accent|decoration|shadow|from|via|to|caret)-(?:zinc|gray|slate)-\d{2,3}\b/,
    message:
      'Style guide: neutrals use the ink scale (ink-50 to ink-950, from the Midnight Serenity palette) or the theme tokens (app-bg, deep-black, secondary-dark, muted), one neutral family across the app',
  },
  {
    id: 'renderer-elevation-levels',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
    forbid: /(?<![\w-])shadow-(?:xs|sm|md|lg|xl|2xl)(?![\w-])/,
    message:
      "Style guide: elevation uses shadow-level-1 to shadow-level-4 (styles.css); Tailwind's stock shadows are tuned for light surfaces and vanish on the dark UI",
  },
  {
    id: 'renderer-no-muted-text-on-control-fill',
    include: ['src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.tsx'],
    // Resting classes only: hover:/disabled: variants are preceded by a colon and do not match.
    forbid:
      /(?<![\w:-])bg-secondary-dark(?![\w/-])[^'"`\n]*(?<![\w:-])text-(?:muted|ink-400|ink-500)(?![\w/-])|(?<![\w:-])text-(?:muted|ink-400|ink-500)(?![\w/-])[^'"`\n]*(?<![\w:-])bg-secondary-dark(?![\w/-])/,
    message:
      'Muted text on bg-secondary-dark (the control fill) is under 4.5:1 in every theme; use text-ink-300 on the fill, or put muted text on a panel surface (bg-deep-black)',
  },
  {
    id: 'renderer-bundled-font-weights',
    include: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
    forbid: /(?<![\w-])font-(?:bold|extrabold|black)(?![\w-])/,
    message:
      'Only IBM Plex 400, 500 and 600 are bundled (offline), so bold is synthesized and smears; use font-semibold',
  },
  {
    id: 'renderer-no-uppercase-micro-labels',
    include: ['src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.tsx'],
    forbid: /uppercase[^'"`\n]*tracking-wide|tracking-wide[^'"`\n]*uppercase/,
    message: 'Style guide: sentence case labels, no uppercase letter-spaced micro labels',
  },
  {
    id: 'renderer-icons-not-glyphs',
    include: ['src/renderer/**/*.tsx'],
    exclude: ['src/renderer/**/*.test.tsx'],
    forbid: /^\s*(?:⚠|✕|✓|✗|★|☆|📍|↻|⌂|⌀|ℹ)\s*$/mu,
    message:
      'Use a lucide-react-motion icon (TriangleAlert, X, Check, Star, MapPin, ...) instead of a text glyph; glyphs render differently per OS',
  },
  {
    id: 'settings-anchor-id-format',
    include: ['src/renderer/components/**/*.tsx'],
    exclude: ['src/renderer/components/**/*.test.tsx'],
    when: /(?:data-setting-anchor|anchorId)\s*=\s*["']/,
    // Two or three lower-camel segments, spelled out as alternatives to avoid nested quantifiers.
    forbid:
      /(?:data-setting-anchor|anchorId)\s*=\s*(["'])(?!(?:connection|chat|scheduledBroadcasts|games|rrc|rrcHub|nomadNetwork|remote|nodes|map|radio|modules|admin|rooms|telemetry|security|tak|incident|app|diagnostics|stats|sniffer|rf|graph|topology)\.(?:[a-z][a-zA-Z0-9]*|[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*)\1)/,
    message:
      'Setting anchor ids are <slotCamel>.<subsectionCamel>.<settingCamel> and live in the owning panel (see docs/development/settings-search.md)',
  },
  {
    id: 'meshcore-cli-received-single-writer',
    include: ['src/renderer/runtime/useMeshcoreRuntime.ts'],
    forbid: /type:\s*['"]received['"]/,
    message:
      'Wire-originated CLI received lines belong in handleCliResponse; runtime may only append local [Error: …] (suppress with source-policy-ok)',
  },
  {
    id: 'app-no-inline-chat-pipeline',
    include: ['src/renderer/App.tsx'],
    forbid: /messageRecordsToChatMessages\s*\(|repairMeshtasticReplyPreviews\s*\(/,
    message:
      'Store→ChatMessage pipeline belongs in useProtocolChatMessages / ChatSurface — not inline in App.tsx',
  },
  {
    id: 'node-list-no-full-list-virtualize-fallback',
    include: ['src/renderer/components/NodeListPanel.tsx'],
    require: /Never fall back to mounting the full list while virtualizing/,
    forbid: /shouldVirtualizeNodeRows && virtualNodeRows\.length > 0\s*\?\s*virtualNodeRows/,
    message:
      'When virtualizing NodeList rows, render virtual rows only — never mount the full prepared list as a DOM fallback',
  },
  {
    id: 'nodelist-no-full-dom-fallback-when-virtualizing',
    include: ['src/renderer/components/NodeListPanel.tsx'],
    forbid: /shouldVirtualizeNodeRows[\s\S]{0,400}?filteredSortedNodes\.map\s*\(\s*\(?\s*node/,
    message:
      'When NodeList virtualizes, do not also .map() the full filtered list into DOM (Reticulum-style virtualizer only)',
  },
  {
    id: 'e2e-no-bare-app-close',
    include: ['e2e/**/*.ts'],
    exclude: ['e2e/electronApp.ts'],
    forbid: /\bapp(?:\?\.|!\.|\.)close\s*\(/,
    message:
      'Use closeElectronApplication / closeApp / teardownApp so hung Electron cannot burn the Playwright test/worker timeout (macOS E2E flake)',
  },
  {
    id: 'meshcore-parent-send-carries-timestamp',
    include: ['src/renderer/lib/protocols/MeshCoreProtocol.ts'],
    require: /timestampSec/,
    forbid: /\bconn\.send(?:TextMessage|ChannelTextMessage)\s*\(/,
    message:
      'MeshCore chat parents must use the low-level send commands with the stored timestamp, not the SDK methods that stamp Date.now()',
  },
  {
    id: 'meshcore-card-import-create-only',
    include: ['src/renderer/lib/meshcore/meshcoreQrIngest.ts'],
    require: /create_only:\s*true/,
    message:
      'Contact-card/QR imports must ask the main process for create-only semantics so a folded-ID collision cannot replace a persisted key',
  },
  {
    id: 'top-talkers-reticulum-no-recipient-sender',
    include: ['src/renderer/lib/traffic/topTalkers.ts'],
    forbid: /destinationHash/,
    message:
      'Reticulum wire rows do not carry verified sender identity; do not rank recipient/destination totals as talkers',
  },
  {
    id: 'boundary-pack-text-sql-budget',
    include: ['src/main/geo/boundary-service.ts'],
    require: /length\(value\)\s*<=\s*\?[\s\S]*length\(p\.name\)\s*<=\s*\?/,
    message:
      'Boundary metadata and place text must be length-filtered in SQL before SQLite materializes attacker-controlled strings',
  },
  {
    id: 'boundary-pack-spatial-index-validation',
    include: ['src/main/geo/boundary-service.ts'],
    require: /missing its spatial index/,
    message:
      'Imported boundary packs must prove they have a non-partial shapes bbox index before lookups run on the main thread',
  },
  {
    id: 'boundary-pack-spatial-index-prefix',
    include: ['src/main/geo/boundary-service.ts'],
    require: /columns\[index\]\s*===\s*column/,
    message:
      'Require the bbox index prefix to lead with minx/maxx/miny/maxy; an index that merely contains those names later is not usable by the query',
  },
  {
    id: 'boundary-pack-lazy-wkb-fetch',
    include: ['src/main/geo/boundary-service.ts'],
    require: /length\(s\.wkb\) AS wkb_bytes[\s\S]*candidateBytes \+ bytes/,
    message:
      'Fetch candidate ids/lengths first and materialize WKB blobs only while the aggregate byte budget remains',
  },
  {
    id: 'boundary-pack-schema-ddl-budget',
    include: ['src/main/geo/boundary-service.ts'],
    require: /MAX_SCHEMA_SQL_CHARS[\s\S]*length\(COALESCE\(sql/,
    message:
      'Bound sqlite_master DDL with length() before regex/materialization; attacker comments can make index SQL arbitrarily large',
  },
  {
    id: 'pmtiles-directory-read-inflate-budget',
    include: ['src/main/offline-maps/pmtiles-service.ts'],
    require: /MAX_PENDING_DIRECTORIES[\s\S]*withDirectoryBudgetSlot\(async/,
    message:
      'Hold one bounded directory slot across read, inflate, and parse, and cap distinct pending leaf directories',
  },
  {
    id: 'pmtiles-read-and-inflate-budget',
    include: ['src/main/offline-maps/pmtiles-service.ts'],
    require:
      /MAX_CONCURRENT_PMTILES_READS[\s\S]*withPmtilesReadSlot[\s\S]*tile entry exceeds size limit/,
    message:
      'Acquire a bounded PMTiles read slot before Buffer.alloc, and reject oversized tile directory entries during inspection',
  },
  {
    id: 'pmtiles-read-slot-wraps-buffer-alloc',
    include: ['src/main/offline-maps/pmtiles-service.ts'],
    require: /withPmtilesReadSlot\(async \(\) => \{[\s\S]{0,300}?Buffer\.alloc\(toRead\)/,
    message:
      'Allocate PMTiles range buffers inside the bounded read slot so queued run entries cannot retain many declared ranges',
  },
  {
    id: 'no-direct-zlib-decompress-outside-bounded-readers',
    include: ['src/main/**/*.ts'],
    exclude: ['src/main/**/*.test.ts', 'src/main/offline-maps/pmtiles-service.ts'],
    forbid: /zlib\.(?:gunzip|brotliDecompress|zstdDecompress)/,
    message:
      'Use a bounded decompression helper with an output/semaphore budget instead of calling zlib decompressors directly',
  },
  {
    id: 'boundary-pack-candidate-query-limit',
    include: ['src/main/geo/boundary-service.ts'],
    require: /LIMIT \$\{MAX_CANDIDATES\}/,
    message:
      'The untrusted boundary-pack candidate query must keep its SQL LIMIT so a miss cannot scan the whole pack on the main thread',
  },
  {
    id: 'mbtiles-sample-tile-budget',
    include: ['src/main/offline-maps/mbtiles.ts'],
    require: /length\(tile_data\)\s*<=\s*\?[\s\S]{0,100}?LIMIT 1/,
    message:
      'Filter the MBTiles sample row by length in SQL before SQLite materializes an attacker-controlled tile blob',
  },
  {
    id: 'pmtiles-metadata-and-directory-inflate-budget',
    include: ['src/main/offline-maps/pmtiles-service.ts'],
    require: /PMTILES_METADATA_MAX_BYTES[\s\S]*MAX_CONCURRENT_LARGE_INFLATIONS/,
    message:
      'PMTiles metadata needs its own small JSON budget, and directory/metadata inflation must share the bounded large-inflate semaphore',
  },
  {
    id: 'main-executeJavaScript-browser-safe',
    include: ['src/main/**/*.ts'],
    exclude: ['src/main/**/*.test.ts'],
    when: /executeJavaScript\s*\(\s*`/,
    // Bound to the template literal (no nested backticks) so later main-side
    // sanitizeLogMessage / catch (e: unknown) after the closing ` do not match.
    forbid:
      /executeJavaScript\s*\(\s*`[^`]*?(?:sanitizeLogMessage\s*\(|catch\s*\(\s*\w+\s*:\s*unknown\s*\))[^`]*`/,
    message:
      'Injected executeJavaScript templates must stay browser-safe JS — no sanitizeLogMessage() calls or TypeScript catch (e: unknown); sanitize on the main side after return',
  },
];
