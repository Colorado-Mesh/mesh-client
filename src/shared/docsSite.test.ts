// @vitest-environment node
import { existsSync, readFileSync } from 'fs';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

import { docsSitePageToRepoPath, markdownHeadingAnchors } from './docLinks';
import {
  DOCS_MARKDOWN_RAW_BASE,
  docsMarkdownRawUrl,
  troubleshootingMarkdownRawUrl,
} from './docsMarkdownRaw';
import {
  AI_CATCH_UP_DOCS_URL,
  CHAT_DOCS_URL,
  CHAT_REACH_CHECK_DOCS_URL,
  DIAGNOSTICS_DOCS_URL,
  DIAGNOSTICS_GRAPH_DOCS_URL,
  DIAGNOSTICS_RF_DOCS_URL,
  DIAGNOSTICS_SNIFFER_DOCS_URL,
  DIAGNOSTICS_STATS_DOCS_URL,
  DOCS_SITE_URL,
  docsSitePageUrl,
  FIRMWARE_DOCS_URL,
  INCIDENT_DOCS_URL,
  KEY_BACKUP_DOCS_URL,
  LETSMESH_MQTT_AUTH_DOCS_URL,
  LOCAL_API_DOCS_URL,
  LOCALIZATION_DOCS_URL,
  LOG_ANALYSIS_DOCS_URL,
  MAPS_DOCS_URL,
  MESHCOM_DOCS_URL,
  MESHCORE_COMPANION_CLI_DOCS_URL,
  MESHCORE_CONTACTS_DOCS_URL,
  MESHCORE_DOCS_URL,
  MESHCORE_RADIO_DOCS_URL,
  MESHCORE_REPEATERS_DOCS_URL,
  MESHCORE_ROOMS_DOCS_URL,
  MESHCORE_SECURITY_DOCS_URL,
  MESHTASTIC_ADMIN_DOCS_URL,
  MESHTASTIC_DOCS_URL,
  MESHTASTIC_MODULES_DOCS_URL,
  MESHTASTIC_NODES_DOCS_URL,
  MESHTASTIC_RADIO_DOCS_URL,
  MESHTASTIC_SECURITY_DOCS_URL,
  MESHTASTIC_TELEMETRY_DOCS_URL,
  NOTIFICATION_SOUNDS_DOCS_URL,
  panelDocsUrl,
  RETICULUM_ADMIN_DOCS_URL,
  RETICULUM_DOCS_URL,
  RETICULUM_GAMES_DOCS_URL,
  RETICULUM_INTERFACE_DOCS_URL,
  RETICULUM_NETWORK_DOCS_URL,
  RETICULUM_NOMAD_DOCS_URL,
  RETICULUM_REMOTE_DOCS_URL,
  RETICULUM_RNGIT_HOSTING_DOCS_URL,
  RETICULUM_RNGIT_REPOS_DOCS_URL,
  RETICULUM_RRC_DOCS_URL,
  RETICULUM_RRC_HUB_DOCS_URL,
  RETICULUM_TOPOLOGY_DOCS_URL,
  SCHEDULED_BROADCASTS_DOCS_URL,
  SETTINGS_APP_TAB_DOCS_URL,
  SETTINGS_DATA_DOCS_URL,
  SETTINGS_DOCS_URL,
  TAK_DOCS_URL,
  TEAM_ROSTER_DOCS_URL,
  TROUBLESHOOTING_PAGE_BY_PROTOCOL,
  troubleshootingDocsUrl,
} from './docsSite';
import { REGISTERED_MESH_PROTOCOLS } from './meshProtocol';
import { resolveUnderRoot } from './pathUnderRoot';

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const REGISTERED_DOCS_URLS: readonly (readonly [string, string | undefined, string])[] = [
  ['ai-catch-up', undefined, AI_CATCH_UP_DOCS_URL],
  ['chat', undefined, CHAT_DOCS_URL],
  ['chat', 'reach-check-meshcore', CHAT_REACH_CHECK_DOCS_URL],
  ['diagnostics', undefined, DIAGNOSTICS_DOCS_URL],
  ['diagnostics', '14-rf-histograms-panel', DIAGNOSTICS_RF_DOCS_URL],
  ['diagnostics', '15-peer-graph-panel', DIAGNOSTICS_GRAPH_DOCS_URL],
  ['diagnostics', '16-stats-panel-packet-distribution', DIAGNOSTICS_STATS_DOCS_URL],
  ['diagnostics', '17-sniffer-raw-packet-log', DIAGNOSTICS_SNIFFER_DOCS_URL],
  ['firmware', undefined, FIRMWARE_DOCS_URL],
  ['emcomm', 'incident-tab', INCIDENT_DOCS_URL],
  ['key-backup-and-crypto', undefined, KEY_BACKUP_DOCS_URL],
  ['letsmesh-mqtt-auth', undefined, LETSMESH_MQTT_AUTH_DOCS_URL],
  ['development/local-api', undefined, LOCAL_API_DOCS_URL],
  ['localization', undefined, LOCALIZATION_DOCS_URL],
  ['log-analysis', undefined, LOG_ANALYSIS_DOCS_URL],
  ['maps', undefined, MAPS_DOCS_URL],
  ['development/meshcom', undefined, MESHCOM_DOCS_URL],
  ['development/meshcore-companion-cli', undefined, MESHCORE_COMPANION_CLI_DOCS_URL],
  ['meshcore', 'contacts', MESHCORE_CONTACTS_DOCS_URL],
  ['meshcore', undefined, MESHCORE_DOCS_URL],
  ['meshcore', 'channels', MESHCORE_RADIO_DOCS_URL],
  ['meshcore', 'repeaters', MESHCORE_REPEATERS_DOCS_URL],
  ['meshcore', 'rooms-bbs', MESHCORE_ROOMS_DOCS_URL],
  ['meshcore', 'security', MESHCORE_SECURITY_DOCS_URL],
  ['meshtastic', undefined, MESHTASTIC_DOCS_URL],
  ['meshtastic', 'admin', MESHTASTIC_ADMIN_DOCS_URL],
  ['meshtastic', 'modules', MESHTASTIC_MODULES_DOCS_URL],
  ['meshtastic', 'nodes', MESHTASTIC_NODES_DOCS_URL],
  ['meshtastic', 'channels', MESHTASTIC_RADIO_DOCS_URL],
  ['meshtastic', 'security-tab', MESHTASTIC_SECURITY_DOCS_URL],
  ['meshtastic-telemetry-local-client', undefined, MESHTASTIC_TELEMETRY_DOCS_URL],
  ['notification-sounds', undefined, NOTIFICATION_SOUNDS_DOCS_URL],
  ['reticulum', 'admin-rnode-flasher', RETICULUM_ADMIN_DOCS_URL],
  ['reticulum', undefined, RETICULUM_DOCS_URL],
  ['reticulum', 'games', RETICULUM_GAMES_DOCS_URL],
  ['reticulum', 'interface-management-connection-tab', RETICULUM_INTERFACE_DOCS_URL],
  ['reticulum', 'network-tab', RETICULUM_NETWORK_DOCS_URL],
  ['reticulum', 'nomad-network-hosting', RETICULUM_NOMAD_DOCS_URL],
  ['rngit-repositories', undefined, RETICULUM_RNGIT_REPOS_DOCS_URL],
  ['rngit-hosting', undefined, RETICULUM_RNGIT_HOSTING_DOCS_URL],
  ['reticulum', 'remote-rnsh--rncp', RETICULUM_REMOTE_DOCS_URL],
  ['reticulum', 'rrc-reticulum-relay-chat', RETICULUM_RRC_DOCS_URL],
  ['reticulum', 'rrc-hub', RETICULUM_RRC_HUB_DOCS_URL],
  ['reticulum', 'peers-and-topology', RETICULUM_TOPOLOGY_DOCS_URL],
  ['scheduled-broadcasts', undefined, SCHEDULED_BROADCASTS_DOCS_URL],
  ['settings', 'app-tab-groups', SETTINGS_APP_TAB_DOCS_URL],
  ['settings', 'data-and-storage', SETTINGS_DATA_DOCS_URL],
  ['settings', undefined, SETTINGS_DOCS_URL],
  ['tak', undefined, TAK_DOCS_URL],
  ['development/team-roster', undefined, TEAM_ROSTER_DOCS_URL],
];

describe('docsSitePageUrl', () => {
  it('builds MkDocs directory URLs with optional anchors', () => {
    expect(docsSitePageUrl('index')).toBe(DOCS_SITE_URL);
    expect(docsSitePageUrl('diagnostics')).toBe(
      'https://colorado-mesh.github.io/mesh-client/diagnostics/',
    );
    expect(docsSitePageUrl('troubleshooting', 'reporting-bugs')).toBe(
      'https://colorado-mesh.github.io/mesh-client/troubleshooting/#reporting-bugs',
    );
    expect(DIAGNOSTICS_DOCS_URL).toBe(docsSitePageUrl('diagnostics'));
    expect(MESHCORE_ROOMS_DOCS_URL).toBe(docsSitePageUrl('meshcore', 'rooms-bbs'));
    expect(LETSMESH_MQTT_AUTH_DOCS_URL).toBe(docsSitePageUrl('letsmesh-mqtt-auth'));
  });

  it.each(REGISTERED_DOCS_URLS)(
    '%s%s maps to an existing page and heading',
    (page, anchor, url) => {
      expect(url).toBe(docsSitePageUrl(page, anchor));
      const repoPath = docsSitePageToRepoPath(page);
      const filePath = resolveUnderRoot(repoRoot, repoPath);
      expect(existsSync(filePath)).toBe(true);
      if (anchor !== undefined) {
        expect(markdownHeadingAnchors(readFileSync(filePath, 'utf8')).has(anchor)).toBe(true);
      }
    },
  );
});

describe('panelDocsUrl', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('%s gets a registered panel guide', (protocol) => {
    for (const surface of ['nodes', 'radio', 'modules', 'admin', 'telemetry'] as const) {
      expect(
        REGISTERED_DOCS_URLS.some(([, , url]) => url === panelDocsUrl(surface, protocol)),
      ).toBe(true);
    }
  });
});

describe('troubleshootingDocsUrl', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('%s links to an existing troubleshooting page', (protocol) => {
    const page = TROUBLESHOOTING_PAGE_BY_PROTOCOL[protocol];
    expect(troubleshootingDocsUrl(protocol)).toBe(`${DOCS_SITE_URL}${page}/`);
    expect(existsSync(resolveUnderRoot(repoRoot, docsSitePageToRepoPath(page)))).toBe(true);
  });
});

describe('docs markdown raw URLs', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('%s raw markdown maps to the same page file', (protocol) => {
    const page = TROUBLESHOOTING_PAGE_BY_PROTOCOL[protocol];
    expect(troubleshootingMarkdownRawUrl(protocol)).toBe(`${DOCS_MARKDOWN_RAW_BASE}/${page}.md`);
    expect(docsMarkdownRawUrl(page)).toBe(troubleshootingMarkdownRawUrl(protocol));
    expect(existsSync(resolveUnderRoot(repoRoot, docsSitePageToRepoPath(page)))).toBe(true);
  });

  it('rejects unsafe page ids', () => {
    expect(() => docsMarkdownRawUrl('../secrets')).toThrow('Invalid docs page id');
    expect(() => docsMarkdownRawUrl('a/b')).toThrow('Invalid docs page id');
  });
});
