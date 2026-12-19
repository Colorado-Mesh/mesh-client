import {
  Blocks,
  ChartBar,
  ChartPie,
  Code,
  Crosshair,
  FileChartColumn,
  Gamepad2,
  GitBranch,
  Globe,
  Hash,
  Heart,
  House,
  Link2,
  Lock,
  MapPin,
  Megaphone,
  MessageCircle,
  Network,
  Radio,
  Server,
  Settings,
  Shield,
  Siren,
  Terminal,
  Users,
  Wifi,
  Wrench,
} from 'lucide-react-motion';

import { ICON_LG, ICON_MD } from '@/renderer/lib/icons/iconClass';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import type { NavSectionId } from '@/renderer/lib/navSections';

const TAB_ICON_CLS = ICON_MD;

/** Sidebar / tab navigation icons — use parent-hover inside tab buttons. */
export function TabIcon({ name }: { name: string }) {
  const trigger = useParentIconTrigger();
  const p = { 'aria-hidden': true as const, className: TAB_ICON_CLS, trigger, size: 16 };

  switch (name) {
    case 'Connection':
      return <Link2 {...p} />;
    case 'Chat':
      return <MessageCircle {...p} />;
    case 'Friends':
      return <Heart {...p} />;
    case 'ScheduledBroadcasts':
      return <Megaphone {...p} />;
    case 'Incident':
      return <Siren {...p} />;
    case 'Games':
      return <Gamepad2 {...p} />;
    case 'RRC':
      return <Hash {...p} />;
    case 'RrcHub':
      return <Server {...p} />;
    case 'Remote':
      return <Terminal {...p} />;
    case 'NomadNetwork':
      return <Globe {...p} />;
    case 'Rngit':
      return <GitBranch {...p} />;
    case 'RngitHost':
      return <Server {...p} />;
    case 'Nodes':
    case 'Contacts':
    case 'TeamContacts':
    case 'TeamRoster':
      return <Users {...p} />;
    case 'Radio':
      return <Settings {...p} />;
    case 'Map':
      return <MapPin {...p} />;
    case 'Telemetry':
      return <ChartBar {...p} />;
    case 'Terminal':
      return <Terminal {...p} />;
    case 'Security':
      return <Lock {...p} />;
    case 'App':
      return <Wrench {...p} />;
    case 'Diagnostics':
      return <FileChartColumn {...p} />;
    case 'Modules':
      return <Blocks {...p} />;
    case 'Repeaters':
      return <Radio {...p} />;
    case 'Rooms':
      return <House {...p} />;
    case 'RoomServers':
      return <Server {...p} />;
    case 'TAK':
      return <Crosshair {...p} />;
    case 'Stats':
      return <ChartPie {...p} />;
    case 'Sniffer':
      return <Code {...p} />;
    case 'ChannelData':
      return <ChartBar {...p} />;
    case 'RF':
      return <Wifi {...p} />;
    case 'Graph':
      return <GitBranch {...p} />;
    case 'Topology':
      return <Network {...p} />;
    case 'Admin':
      return <Shield {...p} />;
    default:
      return null;
  }
}

/** App rail section icons (20px); use parent-hover inside rail buttons. */
export function NavSectionIcon({ id }: { id: NavSectionId }) {
  const trigger = useParentIconTrigger();
  const p = { 'aria-hidden': true as const, className: ICON_LG, trigger, size: 20 };

  switch (id) {
    case 'chat':
      return <MessageCircle {...p} />;
    case 'network':
      return <Network {...p} />;
    case 'map':
      return <MapPin {...p} />;
    case 'rrc':
      return <Hash {...p} />;
    case 'nomad':
      return <Globe {...p} />;
    case 'git':
      return <GitBranch {...p} />;
    case 'monitor':
      return <FileChartColumn {...p} />;
    case 'device':
      return <Link2 {...p} />;
    case 'incident':
      return <Siren {...p} />;
    case 'app':
      return <Wrench {...p} />;
  }
}
