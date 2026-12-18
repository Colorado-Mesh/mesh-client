import type { MeshProtocol } from './meshProtocol';

/** Published MkDocs site (built from `docs/` by `.github/workflows/docs.yml`). */
export const DOCS_SITE_URL = 'https://colorado-mesh.github.io/mesh-client/';

/**
 * URL of a page on the docs site. `page` is the `docs/<page>.md` basename without
 * the extension; `anchor` is the GitHub-style heading slug (without `#`).
 */
export function docsSitePageUrl(page: string, anchor?: string): string {
  const base = page === '' || page === 'index' ? DOCS_SITE_URL : `${DOCS_SITE_URL}${page}/`;
  return anchor ? `${base}#${anchor}` : base;
}

/** Troubleshooting page for each protocol tab's Connection panel "Docs" link. */
export const TROUBLESHOOTING_PAGE_BY_PROTOCOL: Readonly<Record<MeshProtocol, string>> = {
  meshtastic: 'troubleshooting',
  meshcore: 'troubleshooting-meshcore',
  reticulum: 'troubleshooting-reticulum',
  meshcom: 'troubleshooting-meshcom',
};

export function troubleshootingDocsUrl(protocol: MeshProtocol): string {
  return docsSitePageUrl(TROUBLESHOOTING_PAGE_BY_PROTOCOL[protocol]);
}

export const DIAGNOSTICS_DOCS_URL = docsSitePageUrl('diagnostics');
export const DIAGNOSTICS_STATS_DOCS_URL = docsSitePageUrl(
  'diagnostics',
  '16-stats-panel-packet-distribution',
);
export const DIAGNOSTICS_SNIFFER_DOCS_URL = docsSitePageUrl(
  'diagnostics',
  '17-sniffer-raw-packet-log',
);
export const DIAGNOSTICS_RF_DOCS_URL = docsSitePageUrl('diagnostics', '14-rf-histograms-panel');
export const DIAGNOSTICS_GRAPH_DOCS_URL = docsSitePageUrl('diagnostics', '15-peer-graph-panel');
export const CHAT_DOCS_URL = docsSitePageUrl('chat');
export const CHAT_REACH_CHECK_DOCS_URL = docsSitePageUrl('chat', 'reach-check-meshcore');
export const MAPS_DOCS_URL = docsSitePageUrl('maps');
export const WARDRIVE_DOCS_URL = docsSitePageUrl('wardrive');
export const TAK_DOCS_URL = docsSitePageUrl('tak');
export const FIRMWARE_DOCS_URL = docsSitePageUrl('firmware');
export const MESHTASTIC_DOCS_URL = docsSitePageUrl('meshtastic');
export const MESHTASTIC_NODES_DOCS_URL = docsSitePageUrl('meshtastic', 'nodes');
export const MESHTASTIC_RADIO_DOCS_URL = docsSitePageUrl('meshtastic', 'channels');
export const MESHTASTIC_MODULES_DOCS_URL = docsSitePageUrl('meshtastic', 'modules');
export const MESHTASTIC_ADMIN_DOCS_URL = docsSitePageUrl('meshtastic', 'admin');
export const MESHTASTIC_SECURITY_DOCS_URL = docsSitePageUrl('meshtastic', 'security-tab');
export const MESHTASTIC_TELEMETRY_DOCS_URL = docsSitePageUrl('meshtastic-telemetry-local-client');
export const MESHCORE_DOCS_URL = docsSitePageUrl('meshcore');
export const MESHCORE_CONTACTS_DOCS_URL = docsSitePageUrl('meshcore', 'contacts');
export const MESHCORE_RADIO_DOCS_URL = docsSitePageUrl('meshcore', 'channels');
export const MESHCORE_REPEATERS_DOCS_URL = docsSitePageUrl('meshcore', 'repeaters');
export const MESHCORE_SECURITY_DOCS_URL = docsSitePageUrl('meshcore', 'security');
export const MESHCORE_COMPANION_CLI_DOCS_URL = docsSitePageUrl(
  'development/meshcore-companion-cli',
);
/** MeshCore Rooms (BBS) section of the MeshCore user guide. */
export const MESHCORE_ROOMS_DOCS_URL = docsSitePageUrl('meshcore', 'rooms-bbs');
/** MeshCore development guide; the only published MeshCom reference today. */
export const MESHCOM_DOCS_URL = docsSitePageUrl('development/meshcom');
export const RETICULUM_DOCS_URL = docsSitePageUrl('reticulum');
export const RETICULUM_TOPOLOGY_DOCS_URL = docsSitePageUrl('reticulum', 'peers-and-topology');
export const RETICULUM_RRC_DOCS_URL = docsSitePageUrl('reticulum', 'rrc-reticulum-relay-chat');
export const RETICULUM_RRC_HUB_DOCS_URL = docsSitePageUrl('reticulum', 'rrc-hub');
export const RETICULUM_GAMES_DOCS_URL = docsSitePageUrl('reticulum', 'games');
export const RETICULUM_REMOTE_DOCS_URL = docsSitePageUrl('reticulum', 'remote-rnsh--rncp');
export const RETICULUM_NOMAD_DOCS_URL = docsSitePageUrl('reticulum', 'nomad-network-hosting');
export const RETICULUM_RNGIT_REPOS_DOCS_URL = docsSitePageUrl('rngit-repositories');
export const RETICULUM_RNGIT_HOSTING_DOCS_URL = docsSitePageUrl('rngit-hosting');
export const RETICULUM_NETWORK_DOCS_URL = docsSitePageUrl('reticulum', 'network-tab');
export const RETICULUM_ADMIN_DOCS_URL = docsSitePageUrl('reticulum', 'admin-rnode-flasher');
export const RETICULUM_INTERFACE_DOCS_URL = docsSitePageUrl(
  'reticulum',
  'interface-management-connection-tab',
);
export const TEAM_ROSTER_DOCS_URL = docsSitePageUrl('development/team-roster');
export const SCHEDULED_BROADCASTS_DOCS_URL = docsSitePageUrl('scheduled-broadcasts');
export const INCIDENT_DOCS_URL = docsSitePageUrl('emcomm', 'incident-tab');
export const LOG_ANALYSIS_DOCS_URL = docsSitePageUrl('log-analysis');
export const NOTIFICATION_SOUNDS_DOCS_URL = docsSitePageUrl('notification-sounds');
export const LOCALIZATION_DOCS_URL = docsSitePageUrl('localization');
export const KEY_BACKUP_DOCS_URL = docsSitePageUrl('key-backup-and-crypto');
export const SETTINGS_DOCS_URL = docsSitePageUrl('settings');
export const SETTINGS_APP_TAB_DOCS_URL = docsSitePageUrl('settings', 'app-tab-groups');
export const SETTINGS_DATA_DOCS_URL = docsSitePageUrl('settings', 'data-and-storage');
export const LOCAL_API_DOCS_URL = docsSitePageUrl('development/local-api');
/** Catch up / AI conversation summaries (User Guide). */
export const AI_CATCH_UP_DOCS_URL = docsSitePageUrl('ai-catch-up');
/** LetsMesh MQTT JWT / v1_ username auth (Engineering docs). */
export const LETSMESH_MQTT_AUTH_DOCS_URL = docsSitePageUrl('letsmesh-mqtt-auth');

/** Protocol-specific user guide for a panel that exists on every protocol. */
export type PanelDocsSurface = 'nodes' | 'radio' | 'modules' | 'admin' | 'telemetry';

const PANEL_DOCS_BY_PROTOCOL: Record<PanelDocsSurface, Readonly<Record<MeshProtocol, string>>> = {
  nodes: {
    meshtastic: MESHTASTIC_NODES_DOCS_URL,
    meshcore: MESHCORE_CONTACTS_DOCS_URL,
    meshcom: MESHCOM_DOCS_URL,
    reticulum: RETICULUM_TOPOLOGY_DOCS_URL,
  },
  radio: {
    meshtastic: MESHTASTIC_RADIO_DOCS_URL,
    meshcore: MESHCORE_RADIO_DOCS_URL,
    meshcom: MESHCOM_DOCS_URL,
    reticulum: RETICULUM_INTERFACE_DOCS_URL,
  },
  modules: {
    meshtastic: MESHTASTIC_MODULES_DOCS_URL,
    meshcore: MESHCORE_REPEATERS_DOCS_URL,
    meshcom: MESHCOM_DOCS_URL,
    reticulum: RETICULUM_NETWORK_DOCS_URL,
  },
  admin: {
    meshtastic: MESHTASTIC_ADMIN_DOCS_URL,
    meshcore: MESHCORE_SECURITY_DOCS_URL,
    meshcom: MESHCOM_DOCS_URL,
    reticulum: RETICULUM_ADMIN_DOCS_URL,
  },
  telemetry: {
    meshtastic: MESHTASTIC_TELEMETRY_DOCS_URL,
    meshcore: MESHCORE_COMPANION_CLI_DOCS_URL,
    meshcom: MESHCOM_DOCS_URL,
    reticulum: RETICULUM_DOCS_URL,
  },
};

export function panelDocsUrl(surface: PanelDocsSurface, protocol: MeshProtocol): string {
  return PANEL_DOCS_BY_PROTOCOL[surface][protocol];
}

/** Operator guide for a protocol tab, used by Connection's "protocol guide" link. */
export function protocolGuideDocsUrl(protocol: MeshProtocol): string {
  switch (protocol) {
    case 'meshcore':
      return MESHCORE_DOCS_URL;
    case 'reticulum':
      return RETICULUM_DOCS_URL;
    case 'meshcom':
      return MESHCOM_DOCS_URL;
    case 'meshtastic':
      return MESHTASTIC_DOCS_URL;
  }
}
