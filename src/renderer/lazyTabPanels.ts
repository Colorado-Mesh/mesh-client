import { lazy } from 'react';

const loadAppPanel = () => import('./components/AppPanel');

/** Warm the AppPanel chunk in the background so clicking App renders without Suspense skeleton hang. */
export function preloadAppPanel(): Promise<unknown> {
  return loadAppPanel();
}

export const AdminPanel = lazy(() => import('./components/AdminPanel'));
export const AppPanel = lazy(loadAppPanel);
export const TakServerPanel = lazy(() => import('./components/TakServerPanel'));
export const DiagnosticsPanel = lazy(() => import('./components/DiagnosticsPanel'));
export const MapPanel = lazy(() => import('./components/MapPanel'));
export const ModulePanel = lazy(() => import('./components/ModulePanel'));
export const RadioPanel = lazy(() => import('./components/RadioPanel'));
export const ReticulumNetworkPanel = lazy(() => import('./components/ReticulumNetworkPanel'));
export const ReticulumAdminPanel = lazy(() => import('./components/ReticulumAdminPanel'));
export const NomadNetworkPanel = lazy(() => import('./components/NomadNetworkPanel'));
export const RngitPanel = lazy(() => import('./components/rngit/RngitPanel'));
export const RngitHostPanel = lazy(() => import('./components/rngit/RngitHostPanel'));
export const GamesPanel = lazy(() => import('./components/GamesPanel'));
export const IncidentPanel = lazy(() => import('./components/incident/IncidentPanel'));
export const ScheduledBroadcastsPanel = lazy(
  () => import('./components/scheduledBroadcasts/ScheduledBroadcastsPanel'),
);
export const TeamContactsPanel = lazy(() => import('./components/teamRoster/TeamContactsPanel'));
export const TeamRosterPanel = lazy(() => import('./components/teamRoster/TeamRosterPanel'));
export const RrcPanel = lazy(() => import('./components/satellite/RrcPanelSatellite'));
export const RrcHubPanel = lazy(() => import('./components/RrcHubPanel'));
export const ReticulumRemotePanel = lazy(() => import('./components/ReticulumRemotePanel'));
export const ReticulumPeerListPanel = lazy(() => import('./components/ReticulumPeerListPanel'));
export const RepeatersPanel = lazy(() => import('./components/RepeatersPanel'));
export const RoomsPanel = lazy(() => import('./components/satellite/RoomsPanelSatellite'));
export const RoomServersPanel = lazy(() => import('./components/RoomServersPanel'));
export const FriendsPanel = lazy(() => import('./components/FriendsPanel'));
export const SecurityPanel = lazy(() => import('./components/SecurityPanel'));
export const TelemetryPanel = lazy(() => import('./components/TelemetryPanel'));
export const PacketDistributionPanel = lazy(() => import('./components/PacketDistributionPanel'));
export const ChannelUtilizationChart = lazy(() => import('./components/ChannelUtilizationChart'));
export const MessageStatsCharts = lazy(() => import('./components/charts/MessageStatsCharts'));
/** Sniffer tab in the UI (keyboard help: Packet Sniffer). */
export const RawPacketLogPanel = lazy(() => import('./components/RawPacketLogPanel'));
export const MeshcoreChannelDataPanel = lazy(() => import('./components/MeshcoreChannelDataPanel'));
export const RFHistogramsPanel = lazy(() => import('./components/RFHistogramsPanel'));
export const PeerGraphPanel = lazy(() => import('./components/PeerGraphPanel'));
export const ReticulumTopologyPanel = lazy(() => import('./components/ReticulumTopologyPanel'));
export const ReticulumMapPanel = lazy(() => import('./components/satellite/ReticulumMapSatellite'));
