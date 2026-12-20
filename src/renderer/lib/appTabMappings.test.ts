import { describe, expect, it } from 'vitest';

import {
  computeTabMappings,
  findFilteredTabIndexForPanel,
  INCIDENT_PANEL_INDEX,
  NODES_PANEL_INDEX,
  RADIO_TAB_PANEL_INDEX,
  TAB_CAPABILITY_REQUIREMENTS,
} from './appTabMappings';
import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from './radio/BaseRadioProvider';
import { TAB_SLOT_IDS } from './tabSlotIds';
import type { Translate } from './translateTypes';

const identityT = ((key: string) => key) as unknown as Translate;

describe('computeTabMappings', () => {
  it('keeps TAB_CAPABILITY_REQUIREMENTS parallel to TAB_SLOT_IDS', () => {
    expect(TAB_CAPABILITY_REQUIREMENTS).toHaveLength(TAB_SLOT_IDS.length);
  });

  it.each([
    ['meshtastic', MESHTASTIC_CAPABILITIES],
    ['meshcore', MESHCORE_CAPABILITIES],
    ['reticulum', RETICULUM_CAPABILITIES],
  ] as const)('shows Incident tab just before App for %s', (protocol, caps) => {
    const tabs = computeTabMappings(identityT, protocol, caps);
    expect(INCIDENT_PANEL_INDEX).toBe(TAB_SLOT_IDS.indexOf('App') - 1);
    expect(TAB_CAPABILITY_REQUIREMENTS[INCIDENT_PANEL_INDEX]).toBeUndefined();
    const incidentTab = findFilteredTabIndexForPanel(tabs, INCIDENT_PANEL_INDEX);
    const appTab = findFilteredTabIndexForPanel(tabs, TAB_SLOT_IDS.indexOf('App'));
    expect(incidentTab).toBe(appTab - 1);
    expect(tabs.displayTabLabels[incidentTab]).toBe('tabs.incident');
    expect(tabs.tabSlotIds[incidentTab]).toBe('Incident');
  });

  it('shows Map tab for Reticulum via hasReticulumDiscoveryMap', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const mapPanelIndex = TAB_SLOT_IDS.indexOf('Map');
    expect(RETICULUM_CAPABILITIES.hasReticulumDiscoveryMap).toBe(true);
    expect(tabs.tabIndexToPanelIndex).toContain(mapPanelIndex);
  });

  it('shows Radio tab but not Graph for Reticulum', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const radioPanelIndex = TAB_SLOT_IDS.indexOf('Radio');
    const graphPanelIndex = TAB_SLOT_IDS.indexOf('Graph');
    expect(RETICULUM_CAPABILITIES.hasReticulumNetworkPanel).toBe(true);
    expect(RETICULUM_CAPABILITIES.hasNeighborInfo).toBe(false);
    expect(tabs.tabIndexToPanelIndex).toContain(radioPanelIndex);
    expect(tabs.tabIndexToPanelIndex).not.toContain(graphPanelIndex);
  });

  it('shows Diagnostics for Reticulum when native engine is enabled', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const diagnosticsPanelIndex = TAB_SLOT_IDS.indexOf('Diagnostics');
    expect(RETICULUM_CAPABILITIES.hasDiagnosticsPanel).toBe(true);
    expect(tabs.tabIndexToPanelIndex).toContain(diagnosticsPanelIndex);
  });

  it('shows Admin tab for Reticulum', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const adminPanelIndex = TAB_SLOT_IDS.indexOf('Admin');
    expect(RETICULUM_CAPABILITIES.hasReticulumAdminPanel).toBe(true);
    expect(tabs.tabIndexToPanelIndex).toContain(adminPanelIndex);
  });

  it('uses Peers tab label for Reticulum nodes slot', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const nodesPanelIndex = TAB_SLOT_IDS.indexOf('Nodes');
    const nodesTabIndex = tabs.tabIndexToPanelIndex.indexOf(nodesPanelIndex);
    expect(nodesTabIndex).toBeGreaterThanOrEqual(0);
    expect(tabs.displayTabLabels[nodesTabIndex]).toBe('tabs.peers');
  });

  it('shows Topology tab for Reticulum only', () => {
    const reticulumTabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const meshtasticTabs = computeTabMappings(identityT, 'meshtastic', MESHTASTIC_CAPABILITIES);
    const topologyPanelIndex = TAB_SLOT_IDS.indexOf('Topology');
    expect(RETICULUM_CAPABILITIES.hasReticulumTopologyPanel).toBe(true);
    expect(reticulumTabs.tabIndexToPanelIndex).toContain(topologyPanelIndex);
    expect(meshtasticTabs.tabIndexToPanelIndex).not.toContain(topologyPanelIndex);
  });

  it('maps Nodes panel to Peers tab index, not Nomad Network', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const peersTabIndex = findFilteredTabIndexForPanel(tabs, NODES_PANEL_INDEX);
    const nomadPanelIndex = TAB_SLOT_IDS.indexOf('NomadNetwork');
    const nomadTabIndex = findFilteredTabIndexForPanel(tabs, nomadPanelIndex);
    expect(peersTabIndex).toBeGreaterThanOrEqual(0);
    expect(nomadTabIndex).toBeGreaterThanOrEqual(0);
    expect(peersTabIndex).not.toBe(nomadTabIndex);
    expect(tabs.tabIndexToPanelIndex[peersTabIndex]).toBe(NODES_PANEL_INDEX);
  });

  it('shows Nomad Network tab after Chat for Reticulum only', () => {
    const reticulumTabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const nomadIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(
      TAB_SLOT_IDS.indexOf('NomadNetwork'),
    );
    const chatIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('Chat'));
    expect(nomadIndex).toBeGreaterThan(chatIndex);
    expect(reticulumTabs.displayTabLabels[nomadIndex]).toBe('tabs.nomadnetwork');

    const meshtasticTabs = computeTabMappings(identityT, 'meshtastic', MESHTASTIC_CAPABILITIES);
    expect(meshtasticTabs.tabIndexToPanelIndex).not.toContain(TAB_SLOT_IDS.indexOf('NomadNetwork'));
  });

  it('shows RRC Chat and RRC Hub after Chat and before Nomad for Reticulum only', () => {
    const reticulumTabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const rrcIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('RRC'));
    const rrcHubIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('RrcHub'));
    const chatIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('Chat'));
    const nomadIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(
      TAB_SLOT_IDS.indexOf('NomadNetwork'),
    );
    expect(rrcIndex).toBeGreaterThan(chatIndex);
    expect(rrcHubIndex).toBeGreaterThan(rrcIndex);
    expect(nomadIndex).toBeGreaterThan(rrcHubIndex);
    expect(reticulumTabs.displayTabLabels[rrcIndex]).toBe('tabs.rrc');
    expect(reticulumTabs.displayTabLabels[rrcHubIndex]).toBe('tabs.rrcHub');

    const meshtasticTabs = computeTabMappings(identityT, 'meshtastic', MESHTASTIC_CAPABILITIES);
    expect(meshtasticTabs.tabIndexToPanelIndex).not.toContain(TAB_SLOT_IDS.indexOf('RRC'));
    expect(meshtasticTabs.tabIndexToPanelIndex).not.toContain(TAB_SLOT_IDS.indexOf('RrcHub'));
  });

  it('shows Games tab after Chat and before RRC for Reticulum only', () => {
    const reticulumTabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const gamesIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('Games'));
    const chatIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('Chat'));
    const rrcIndex = reticulumTabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('RRC'));
    expect(RETICULUM_CAPABILITIES.hasLrgpGames).toBe(true);
    expect(gamesIndex).toBeGreaterThan(chatIndex);
    expect(rrcIndex).toBeGreaterThan(gamesIndex);
    expect(reticulumTabs.displayTabLabels[gamesIndex]).toBe('tabs.games');

    const meshtasticTabs = computeTabMappings(identityT, 'meshtastic', MESHTASTIC_CAPABILITIES);
    const meshcoreTabs = computeTabMappings(identityT, 'meshcore', MESHCORE_CAPABILITIES);
    expect(meshtasticTabs.tabIndexToPanelIndex).not.toContain(TAB_SLOT_IDS.indexOf('Games'));
    expect(meshcoreTabs.tabIndexToPanelIndex).not.toContain(TAB_SLOT_IDS.indexOf('Games'));
  });

  it('omits Reticulum-only panels for MeshCom', () => {
    const tabs = computeTabMappings(identityT, 'meshcom', MESHCOM_CAPABILITIES);
    for (const slot of ['RRC', 'RrcHub', 'Games', 'NomadNetwork', 'Remote'] as const) {
      expect(tabs.tabIndexToPanelIndex).not.toContain(TAB_SLOT_IDS.indexOf(slot));
    }
    expect(MESHCOM_CAPABILITIES.hasRrcPanel).toBe(false);
    expect(MESHCOM_CAPABILITIES.hasRrcHubPanel).toBe(false);
    expect(MESHCOM_CAPABILITIES.hasLrgpGames).toBe(false);
    expect(MESHCOM_CAPABILITIES.hasNomadNetworkPanel).toBe(false);
    expect(MESHCOM_CAPABILITIES.hasReticulumPeersList).toBe(false);
  });

  it('shows Stats and Sniffer for MeshCom when raw packet log is enabled', () => {
    const tabs = computeTabMappings(identityT, 'meshcom', MESHCOM_CAPABILITIES);
    expect(MESHCOM_CAPABILITIES.hasRawPacketLog).toBe(true);
    expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf('Stats'));
    expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf('Sniffer'));
  });

  it('shows Radio for MeshCom via hasMeshcomDeviceCommands', () => {
    const tabs = computeTabMappings(identityT, 'meshcom', MESHCOM_CAPABILITIES);
    expect(MESHCOM_CAPABILITIES.hasMeshcomDeviceCommands).toBe(true);
    expect(MESHCOM_CAPABILITIES.hasChannelConfig).toBe(false);
    expect(MESHCOM_CAPABILITIES.hasJsonRadioConfigImport).toBe(false);
    expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf('Radio'));
    expect(
      tabs.displayTabLabels[tabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('Radio'))],
    ).toBe('tabs.radio');
  });

  it('shows the RF histograms tab for MeshCom', () => {
    const tabs = computeTabMappings(identityT, 'meshcom', MESHCOM_CAPABILITIES);
    expect(MESHCOM_CAPABILITIES.hasRfStats).toBe(true);
    expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf('RF'));
  });

  it('shows Meshtastic sidebar panels including Radio, Map, and Modules', () => {
    const tabs = computeTabMappings(identityT, 'meshtastic', MESHTASTIC_CAPABILITIES);
    const expectedSlots: (typeof TAB_SLOT_IDS)[number][] = [
      'Connection',
      'Chat',
      'Nodes',
      'Map',
      'Radio',
      'Modules',
      'Admin',
      'Telemetry',
      'Security',
      'TAK',
      'App',
      'Diagnostics',
      'Stats',
      'Sniffer',
      'RF',
      'Graph',
    ];
    for (const slot of expectedSlots) {
      expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf(slot));
    }
  });

  it.each([
    ['meshtastic', MESHTASTIC_CAPABILITIES],
    ['meshcore', MESHCORE_CAPABILITIES],
    ['reticulum', RETICULUM_CAPABILITIES],
  ] as const)('shows the TAK tab for %s', (protocol, capabilities) => {
    const tabs = computeTabMappings(identityT, protocol, capabilities);
    expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf('TAK'));
  });

  it('uses Network tab label for Reticulum radio slot', () => {
    const tabs = computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES);
    const radioTabIndex = findFilteredTabIndexForPanel(tabs, RADIO_TAB_PANEL_INDEX);
    expect(radioTabIndex).toBeGreaterThanOrEqual(0);
    expect(tabs.displayTabLabels[radioTabIndex]).toBe('tabs.network');
  });

  it('shows MeshCore sidebar panels including Radio, Map, and Repeaters', () => {
    const tabs = computeTabMappings(identityT, 'meshcore', MESHCORE_CAPABILITIES);
    const radioTabIndex = findFilteredTabIndexForPanel(tabs, RADIO_TAB_PANEL_INDEX);
    expect(radioTabIndex).toBeGreaterThanOrEqual(0);
    expect(tabs.displayTabLabels[radioTabIndex]).toBe('tabs.radio');

    const expectedSlots: (typeof TAB_SLOT_IDS)[number][] = [
      'Connection',
      'Chat',
      'Nodes',
      'Map',
      'Radio',
      'Modules',
      'Admin',
      'Rooms',
      'RoomServers',
      'Telemetry',
      'Security',
      'TAK',
      'App',
      'Diagnostics',
      'Stats',
      'Sniffer',
      'RF',
      'Graph',
    ];
    for (const slot of expectedSlots) {
      expect(tabs.tabIndexToPanelIndex).toContain(TAB_SLOT_IDS.indexOf(slot));
    }
    expect(
      tabs.displayTabLabels[tabs.tabIndexToPanelIndex.indexOf(TAB_SLOT_IDS.indexOf('Modules'))],
    ).toBe('tabs.repeaters');
  });
});
