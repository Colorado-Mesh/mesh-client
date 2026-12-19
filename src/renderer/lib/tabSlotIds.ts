/** Stable English tab slot ids (icons, shortcuts, chat badge) — not for display. */
export const TAB_SLOT_IDS = [
  'Connection',
  'Chat',
  'Friends',
  'Games',
  'RRC',
  'RrcHub',
  'NomadNetwork',
  'Rngit',
  'RngitHost',
  'Remote',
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
  'Incident',
  'App',
  'Diagnostics',
  'Stats',
  'Sniffer',
  'RF',
  'Graph',
  'Topology',
  'ScheduledBroadcasts',
  'TeamContacts',
  'TeamRoster',
  'Terminal',
  'ChannelData',
] as const;

export type TabSlotId = (typeof TAB_SLOT_IDS)[number];

/** Icon slot ids including capability-driven aliases (Contacts, Repeaters). */
export type TabIconSlotId = TabSlotId | 'Contacts' | 'Repeaters';
