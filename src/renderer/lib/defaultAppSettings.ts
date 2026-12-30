import type { MeshProtocol } from '@/shared/meshProtocol';

/** Outbound MeshCore reaction wire choice; decoding is always on. */
export type MeshcoreReactionWire = 'official' | 'meshcore-open' | 'meshcore-one';

/**
 * Canonical defaults for keys stored in localStorage `mesh-client:appSettings`.
 * Used by AppPanel and App startup pruning so behavior matches when keys are absent.
 */
export const DEFAULT_APP_SETTINGS_SHARED = {
  autoPruneEnabled: true,
  autoPruneDays: 30,
  pruneEmptyNamesEnabled: true,
  nodeCapEnabled: true,
  nodeCapCount: 10000,
  positionHistoryPruneEnabled: true,
  positionHistoryPruneDays: 30,
  meshcoreAutoPruneEnabled: true,
  meshcoreAutoPruneDays: 30,
  meshcoreContactCapEnabled: true,
  meshcoreContactCapCount: 10000,
  meshcoreDeleteNeverAdvertised: true,
  /** Reticulum SQLite destination + in-memory peer cap / age prune (App tab). */
  reticulumAutoPruneEnabled: true,
  reticulumAutoPruneDays: 30,
  reticulumDestinationCapEnabled: true,
  reticulumDestinationCapCount: 50000,
  distanceFilterEnabled: false,
  distanceFilterMax: 500,
  /**
   * Legacy distance unit; read only for migration into `displayUnits`.
   * New writes go to `displayUnits` — do not write this key.
   */
  distanceUnit: 'miles' as const,
  /**
   * Unified display units (system + distance/temperature/wind/precip).
   * `system: 'auto'` resolves from the OS region via CLDR.
   */
  displayUnits: {
    system: 'auto' as const,
    distance: 'km' as const,
    temperature: 'c' as const,
    wind: 'kmh' as const,
    precip: 'mm' as const,
  },
  coordinateFormat: 'decimal' as const,
  autoFloodAdvertIntervalHours: 12,
  /** MeshCore auto-flood schedule: `flood` (multi-hop) or `zeroHop` (direct neighbors). */
  autoFloodAdvertType: 'flood' as 'flood' | 'zeroHop',
  /** Persisted MeshCore regional flood scope hashtag (empty = none). */
  meshcoreFloodScopeHashtag: '',
  /**
   * User-managed MeshCore flood-scope quick-picks for Radio/Chat.
   * Empty by default; first load may seed from `meshcoreFloodScopeHashtag`.
   */
  meshcoreFloodScopePresets: [] as string[],
  locale: 'en' as string,
  translationEnabled: false,
  aiEnabled: false,
  translationReadLanguages: ['en'] as string[],
  translationTargetLanguage: 'en' as string,
  translationAutoEnabled: false,
  translationLibreEnabled: false,
  translationLibreUrl: '',
  chatCompactMode: false,
  /** Leave weather-bot posts out of channel views (they stay in the Weather view). */
  weatherFilterHideInChannels: false,
  /** Extra case-insensitive regex for weather posts (empty = defaults only). */
  weatherFilterPattern: '',
  /** Hide messages matching the word-filter list (MECP/MAYDAY/URGENT never filtered). */
  wordFilterEnabled: false,
  /** Lowercased word list for the chat word filter. */
  wordFilterWords: [] as string[],
  /** Look up forecast places missing from the offline gazetteer via Open-Meteo (sends the place name). */
  weatherOnlinePlaceLookup: false,
  /** When true, chat/room message action bars (copy/reply/react/etc.) stay visible instead of hover-only. */
  alwaysShowMessageActions: false,
  /** When true, disables non-essential UI motion (animated icons, decorative pulses). */
  reduceMotion: false,
  /** When true, force wall-clock timestamps (chat, charts, etc.) to 24-hour format. */
  use24HourTime: false,
  /** Auto-request Store & Forward chat history on RF connect (with cap/cooldown). */
  storeForwardAutoFetchHistory: true,
  /**
   * Store & Forward auto-history aggressiveness.
   * - conservative: longer offline gate / cooldown (default; busy-mesh friendly)
   * - aggressive: shorter gates / higher cap for spotty coverage catch-up
   */
  storeForwardHistoryProfile: 'conservative' as 'conservative' | 'aggressive',
  /** When sharing location in chat, also send a Meshtastic Waypoint packet (map pin). */
  shareLocationSendWaypoint: true,
  /**
   * When false, mesh-client skips host GPS lookups and blocks all app-initiated location
   * transmission (Meshtastic, MeshCore, Reticulum). Static coords remain for local map only.
   */
  shareMyLocation: false,
  /** MeshCore Open wire: keyed replies, r: reactions, g: GIF send (experimental). */
  meshcoreOpenWireCompatEnabled: false,
  /**
   * Outbound MeshCore reaction format. Decoding always recognises every known format; this only
   * selects what we send. `official` = keyless @[Name] emoji, `meshcore-open` = r:hash:index,
   * `meshcore-one` = emoji + hash line (MeshCore One).
   */
  meshcoreReactionWire: 'official' as MeshcoreReactionWire,
  /**
   * MeshCore reach check: origin of the community's Mesh Health Check server (`https://host`).
   * Blank until the user enters one; nothing is preset.
   */
  meshcoreReachCheckServerUrl: '',
  /**
   * Letters before the dash in the community reach-check server's test codes, comma-separated
   * (e.g. `MHC, CM`). The Chat Health Check flair only labels codes with these prefixes.
   */
  meshcoreReachCheckCodePrefix: 'MHC',
  /** Optional MeshCore channel where the Chat reach-check button is shown (JSON object or null). */
  meshcoreReachCheckPreferredChannel: null as null | {
    identityId: string;
    channelKey: string;
    channelName: string;
    channelIndex: number;
  },
  /** MeshCore companion path hash mode: 0 = 1-byte, 1 = 2-byte, 2 = 3-byte (firmware v1.14+). */
  meshcorePathHashMode: 0 as 0 | 1 | 2,
  /** Start Reticulum sidecar automatically when opening the Reticulum tab. */
  reticulumAutostart: false,
  /**
   * When true (default), packaged builds download update artifacts in the background after each
   * check. When false, updates are still checked but only downloaded on an explicit "Download".
   * Lets package-manager deployments own the artifact.
   */
  autoUpdateDownloadEnabled: true,
  /**
   * When true (default), closing the window while connected hides it to the
   * system tray instead of minimizing (or quitting) — the app keeps running.
   */
  closeToTray: true,
  /**
   * Keep the computer awake while connected (`off` | `rf` | `always`).
   * `rf` (default): only a BLE or USB-serial radio link (or Reticulum local radio)
   * holds the blocker; TCP/HTTP, MQTT and network-only Reticulum do not
   * (they reconnect after wake).
   */
  preventSleepWhileConnected: 'rf' as 'off' | 'rf' | 'always',
  /** Retry failed LXMF messages to a peer when that peer announces. */
  reticulumAutoResendOnAnnounce: false,
  /**
   * RRC unread + sound: any new room msg/action (default). Off = IRC-style
   * DMs + @mentions only.
   */
  rrcUnreadAllRoomMessages: true,
  /** When true, show the Chat MECP compose button (default off). */
  mecpComposeEnabled: false,
  /** When true, show the Chat SARNEG encode mode toggle (default off). */
  sarnegComposeEnabled: false,
  /**
   * Incident Command: auto-expand decoded SARNEG on received messages instead of
   * tap-to-decode (default off).
   */
  sarnegIncidentAutoDecode: false,
  /** Node silence alert threshold; null = use protocol capability defaults. */
  nodeSilenceAlertMinutes: null as number | null,
  /** Battery percent at or below which a watched node raises a low-battery alert. */
  nodeBatteryLowThreshold: 10,
  /** Alert when an RF link drops unexpectedly (not manual, not mid-reconnect). */
  notifyOnLinkDown: true,
  notifyOnLinkUp: true,
  /** Desktop + sound when a new error-severity diagnostic row appears (default off). */
  notifyOnDiagnosticErrors: false,
  /**
   * Incident Command station mode: standing banner + window attention for unseen MAYDAY/URGENT
   * (default off; the one-shot siren/toast fires regardless).
   */
  mecpStandingAlertEnabled: false,
  /** Replay the MAYDAY/URGENT tone every N minutes while one is unseen; null = off. */
  mecpRepeatAlertMinutes: null as number | null,
  /**
   * Protocols the user does not use: hidden from the switcher and skipped by autostart.
   * Stored as a hidden list so newly registered protocols default to enabled.
   * MeshCom is opt-in (licensed amateur-radio notice on first enable).
   */
  hiddenProtocols: ['meshcom'] as MeshProtocol[],
  /** One-time MeshCom amateur-radio license acknowledgment (App → Protocols). */
  meshcomLicenseAcknowledged: false,
  /** Preferred MeshCom `--setctry` country code (Radio panel). */
  meshcomCountryCode: 'EU8' as string,
  /**
   * When true, send `--settime` (host UTC) automatically after Serial/BLE MeshCom connect.
   */
  meshcomAutoSettime: false,
  /** Master switch for Scheduled Broadcasts timers (default off — safe). */
  scheduledBroadcastsEnabled: false,
  /** Opt-in internet weather overlays on the shared map (default off). */
  internetWeatherEnabled: false,
  mapShowRadar: false,
  mapShowWeatherTemperature: false,
  mapShowWeatherWind: false,
  mapWeatherRadarProvider: 'auto' as 'auto' | 'rainviewer' | 'iem-nexrad',
  mapWeatherRadarOpacity: 0.65,
  mapWeatherRadarCoverage: false,
  /** Legacy map weather wind unit; migration input only — do not write. */
  mapWeatherWindUnit: 'kmh' as 'kmh' | 'mph' | 'ms' | 'kn',
  /** Legacy map weather precip unit; migration input only — do not write. */
  mapWeatherPrecipUnit: 'mm' as 'mm' | 'in',
  /** Optional Support override for adaptive memory profile (`default` | `constrained`). */
  memoryProfileOverride: null as null | 'default' | 'constrained',
};
