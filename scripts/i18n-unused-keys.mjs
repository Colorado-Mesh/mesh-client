/**
 * Find translation keys in en/translation.json with no static or registered-dynamic usage.
 * Shared by check-i18n.mjs (--audit-unused) and one-off audits.
 */

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @typedef {{ prefix: string, leafKeys?: boolean, suffixes?: string[] }} DynamicTPrefix */

/** Keep in sync with DYNAMIC_T_PREFIXES in check-i18n.mjs */
export const DYNAMIC_T_PREFIXES = [
  { prefix: 'quantlinks.presets.', leafKeys: true },
  { prefix: 'quantlinks.kinds.', leafKeys: true },
  { prefix: 'quantlinks.stages.', leafKeys: true },
  { prefix: 'quantlinks.states.', leafKeys: true },
  { prefix: 'quantlinks.delivery.', leafKeys: true },
  { prefix: 'quantlinks.scopes.', leafKeys: true },
  { prefix: 'quantlinks.legs.', leafKeys: true },
  { prefix: 'quantlinks.carriers.', leafKeys: true },
  { prefix: 'quantlinks.fast.', leafKeys: true },
  { prefix: 'quantlinks.errors.', leafKeys: true },
  { prefix: 'internetWeather.conditions.', leafKeys: true },
  { prefix: 'mapPanel.vectorOverlays.errors.', leafKeys: true },
  { prefix: 'aiSummary.error.', leafKeys: true },
  { prefix: 'aiSummary.mlxHelperReason.', leafKeys: true },
  { prefix: 'scheduledBroadcasts.interval.', leafKeys: true },
  { prefix: 'scheduledBroadcasts.status.', leafKeys: true },
  { prefix: 'scheduledBroadcasts.reasons.', leafKeys: true },
  { prefix: 'scheduledBroadcasts.targetKind.', leafKeys: true },
  { prefix: 'chatPanel.fetchStoreForwardHistoryError.', leafKeys: true },
  { prefix: 'liveTraffic.connectionState.', leafKeys: true },
  { prefix: 'satellitePanel.titles.', leafKeys: true },
  { prefix: 'satellitePanel.protocols.', leafKeys: true },
  { prefix: 'liveTraffic.kinds.', leafKeys: true },
  { prefix: 'liveTraffic.sources.', leafKeys: true },
  { prefix: 'mapPanel.watchedGlance.status.', leafKeys: true },
  { prefix: 'appPanel.heapSnapshotFailed.', leafKeys: true },
  { prefix: 'liveTraffic.routeStatus.', leafKeys: true },
  { prefix: 'liveTraffic.beacon.status.', leafKeys: true },
  { prefix: 'radioPanel.deviceRoles.', suffixes: ['label', 'description'] },
  { prefix: 'radioPanel.regions.', suffixes: ['label'] },
  { prefix: 'radioPanel.modemPresets.', suffixes: ['label'] },
  { prefix: 'radioPanel.rebroadcastModes.', suffixes: ['label', 'description'] },
  { prefix: 'modulePanel.inputEvents.', suffixes: ['label'] },
  { prefix: 'modulePanel.serialModes.', suffixes: ['label'] },
  { prefix: 'modulePanel.takTeamColors.', suffixes: ['label'] },
  { prefix: 'modulePanel.fields.mbTargetErrors.', leafKeys: true },
  { prefix: 'modulePanel.teamRoles.', suffixes: ['label'] },
  { prefix: 'radioPanel.displayUnits.', suffixes: ['label'] },
  { prefix: 'radioPanel.lockdown.states.', leafKeys: true },
  { prefix: 'radioPanel.oledTypes.', suffixes: ['label'] },
  { prefix: 'radioPanel.displayModes.', suffixes: ['label'] },
  { prefix: 'radioPanel.btPairingModes.', suffixes: ['label'] },
  { prefix: 'meshcoreTelemetryPrivacy.', leafKeys: true },
  { prefix: 'meshcoreCompanionCli.settings.', leafKeys: true },
  { prefix: 'telemetryPanel.envWindow.', leafKeys: true },
  { prefix: 'meshcoreCompanionCli.validation.', leafKeys: true },
  { prefix: 'meshcoreCompanionCli.confirm.', leafKeys: true },
  { prefix: 'appPanel.theme.', suffixes: ['label', 'description'] },
  { prefix: 'appPanel.themePreset.', leafKeys: true },
  { prefix: 'diagnosticsPanel.foreignLoraProximitySnippet.', leafKeys: true },
  { prefix: 'diagnosticsPanel.routingPort.', leafKeys: true },
  { prefix: 'diagnosticsPanel.reticulum.action.', leafKeys: true },
  { prefix: 'diagnosticsPanel.reticulum.audit.', leafKeys: true },
  { prefix: 'diagnosticsPanel.reticulum.remedy.', leafKeys: true },
  { prefix: 'diagnosticsPanel.reticulum.runtime.', leafKeys: true },
  { prefix: 'connectionPanel.reticulumInterfaces.status.', leafKeys: true },
  { prefix: 'connectionPanel.reticulumInterfaces.modeOption.', leafKeys: true },
  { prefix: 'connectionPanel.reticulumInterfaces.modeDescriptions.', leafKeys: true },
  { prefix: 'connectionPanel.reticulumInterfaces.defaultHubRegion.', leafKeys: true },
  {
    prefix: 'connectionPanel.reticulumInterfaces.',
    suffixes: ['krAntennaGainInvalid', 'krEirpExceedsCap', 'krTxPowerRequired'],
  },
  // Purpose text and generic form fields are keyed off the shared interface
  // catalog (src/shared/reticulumInterfaceCatalog.json), so no literal appears in src/.
  // `purpose.` is alwaysActive: the key is composed in reticulumInterfaceHelp.ts and
  // handed to callers as a value, so there is no `t(...)` template site to detect.
  {
    prefix: 'connectionPanel.reticulumInterfaces.purpose.',
    leafKeys: true,
    alwaysActive: true,
  },
  { prefix: 'connectionPanel.reticulumInterfaces.field.', leafKeys: true },
  { prefix: 'connectionPanel.reticulumInterfaces.fieldOption.', leafKeys: true },
  // Composed in gattBleErrorI18nKey() then passed to t(key) — no template site to detect.
  {
    prefix: 'connectionPanel.errors.ble.',
    leafKeys: true,
    alwaysActive: true,
  },
  { prefix: 'reticulumPropagation.nodeStatus.', leafKeys: true },
  { prefix: 'connectionPanel.bleOwner.', leafKeys: true },
  { prefix: 'reticulumMap.filter.', leafKeys: true },
  { prefix: 'reticulumMap.empty.', leafKeys: true },
  { prefix: 'rrc.status.', leafKeys: true },
  { prefix: 'rrc.slash.', leafKeys: true },
  { prefix: 'reticulumRemote.sections.', leafKeys: true },
  { prefix: 'reticulumRemote.pathCapability.speed.', leafKeys: true },
  { prefix: 'reticulumRemote.shell.status.', leafKeys: true },
  { prefix: 'reticulumRemote.transfer.kind.', leafKeys: true },
  { prefix: 'reticulumRemote.transfer.status.', leafKeys: true },
  { prefix: 'reticulumRemote.settings.inboundMode.', leafKeys: true },
  { prefix: 'reticulumRemote.settings.decision.', leafKeys: true },
  { prefix: 'gamesPanel.apps.', leafKeys: true },
  { prefix: 'rngit.scope.', leafKeys: true },
  { prefix: 'rngitPermissions.perm.', leafKeys: true },
  { prefix: 'rngit.tab.', leafKeys: true },
  { prefix: 'gamesPanel.chess.promoteTo.', leafKeys: true },
  { prefix: 'gamesPanel.delivery.', leafKeys: true },
  { prefix: 'gamesPanel.status.', leafKeys: true },
  { prefix: 'gamesPanel.filters.', leafKeys: true },
  { prefix: 'gamesPanel.chess.pieceNames.', leafKeys: true },
  // Composed in getCapabilityUnavailableReason() then passed to t(key).
  {
    prefix: 'capabilityUnavailable.',
    leafKeys: true,
    alwaysActive: true,
  },
  { prefix: 'remoteShell.phase.', leafKeys: true },
  { prefix: 'telemetryPanel.cayenne.kind.', leafKeys: true },
  { prefix: 'messageStatusBadge.ackProof.', leafKeys: true },
  { prefix: 'messageStatusBadge.sfpp.', leafKeys: true },
  { prefix: 'channelSecurityBadges.', leafKeys: true },
  { prefix: 'meshcom.grc.notes.', leafKeys: true },
  { prefix: 'meshcom.grc.reach.', leafKeys: true },
  { prefix: 'rawPacketLog.meshcomKind.', leafKeys: true },
  { prefix: 'rawPacketLog.meshcomKindTooltip.', leafKeys: true },
  { prefix: 'rawPacketLog.meshcomTransport.', leafKeys: true },
  { prefix: 'rawPacketLog.meshcomTransportTooltip.', leafKeys: true },
  { prefix: 'deviceBackup.exportError.', leafKeys: true },
  { prefix: 'deviceBackup.importError.', leafKeys: true },
  { prefix: 'help.guideFamilies.', leafKeys: true },
  // Composed as help.symptoms.${id} then passed to t(symptomKey) — no t(`…`) site.
  {
    prefix: 'help.symptoms.',
    leafKeys: true,
    alwaysActive: true,
  },
];

export function flatten(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'object' && v !== null) {
      Object.assign(out, flatten(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

function collectSourceFiles(dir, visitedDirs = new Set()) {
  const realDir = realpathSync(dir);
  if (visitedDirs.has(realDir)) return [];
  visitedDirs.add(realDir);

  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    let isDirectory = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      const target = statSync(full);
      isDirectory = target.isDirectory();
      isFile = target.isFile();
    }
    if (isDirectory) {
      if (entry.name === 'locales' || entry.name === 'node_modules') continue;
      results.push(...collectSourceFiles(full, visitedDirs));
    } else if (isFile && /\.(ts|tsx|mjs|js)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const T_STATIC_RE = /\b(?:t|i18n\.t)\(\s*['"]([^'"]+)['"]\s*[),]/g;
const T_STATIC_WRAPPED_RE =
  /\b(?:t|i18n\.t)\(\s*asAppTranslationKey\(\s*['"]([^'"]+)['"]\s*\)\s*[),]/g;
const T_TEMPLATE_RE = /\b(?:t|i18n\.t)\(\s*`([^`]*)\$\{[^}]+\}([^`]*)`\s*[),]/g;
const T_TEMPLATE_WRAPPED_RE =
  /\b(?:t|i18n\.t)\(\s*asAppTranslationKey\(\s*`([^`]*)\$\{[^}]+\}([^`]*)`\s*\)\s*[),]/g;
const QUOTED_LITERAL_RE = /['"]([^'"]+)['"]/g;
const I18N_OK_RE = /\/\/\s*i18n-ok\b/;

/** tabs.* keys resolved via appTabMappings tabLabelKey() and TAB_SLOT_IDS. */
function collectDynamicTabKeys(enKeys) {
  const tabSlotIdsPath = join(__dirname, '../src/renderer/lib/tabSlotIds.ts');
  const src = readFileSync(tabSlotIdsPath, 'utf8');
  const slotMatch = src.match(/export const TAB_SLOT_IDS = \[([\s\S]*?)\] as const/);
  if (!slotMatch) return new Set();
  const slots = [...slotMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1].toLowerCase());
  const used = new Set([
    'tabs.nomadnetwork',
    'tabs.contacts',
    'tabs.peers',
    'tabs.repeaters',
    'tabs.rooms',
    'tabs.network',
  ]);
  for (const slot of slots) {
    const key = `tabs.${slot}`;
    if (enKeys.has(key)) used.add(key);
  }
  return used;
}

/**
 * @param {string} srcRoot Defaults to repo src/
 * @param {string} enFile Defaults to en/translation.json
 */
export function collectUsedI18nKeys(
  srcRoot = join(__dirname, '../src'),
  enFile = join(__dirname, '../src/renderer/locales/en/translation.json'),
) {
  const enFlat = flatten(JSON.parse(readFileSync(enFile, 'utf8')));
  const enKeys = new Set(Object.keys(enFlat));
  const registeredPrefixes = new Set(DYNAMIC_T_PREFIXES.map((e) => e.prefix));

  const usedStatic = new Set();
  const usedLiteralRef = new Set();
  const activeDynamicPrefixes = new Set();
  const unregisteredDynamicSites = [];

  const everyKeyHasDot = [...enKeys].every((k) => k.includes('.'));

  for (const file of collectSourceFiles(srcRoot)) {
    const src = readFileSync(file, 'utf8');
    const lines = src.split('\n');
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      const hasQuote = line.includes("'") || line.includes('"');
      const hasTick = line.includes('`');
      if (!hasQuote && !hasTick) continue;
      if (line.includes('i18n-ok') && I18N_OK_RE.test(line)) continue;
      if (line.includes('t(')) {
        if (hasQuote) {
          for (const m of line.matchAll(T_STATIC_RE)) usedStatic.add(m[1]);
          if (line.includes('asAppTranslationKey')) {
            for (const m of line.matchAll(T_STATIC_WRAPPED_RE)) usedStatic.add(m[1]);
          }
        }
        if (hasTick && line.includes('${')) {
          for (const m of line.matchAll(T_TEMPLATE_RE)) {
            const combined = `${m[1]}${m[2]}`;
            let matched = false;
            for (const prefix of registeredPrefixes) {
              if (combined.startsWith(prefix)) {
                activeDynamicPrefixes.add(prefix);
                matched = true;
              }
            }
            if (!matched) {
              unregisteredDynamicSites.push({ file, line: idx + 1, combined });
            }
          }
          if (line.includes('asAppTranslationKey')) {
            for (const m of line.matchAll(T_TEMPLATE_WRAPPED_RE)) {
              const combined = `${m[1]}${m[2]}`;
              let matched = false;
              for (const prefix of registeredPrefixes) {
                if (combined.startsWith(prefix)) {
                  activeDynamicPrefixes.add(prefix);
                  matched = true;
                }
              }
              if (!matched) {
                unregisteredDynamicSites.push({ file, line: idx + 1, combined });
              }
            }
          }
        }
      }
      if (hasQuote && (!everyKeyHasDot || line.includes('.'))) {
        for (const m of line.matchAll(QUOTED_LITERAL_RE)) {
          if (enKeys.has(m[1])) usedLiteralRef.add(m[1]);
        }
      }
    }
  }

  for (const key of collectDynamicTabKeys(enKeys)) {
    usedLiteralRef.add(key);
  }

  const usedDynamic = new Set();
  for (const entry of DYNAMIC_T_PREFIXES) {
    if (!entry.alwaysActive && !activeDynamicPrefixes.has(entry.prefix)) continue;
    for (const key of enKeys) {
      if (!key.startsWith(entry.prefix)) continue;
      if (entry.leafKeys) {
        usedDynamic.add(key);
        continue;
      }
      const rest = key.slice(entry.prefix.length);
      const dot = rest.indexOf('.');
      if (dot <= 0) continue;
      const suffix = rest.slice(dot + 1);
      if (entry.suffixes?.includes(suffix)) usedDynamic.add(key);
    }
  }

  const used = new Set([...usedStatic, ...usedDynamic, ...usedLiteralRef]);

  /** i18next plural suffixes when the base key is referenced */
  for (const key of [...usedStatic, ...usedLiteralRef]) {
    for (const pluralSuffix of ['_one', '_other', '_zero', '_two', '_few', '_many']) {
      const pluralKey = `${key}${pluralSuffix}`;
      if (enKeys.has(pluralKey)) used.add(pluralKey);
    }
  }

  const unused = [...enKeys].filter((k) => !used.has(k)).sort((a, b) => a.localeCompare(b));
  return {
    enKeys,
    usedStatic,
    usedLiteralRef,
    usedDynamic,
    activeDynamicPrefixes: [...activeDynamicPrefixes],
    unregisteredDynamicSites,
    unused,
  };
}

/**
 * Remove flat keys from nested locale object (mutates copy).
 *
 * @param {Record<string, unknown>} obj
 * @param {Set<string>} flatKeysToRemove
 * @param {string} [prefix]
 */
export function pruneNestedLocale(obj, flatKeysToRemove, prefix = '') {
  for (const key of Object.keys(obj)) {
    const flatKey = prefix ? `${prefix}.${key}` : key;
    const val = obj[key];
    if (typeof val === 'object' && val !== null) {
      pruneNestedLocale(/** @type {Record<string, unknown>} */ (val), flatKeysToRemove, flatKey);
      if (Object.keys(/** @type {Record<string, unknown>} */ (val)).length === 0) {
        Reflect.deleteProperty(obj, key);
      }
    } else if (flatKeysToRemove.has(flatKey)) {
      Reflect.deleteProperty(obj, key);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { unused, unregisteredDynamicSites, activeDynamicPrefixes } = collectUsedI18nKeys();
  console.log(`Active dynamic prefixes: ${activeDynamicPrefixes.join(', ') || '(none)'}`);
  console.log(`Unused keys: ${unused.length}`);
  if (unregisteredDynamicSites.length > 0) {
    console.warn(`Unregistered dynamic t() sites: ${unregisteredDynamicSites.length}`);
    for (const site of unregisteredDynamicSites.slice(0, 10)) {
      console.warn(`  ${site.file}:${site.line} → ${site.combined}`);
    }
  }
  for (const key of unused) console.log(key);
}
