import type { SettingSearchEntry, SettingsSearchSurface } from '../settingsSearch';

const HOSTING = 'rrcHub.hosting.title';
const GENERAL = 'rrcHub.general.title';
const LIMITS = 'rrcHub.limits.title';
const RESOURCES = 'rrcHub.resources.title';
const ACCESS = 'rrcHub.access.title';

const rrcHubEntries: readonly SettingSearchEntry[] = [
  {
    id: 'rrcHub.hosting.enable',
    slot: 'RrcHub',
    labelKey: 'rrcHub.hosting.enable',
    sectionKey: HOSTING,
    keywords: ['host', 'server', 'start', 'stop', 'hub', 'rrc'],
  },
  {
    id: 'rrcHub.general.hubName',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.hubName',
    sectionKey: GENERAL,
    keywords: ['hub name', 'server name'],
  },
  {
    id: 'rrcHub.general.greeting',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.greeting',
    sectionKey: GENERAL,
    keywords: ['motd', 'greeting', 'welcome'],
  },
  {
    id: 'rrcHub.general.announceOnStart',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.announceOnStart',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.includeJoinedMemberList',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.includeJoinedMemberList',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.announcePeriod',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.announcePeriod',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.inviteTimeout',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.inviteTimeout',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.pingInterval',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.pingInterval',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.pingTimeout',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.pingTimeout',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.pruneAfter',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.pruneAfter',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.general.pruneInterval',
    slot: 'RrcHub',
    labelKey: 'rrcHub.general.pruneInterval',
    sectionKey: GENERAL,
  },
  {
    id: 'rrcHub.limits.maxNickBytes',
    slot: 'RrcHub',
    labelKey: 'rrcHub.limits.maxNickBytes',
    sectionKey: LIMITS,
  },
  {
    id: 'rrcHub.limits.maxRoomNameBytes',
    slot: 'RrcHub',
    labelKey: 'rrcHub.limits.maxRoomNameBytes',
    sectionKey: LIMITS,
  },
  {
    id: 'rrcHub.limits.maxMsgBodyBytes',
    slot: 'RrcHub',
    labelKey: 'rrcHub.limits.maxMsgBodyBytes',
    sectionKey: LIMITS,
  },
  {
    id: 'rrcHub.limits.maxRoomsPerSession',
    slot: 'RrcHub',
    labelKey: 'rrcHub.limits.maxRoomsPerSession',
    sectionKey: LIMITS,
  },
  {
    id: 'rrcHub.limits.rateLimit',
    slot: 'RrcHub',
    labelKey: 'rrcHub.limits.rateLimit',
    sectionKey: LIMITS,
  },
  {
    id: 'rrcHub.resources.enable',
    slot: 'RrcHub',
    labelKey: 'rrcHub.resources.enable',
    sectionKey: RESOURCES,
  },
  {
    id: 'rrcHub.resources.maxResourceBytes',
    slot: 'RrcHub',
    labelKey: 'rrcHub.resources.maxResourceBytes',
    sectionKey: RESOURCES,
  },
  {
    id: 'rrcHub.resources.maxPending',
    slot: 'RrcHub',
    labelKey: 'rrcHub.resources.maxPending',
    sectionKey: RESOURCES,
  },
  {
    id: 'rrcHub.resources.ttlSeconds',
    slot: 'RrcHub',
    labelKey: 'rrcHub.resources.ttlSeconds',
    sectionKey: RESOURCES,
  },
  {
    id: 'rrcHub.access.trusted',
    slot: 'RrcHub',
    labelKey: 'rrcHub.access.trusted',
    sectionKey: ACCESS,
    keywords: ['operators', 'admins', 'trusted'],
  },
  {
    id: 'rrcHub.access.banned',
    slot: 'RrcHub',
    labelKey: 'rrcHub.access.banned',
    sectionKey: ACCESS,
    keywords: ['ban', 'kline'],
  },
];

export const rrcHubSurface: SettingsSearchSurface = {
  entries: rrcHubEntries,
  files: [
    { path: 'src/renderer/components/RrcHubPanel.tsx', sweepAllKeys: true },
    { path: 'src/renderer/components/rrc/RrcHubRoomDialog.tsx', sweepAllKeys: true },
    { path: 'src/renderer/components/rrc/RrcHubHashListEditor.tsx', sweepAllKeys: true },
  ],
  exempt: {
    'rrcHub.roomDialog.*': 'room editor dialog fields; managed from the rooms settings list',
    'rrcHub.errors.*': 'action/validation error messages, not controls',
    'rrcHub.status.*': 'status labels',
    'rrcHub.stats.*': 'status readouts',
    'rrcHub.activeRooms.*': 'live room activity readout',
    'rrcHub.identity.*': 'destructive identity reset action',
    'rrcHub.refresh': 'refresh action',
    'rrcHub.docsAria': 'docs link',
    'rrcHub.loading': 'loading placeholder',
    'rrcHub.none': 'empty list placeholder',
    'rrcHub.add': 'add-hash button',
    'rrcHub.addHashAria': 'accessible name of the add-hash button',
    'rrcHub.removeHashAria': 'accessible name of a list remove button',
    'rrcHub.lastError': 'status error readout',
    'rrcHub.unsavedChanges': 'dirty-form indicator',
    'rrcHub.saveConfig': 'save action for indexed settings',
    'rrcHub.resetConfig': 'reset action for indexed settings',
    'rrcHub.title': 'panel heading',
    'rrcHub.identityHashPlaceholder': 'hash input placeholder',
    'rrcHub.hosting.*': 'hosting section status/identity/action text',
    'rrcHub.rooms.*': 'registered room list actions and empty state',
    'rrcHub.resources.enableHint': 'help text under indexed resource transfer switch',
    'rrcHub.access.*Hint': 'help text under indexed operator/ban lists',
    'rrcHub.general.greetingHint': 'help text under indexed greeting field',
    'rrcHub.general.includeJoinedMemberListHint':
      'help text under indexed joined member list switch',
    'rrcHub.limits.*': 'unit labels for indexed limit fields',
  },
};
