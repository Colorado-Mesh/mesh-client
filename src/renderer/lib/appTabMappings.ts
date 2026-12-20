import { asAppTranslationKey } from './i18nKeys';
import type { ProtocolCapabilities } from './radio/BaseRadioProvider';
import { TAB_SLOT_IDS, type TabIconSlotId } from './tabSlotIds';
import type { Translate } from './translateTypes';
import type { MeshProtocol } from './types';

export const CHAT_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Chat');
export const FRIENDS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Friends');
export const INCIDENT_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Incident');
export const GAMES_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Games');
export const RRC_PANEL_INDEX = TAB_SLOT_IDS.indexOf('RRC');
export const RRC_HUB_PANEL_INDEX = TAB_SLOT_IDS.indexOf('RrcHub');
export const REMOTE_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Remote');
export const NOMAD_NETWORK_PANEL_INDEX = TAB_SLOT_IDS.indexOf('NomadNetwork');
export const RNGIT_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Rngit');
export const RNGIT_HOST_PANEL_INDEX = TAB_SLOT_IDS.indexOf('RngitHost');
export const TOPOLOGY_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Topology');
export const NODES_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Nodes');
export const MAP_TAB_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Map');
export const ROOMS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Rooms');
export const ROOM_SERVERS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('RoomServers');
export const RADIO_TAB_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Radio');
export const MODULES_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Modules');
export const ADMIN_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Admin');
export const TELEMETRY_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Telemetry');
export const SECURITY_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Security');
export const TAK_PANEL_INDEX = TAB_SLOT_IDS.indexOf('TAK');
export const APP_PANEL_INDEX = TAB_SLOT_IDS.indexOf('App');
export const DIAGNOSTICS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Diagnostics');
export const STATS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Stats');
export const SNIFFER_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Sniffer');
export const RF_PANEL_INDEX = TAB_SLOT_IDS.indexOf('RF');
export const GRAPH_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Graph');
export const SCHEDULED_BROADCASTS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('ScheduledBroadcasts');
export const TEAM_CONTACTS_PANEL_INDEX = TAB_SLOT_IDS.indexOf('TeamContacts');
export const TEAM_ROSTER_PANEL_INDEX = TAB_SLOT_IDS.indexOf('TeamRoster');
export const TERMINAL_PANEL_INDEX = TAB_SLOT_IDS.indexOf('Terminal');
export const CHANNEL_DATA_PANEL_INDEX = TAB_SLOT_IDS.indexOf('ChannelData');

export type TabCapabilityRequirement =
  keyof ProtocolCapabilities | { or: (keyof ProtocolCapabilities)[] };

/** Parallel to `TAB_SLOT_IDS`; `undefined` = always visible. */
export const TAB_CAPABILITY_REQUIREMENTS: (TabCapabilityRequirement | undefined)[] = [
  undefined, // Connection
  undefined, // Chat
  undefined, // Friends
  'hasLrgpGames', // Games
  'hasRrcPanel', // RRC Chat
  'hasRrcHubPanel', // RRC Hub
  'hasNomadNetworkPanel', // Nomad Network
  'hasRngit', // rngit Repositories
  'hasRngit', // rngit Hosting
  'hasReticulumRemotePanel', // Remote
  undefined, // Nodes/Contacts
  { or: ['hasFullPositionConfig', 'nodeListTabUsesContactsLabel', 'hasReticulumDiscoveryMap'] }, // Map
  {
    or: [
      'hasChannelConfig',
      'hasReticulumNetworkPanel',
      'hasJsonRadioConfigImport',
      'hasMeshcomDeviceCommands',
    ],
  }, // Radio
  { or: ['modulesTabUsesRepeatersLabel', 'hasChannelConfig'] }, // Modules or Repeaters
  { or: ['hasSecurityPanel', 'hasReticulumAdminPanel'] }, // Admin
  'hasRoomServersPanel', // Rooms (joined)
  'hasRoomServersPanel', // RoomServers (discovered directory)
  'hasEnvironmentTelemetry', // Telemetry
  'hasSecurityPanel', // Security
  'hasTakPanel', // TAK
  undefined, // Incident (rarely used; keep below day-to-day tabs)
  undefined, // App
  'hasDiagnosticsPanel', // Diagnostics
  'hasRawPacketLog', // Stats
  'hasRawPacketLog', // Sniffer
  'hasRfStats', // RF
  { or: ['hasNeighborInfo', 'nodeListTabUsesContactsLabel'] }, // Graph
  'hasReticulumTopologyPanel', // Topology
  undefined, // ScheduledBroadcasts
  undefined, // TeamContacts
  undefined, // TeamRoster
  'hasCompanionCli', // Terminal
  'hasChannelData', // ChannelData
];

function tabVisible(
  capabilities: ProtocolCapabilities,
  requirement: TabCapabilityRequirement,
): boolean {
  if (typeof requirement === 'object') {
    return requirement.or.some((key) => capabilities[key]);
  }
  return Boolean(capabilities[requirement]);
}

function tabLabelKey(capabilities: ProtocolCapabilities, panelIndex: number): `tabs.${string}` {
  if (panelIndex === NOMAD_NETWORK_PANEL_INDEX) return 'tabs.nomadnetwork';
  if (panelIndex === RRC_HUB_PANEL_INDEX) return 'tabs.rrcHub';
  if (panelIndex === RNGIT_HOST_PANEL_INDEX) return 'tabs.rngitHost';
  if (panelIndex === NODES_PANEL_INDEX && capabilities.nodeListTabUsesContactsLabel) {
    return 'tabs.contacts';
  }
  if (panelIndex === NODES_PANEL_INDEX && capabilities.nodeListTabUsesPeersLabel)
    return 'tabs.peers';
  if (panelIndex === MODULES_PANEL_INDEX && capabilities.modulesTabUsesRepeatersLabel) {
    return 'tabs.repeaters';
  }
  if (panelIndex === ROOMS_PANEL_INDEX && capabilities.hasRoomServersPanel) return 'tabs.rooms';
  if (panelIndex === ROOM_SERVERS_PANEL_INDEX && capabilities.hasRoomServersPanel) {
    return 'tabs.roomServers';
  }
  if (panelIndex === RADIO_TAB_PANEL_INDEX && capabilities.hasReticulumNetworkPanel) {
    return 'tabs.network';
  }
  return `tabs.${TAB_SLOT_IDS[panelIndex].toLowerCase()}`;
}

function tabIconSlotId(capabilities: ProtocolCapabilities, panelIndex: number): TabIconSlotId {
  if (panelIndex === MODULES_PANEL_INDEX && capabilities.modulesTabUsesRepeatersLabel) {
    return 'Repeaters';
  }
  return TAB_SLOT_IDS[panelIndex];
}

export interface ProtocolTabMappings {
  displayTabLabels: string[];
  tabSlotIds: TabIconSlotId[];
  tabIndexToPanelIndex: number[];
}

export function computeTabMappings(
  translate: Translate,
  _targetProtocol: MeshProtocol,
  targetCapabilities: ProtocolCapabilities,
): ProtocolTabMappings {
  const filtered: { label: string; slotId: TabIconSlotId; panelIndex: number }[] = [];
  TAB_SLOT_IDS.forEach((_slot, panelIndex) => {
    const requiredCap = TAB_CAPABILITY_REQUIREMENTS[panelIndex];
    if (requiredCap !== undefined && !tabVisible(targetCapabilities, requiredCap)) return;
    filtered.push({
      label: translate(asAppTranslationKey(tabLabelKey(targetCapabilities, panelIndex))),
      slotId: tabIconSlotId(targetCapabilities, panelIndex),
      panelIndex,
    });
  });
  return {
    displayTabLabels: filtered.map((row) => row.label),
    tabSlotIds: filtered.map((row) => row.slotId),
    tabIndexToPanelIndex: filtered.map((row) => row.panelIndex),
  };
}

export function findFilteredTabIndexForPanel(
  tabs: ProtocolTabMappings,
  panelIndex: number,
): number {
  return tabs.tabIndexToPanelIndex.indexOf(panelIndex);
}

export function resolveSavedTabOnProtocolSwitch(
  tabs: ProtocolTabMappings,
  savedPanel: number | null,
  savedTab: number,
): number {
  if (savedPanel != null) {
    const foundFilteredIndex = findFilteredTabIndexForPanel(tabs, savedPanel);
    if (foundFilteredIndex !== -1 && foundFilteredIndex < tabs.displayTabLabels.length) {
      return foundFilteredIndex;
    }
  }
  return savedTab < tabs.displayTabLabels.length ? savedTab : 0;
}
