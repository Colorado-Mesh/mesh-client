/**
 * Locale string quality rules shared by check-i18n.mjs and its tests.
 *
 * @typedef {{ locale: string, flatKey: string, val: string, enVal: string }} LocaleStringContext
 */

/** Keys under this prefix describe Meshtastic radio channels (not TV/broadcast). */
const CHANNEL_URL_PREFIX = 'radioPanel.channelUrl.';

/** Leaf keys that must be translated (not left identical to English). */
const MUST_TRANSLATE_LEAF_KEYS = new Set([
  'copyMeshtastic',
  'copyPublicKey',
  'generateLink',
  'copyFailed',
  'channelLoading',
  'channelLoadFailed',
  'retryRemoteChannels',
]);

/** appPanel filter where French "chaînes" is a known false friend. */
const FR_MESH_CHANNEL_KEYS = new Set([
  `${CHANNEL_URL_PREFIX}addWarning`,
  `${CHANNEL_URL_PREFIX}confirmReplaceMessage`,
  `${CHANNEL_URL_PREFIX}confirmAddTitle`,
  `${CHANNEL_URL_PREFIX}confirmAddMessage`,
  'appPanel.allChannelsOption',
]);

/** MT often mis-parses "Retry loading channels" as freight/TV "loading channels". */
const RETRY_REMOTE_CHANNELS_FORBIDDEN = {
  es: [
    {
      re: /canales de carga/i,
      hint: 'retry fetching mesh channels, not freight "loading channels"',
    },
  ],
  fr: [
    {
      re: /canaux de chargement/i,
      hint: 'use "chargement des canaux", not "canaux de chargement"',
    },
  ],
  de: [{ re: /Ladekan[äa]le/i, hint: 'use "Kanäle laden", not TV "Ladekanäle"' }],
  id: [
    {
      re: /saluran pemuatan/i,
      hint: 'use "memuat saluran", not "saluran pemuatan"',
    },
  ],
  nl: [{ re: /laadkanalen/i, hint: 'use "kanalen laden", not "laadkanalen"' }],
  ko: [{ re: /로딩\s*채널/i, hint: 'use "채널 불러오기", not English loanword "로딩 채널"' }],
};

const RETRY_REMOTE_CHANNELS_KEY = 'radioPanel.retryRemoteChannels';

/** MeshCore Room panel — chat room servers, not hotel/bedroom/meeting rooms. */
const ROOMS_PANEL_PREFIX = 'roomsPanel.';

/** Keys outside roomsPanel that still refer to MeshCore Room servers. */
const MESHCORE_ROOM_UI_KEYS = new Set([
  'tabs.rooms',
  'nodeDetailModal.openRoomButton',
  'meshcoreContactSettings.typeRoomServers',
  'nodesPanel.meshcoreTypeRoom',
  'appPanel.roomMessages',
  'repeatersPanel.title',
  'repeatersPanel.openRoom',
  'repeatersPanel.filterRooms',
  'repeatersPanel.savedPasswordOrphanRoomLabel',
  'repeatersPanel.roomCliNeedsAdminPassword',
]);

/** modulePanel MQTT proxy toggle + error (must not use legal/delegation false friends). */
const MQTT_PROXY_UI_KEYS = new Set([
  'modulePanel.fields.mqttProxyToClientEnabled',
  'modulePanel.errors.mqttProxyRequired',
]);

/** Auto-translate often turns "proxy to client" into power-of-attorney / legal delegation. */
const MQTT_PROXY_LEGAL_FALSE_FRIENDS = [
  { re: /\bProkura\b/i, hint: 'use networking "Proxy … client", not legal Prokura' },
  { re: /Volmacht aan/i, hint: 'use "Proxy naar client", not legal volmacht' },
  { re: /Pełnomocnik/i, hint: 'use "Proxy do klienta", not legal pełnomocnik' },
  { re: /Müşteriye vekalet/i, hint: 'use "İstemciye proxy", not legal vekalet' },
  { re: /^Delega al cliente$/i, hint: 'use "Proxy al client", not legal delega' },
  { re: /^委托给/i, hint: 'use "代理到客户端" or "向客户端代理", not legal 委托' },
];

/** English toggle label left in localized mqttProxyRequired error text. */
const MQTT_PROXY_EN_LABEL_RE = /Proxy to client/i;

/** Machine translation often inserts spaces inside Wi-Fi. */
const WIFI_SPACED_RE = /Wi\s+-\s*Fi/i;

/** CJK in locales that are not Chinese, Japanese, or Korean. */
const CJK_SCRIPT_RE = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
const CJK_LOCALES = new Set(['zh', 'ja', 'ko']);

/**
 * MT often translates MeshCore Room (chat server) as hotel/bedroom/meeting room.
 * Matched by locale on roomsPanel.* and tabs.rooms.
 */
const ROOMS_PANEL_FALSE_FRIENDS = {
  de: [{ re: /\bZimmer/i, hint: 'use "Raum" for MeshCore Room, not hotel "Zimmer"' }],
  fr: [{ re: /\bchambre/i, hint: 'use "salle" for MeshCore Room, not hotel "chambre"' }],
  es: [{ re: /\bhabitaci[oó]n/i, hint: 'use "sala" for MeshCore Room, not hotel "habitación"' }],
  'pt-BR': [{ re: /\bquarto/i, hint: 'use "sala" for MeshCore Room, not hotel "quarto"' }],
  ko: [
    {
      re: /객실|회의실/,
      hint: 'use "룸" for MeshCore Room, not hotel/meeting "객실/회의실"',
    },
  ],
  it: [
    { re: /\b[Cc]amera/i, hint: 'use "sala" for MeshCore Room, not hotel bedroom "camera"' },
    {
      re: /\b[Cc]amere\b/i,
      hint: 'use "sale" for MeshCore Rooms tab, not hotel bedrooms "camere"',
    },
  ],
  ru: [
    {
      re: /номер/i,
      hint: 'use "комната" for MeshCore Room, not hotel "номер"',
    },
    {
      re: /помещени/i,
      hint: 'use "комната" for MeshCore Room admin copy, not generic "помещение"',
    },
  ],
  id: [{ re: /\bkamar/i, hint: 'use "ruangan" for MeshCore Room, not hotel "kamar"' }],
  nl: [{ re: /\bgaas\b/i, hint: 'use "mesh" for the network, not fabric "gaas"' }],
  uk: [
    {
      re: /приміщен/i,
      hint: 'use "кімната" for MeshCore Room admin copy, not generic "приміщення"',
    },
  ],
  pl: [
    {
      re: /\b[Pp]omieszczen/i,
      hint: 'use "pokój" for MeshCore Room, not physical-space "pomieszczenie"',
    },
  ],
  ja: [{ re: /部屋/, hint: 'use "ルーム" for MeshCore Room, not hotel 部屋' }],
};

/** Leaf keys from flood-advert / zero-hop UI where MT must not use commercial "ad" wording. */
const MESH_ADVERT_COMMERCIAL_CHECK_LEAF_KEYS = new Set([
  'floodAdvertTypeLabel',
  'floodAdvertTypeFlood',
  'floodAdvertTypeZeroHop',
  'zeroHopAdvertButton',
  'zeroHopAdvertSent',
  'filterChipAdvert',
  'filterChipAdvertTooltip',
]);

function isMeshAdvertCommercialCheckKey(flatKey) {
  const leaf = flatKey.split('.').pop() ?? flatKey;
  return MESH_ADVERT_COMMERCIAL_CHECK_LEAF_KEYS.has(leaf);
}

/**
 * Auto-translate often turns mesh "advert" into commercial advertising by locale.
 * Checked on MESH_ADVERT_COMMERCIAL_CHECK_LEAF_KEYS and any isMeshAdvertUiKey()
 * (English/key contains advert or flood advert).
 */
const MESH_ADVERT_COMMERCIAL_FALSE_FRIENDS = {
  nl: [
    {
      re: /advertentie/i,
      hint: 'use "advert" or "flood-advert", not commercial "advertentie"',
    },
  ],
  de: [
    {
      re: /\b(Werbung|Anzeigen)\b/i,
      hint: 'use "Advert" mesh protocol term, not commercial Werbung/Anzeigen',
    },
  ],
  fr: [
    {
      re: /\b[Pp]ublicité\b/i,
      hint: 'use "advert", not commercial "publicité"',
    },
  ],
  ru: [
    {
      re: /\bРеклам/i,
      hint: 'use "advert", not commercial "реклама"',
    },
  ],
  uk: [
    {
      re: /\bРеклам/i,
      hint: 'use "advert", not commercial "реклама"',
    },
  ],
  tr: [
    {
      re: /\b[Rr]eklam\b/i,
      hint: 'use "advert", not commercial "reklam"',
    },
  ],
  id: [
    {
      re: /\b[Ii]klan\b/i,
      hint: 'use "advert", not commercial "iklan"',
    },
  ],
  cs: [
    {
      re: /\b[Rr]eklam/i,
      hint: 'use "advert", not commercial "reklama"',
    },
    {
      re: /\b[Ii]nzer[áa]t/i,
      hint: 'use "advert", not commercial "inzerát"',
    },
  ],
  pl: [
    {
      re: /\b[Rr]eklam/i,
      hint: 'use "advert" or "ogłoszenie", not commercial "reklama"',
    },
  ],
  ko: [
    {
      re: /광고/,
      hint: 'use "advert" protocol term, not commercial 광고',
    },
  ],
  ja: [
    {
      re: /広告/,
      hint: 'use "advert" protocol term, not commercial 広告',
    },
  ],
  zh: [
    {
      re: /广告/,
      hint: 'use "advert" or 通告, not commercial 广告',
    },
  ],
};

/** Raw packet log panel — route/transport labels and protocol enum copy. */
const RAW_PACKET_LOG_PREFIX = 'rawPacketLog.';

/** Reticulum RNS header column labels under rawPacketLog.reticulum.* */
const RAW_PACKET_LOG_RETICULUM_PREFIX = 'rawPacketLog.reticulum.';

/** RX/TX direction tokens must stay verbatim when English uses them. */
const RAW_PACKET_LOG_RETICULUM_VERBATIM_LEAF_KEYS = new Set(['rx', 'tx']);

const RETICULUM_TOPOLOGY_SELF_KEY = 'reticulumTopology.self';
const RETICULUM_TOPOLOGY_HOP_BADGE_KEY = 'reticulumTopology.hopBadge';

/** Topology graph label for the local node — short pronoun, not a phrase. */
const RETICULUM_TOPOLOGY_SELF_FALSE_FRIEND_RES = [
  { re: /pour vous/i, hint: 'use short pronoun "Vous", not phrase "pour vous"' },
  { re: /pobrać/i, hint: 'use pronoun "Ty", not download phrase "Możesz pobrać"' },
];

const RAW_PACKET_LOG_PROTOCOL_KEYS = new Set([
  'transportLegendHint',
  'transportCodesAbsent',
  'transportCodesAbsentTooltip',
]);

const RAW_PACKET_LOG_SHORT_LABEL_KEYS = new Set(['routeLabel', 'payloadLabel', 'transportHeading']);

/** Sniffer quick-filter chips — protocol tokens must match English verbatim. */
const RAW_PACKET_LOG_FILTER_CHIP_VERBATIM_LEAF_KEYS = new Set([
  'filterChipAdvert',
  'filterChipTxtMsg',
  'filterChipGrpTxt',
  'filterChipFlood',
  'filterChipDirect',
  'filterChipRf',
  'filterChipMqtt',
  'filterChipLocal',
  'filterChipRx',
  'filterChipTx',
]);

/** MQTT-only channel PSK hint — wire literals must not be corrupted by auto-translate. */
const CHANNEL_PSK_MQTT_ONLY_INDEX_HINT_KEY = 'connectionPanel.channelPsksMqttOnlyIndexHint';

const CHANNEL_PSK_MQTT_ONLY_INDEX_HINT_LITERALS = ['ChannelName@index=base64', 'LongFast@1=AQ=='];

/** Sniffer hop-count tooltips — must use routing hop terms, not jump/leap false friends. */
const RAW_PACKET_LOG_HOP_COUNT_TOOLTIP_LEAF_KEYS = new Set(['colHbTooltip', 'hbRowTooltip']);

const RAW_PACKET_LOG_HOP_JUMP_FALSE_FRIENDS = {
  es: [{ re: /\bsaltos\b/i, hint: 'use routing hop count, not jump "saltos"' }],
  ru: [{ re: /\bпрыжок/i, hint: 'use routing хоп term, not jump "прыжок"' }],
  de: [{ re: /\bSprunganzahl\b/i, hint: 'use Hop Count, not jump "Sprunganzahl"' }],
};

/** Flood-routing filter tooltips — must not use natural-disaster flood wording. */
const RAW_PACKET_LOG_FLOOD_ROUTING_LEAF_KEYS = new Set([
  'filterChipFlood',
  'filterChipFloodTooltip',
]);

/** Shared water-disaster false friends for FLOOD routing (protocol term, not natural flood). */
const FLOOD_ROUTING_FALSE_FRIENDS = {
  de: [
    { re: /Hochwasser/i, hint: 'use flood-routing "Flood", not water "Hochwasser"' },
    { re: /Überschwemmung/i, hint: 'use flood-routing "Flood", not water "Überschwemmung"' },
  ],
  nl: [
    { re: /\bOPSTAL\b/i, hint: 'preserve FLOOD protocol token, not barn "OPSTAL"' },
    { re: /\boverstroming/i, hint: 'use flood-routing Flood, not disaster "overstroming"' },
  ],
  zh: [{ re: /洪水/, hint: 'use flood-routing 泛洪, not natural flood 洪水' }],
  ja: [{ re: /洪水/, hint: 'preserve FLOOD protocol token, not natural flood 洪水' }],
  ko: [{ re: /홍수/, hint: 'preserve FLOOD protocol token, not natural flood 홍수' }],
  ru: [
    { re: /ПОГРУЖЕНИЕ/i, hint: 'preserve FLOOD protocol token, not diving "погружение"' },
    { re: /наводнен/i, hint: 'use flood-routing Flood, not disaster "наводнение"' },
  ],
  id: [
    { re: /T_FROID/i, hint: 'preserve T_FLOOD token, not French "T_FROID"' },
    { re: /\bbanjir\b/i, hint: 'use flood-routing Flood, not disaster "banjir"' },
  ],
  pl: [
    { re: /\bPowódź\b/i, hint: 'preserve FLOOD protocol token, not disaster "powódź"' },
    { re: /\bpowodzi/i, hint: 'use flood-routing Flood, not disaster "powodzi"' },
  ],
  uk: [
    { re: /\bПовінь\b/i, hint: 'preserve FLOOD protocol token, not disaster "повінь"' },
    { re: /\bповені/i, hint: 'use flood-routing Flood, not disaster "повені"' },
  ],
  tr: [
    { re: /\bTAŞKIN\b/i, hint: 'preserve FLOOD protocol token, not disaster "taşkın"' },
    { re: /\bsel\b/i, hint: 'use flood-routing Flood, not disaster "sel"' },
  ],
  'pt-BR': [
    { re: /\bINUNDAÇÃO\b/i, hint: 'preserve FLOOD protocol token, not disaster' },
    { re: /\binunda/i, hint: 'use flood-routing Flood, not disaster "inundação"' },
  ],
  es: [{ re: /\binunda/i, hint: 'use flood-routing Flood, not disaster "inundación"' }],
  fr: [{ re: /\binonda/i, hint: 'use flood-routing Flood, not disaster "inondation"' }],
  it: [
    { re: /\binonda/i, hint: 'use flood-routing Flood, not disaster "inondazione"' },
    { re: /alluvion/i, hint: 'use flood-routing Flood, not disaster "alluvione"' },
  ],
  cs: [
    { re: /povod/i, hint: 'use flood-routing Flood, not disaster "povodně"' },
    { re: /záplav/i, hint: 'use flood-routing Flood, not disaster "záplavy"' },
  ],
};

/** @deprecated Prefer {@link FLOOD_ROUTING_FALSE_FRIENDS} — kept as alias for existing imports/tests. */
/** Keys / prefixes where flood-routing false friends apply (beyond rawPacketLog chips). */
function isFloodRoutingUiKey(flatKey) {
  if (
    flatKey.startsWith('rawPacketLog.') &&
    RAW_PACKET_LOG_FLOOD_ROUTING_LEAF_KEYS.has(flatKey.split('.').pop() ?? '')
  ) {
    return true;
  }
  if (flatKey.startsWith('chatPanel.floodScope') || flatKey.startsWith('radioPanel.floodScope')) {
    return true;
  }
  if (flatKey.endsWith('.floodScopeBusy') || flatKey.includes('.floodScope')) {
    // meshcoreBusy.floodScopeBusy and similar
    const leaf = flatKey.split('.').pop() ?? '';
    return leaf.startsWith('floodScope');
  }
  return false;
}

/** Cap = impose a limit — not a physical hat/cover. */
const CAP_STORED_RRC_FALSE_FRIENDS = {
  ru: [{ re: /Кепк/i, hint: 'use "Ограничить" for Cap=limit, not hat "Кепка"' }],
  es: [{ re: /^Tapar\b/i, hint: 'use "Limitar" for Cap=limit, not cover "Tapar"' }],
  de: [
    {
      re: /auf dem neuesten Stand halten/i,
      hint: 'use "die neuesten behalten" for keep-newest, not "keep up to date"',
    },
  ],
  pl: [{ re: /^Cap\b/, hint: 'translate Cap=limit (e.g. Ogranicz), do not leave English Cap' }],
  nl: [{ re: /^Cap\b/, hint: 'translate Cap=limit (e.g. Beperk), do not leave English Cap' }],
  uk: [{ re: /^Cap\b/, hint: 'translate Cap=limit (e.g. Обмежити), do not leave English Cap' }],
  id: [{ re: /^Tutup\b/i, hint: 'use "Batasi" for Cap=limit, not close "Tutup"' }],
  cs: [{ re: /^Uzavř/i, hint: 'use "Omezit" for Cap=limit, not close "Uzavřete"' }],
};

/**
 * @param {string} val
 * @returns {string[]}
 */
function channelPsksMqttOnlyIndexHintIssues(val) {
  const issues = [];
  for (const literal of CHANNEL_PSK_MQTT_ONLY_INDEX_HINT_LITERALS) {
    if (!val.includes(literal)) {
      issues.push(
        `channelPsksMqttOnlyIndexHint must preserve wire literal ${JSON.stringify(literal)}`,
      );
    }
  }
  if (/AQ\s+=\s+=/i.test(val)) {
    issues.push('channelPsksMqttOnlyIndexHint has spaced wire-format corruption');
  }
  if (/ChannelName\s+@/i.test(val) || /\bbase\s+64\b/i.test(val) || /LongFast\s+@/i.test(val)) {
    issues.push('channelPsksMqttOnlyIndexHint must keep ChannelName@index=base64 without spaces');
  }
  return issues;
}

/** Flasher UI when no USB serial ports are enumerated. */
const FLASHER_NO_SERIAL_PORTS_KEYS = new Set([
  'flasher.noSerialPorts',
  'flasher.errors.noSerialPorts',
]);

/** French MT inverts "No … found" into affirmative "trouvé(s):" labels. */
const FR_NO_SERIAL_PORTS_INVERTED_RE = /\btrouvés?\s*:/i;
const FR_NO_SERIAL_PORTS_NEGATION_RE = /\b(aucun|pas de|non trouv|introuvable)/i;

/** flasher.errors.esp32FlashStalled — MT often translates "flash again" as LED blink verbs. */
const FLASHER_ESP32_FLASH_BLINK_FALSE_FRIENDS = new Map([
  ['de', /\bblink/i],
  ['fr', /\bclignot/i],
  ['es', /\bparpad/i],
  ['it', /\blampegg/i],
  ['pt-BR', /\bpisqu/i],
  ['pl', /\bmig/i],
  ['cs', /\bblik/i],
  ['ru', /\bвспыхн/i],
  ['uk', /\bспалах/i],
  ['tr', /\byanıp\s+sön/i],
  ['zh', /闪烁/],
  ['ko', /\b깜박/i],
  ['nl', /\bflits/i],
]);

/** Flasher backup/read strings where "flash" is flash memory (read it, back it up). */
const FLASHER_FLASH_MEMORY_KEY_RE =
  /^flasher\.(?:backupFirmwareHint|backingUp|errors\.esp32(?:Read\w+|FlashSizeUnknown|FlashTooLarge))$/;
/** MT renders flash memory as camera flash / lightning, and "before you flash" as LED blink. */
const FLASHER_FLASH_MEMORY_FALSE_FRIENDS = new Map([
  ['de', /blitz|blink/i],
  ['cs', /blesk|blik/i],
  ['nl', /flits/i],
  ['pl', /błysk|mignię/i],
  ['it', /lampegg|lampo/i],
  ['fr', /clignot/i],
  ['es', /parpad/i],
  ['pt-BR', /pisc/i],
  ['id', /lampu kilat|berkedip/i],
  ['ru', /вспышк|вспыхн/i],
  ['uk', /спалах/i],
  ['zh', /闪光|闪烁/],
  ['ko', /깜박/],
  ['tr', /yanıp\s+sön/i],
]);

/** flasher.errors.provision* — MT booking/reservation false friends for "Provision". */
const FLASHER_PROVISION_RESERVATION_FALSE_FRIENDS =
  /\b(rezerv[auy]|rezerwacj|reservierung|резерв|reservation)\b/i;
/** Physical wipe false friends vs EEPROM erase/clear (aligned with wipeEeprom siblings). */
const FLASHER_PROVISION_PHYSICAL_WIPE_FALSE_FRIENDS =
  /\b(wischen|veeg|протри|протер|拭|닦|擦拭)\b/i;

/** flasher.clearPairedDevices* — Bluetooth bond table, not financial bonds/securities. */
const FLASHER_CLEAR_PAIRED_DEVICES_KEYS = new Set([
  'flasher.clearPairedDevicesConfirm',
  'flasher.clearPairedDevicesConfirmMessage',
  'flasher.clearPairedDevicesSuccess',
]);

/** MT often maps Bluetooth "bond" → financial bond/obligation/securities. */
const FLASHER_BT_BOND_FINANCIAL_FALSE_FRIENDS =
  /(?:\b(?:Bonos|obligaciones|obligaties|Obligationen|tahvil|obligacje|cautionnement|títulos de rádio|radiobonos)\b)|(?:облигаци|債券|债券)/i;

/** Must preserve the USB unpair command token verbatim. */
const FLASHER_CMD_BT_UNPAIR_TOKEN = 'CMD_BT_UNPAIR';

/** flasher.errors.rnodeCommandTimeout — MT garbles "close apps using the serial port". */
const RNODE_TIMEOUT_BAD_UNPLUG_RE = new Map([
  ['de', /über den port/i],
  ['fr', /\bdébranchez.*en utilisant le port/i],
  ['ja', /ポートを使用して.*抜/],
  ['ko', /포트를 사용하여.*뽑/],
  ['zh', /使用端口.*拔/],
  ['nl', /\bvia de poort.*los/i],
  ['pl', /\bza pomocą portu/i],
  ['cs', /\bpomocí portu/i],
]);

/** Machine translation padding with dot runs in short UI labels. */
const CAT_DOT_PADDING_RE = /\.{4,}/;

/** Protocol enum names that must stay verbatim when English includes them. */
const MESHCORE_ROUTE_PROTOCOL_TOKENS = ['TRANSPORT_FLOOD', 'TRANSPORT_DIRECT', 'FLOOD', 'DIRECT'];

/**
 * @param {string} flatKey
 * @param {string} enVal
 * @param {string} val
 * @returns {string[]}
 */
function meshcoreProtocolTokenIssues(flatKey, enVal, val) {
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return [];
  const leafKey = flatKey.split('.').pop() ?? flatKey;
  if (!RAW_PACKET_LOG_PROTOCOL_KEYS.has(leafKey)) return [];
  const issues = [];
  for (const tok of MESHCORE_ROUTE_PROTOCOL_TOKENS) {
    if (enVal.includes(tok) && !val.includes(tok)) {
      issues.push(`preserve protocol token "${tok}" from English in rawPacketLog copy`);
    }
  }
  return issues;
}

/** App → Appearance reduce-motion accessibility copy (added with lucide icon motion). */
const REDUCE_MOTION_KEY = 'appPanel.reduceMotion';
const REDUCE_MOTION_DESC_KEY = 'appPanel.reduceMotionDesc';

/** Toast hint for large MeshCore map contact sets (App tab → Appearance section). */
const MESHCORE_DISTANCE_FILTER_HINT_KEY = 'toasts.meshcoreDistanceFilterHint';

/** appPanel import guard when backup schema exceeds build version. */
/** App Panel debug snapshot copy (support reports). */
const APP_PANEL_DEBUG_SNAPSHOT_LEAF_KEYS = new Set([
  'copyDebugSnapshot',
  'copyDebugSnapshotButton',
  'debugSnapshotCopied',
  'debugSnapshotFailed',
]);

const DEBUG_SNAPSHOT_COPIED_KEY = 'appPanel.debugSnapshotCopied';

/** MT parses "Debug snapshot copied" as imperative "Debug [the] snapshot". */
const DEBUG_SNAPSHOT_COPIED_FALSE_FRIENDS = {
  fr: [
    {
      re: /^D[ée]boguer\b/i,
      hint: 'debugSnapshotCopied must be "Instantané de débogage copié…", not imperative "Déboguer"',
    },
  ],
  'pt-BR': [
    {
      re: /^Depurar\b/i,
      hint: 'debugSnapshotCopied must be "Instantâneo de depuração copiado…", not imperative "Depurar"',
    },
  ],
  ko: [
    {
      re: /^클립보드에 복사된\s+스냅샷\s+디버그$/,
      hint: 'debugSnapshotCopied word order should be "디버그 스냅샷이 클립보드에 복사되었습니다"',
    },
  ],
};

/** English "snapshot" loanword in locales that should fully translate debug snapshot UI. */
const DEBUG_SNAPSHOT_MIXED_EN_SNAPSHOT_RES = {
  nl: [
    {
      re: /\bfoutopsporing\s+snapshot\b/i,
      hint: 'use consistent "Debug-snapshot", not mixed EN "snapshot"',
    },
  ],
  fr: [
    {
      re: /\bsnapshot\b/i,
      hint: 'translate "snapshot" as "instantané", not English "snapshot"',
    },
  ],
};

/** German debugSnapshotFailed must match Debug-Snapshot term used elsewhere. */
const DE_DEBUG_SNAPSHOT_FAILED_WRONG_TERM_RE = /Fehlerbehebungs/i;

/** Machine translation often inserts spaces in the Mesh-Client product name. */
const MESH_CLIENT_SPACED_RE = /Mesh\s+-\s+Client/;

/** Lowercase mesh-client product name with CAT spaces around the hyphen. */
const MESH_CLIENT_LOWERCASE_SPACED_RE = /mesh\s+-\s+client/i;

/** Reticulum connection panel strings added with Phase B sidecar scaffold. */
const RETICULUM_CONNECTION_PANEL_LEAF_KEYS = new Set([
  'reticulumStackTitle',
  'reticulumStackHint',
  'reticulumStartStack',
  'reticulumStopStack',
  'reticulumRestartStack',
  'reticulumAutostart',
  'reticulumStackRunning',
  'reticulumNetworkTitle',
  'reticulumNetworkEmpty',
  'reticulumNetworkUnknown',
  'reticulumNetworkDisabled',
  'reticulumSidecarMissing',
  'reticulumSidecarBundledMissing',
  'reticulumSidecarCargoMissing',
  'reticulumSidecarStartFailed',
]);

/** networkPanel.* top-level Reticulum keys (not nested objects). */
const RETICULUM_NETWORK_PANEL_TOP_LEAF_KEYS = new Set([
  'reticulumConfigImportFailed',
  'reticulumConfigNotFound',
]);

/** Leaf keys that must not remain identical to English in Reticulum peer/interface table headers. */
export const RETICULUM_PEER_TABLE_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'actions',
  'hops',
  'path',
  'probe',
  'host',
]);

/** modulePanel field labels that must be translated (not left as English product tokens). */
export const MODULE_PANEL_MUST_TRANSLATE_IDENTICAL_KEYS = new Set([
  'modulePanel.fields.remoteHardware',
]);

/** Leaf keys that must not remain identical to English in Reticulum UI copy. */
const RETICULUM_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'reticulumStackRunning',
  'reticulumStopStack',
  'reticulumConfigNotFound',
  'shareInstance',
  'serialPort',
]);

/**
 * @param {string} flatKey
 * @param {string} leafKey
 * @param {string} enVal
 */
export function reticulumRequiresTranslation(flatKey, leafKey, enVal) {
  if (RETICULUM_MUST_TRANSLATE_LEAF_KEYS.has(leafKey)) return true;
  if (
    flatKey.startsWith('connectionPanel.reticulumPeers.') &&
    RETICULUM_PEER_TABLE_MUST_TRANSLATE_LEAF_KEYS.has(leafKey)
  ) {
    return true;
  }
  if (flatKey === 'connectionPanel.reticulumInterfaces.host' && enVal === 'Host') return true;
  if (leafKey === 'confirmTitle' && /Reticulum stack/i.test(enVal)) return true;
  if (leafKey === 'title' && /Import Reticulum config/i.test(enVal)) return true;
  if (leafKey === 'confirm' && enVal === 'Import') return true;
  if (leafKey === 'confirm' && enVal === 'Reset') return true;
  if (leafKey === 'delete' && enVal === 'Delete') return true;
  if (leafKey === 'deleteConfirm' && enVal === 'Delete') return true;
  if (flatKey.endsWith('reticulumIdentity.title') && enVal === 'Reticulum identity') return true;
  return false;
}

/** MT mistranslates UI Disable as parallax / unrelated accessibility jargon. */
const RETICULUM_DISABLE_PARALLAX_RE = /parallax/i;

const RETICULUM_DEFAULT_HUB_KEYS = [
  'connectionPanel.reticulumInterfaces.defaultHubsLabel',
  'connectionPanel.reticulumInterfaces.addDefaultHubs',
  'connectionPanel.reticulumInterfaces.addDefaultHubsAria',
  'connectionPanel.reticulumInterfaces.addDefaultHubsAllPresent',
  'connectionPanel.reticulumInterfaces.addDefaultHubsFailed',
];

/** Repeaters panel CLI hint must mention automatic pre-ping on multi-hop (middle sentence often dropped by MT). */
const REPEATERS_CLI_MULTI_HOP_HINT_KEY = 'repeatersPanel.cliMultiHopHint';
const REPEATERS_CLI_AUTO_PING_FAILED_KEY = 'repeatersPanel.cliAutoPingFailed';
const REPEATERS_CLI_DANGER_CONFIRM_ACTION_KEY = 'repeatersPanel.cliDangerConfirmAction';
const REPEATERS_CLI_DANGER_CONFIRM_ACTION_EN = 'Run command';

/** Locale-specific markers that the auto-ping middle sentence was translated (not exhaustive MT output). */
function repeatersCliAutoPingSentencePresent(val) {
  if (!/Ping/i.test(val)) return false;
  return /autom[aáàâä]t|automatic|自动|自動|자동|otomatik|otomatis|автоматич|автомат/i.test(val);
}

/** Known false friends for destructive CLI confirm button label. */
const REPEATERS_CLI_DANGER_CONFIRM_FALSE_FRIENDS = {
  es: [{ re: /Reproducir sonido/i, hint: 'confirm button must mean run command, not play sound' }],
  fr: [
    {
      re: /traçabilité/i,
      hint: 'cliMultiHopHint must use trace/route wording, not supply-chain traçabilité',
    },
  ],
  tr: [{ re: /çok sekmeli/i, hint: 'cliMultiHopHint must mean multi-hop, not multi-tab' }],
};

/** MT mistranslates network Host as recording venue / unrelated nouns. */
const RETICULUM_HOST_FALSE_FRIEND_RES = [
  {
    re: /Aufnehmende/i,
    hint: 'reticulumInterfaces.host must be Host/hostname, not recording-facility wording',
  },
];

/** MT mistranslates routing peers as colleagues, pressure, points, or people. */
const RETICULUM_PEER_NAME_FALSE_FRIEND_RES = [
  {
    re: /^Pressione$/i,
    hint: 'reticulumPeers.name must be peer wording, not Italian "Pressione" (pressure)',
  },
  {
    re: /^Ponto$/i,
    hint: 'reticulumPeers.name must be "Par/Peer", not Portuguese "Ponto" (point)',
  },
  {
    re: /^Kolega$/i,
    hint: 'reticulumPeers.name must be "Peer/Węzeł", not Polish colleague "Kolega"',
  },
  { re: /^Равны$/i, hint: 'reticulumPeers.name must be peer/node wording, not Russian "Равны"' },
  { re: /^Kişi$/i, hint: 'reticulumPeers.name must be "Eş/Peer", not Turkish "Kişi" (person)' },
  { re: /^同事$/, hint: 'reticulumPeers.name must be 对等节点/节点, not office colleague 同事' },
  {
    re: /^Sesama Rekan Kerja$/i,
    hint: 'reticulumPeers.name must be peer wording, not Indonesian coworker phrase',
  },
  {
    re: /^Колега$/i,
    hint: 'reticulumPeers.name must be "Вузол/Peer", not Ukrainian office colleague "Колега"',
  },
  { re: /^동료$/, hint: 'reticulumPeers.name must be "피어", not office colleague "동료"' },
  {
    re: /^Compañeros$/i,
    hint: 'reticulumPeers.name must be "Par/Peer", not Spanish companions "Compañeros"',
  },
  {
    re: /^Gleichrangige$/i,
    hint: 'reticulumPeers.name must be "Peer", not truncated German adjective "Gleichrangige"',
  },
];

/** MT confuses software stack running with chimney/pallet stacks or starting. */
const RETICULUM_STACK_RUNNING_FALSE_FRIENDS = {
  ru: [
    {
      re: /дымов/i,
      hint: 'reticulumStackRunning must be "Стек работает", not chimney stack "дымовая труба"',
    },
  ],
  pl: [
    {
      re: /^Bieżący stos$/i,
      hint: 'reticulumStackRunning must mean running, not "current stack" (Bieżący stos)',
    },
  ],
  uk: [
    {
      re: /^Запуск стека$/i,
      hint: 'reticulumStackRunning must be "Стек працює", not "Запуск стека" (starting)',
    },
  ],
  de: [
    {
      re: /^Stapel läuft$/i,
      hint: 'use software "Stack läuft", not physical pallet "Stapel läuft"',
    },
  ],
  nl: [
    {
      re: /^Stapel loopt$/i,
      hint: 'use "Stack actief/draait", not physical pallet "Stapel loopt"',
    },
  ],
  'pt-BR': [
    {
      re: /Empilhamento EM/i,
      hint: 'use "Pilha em execução", not garbled "Empilhamento EM execução"',
    },
  ],
};

/** MT mistranslates Stop stack as road barriers or physical pallet stacks. */
const RETICULUM_STOP_STACK_FALSE_FRIENDS = {
  pl: [
    {
      re: /ogranicznik/i,
      hint: 'reticulumStopStack must be "Zatrzymaj stos", not road barrier "ograniczników"',
    },
  ],
  de: [
    {
      re: /^Stapel stoppen$/i,
      hint: 'match "Stack stoppen", not physical pallet "Stapel stoppen"',
    },
  ],
};

/** Enable toggle mistranslated as Edit. */
const RETICULUM_ENABLE_EDIT_FALSE_FRIEND_RES = [
  {
    re: /^Редактировать$/i,
    hint: 'reticulum enable must be "Включить", not "Редактировать" (Edit)',
  },
];

/** Russian sidecar mistranslated as baby stroller (коляска). */
const RETICULUM_SIDECAR_STROLLER_RE = /коляск/i;

/** Extra probe column false friends beyond anemometer/transducer checks. */
const RETICULUM_PROBE_EXTRA_FALSE_FRIEND_RES = [
  { re: /^Taster$/i, hint: 'reticulumPeers.probe is probe action, not button "Taster"' },
  {
    re: /^Deşmeyin$/i,
    hint: 'reticulumPeers.probe must be noun "Sonda", not imperative "Deşmeyin"',
  },
];

/** Propagation nodes title mistranslated as reproduction or anatomical nodules. */
const RETICULUM_PROPAGATION_TITLE_FALSE_FRIEND_RES = [
  {
    re: /Voortplanting/i,
    hint: 'use "Propagatie", not biological reproduction "Voortplanting"',
  },
  {
    re: /Nódulos/i,
    hint: 'use "Nós de propagação", not anatomical "Nódulos"',
  },
];

/** Peer table Actions column mistranslated as interventions/measures. */
const RETICULUM_PEERS_ACTIONS_FALSE_FRIEND_RES = [
  { re: /^Maßnahmen$/i, hint: 'use "Aktionen" for table Actions column' },
  { re: /^Opatření$/i, hint: 'use "Akce" for table Actions column' },
  { re: /^Interventions$/i, hint: 'use "Actions" equivalent, not "Interventions"' },
];

/** MT mistranslates mesh Probe as weather/anemometer/transducer wording. */
const RETICULUM_PROBE_FALSE_FRIEND_RES = [
  {
    re: /anemometer/i,
    hint: 'reticulumPeers.probe must be short probe wording, not anemometer copy',
  },
  {
    re: /Преобразователь/i,
    hint: 'reticulumPeers.probe must be "Зонд/Probe", not transducer wording',
  },
  {
    re: /del tronco/i,
    hint: 'reticulumPeers.probe must be "Sonda/Probe", not "del tronco" garbage',
  },
  {
    re: /Датчик/i,
    hint: 'mesh probe must be "Зонд", not physical sensor "Датчик"',
  },
  {
    re: /датчик/i,
    hint: 'mesh probe must be "зонд", not physical sensor "датчик"',
  },
];

/** Remote-panel Shell section is a command shell (rnsh), not a physical casing/seashell. */
const RETICULUM_REMOTE_SHELL_SECTION_KEY = 'reticulumRemote.sections.shell';

const RETICULUM_REMOTE_SHELL_FALSE_FRIENDS = {
  de: [
    { re: /Gehäuse/i, hint: 'use command shell "Shell"/"Konsole", not device casing "Gehäuse"' },
  ],
  es: [{ re: /Cascar[óo]n/i, hint: 'use command shell "Shell", not eggshell "Cascarón"' }],
  it: [{ re: /Guscio/i, hint: 'use command shell "Shell", not seashell "Guscio"' }],
  pl: [{ re: /Muszla/i, hint: 'use command shell "Powłoka"/"Shell", not seashell "Muszla"' }],
  ja: [{ re: /貝殻/, hint: 'use command shell シェル, not seashell 貝殻' }],
  zh: [{ re: /壳体|貝殼/, hint: 'use command shell "Shell", not physical casing 壳体' }],
  ko: [{ re: /껍데기|조개/, hint: 'use command shell 셸, not seashell 껍데기' }],
  ru: [
    { re: /Обечайк/i, hint: 'use command shell "Shell"/"Оболочка", not vessel shell "Обечайка"' },
  ],
  uk: [{ re: /Контур/i, hint: 'use command shell "Оболонка"/"Shell", not contour "Контур"' }],
  nl: [{ re: /Schelp/i, hint: 'use command shell "Shell", not seashell "Schelp"' }],
  id: [{ re: /Kerang/i, hint: 'use command shell "Shell", not seashell "Kerang"' }],
};

/** Reticulum utility names (rnsh remote shell, rncp file copy) must survive translation verbatim. */
const RETICULUM_REMOTE_WIRE_TOKENS = [
  // Sentence-initial capitalization is fine; translating or dropping the token is not.
  { token: 'rncp', re: /\brncp\b/i },
  { token: 'rnsh', re: /\brnsh\b/i },
];

/** Keys carrying rncp/rnsh literals: Remote panel + Chat DM send-file control. */
const RETICULUM_REMOTE_WIRE_TOKEN_KEY_RE = /^(reticulumRemote\.|chatPanel\.rncp\.)/;

/** MT turns "other peers" into office colleagues on stack transport toggle. */
const RETICULUM_OTHER_PEERS_COLLEAGUE_RES = [
  { re: /\bKollegen\b/i, hint: 'use networking "Peers", not German office colleague "Kollegen"' },
  { re: /\bcolleagues\b/i, hint: 'use networking "peers", not office "colleagues"' },
];

/**
 * Broader office-colleague false friends for History/Contacts empty copy only
 * (too noisy for stack transport strings that legitimately reuse some lemmas).
 */
const HISTORY_EMPTY_PEER_COLLEAGUE_RES = [
  ...RETICULUM_OTHER_PEERS_COLLEAGUE_RES,
  { re: /\bkoleg/i, hint: 'use networking "peers", not Czech/Slovak office colleague "kolega"' },
  { re: /\bcompañer/i, hint: 'use networking "peers", not Spanish office "compañero"' },
  { re: /\bcollegh/i, hint: 'use networking "peers", not Italian office "colleghi"' },
  { re: /\bcollega'?s?\b/i, hint: 'use networking "peers", not Dutch office "collega"' },
  // Unicode-aware left boundary: ASCII \b is false between non-ASCII letters.
  {
    re: /(?:^|\P{L})równieśnik/iu,
    hint: 'use networking "peer", not Polish schoolmate "rówieśnik"',
  },
  {
    re: /(?:^|\P{L})коллег/iu,
    hint: 'use networking "peers/пиры", not Russian office "коллега"',
  },
  {
    re: /(?:^|\P{L})колег/iu,
    hint: 'use networking "peers/вузли", not Ukrainian office "колега"',
  },
  { re: /同僚/, hint: 'use networking ピア, not office colleague 同僚' },
  { re: /동료/, hint: 'use networking 피어, not office colleague 동료' },
  { re: /\brekan\b/i, hint: 'use networking "peer", not Indonesian coworker "rekan"' },
  { re: /同行/, hint: 'use networking 对等节点, not office 同行' },
];

/** UI History tab must mean message history, not school historiography / calendar date. */
const HISTORY_TAB_FALSE_FRIEND_RES = [
  { re: /^Dějepis$/i, hint: 'use UI "Historie", not school subject "Dějepis"' },
  { re: /^Geschichte$/i, hint: 'use message history "Verlauf", not general "Geschichte"' },
  { re: /^歴史$/, hint: 'use message history 履歴, not general history 歴史' },
  { re: /^Tarih$/i, hint: 'use message history "Geçmiş", not calendar date "Tarih"' },
  { re: /^Storia$/i, hint: 'use message history "Cronologia", not general "Storia"' },
];

/** Leaf keys allowed to stay identical to English in Reticulum UI copy. */
const RETICULUM_IDENTICAL_OK_LEAF_KEYS = new Set([
  'reticulumNetworkUnknown',
  'hops',
  'port',
  'hashLabel',
]);

/** @param {string} flatKey */
function isReticulumUiFlatKey(flatKey) {
  if (flatKey === 'aria.switchToReticulum') return true;
  if (flatKey.startsWith('connectionPanel.reticulum')) return true;
  if (flatKey.startsWith('networkPanel.reticulum')) return true;
  if (flatKey.startsWith('adminPanel.reticulum')) return true;
  if (flatKey.startsWith('reticulumRemote.')) return true;
  if (flatKey.startsWith('reticulumVoice.')) return true;
  if (flatKey.startsWith('chatPanel.rncp.')) return true;
  return false;
}

/**
 * @param {string} flatKey
 * @param {string} leafKey
 * @param {string} val
 * @param {string} enVal
 */
function isReticulumIdenticalEnglishOk(flatKey, leafKey, val, enVal) {
  if (RETICULUM_IDENTICAL_OK_LEAF_KEYS.has(leafKey)) return true;
  if (leafKey === 'hashLabel' && /LXMF/i.test(val) && /LXMF/i.test(enVal)) return true;
  if (flatKey.endsWith('reticulumPeers.name') && /^Peer$/i.test(val)) return true;
  return false;
}

const RETICULUM_SIDECAR_BUILD_CMD = 'pnpm run reticulum:sidecar:build';

/** Machine translation often breaks npm script colons or translates Rust/cargo as common nouns. */
const RETICULUM_SIDECAR_BUILD_SPACED_RE = /reticulum\s*:\s*sidecar\s*:\s*build/i;

const RETICULUM_STACK_HINT_PROTOCOL_TOKENS = ['LXMF', 'TCP', 'Auto'];

const RUSTUP_INSTALL_URL_HOST = 'rustup.rs';

/** @param {string} text */
function containsRustupInstallUrl(text) {
  const urlRe = /https?:\/\/[a-z0-9.-]+/gi;
  let match;
  while ((match = urlRe.exec(text)) !== null) {
    try {
      const candidate = match[0];
      const parsed = new URL(candidate.endsWith('/') ? candidate : `${candidate}/`);
      if (parsed.hostname === RUSTUP_INSTALL_URL_HOST) return true;
    } catch {
      // ignore malformed URL-like fragments in locale strings
    }
  }
  return false;
}

/** Programming-language Rust mistranslated as corrosion, karat, cargo freight, etc. */
const RUST_PROGRAMMING_FALSE_FRIEND_RES = [
  { re: /óxido/i, hint: 'use programming language "Rust", not Spanish "óxido" (oxide)' },
  { re: /\bKarat\b/i, hint: 'use programming language "Rust", not Indonesian "Karat"' },
  { re: /\bPas\b/i, hint: 'use programming language "Rust", not Turkish "Pas" (rust corrosion)' },
  { re: /\brez\b/i, hint: 'use programming language "Rust", not Czech "rez" (corrosion)' },
  { re: /[Rr]dzy\b/, hint: 'use programming language "Rust", not Polish "rdzy" (corrosion)' },
  { re: /rouille/i, hint: 'use programming language "Rust", not French "rouille" (corrosion)' },
  { re: /roest/i, hint: 'use programming language "Rust", not Dutch/German corrosion wording' },
  { re: /ferrugem/i, hint: 'use programming language "Rust", not Portuguese "ferrugem"' },
  { re: /ржав/i, hint: 'use programming language "Rust", not Russian rust-corrosion wording' },
  { re: /іржав/i, hint: 'use programming language "Rust", not Ukrainian rust-corrosion wording' },
  { re: /antiruggine/i, hint: 'use programming language "Rust", not Italian "antiruggine"' },
  { re: /錆/, hint: 'use programming language "Rust", not Japanese 錆 (corrosion)' },
  {
    re: /러스트/,
    hint: 'use Latin "Rust" for the programming language, not Korean transliteration',
  },
];

/** cargo package manager mistranslated as freight/load. */
const CARGO_TOOLCHAIN_FALSE_FRIEND_RES = [
  { re: /\bFracht\b/i, hint: 'use Rust package manager "cargo", not German "Fracht" (freight)' },
  {
    re: /\bcarga\b/i,
    hint: 'use Rust package manager "cargo", not Spanish/Portuguese "carga" (load)',
  },
  { re: /\bladunku\b/i, hint: 'use Rust package manager "cargo", not Polish "ładunku" (load)' },
  { re: /\bnáklad\b/i, hint: 'use Rust package manager "cargo", not Czech "náklad" (load)' },
  {
    re: /\bвантаж\b/i,
    hint: 'use Rust package manager "cargo", not Ukrainian "вантаж" (cargo freight)',
  },
  { re: /\bгруз\b/i, hint: 'use Rust package manager "cargo", not Russian "груз" (freight)' },
  {
    re: /\bkargo\b/i,
    hint: 'use Rust package manager "cargo", not Turkish/Indonesian freight "kargo"',
  },
  { re: /\blading\b/i, hint: 'use Rust package manager "cargo", not Dutch "lading" (freight)' },
  { re: /\bcarico\b/i, hint: 'use Rust package manager "cargo", not Italian "carico" (load)' },
  { re: /\b화물\b/, hint: 'use Rust package manager "cargo", not Korean 化물 (freight)' },
  { re: /\b货物\b/, hint: 'use Rust package manager "cargo", not Chinese 货物 (freight)' },
  { re: /\bカーゴ\b/, hint: 'use Rust package manager "cargo", not Japanese katakana freight' },
];

/**
 * @param {string} enVal
 * @param {string} val
 * @returns {string[]}
 */
function reticulumConnectionPanelLiteralIssues(enVal, val) {
  const issues = [];
  if (enVal.includes(RETICULUM_SIDECAR_BUILD_CMD)) {
    if (!val.includes(RETICULUM_SIDECAR_BUILD_CMD)) {
      issues.push(
        `reticulum sidecar build command must appear exactly as \`${RETICULUM_SIDECAR_BUILD_CMD}\``,
      );
    }
    if (RETICULUM_SIDECAR_BUILD_SPACED_RE.test(val) && !val.includes(RETICULUM_SIDECAR_BUILD_CMD)) {
      issues.push('reticulum:sidecar:build command must not insert spaces around colons');
    }
  }
  if (enVal.includes('mesh-client') && MESH_CLIENT_LOWERCASE_SPACED_RE.test(val)) {
    issues.push('use "mesh-client" without spaces around the hyphen (not "mesh - client")');
  }
  if (/\bRust\b/.test(enVal) && !/\bRust\b/.test(val)) {
    issues.push('keep programming language name "Rust" untranslated');
  }
  if (enVal.includes('(cargo)') && !/\bcargo\b/.test(val)) {
    issues.push('keep Rust package manager name "cargo" untranslated');
  }
  if (containsRustupInstallUrl(enVal) && !containsRustupInstallUrl(val)) {
    issues.push('keep rustup install URL https://rustup.rs verbatim');
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function isReticulumQualityKey(flatKey, leafKey) {
  const isConnectionTopLevel =
    flatKey.startsWith('connectionPanel.') && RETICULUM_CONNECTION_PANEL_LEAF_KEYS.has(leafKey);
  const isNetworkTopLevel =
    flatKey.startsWith('networkPanel.') && RETICULUM_NETWORK_PANEL_TOP_LEAF_KEYS.has(leafKey);
  const isNestedReticulum =
    flatKey.startsWith('connectionPanel.reticulum') ||
    flatKey.startsWith('networkPanel.reticulum') ||
    flatKey.startsWith('adminPanel.reticulum') ||
    flatKey.startsWith('reticulumRemote.') ||
    flatKey.startsWith('reticulumVoice.') ||
    flatKey.startsWith('chatPanel.rncp.');
  return (
    isConnectionTopLevel ||
    isNetworkTopLevel ||
    isNestedReticulum ||
    flatKey === 'aria.switchToReticulum'
  );
}

function collectReticulumTranslationIssues(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (!isReticulumUiFlatKey(flatKey)) {
    return issues;
  }

  const isConnectionTopLevel =
    flatKey.startsWith('connectionPanel.') && RETICULUM_CONNECTION_PANEL_LEAF_KEYS.has(leafKey);
  const isNetworkTopLevel =
    flatKey.startsWith('networkPanel.') && RETICULUM_NETWORK_PANEL_TOP_LEAF_KEYS.has(leafKey);
  const isNestedReticulum =
    flatKey.startsWith('connectionPanel.reticulum') ||
    flatKey.startsWith('networkPanel.reticulum') ||
    flatKey.startsWith('adminPanel.reticulum') ||
    flatKey.startsWith('reticulumRemote.') ||
    flatKey.startsWith('reticulumVoice.') ||
    flatKey.startsWith('chatPanel.rncp.');

  if (
    !isConnectionTopLevel &&
    !isNetworkTopLevel &&
    !isNestedReticulum &&
    flatKey !== 'aria.switchToReticulum'
  ) {
    return issues;
  }

  if (
    locale !== 'en' &&
    val === enVal &&
    reticulumRequiresTranslation(flatKey, leafKey, enVal) &&
    !isReticulumIdenticalEnglishOk(flatKey, leafKey, val, enVal)
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }

  if (leafKey === 'reticulumNetworkDisabled' && locale !== 'en' && /^disabled$/i.test(val)) {
    issues.push('translate reticulumNetworkDisabled — do not leave English "disabled"');
  }
  return issues;
}

function collectReticulumIfaceRule1(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (leafKey === 'reticulumStackHint' && locale !== 'en') {
    for (const token of RETICULUM_STACK_HINT_PROTOCOL_TOKENS) {
      if (enVal.includes(token) && !val.includes(token)) {
        issues.push(`reticulumStackHint must preserve protocol token "${token}"`);
      }
    }
  }
  return issues;
}

function collectReticulumIfaceRule2(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey.endsWith('.disable') || flatKey.endsWith('.enable')) &&
    enVal === 'Disable' &&
    RETICULUM_DISABLE_PARALLAX_RE.test(val)
  ) {
    issues.push('reticulum disable label must not use parallax/accessibility false-friend wording');
  }
  return issues;
}

function collectReticulumIfaceRule3(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.endsWith('reticulumInterfaces.host') && enVal === 'Host') {
    for (const { re, hint } of RETICULUM_HOST_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum host false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumIfaceRule4(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.endsWith('reticulumPeers.name') && enVal === 'Peer') {
    for (const { re, hint } of RETICULUM_PEER_NAME_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum peer name false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumIfaceRule5(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.endsWith('reticulumPeers.probe') && enVal === 'Probe') {
    for (const { re, hint } of RETICULUM_PROBE_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum probe false friend: ${hint}`);
      }
    }
    for (const { re, hint } of RETICULUM_PROBE_EXTRA_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum probe false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumIfaceRule6(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.endsWith('reticulumPeers.actions') && enVal === 'Actions') {
    for (const { re, hint } of RETICULUM_PEERS_ACTIONS_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum peers actions false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumStackAndPropagationIssues(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    flatKey.endsWith('reticulumPropagation.title') &&
    enVal === 'Propagation nodes' &&
    locale !== 'en'
  ) {
    for (const { re, hint } of RETICULUM_PROPAGATION_TITLE_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum propagation title false friend: ${hint}`);
      }
    }
  }

  if (leafKey === 'reticulumStackRunning' && locale !== 'en') {
    for (const { re, hint } of RETICULUM_STACK_RUNNING_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`reticulum stack running false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumVoiceRule1(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === 'reticulumVoice.answer' && enVal === 'Answer' && locale !== 'en') {
    if (/^(Antwort|Antwoord)$/i.test(val)) {
      issues.push(
        'reticulumVoice.answer must be a phone accept verb (e.g. Annehmen/Beantwoorden), not noun Antwort/Antwoord',
      );
    }
  }
  return issues;
}

function collectReticulumVoiceRule2(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === 'reticulumVoice.capabilityUnknownShort' && enVal === '?' && locale !== 'en') {
    if (val.trim().length > 2 || /\s/.test(val) || /^\.\?/.test(val)) {
      issues.push(
        'reticulumVoice.capabilityUnknownShort must stay a short "?" badge, not a sentence',
      );
    }
  }
  return issues;
}

function collectReticulumVoiceRule3(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === 'reticulumVoice.errors.noIdentity' && locale !== 'en') {
    if (/\bKollegen\b/i.test(val) || /\bcollega\b/i.test(val)) {
      issues.push(
        'reticulumVoice.errors.noIdentity must use peer wording, not office-colleague false friends',
      );
    }
  }
  return issues;
}

function collectReticulumVoiceRule4(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.startsWith('reticulumVoice.') && locale !== 'en') {
    for (const token of ['LXST', 'Sideband', 'rsLXST', 'mesh-client', 'Ratspeak']) {
      if (enVal.includes(token) && !val.includes(token)) {
        issues.push(`reticulumVoice key must preserve wire/product token "${token}"`);
        break;
      }
    }
  }
  return issues;
}

function collectReticulumActionRule1(ctx) {
  const { locale, val, leafKey } = ctx;
  const issues = [];
  if (leafKey === 'reticulumStopStack' && locale !== 'en') {
    for (const { re, hint } of RETICULUM_STOP_STACK_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`reticulum stop stack false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumActionRule2(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey.endsWith('.enable') || flatKey.endsWith('reticulumPropagation.enable')) &&
    enVal === 'Enable'
  ) {
    for (const { re, hint } of RETICULUM_ENABLE_EDIT_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum enable false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumActionRule3(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey.endsWith('reticulumInterfaces.bleAvailable') &&
    enVal.includes('sidecar') &&
    RETICULUM_SIDECAR_STROLLER_RE.test(val)
  ) {
    issues.push(
      'reticulum sidecar false friend: use sidecar process wording, not stroller "коляска"',
    );
  }
  return issues;
}

function collectReticulumActionRule4(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.endsWith('reticulumStackSettings.enableTransport') && enVal.includes('other peers')) {
    for (const { re, hint } of RETICULUM_OTHER_PEERS_COLLEAGUE_RES) {
      if (re.test(val)) {
        issues.push(`reticulum transport peers false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumHistoryRule1(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (
    flatKey === 'peerListPanel.emptyHistory' ||
    flatKey === 'peerListPanel.emptyContacts' ||
    flatKey === 'nodeListPanel.emptyHistory'
  ) {
    for (const { re, hint } of HISTORY_EMPTY_PEER_COLLEAGUE_RES) {
      if (re.test(val)) {
        issues.push(`History/Contacts peers false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumHistoryRule2(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === 'peerListPanel.tabHistory' || flatKey === 'nodeListPanel.tabHistory') {
    for (const { re, hint } of HISTORY_TAB_FALSE_FRIEND_RES) {
      if (re.test(val.trim())) {
        issues.push(`History tab false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function collectReticulumHistoryRule3(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey === 'peerDetailModal.removeContact' ||
      flatKey === 'peerDetailModal.removeContactConfirmTitle') &&
    /Kontaktlinsen|lentilles de contact/i.test(val)
  ) {
    issues.push(
      'peerDetailModal remove-contact false friend: contact lens wording instead of saved contact',
    );
  }

  for (const issue of reticulumConnectionPanelLiteralIssues(enVal, val)) {
    issues.push(issue);
  }
  return issues;
}

function collectReticulumSidecarIssues(ctx) {
  const { locale, val, leafKey } = ctx;
  const issues = [];
  if (leafKey === 'reticulumSidecarMissing' || leafKey === 'reticulumSidecarCargoMissing') {
    for (const { re, hint } of RUST_PROGRAMMING_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum sidecar Rust false friend: ${hint}`);
      }
    }
  }

  if (leafKey === 'reticulumSidecarCargoMissing') {
    for (const { re, hint } of CARGO_TOOLCHAIN_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulum sidecar cargo false friend: ${hint}`);
      }
    }
  }

  if (leafKey === 'reticulumSidecarStartFailed' && locale === 'ja' && /網膜/.test(val)) {
    issues.push('reticulumSidecarStartFailed uses 網膜 (retina) — use Reticulum stack wording');
  }
  return issues;
}

function checkReticulumConnectionPanelIssues(ctx) {
  const { flatKey, leafKey } = ctx;
  if (!isReticulumUiFlatKey(flatKey)) return [];
  if (!isReticulumQualityKey(flatKey, leafKey)) return [];
  return [
    ...collectReticulumTranslationIssues(ctx),
    ...collectReticulumIfaceRule1(ctx),
    ...collectReticulumIfaceRule2(ctx),
    ...collectReticulumIfaceRule3(ctx),
    ...collectReticulumIfaceRule4(ctx),
    ...collectReticulumIfaceRule5(ctx),
    ...collectReticulumIfaceRule6(ctx),
    ...collectReticulumStackAndPropagationIssues(ctx),
    ...collectReticulumVoiceRule1(ctx),
    ...collectReticulumVoiceRule2(ctx),
    ...collectReticulumVoiceRule3(ctx),
    ...collectReticulumVoiceRule4(ctx),
    ...collectReticulumActionRule1(ctx),
    ...collectReticulumActionRule2(ctx),
    ...collectReticulumActionRule3(ctx),
    ...collectReticulumActionRule4(ctx),
    ...collectReticulumHistoryRule1(ctx),
    ...collectReticulumHistoryRule2(ctx),
    ...collectReticulumHistoryRule3(ctx),
    ...collectReticulumSidecarIssues(ctx),
  ];
}

/**
 * Remote panel (rnsh shell + rncp transfer) and Chat DM rncp control quality checks.
 *
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
/**
 * Top-level `reticulumPropagation.*` keys (Network section) — not under connectionPanel.
 * Catches English rewrite drift that key-parity / --audit cannot see.
 */
function checkReticulumPropagationModeHelpIssuesRule1(ctx) {
  const { locale, flatKey } = ctx;
  const issues = [];
  if (!flatKey.startsWith('reticulumPropagation.') || locale === 'en') return issues;

  // Wire paths must stay English literals in hosting/sync copy.
  return issues;
}

function checkReticulumPropagationModeHelpIssuesRule2(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey === 'reticulumPropagation.localHostHint' ||
      flatKey === 'reticulumPropagation.enableLocalHostConfirmBody') &&
    /\/offer/.test(enVal) &&
    /\/get/.test(enVal)
  ) {
    if (!/\/offer/.test(val) || !/\/get/.test(val)) {
      issues.push(
        `${flatKey} must keep wire paths /offer and /get (do not translate protocol routes)`,
      );
    }
  }

  // EN moved from "local inbox" → "local propagation node"; catch leftover mailbox copy.
  return issues;
}

function checkReticulumPropagationModeHelpIssuesRule3(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey === 'reticulumPropagation.syncLocalSettled' ||
      flatKey === 'reticulumPropagation.modeHelpAuto' ||
      flatKey === 'reticulumPropagation.modeHelpManual') &&
    /local propagation node/i.test(enVal)
  ) {
    const inboxMarkers = [
      /Posteingang/i,
      /boîte de réception/i,
      /bandeja de entrada/i,
      /casella di posta/i,
      /收件箱/,
      /受信トレイ/,
      /받은편지함/,
      /doručenou poštou/i,
      /lokalen Posteingang/i,
    ];
    for (const re of inboxMarkers) {
      if (re.test(val)) {
        issues.push(
          `${flatKey} is stale: still says inbox/mailbox (must say local propagation node)`,
        );
        break;
      }
    }
  }
  return issues;
}

function checkReticulumPropagationModeHelpIssuesRule4(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === 'reticulumPropagation.modeHelpAuto' &&
    /one-time syncs the best Discovered/i.test(enVal)
  ) {
    const legacyAutoMarkers = [
      /Preferred (is )?managed/i,
      /managed for you/i,
      /manual Preferred controls are disabled/i,
      /Set preferred and Add/i,
      /wird für Sie verwaltet/i,
      /se gestiona por usted/i,
      /est géré pour vous/i,
      /gestito per te/i,
      /voor u beheerd/i,
      /zarządzany za Ciebie/i,
      /gerenciado para você/i,
      /управляется за вас/i,
      /керується за вас/i,
      /sizin için yönetilir/i,
      /dikelola untuk Anda/i,
      /が管理されます/i,
      /관리됩니다/i,
      /为您管理/i,
      /Manuelle Bevorzugte? Steuerelemente sind deaktiviert/i,
      /controles preferidos manuales están desactivados/i,
      /commandes préférées manuelles sont désactivées/i,
      /手動優先コントロールは無効/i,
      /手动首选控件已禁用/i,
    ];
    for (const re of legacyAutoMarkers) {
      if (re.test(val)) {
        issues.push(
          'reticulumPropagation.modeHelpAuto is stale: still describes Preferred-managed Auto (must match one-time Discovered sync, no Preferred write)',
        );
        break;
      }
    }
  }
  return issues;
}

function checkReticulumPropagationModeHelpIssuesRule5(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === 'reticulumPropagation.syncLocalLoading' && /still loading/i.test(enVal)) {
    // Split on sentence punctuation only so Japanese/Chinese clauses without whitespace still separate.
    const clauses = val
      .split(/(?<=[.!?。！？])/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const second = clauses.length >= 2 ? clauses[1] : '';
    if (second.length > 0) {
      const mentionsLoading =
        /load|charg|carga|caric|lad|načít|ładow|carreg|загруз|завантаж|yükl|muat|読み込|로드|加载|載入/i.test(
          second,
        );
      // Unicode-safe: CJK sync terms have no ASCII word boundaries.
      const mentionsSyncOnly =
        /(?:^|[^\p{L}\p{N}_])(?:sync|synchron|sincron|синхрон|동기|同期|同步)\p{L}*/iu.test(
          second,
        ) && !mentionsLoading;
      if (mentionsSyncOnly) {
        issues.push(
          'reticulumPropagation.syncLocalLoading pronoun: second clause must refer to loading finishing, not sync finishing',
        );
      }
    }
  }
  return issues;
}

function checkReticulumPropagationModeHelpIssuesRule6(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === 'reticulumPropagation.modeHelpManual' &&
    /^Manual:/i.test(enVal) &&
    locale === 'cs' &&
    /^Příručka:/i.test(val)
  ) {
    issues.push(
      'reticulumPropagation.modeHelpManual cs false friend: use Ručně:/Manuálně: (mode), not Příručka: (handbook)',
    );
  }

  return issues;
}

function checkReticulumPropagationModeHelpIssues(ctx) {
  return [
    ...checkReticulumPropagationModeHelpIssuesRule1(ctx),
    ...checkReticulumPropagationModeHelpIssuesRule2(ctx),
    ...checkReticulumPropagationModeHelpIssuesRule3(ctx),
    ...checkReticulumPropagationModeHelpIssuesRule4(ctx),
    ...checkReticulumPropagationModeHelpIssuesRule5(ctx),
    ...checkReticulumPropagationModeHelpIssuesRule6(ctx),
  ];
}

function checkReticulumRemoteIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en') return issues;

  if (flatKey === RETICULUM_REMOTE_SHELL_SECTION_KEY) {
    for (const { re, hint } of RETICULUM_REMOTE_SHELL_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`reticulumRemote shell false friend: ${hint}`);
      }
    }
  }

  if (RETICULUM_REMOTE_WIRE_TOKEN_KEY_RE.test(flatKey)) {
    for (const { token, re } of RETICULUM_REMOTE_WIRE_TOKENS) {
      if (re.test(enVal) && !re.test(val)) {
        issues.push(
          `must preserve Reticulum utility name "${token}" from English (do not translate it)`,
        );
      }
    }
  }

  return issues;
}

const MESHCORE_OPEN_WIRE_APP_LEAF_KEYS = new Set([
  'meshcoreOpenWireExperimentalTitle',
  'meshcoreOpenWireCompatLabel',
  'meshcoreOpenWireCompatHint',
]);

/** Chat composer Giphy / MeshCore Open g: wire copy. */
const MESHCORE_GIF_WIRE_CHAT_LEAF_KEYS = new Set([
  'meshcoreGifButton',
  'meshcoreGifButtonHint',
  'meshcoreGifTitle',
  'meshcoreGifHint',
  'meshcoreGifPlaceholder',
  'meshcoreGifSend',
  'meshcoreGifInvalid',
]);

/** MeshCore mesh reaction picker (added with Open wire / tapback work). */
const MESHCORE_REACTION_UI_LEAF_KEYS = new Set([
  'meshcoreReactionPickerLabel',
  'meshcoreReactionEmojiOption',
  'meshcoreReactionNotInteroperable',
]);

/** connectionBanner USB serial reselect CTA (added with zombie-port recovery). */
const CONNECTION_BANNER_SERIAL_RESELECT_ACTION_KEY = 'connectionBanner.serialReselectAction';

/** MT often copies COM-port picker ellipsis into the reselect action label. */
const SERIAL_RESELECT_ACTION_FALSE_FRIEND_RES = [
  { re: /COM…/, hint: 'serialReselectAction must not include COM… placeholder text' },
  {
    re: /\bporto\s+serie\b/i,
    hint: 'serialReselectAction use Spanish "puerto serie", not Portuguese "porto"',
  },
];

/** MT mistranslates "bare GIF id" as naked/empty instead of without g: prefix. */
const MESHCORE_GIF_HINT_BARE_FALSE_FRIEND_RES = [
  { re: /\bholého\b/i, hint: 'bare GIF id means without g: prefix, not Czech "holý/naked"' },
  { re: /\bkosong\b/i, hint: 'bare GIF id means without prefix, not Indonesian "empty/kosong"' },
];

/** MT inserts spaces inside Ukrainian apostrophe words (з 'єднання, пам 'ять). */
const UK_BROKEN_APOSTROPHE_RE =
  /[\s(][а-яіїєґА-ЯІЇЄҐ]+\s+'|[а-яіїєґА-ЯІЇЄҐ]\s+'|[а-яіїєґА-ЯІЇЄҐ]'\s+[а-яіїєґ]/;

/** MT confuses "React with" and "Contact" on meshcoreReactionEmojiOption. */
const MESHCORE_REACTION_EMOJI_OPTION_FALSE_FRIENDS = {
  uk: [
    {
      re: /Зв\s*'?яжіться/i,
      hint: 'meshcoreReactionEmojiOption must be "Реагуйте з {{emoji}}", not contact "Зв\'яжіться"',
    },
  ],
  nl: [
    {
      re: /\bmaasreactie\b/i,
      hint: 'use "mesh-reactie", not fabric "maasreactie"',
    },
  ],
};

/** roomsPanel sidebar collapse/expand controls (MeshCore Room servers). */
const ROOMS_LIST_COLLAPSE_LEAF_KEYS = new Set(['collapseRoomList', 'expandRoomList']);

/** MT leaves English "Open-aware" in meshcoreOpenWireCompatHint. */
const OPEN_AWARE_ENGLISH_RE = /\bOpen\s*-?\s*aware\b/i;

/** MT mistranslates mesh "companion wire format" as physical cable/wiring. */
const COMPANION_WIRE_PHYSICAL_FALSE_FRIEND_RES = [
  { re: /metaaldraad/i, hint: 'use companion wire protocol format, not metal "metaaldraad"' },
  {
    re: /Begleitdraht/i,
    hint: 'use "Companion-Wire-Format", not physical cable "Begleitdraht"',
  },
  {
    re: /Przerwa w przewodzie/i,
    hint: 'title is MeshCore Open wire format, not a break/pause in a cable',
  },
  { re: /przewód towarzyszą/i, hint: 'use companion wire format, not "przewód towarzyszący"' },
  { re: /cavo associato/i, hint: 'use companion wire format, not "cavo associato"' },
  { re: /cable complementario/i, hint: 'use companion wire format, not "cable complementario"' },
  { re: /fio complementar/i, hint: 'use companion wire format, not "fio complementar"' },
  { re: /doprovodného drátu/i, hint: 'use companion wire format, not "doprovodný drát"' },
  { re: /kawat pendamping/i, hint: 'use companion wire format, not "kawat pendamping"' },
  { re: /tamamlayıcı kablo/i, hint: 'use companion wire format, not "tamamlayıcı kablo"' },
  { re: /сопутствующего провода/i, hint: 'use companion wire format, not "сопутствующий провод"' },
  { re: /супутнього дроту/i, hint: 'use companion wire format, not "супутній дріт"' },
  { re: /配套电线/, hint: 'use companion wire format, not electrical "配套电线"' },
];

/** MT confuses keyed text replies with encryption/typing/encoding. */
const KEYED_REPLY_FALSE_FRIENDS = {
  de: [
    {
      re: /verschlüsselte/i,
      hint: 'use "mit Schlüssel" for keyed replies, not encrypted "verschlüsselte"',
    },
  ],
  it: [
    {
      re: /\bdigitate\b/i,
      hint: 'use "con chiave" for keyed replies, not typed "digitate"',
    },
  ],
  nl: [
    {
      re: /gecodeerde/i,
      hint: 'use "met sleutel" for keyed replies, not encoded "gecodeerde"',
    },
  ],
};

/**
 * @param {string} enVal
 * @param {string} val
 * @returns {string[]}
 */
function meshcoreOpenWireProtocolTokenIssues(enVal, val) {
  const issues = [];
  if (enVal.includes('@[Name#key]')) {
    if (!val.includes('@[Name#key]')) {
      if (/@[\s\u00a0]+\[|@\[\s|Name\s+#|#\s+key/i.test(val)) {
        issues.push('preserve wire token "@[Name#key]" without spaces inside brackets');
      } else {
        issues.push('preserve wire token "@[Name#key]" from English');
      }
    }
  }
  if (enVal.includes('g:ID') && !val.includes('g:ID') && /g:\s+ID/i.test(val)) {
    issues.push('preserve wire token "g:ID" without space after colon');
  }
  if (enVal.includes('r:') && /r\s+:/.test(val)) {
    issues.push('preserve wire prefix "r:" without space before colon');
  }
  if (enVal.includes('g:') && /g\s+:/.test(val)) {
    issues.push('preserve wire prefix "g:" without space before colon');
  }
  return issues;
}

function isMeshcoreOpenWireUiLeafKey(leafKey) {
  return (
    MESHCORE_OPEN_WIRE_APP_LEAF_KEYS.has(leafKey) || MESHCORE_GIF_WIRE_CHAT_LEAF_KEYS.has(leafKey)
  );
}

/** English UI nav left in auto-translated meshcoreDistanceFilterHint. */
const UNTRANSLATED_APP_APPEARANCE_NAV_RE = /App\s*→\s*Appearance/i;

/** MT drops the App tab name before → appearanceSection. */
const ORPHAN_UI_ARROW_NAV_RE = /\b(?:in|ve|na|w|vo)\s+→/i;

/**
 * MT often mistranslates UI "loading spinner" as textile/industrial equipment.
 * Checked only on appPanel.reduceMotionDesc where English mentions "Loading spinners".
 */
const REDUCE_MOTION_LOADING_SPINNER_FALSE_FRIENDS = {
  es: [
    {
      re: /girador(es)?\s+de\s+carga/i,
      hint: 'use "indicadores de carga" or "spinners de carga", not textile "girador de carga"',
    },
  ],
  'pt-BR': [
    {
      re: /girador(es)?\s+de\s+carga/i,
      hint: 'use "spinners de carregamento", not textile "girador de carga"',
    },
  ],
  pl: [
    {
      re: /tarcz\s+obrotow/i,
      hint: 'use "wskaźniki ładowania", not rotating-disk "tarcze obrotowe"',
    },
  ],
  ru: [
    {
      re: /вращател/i,
      hint: 'use "индикаторы загрузки", not mechanical "вращатели"',
    },
  ],
  tr: [
    {
      re: /iplikçi/i,
      hint: 'use "yükleme göstergesi", not textile "iplikçi"',
    },
  ],
  id: [
    {
      re: /\bpemintal\b/i,
      hint: 'use "spinner pemuatan", not textile "pemintal"',
    },
  ],
  zh: [
    {
      re: /旋转器/,
      hint: 'use "加载指示器" or "加载动画", not mechanical "旋转器"',
    },
  ],
};

/** MT sometimes translates "still animate" as "still active/alive". */
const REDUCE_MOTION_STILL_ANIMATE_FALSE_FRIENDS = {
  nl: [
    {
      re: /blijft\s+actief/i,
      hint: 'use "blijven geanimeerd", not "blijft actief" (still active)',
    },
  ],
  it: [
    {
      re: /ancora\s+attiv/i,
      hint: 'use "restano animati", not "ancora attivi" (still active)',
    },
  ],
  id: [
    {
      re: /masih\s+bernyawa/i,
      hint: 'use "tetap animasi", not "masih bernyawa" (still alive)',
    },
  ],
};

/** Keys or English copy that refer to MeshCore/Meshtastic adverts (not TV/commercial ads). */
function isMeshAdvertUiKey(flatKey, enVal) {
  return (
    /advert|floodAdvert/i.test(flatKey) ||
    /\bflood advert\b/i.test(enVal) ||
    /\badvert\b/i.test(enVal)
  );
}

/** German MT confuses Meshtastic device roles with unrelated business/woodworking terms. */
const DE_DEVICE_ROLE_FALSE_FRIENDS = [
  {
    re: /\bOberfräse\b/,
    hint: '"Oberfräse" is woodworking equipment — use "Router" for the device role',
  },
  {
    re: /\bAuftraggeber\b/,
    hint: '"Auftraggeber" means contractor/principal — use "Client" for the device role',
  },
  {
    re: /\bKundenstamm\b/,
    hint: '"Kundenstamm" means customer base — use "Client-Basis" for Client Base role',
  },
];

/** Default-password hint placeholders — must stay short literals, not MT sentences. */
const ROOMS_PANEL_PASSWORD_PLACEHOLDER_KEYS = new Set([
  'guestPasswordPlaceholder',
  'adminPasswordPlaceholder',
]);

const ROOMS_PANEL_PASSWORD_PLACEHOLDER_MAX_LEN = 24;

/** Four or more whitespace-separated tokens, or sentence-ending punctuation. */
function looksLikePasswordPlaceholderSentence(text) {
  if (/[.!?]/.test(text)) return true;
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  return tokens.length >= 4;
}

/** roomsPanel leaf keys that must not remain identical to English. */
const ROOMS_PANEL_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'readOnlyBadge',
  'aclLevelLabel',
  'aclLevelAdmin',
  'postButton',
  'postCount',
  'syncInterval120',
  'syncInterval240',
  'unreadPosts',
]);

/** Hints that describe the wire default guest password (literal hello, not a greeting translation). */
const ROOMS_PANEL_LITERAL_HELLO_KEYS = new Set([
  'loginHelp',
  'adminLoginHelp',
  'emptyGuestLoginHint',
  'loginAllSavedTooltip',
]);

/**
 * Auto-translate often replaces the MeshCore default password "hello" with a localized greeting.
 * Only checked on ROOMS_PANEL_LITERAL_HELLO_KEYS when English mentions "hello".
 * Returns opaque issue codes; human-readable log copy lives in check-i18n.mjs (CodeQL).
 */
const ROOMS_HELLO_PASSWORD_FALSE_FRIEND_RES = {
  cs: [/\bahoj\b/i],
  de: [/\bHallo\b/i],
  es: [/\bhola\b/i],
  fr: [/bonjour/i],
  id: [/\bhalo\b/i],
  it: [/\bciao\b/i],
  'pt-BR': [/\bolá\b/i],
  nl: [/\bhallo\b/i],
  pl: [/\bwitaj\b/i],
  ru: [/привет/i],
  tr: [/merhaba/i],
  uk: [/привіт/i],
};

/** Opaque locale-quality codes for MeshCore wire-password hint checks. */
const LOCALE_QUALITY_ROOMS_HELLO_MISSING_LITERAL = 'rooms-hello-missing-literal';

function roomsHelloFalseFriendIssueCode(locale) {
  return `rooms-hello-false-friend:${locale}`;
}

/** Outdated loginHelp that tells users to leave the field empty instead of Continue read-only. */
const STALE_ROOMS_LOGIN_HELP_RES = [
  /leave (?:it )?empty/i,
  /leave blank/i,
  /leer lassen/i,
  /laissez vide/i,
  /deixe em branco/i,
  /dejar vac[ií]o/i,
  /lasciare vuoto/i,
  /ponechte pr[aá]zdn[eé]/i,
  /pozostaw puste/i,
  /biarkan kosong/i,
  /boş bırak/i,
  /留空/,
  /空白のまま/,
  /비워\s*둡/,
  /залиште порожнім/i,
  /оставьте пустым/i,
];

/** Polish MT often uses "Nowość" (novelty) instead of "new" for unread counts. */
const PL_UNREAD_NOWOSC_RE = /Nowość/i;

/** chatPanel.composeLimit.approaching is a numeric ratio; identical "{{count}} / {{limit}}" is OK. */
const COMPOSE_LIMIT_NUMERIC_LEAF_KEYS = new Set(['approaching']);

const CHAT_PANEL_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'replyRequiresPacketId',
  'queueButton',
  'outboxStatusQueued',
  'outboxStatusSending',
  'outboxStatusBlocked',
  'outboxStatusFailed',
  'retryOutboxMessage',
  'retryOutbox',
  'cancelOutboxMessage',
  'dayToday',
  'dayYesterday',
  'newMessagesDivider',
  'emptyNoSearchMatches',
  'emptyNoDmMessages',
  'emptyNoMessagesYet',
  'emptyConnectFirst',
  'attachFile',
  'attachFileHint',
  'attachDmOnly',
  'composePlaceholderSelectDm',
  'selectDmFirst',
  'emptySelectDm',
  'noDmConversations',
  'noDmConversationsReticulum',
  'reticulumSendDelivered',
  'reticulumSendSending',
  'reticulumSendFailed',
  'reticulumSendPaper',
  'reticulumSendPaperTooltip',
  'shareAsPaper',
  'shareAsPaperAria',
  'shareAsPaperTitle',
  'shareAsPaperMessageLabel',
  'shareAsPaperGenerate',
  'shareAsPaperHint',
  'shareAsPaperCopyUri',
  'shareAsPaperCopied',
  'shareAsPaperCopyFailed',
  'shareAsPaperClose',
  'shareAsPaperEmpty',
  'shareAsPaperFailed',
  'shareAsPaperIdentityUnknown',
  'shareAsPaperTooLarge',
  'scanPaper',
  'scanPaperAria',
  'scanPaperHint',
]);

/** Reticulum DM-only chat copy — contact must not become customer inquiry (문의). */
const CHAT_RETICULUM_CONTACT_FALSE_FRIENDS = {
  ko: [{ re: /문의/, hint: 'use 연락처 (contact), not customer inquiry "문의"' }],
};

/** chatPanel outbox / date divider keys checked for known auto-translate false friends. */
const CHAT_PANEL_OUTBOX_UI_LEAF_KEYS = new Set([
  'outboxStatusQueued',
  'outboxStatusSending',
  'outboxStatusBlocked',
  'outboxStatusFailed',
  'retryOutbox',
  'cancelOutboxMessage',
  'dayToday',
  'dayYesterday',
  'newMessagesDivider',
]);

/**
 * Machine translation often mistranslates chat outbox status and chat date dividers.
 * Matched on chatPanel.* keys listed in CHAT_PANEL_OUTBOX_UI_LEAF_KEYS.
 */
const CHAT_PANEL_OUTBOX_UI_FALSE_FRIENDS = {
  de: [
    {
      re: /^Nicht bestanden$/i,
      hint: 'outboxStatusFailed use "Fehlgeschlagen", not exam "Nicht bestanden"',
    },
  ],
  es: [{ re: /En la actualidad/i, hint: 'dayToday must be "Hoy", not "En la actualidad"' }],
  fr: [
    { re: /Aujourdh.?ui/i, hint: 'dayToday must be "Aujourd\'hui"' },
    { re: /^Nouveau message$/i, hint: 'newMessagesDivider must be plural "Nouveaux messages"' },
  ],
  id: [
    { re: /Diantrekan/i, hint: 'outboxStatusQueued use "Dalam antrean", not invalid "Diantrekan"' },
  ],
  it: [
    { re: /^Bloccati$/i, hint: 'outboxStatusBlocked must be singular "Bloccato"' },
    {
      re: /Messaggio di annullamento posta/i,
      hint: 'cancelOutboxMessage must be imperative "Annulla messaggio in uscita"',
    },
  ],
  ja: [
    {
      re: /送信中・+/i,
      hint: 'outboxStatusSending use Unicode ellipsis "送信中…", not middle dots ・',
    },
  ],
  pl: [{ re: /^Yesterday$/i, hint: 'dayYesterday must be "Wczoraj", not English' }],
  ru: [
    { re: /Новые письма/i, hint: 'newMessagesDivider must use "сообщения", not email "письма"' },
    {
      re: /^За (сегодня|вчера)$/i,
      hint: 'dayToday/dayYesterday should be "Сегодня"/"Вчера", not "За …"',
    },
    { re: /^отправка/, hint: 'outboxStatusSending should be capitalized "Отправка…"' },
  ],
  tr: [
    { re: /Sırada\s+Sırada/i, hint: 'outboxStatusQueued duplicated "Sırada"' },
    { re: /^Bugun$/i, hint: 'dayToday must be "Bugün"' },
  ],
  uk: [
    { re: /^Заклад,/i, hint: 'outboxStatusSending must be "Надсилання…", not bookmark "Заклад"' },
    { re: /^нове повідомлення$/i, hint: 'newMessagesDivider must be plural "Нові повідомлення"' },
  ],
  zh: [
    { re: /^封锁$/, hint: 'outboxStatusBlocked use "已阻止", not geopolitical "封锁"' },
    { re: /支持失败/, hint: 'outboxStatusFailed must be "失败", not "支持失败"' },
    { re: /再次挑战/, hint: 'retryOutbox must be "重试", not "再次挑战"' },
  ],
};

/** MeshCore Rooms saved-password sidebar (recent work). */
const ROOMS_SAVED_PASSWORDS_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'savedPasswordsHeading',
  'sidebarLegendTitle',
  'legendNotSaved',
  'legendSaved',
  'legendLoggedIn',
  'stopAutoLogin',
]);

/** Polish MT often turns "Saved passwords" into browser autofill copy. */
const PL_SAVED_PASSWORDS_HEADING_AUTOFILL_RE = /wypełnianie.*hasłem/i;

/** Simplified Chinese should use 登录 for sign-in, not ship-boarding 登陆. */
const ZH_LOGIN_WRONG_CHAR_RE = /登陆/;

/** Czech MT uses noun "login" instead of logged-in state on legendLoggedIn. */
const CS_LOGGED_IN_NOUN_RE = /^Přihlášení$/;

/** MeshCore Rooms sidebar marker legend tooltips (sky ◐ / green ● / empty ○). */
const ROOMS_SIDEBAR_MARKER_TOOLTIP_KEYS = new Set([
  'legendNotSavedTooltip',
  'legendSavedTooltip',
  'legendLoggedInTooltip',
]);

/** Auto-translate often leaves "Sky half-circle" in legendSavedTooltip. */
const SKY_HALF_CIRCLE_ENGLISH_RES = [
  /\bSky[\s-]*half/i,
  /\bSky[\s-]*Halb/i,
  /\bSky\s+semicerchio/i,
];

/** MT mistranslates "leave the room" as "leave space" on legendLoggedInTooltip. */
const LEGEND_LEAVE_SPACE_FALSE_FRIEND_RES = [
  /\bleave space\b/i,
  /\bdeixe espaço\b/i,
  /\blaisser de la place\b/i,
  /\blasciare spazio\b/i,
  /\bdejar espacio\b/i,
  /\bponechte prostor\b/i,
  /\bpozostaw miejsce\b/i,
  /\blaat ruimte\b/i,
  /留出空间/,
  /スペースを空/,
  /자리를 비움/,
  /\bоставьте место\b/i,
  /залишити місце/i,
];

/** Turkish MT uses consulting-client "danışan" instead of software client. */
const TR_CLIENT_DANISAN_RE = /\bdanışan\b/i;

/** French MT uses hotel "pièce" for MeshCore Room in new sidebar copy. */
const FR_ROOM_PIECE_RE = /\bpièce\b/i;

/** sidebarLegendTitle must mention markers when English does. */
const SIDEBAR_MARKER_WORD_RE =
  /(?:\bmark(?:er|ierung|ierungen|ering|eringen|ör|e)?\b|markering(?:en)?|marqueur|marcador(?:es)?|indicat(?:or|ore|eur|e)?|znacznik|znak|značk|penanda|işaret|маркер|标记|マーカ|마커)/i;

/** roomsPanel keys where French "pièce" is a known MT hotel-room false friend. */
const FR_ROOM_PIECE_SIDEBAR_KEYS = new Set([
  'statusPasswordSaved',
  'statusLoggedInSessionTooltip',
  'legendNotSavedTooltip',
]);

const ROOMS_STATUS_LOGGED_IN_SESSION_KEY = `${ROOMS_PANEL_PREFIX}statusLoggedInSession`;
const ROOMS_LEGEND_LOGGED_IN_KEY = `${ROOMS_PANEL_PREFIX}legendLoggedIn`;
const ROOMS_STATUS_PASSWORD_SAVED_KEY = `${ROOMS_PANEL_PREFIX}statusPasswordSaved`;
const ROOMS_SIDEBAR_LEGEND_TITLE_KEY = `${ROOMS_PANEL_PREFIX}sidebarLegendTitle`;

/** roomsPanel members / leave UX from recent MeshCore Rooms work. */
const ROOMS_MEMBERS_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'membersHeading',
  'membersRecognizedHeading',
  'membersRecognizedEmpty',
  'membersAclFetchFailed',
  'upgradeAccess',
  'leavingRoom',
  'closeManage',
]);

/**
 * English "Recognized posters" means users who posted, not wall posters / beneficiaries.
 * Checked on membersRecognizedHeading and membersRecognizedEmpty.
 */
const RECOGNIZED_POSTER_PHYSICAL_RES = [
  /plak[aá]t/i,
  /\bPlakat/i,
  /\baffiches?\b/i,
  /\bcartel(es)?\b/i,
  /\bcartaz(es)?\b/i,
  /\bmanifesti\b/i,
  /плакат/i,
  /海报/,
  /ポスター/,
  /포스터/,
  /Bénéficiare/i,
  /Cartazes reconhecidos/i,
  /carteles reconocidos/i,
];

/** Obvious garbage for roomsPanel.membersHeading. */
const MEMBERS_HEADING_GARBAGE_RES = [
  /^zdarma$/i,
  /de la AEC/i,
  /^office$/i,
  /^Soci$/i,
  /^pergi$/i,
  /^йде$/i,
  /^メンバ$/,
  /^Latende$/i,
  /^Partida$/i,
  /^出庫$/,
];

const REPLY_REQUIRES_EN_LEADING_RE = /^Reply\s+(requires|richiede)\b/i;

const REPLY_REQUIRES_EN_PHRASE_RES = [/\bsend ack\b/i, /\brefresh chat\b/i, /\bRF packet id\b/i];

/** MT turns "remote" into TV remote control on membersAclEmpty. */
const REMOTE_TV_FALSE_FRIEND_RES = [
  /télécommande/i,
  /Пульт дистанційного керування/i,
  /пульт дистанционного управления/i,
];

const UPGRADE_ACCESS_FALSE_FRIENDS = [
  { re: /vers Access/i, hint: 'use access-upgrade wording, not "vers Access"' },
  { re: /升级到访问/, hint: 'use "提升访问权限", not "upgrade to visit"' },
];

const ACL_LISTING_AD_FALSE_FRIEND_RES = [/ACL-advertentie/i, /Iklan ACL/i];

/** Leaf keys where English ends with … and locale must not use ASCII dot runs. */
const ELLIPSIS_HYGIENE_LEAF_KEYS = new Set([
  'channelLoading',
  'savingChannel',
  'autoConnectingTo',
  'autoReconnectInProgress',
  'stageAutoConnectingBle',
]);

/** connectionPanel.autoReconnectInProgress — must mean reconnect, not initial connect. */
const AUTO_RECONNECT_IN_PROGRESS_KEY = 'connectionPanel.autoReconnectInProgress';

const AUTO_RECONNECT_IN_PROGRESS_FALSE_FRIENDS = {
  uk: [
    {
      re: /^Триває автоматичне підключення/i,
      hint: 'autoReconnectInProgress must use повторне/перепідключення (reconnect), not generic підключення (connect)',
    },
  ],
  it: [
    {
      re: /^Connessione automatica/i,
      hint: 'autoReconnectInProgress must be "Riconnessione automatica…", not initial "Connessione automatica"',
    },
  ],
  cs: [
    {
      re: /^Probíhá automatické připojení/i,
      hint: 'autoReconnectInProgress must use opětovné připojení (reconnect), not generic připojení',
    },
  ],
};

/** CAT / Memsource placeholder tokens (e.g. __ PH0 __, _PHP0__, __PHP__, __PH__) that must be {{name}} instead. */
const CAT_PH_PLACEHOLDER_RE = /__\s*PH\s*\d|_{1,2}PHP(?:_{1,2}|\d|\b)|_{1,2}PH(?:_{1,2}|\d|\b)/i;

/** Bare CAT placeholder residue (e.g. "PH 0") without __ wrappers. */
const CAT_BARE_PH_PLACEHOLDER_RE = /\bPH\s*\d+\b/;

/** HTML tags leaked from CAT export (e.g. <span>…</span>). */
const HTML_TAG_RESIDUE_RE = /<\/?[a-z][\w-]*\b/i;

/** Keys rendered via react-i18next <Trans> — allowed to contain markup like <strong>. */
const I18N_TRANS_HTML_KEYS = new Set(['connectionPanel.meshcoreBlePairingHint']);

/**
 * Keys where <placeholder> angle brackets are wire-format notation (e.g. v1_<public key>),
 * not HTML tags.
 */
const I18N_ANGLE_BRACKET_PLACEHOLDER_KEYS = new Set([
  'connectionPanel.meshcoreMqttIdentity.noPrivateKey',
  'connectionPanel.meshcoreMqttIdentity.usernameBuildFailed',
  'rngit.urlPlaceholder',
]);

/**
 * MQTT LetsMesh username wire format is literal "v1_<public key>" — the "v1_" prefix must
 * survive translation verbatim (only the human-readable "<public key>" placeholder text may
 * be localized). Checked on I18N_ANGLE_BRACKET_PLACEHOLDER_KEYS.
 *
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkWireTokenLiteralPreservedIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en' || !I18N_ANGLE_BRACKET_PLACEHOLDER_KEYS.has(flatKey)) return issues;
  if (enVal.includes('v1_') && !val.includes('v1_')) {
    issues.push(
      'must preserve the literal wire-format prefix "v1_" from English (do not translate it)',
    );
  }
  return issues;
}

/** Nomad My Pages UI / diagnostics — keep on-disk and log literals verbatim. */
const NOMAD_HOSTING_LITERAL_KEY_RE =
  /^(nomadNetwork\.serving\.|logAnalyzer\.categories\.reticulum-nomad-hosting\.)/;

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkNomadHostingLiteralIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en' || !NOMAD_HOSTING_LITERAL_KEY_RE.test(flatKey)) return issues;

  if (enVal.includes('[nomad-serving]') && !val.includes('[nomad-serving]')) {
    issues.push('must preserve log tag "[nomad-serving]" exactly (no spaces or case changes)');
  }
  if (enVal.includes('[NomadHosting]') && !val.includes('[NomadHosting]')) {
    issues.push('must preserve log tag "[NomadHosting]" exactly');
  }
  if (enVal.includes('/file/') && !val.includes('/file/')) {
    issues.push('must preserve Nomad file route "/file/" exactly');
  }
  if (/\bpages\//.test(enVal) && !/\bpages\//.test(val)) {
    issues.push('must preserve on-disk folder name "pages/" exactly');
  }
  if (/\bfiles\//.test(enVal) && !/\bfiles\//.test(val)) {
    issues.push('must preserve on-disk folder name "files/" exactly');
  }
  return issues;
}

/** i18next interpolation names in appearance order (for duplicate names, set dedupes). */
const placeholderNameSetCache = new Map();

export function placeholderNameSet(s) {
  const cached = placeholderNameSetCache.get(s);
  if (cached) return cached;
  const re = /\{\{\s*([^}]+?)\s*\}\}/g;
  const out = new Set();
  let m;
  while ((m = re.exec(s))) {
    out.add(m[1]);
  }
  placeholderNameSetCache.set(s, out);
  return out;
}

/** Interpolation name → occurrence count. Duplicates are not collapsed. */
function placeholderNameCounts(s) {
  const re = /\{\{\s*([^}]+?)\s*\}\}/g;
  const counts = new Map();
  let m;
  while ((m = re.exec(s))) {
    const name = m[1];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function formatPlaceholderCounts(counts) {
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, n]) => (n === 1 ? name : `${name}×${n}`))
    .join(', ');
}

/**
 * @param {string} enVal
 * @param {string} val
 * @returns {string[]} Issues when locale {{name}} counts differ from English,
 *   or a digit is glued to `}}`.
 */
export function interpolationPlaceholderIssues(enVal, val) {
  const issues = [];
  // A digit glued to `}}` ({{count}}0) renders as part of the number.
  if (/\}\}\d/.test(val)) {
    issues.push('digit glued to }}');
  }
  const enPh = placeholderNameCounts(enVal);
  const locPh = placeholderNameCounts(val);
  const names = new Set([...enPh.keys(), ...locPh.keys()]);
  let mismatch = false;
  for (const name of names) {
    if ((enPh.get(name) ?? 0) !== (locPh.get(name) ?? 0)) mismatch = true;
  }
  if (mismatch) {
    const enList = formatPlaceholderCounts(enPh) || '(none)';
    const locList = formatPlaceholderCounts(locPh) || '(none)';
    issues.push(
      `i18next placeholder names must match English (EN: {${enList}}, locale: {${locList}})`,
    );
  }
  return issues;
}

/** CAT / XLIFF / Memsource XML tags that must never ship in JSON values. */
const LOCALE_ARTIFACT_RES = [
  /<g\s+id=/i,
  /<\/g>/i,
  /<ph\s+/i,
  /<x\s+id=/i,
  /<bpt\b/i,
  /<ept\b/i,
  /equiv-text=/i,
  /<primary>/i,
  /<command>/i,
];

/** HTML numeric entities leaked from CAT export (e.g. &#10; line feed). */
const HTML_ENTITY_RESIDUE_RE = /&#\d+;/;

/** Bracket placeholders from CAT tooling and machine translation (e.g. [Data] dostarczenia). */
const BRACKET_CAT_PLACEHOLDER_RE = /\[(?:Data|Date|Time)\]/i;

/** peerDetailModal probe toast keys — same probe wording rules as reticulumPeers.probe. */
const PEER_DETAIL_PROBE_LEAF_KEYS = new Set(['probeHops', 'probeLocal', 'probeFailed', 'probeOk']);

/** Brand / product names preserved verbatim when present in English. */
// GPIO is a hardware acronym that must not be translated or expanded in UI strings.
export const PROTECTED_BRANDS = [
  'TAK',
  'Discord',
  'Meshtastic',
  'MeshCore',
  'MQTT',
  'GPIO',
  'Reticulum',
  'Colorado Mesh',
  'LetsMesh',
  "Liam's",
  'MeshMapper',
  'Ripple Networks',
  'Nomad Network',
  'Nomad',
  'Micron',
  'mesh-client',
  'Giphy',
  'GitHub',
  'RNode',
  'Heltec',
  'CalTopo',
  'LoRa',
];

const BRAND_WORD_RES = new Map([
  ['TAK', /\bTAK\b/g],
  ['Discord', /\bDiscord\b/g],
  ['Meshtastic', /\bMeshtastic\b/g],
  ['MeshCore', /\bMeshCore\b/g],
  ['MQTT', /\bMQTT\b/g],
  ['GPIO', /\bGPIO\b/g],
  ['Reticulum', /\bReticulum\b/g],
  ['Colorado Mesh', /Colorado Mesh/g],
  ['LetsMesh', /\bLetsMesh\b/g],
  ["Liam's", /Liam['\u2019]s/g],
  ['MeshMapper', /\bMeshMapper\b/g],
  ['Ripple Networks', /Ripple Networks/g],
  ['Nomad Network', /Nomad Network/g],
  ['Nomad', /\bNomad\b/g],
  ['Micron', /\bMicron\b/g],
  ['mesh-client', /mesh-client/g],
  ['Giphy', /\bGiphy\b/g],
  ['GitHub', /\bGitHub\b/g],
  ['RNode', /\bRNode\b/g],
  ['Heltec', /\bHeltec\b/g],
  ['CalTopo', /\bCalTopo\b/g],
  ['LoRa', /\bLoRa\b/g],
]);

/** Protocol/stack tokens preserved when present in English (not brand names). */
export const PROTECTED_PROTOCOL_TOKENS = [
  'RNS',
  'LXMF',
  'TCP',
  'UDP',
  'I2P',
  'KISS',
  'BLE',
  'USB',
  'HTTP',
  'Wi-Fi',
  'macOS',
  'Windows',
  'Linux',
];

const PROTOCOL_TOKEN_RES = new Map([
  ['RNS', /\bRNS\b/g],
  ['LXMF', /\bLXMF\b/g],
  ['TCP', /\bTCP\b/g],
  ['UDP', /\bUDP\b/g],
  ['I2P', /\bI2P\b/g],
  ['KISS', /\bKISS\b/g],
  ['BLE', /\bBLE\b/g],
  ['USB', /\bUSB\b/g],
  ['HTTP', /\bHTTP\b/g],
  ['Wi-Fi', /Wi-Fi/g],
  ['macOS', /\bmacOS\b/g],
  ['Windows', /\bWindows\b/g],
  ['Linux', /\bLinux\b/g],
]);

export const RETICULUM_RUNTIME_PREFIX = 'diagnosticsPanel.reticulum.runtime.';
const RETICULUM_RUNTIME_PROTOCOL_TOKENS = ['RNS', 'LXMF'];

const ROUTING_PORT_PREFIX = 'diagnosticsPanel.routingPort.';
const ROUTING_PORT_TOKENS = [
  'NodeInfo',
  'Telemetry',
  'NeighborInfo',
  'DiscoveryFlood',
  'RoomAdvert',
];

// UTF-8 Cyrillic (etc.) misread as Latin-1 in JSON.
const MOJIBAKE_RE = /Ð[\u0080-\u00FF]{2,}|Ã[\u0080-\u00BF]{2,}|Â[\u0080-\u00BF]{2,}/;

const BROKEN_MESHTASTIC_SCHEME_RE = /meshtastic[\s\u00a0]+:\/\//i;
/** Auto-translate often inserts spaces / NBSP before `://` in `lxm://` / `lxma://`. */
const BROKEN_LXM_SCHEME_RE = /\blxma?[\s\u00a0]+:\/\//i;
/** Same CAT spacing on tcp:// (and other lowercase schemes) in flasher / RNode hints. */
const BROKEN_GENERIC_SCHEME_RE = /\b[a-z]{2,}[\s\u00a0]+:\/\//;
/**
 * Prose glued onto a scheme after stripping complete URI tokens
 * (e.g. leftover `lxm://` + word). Paper payloads are URL-safe base64 and may
 * start with letters — do not flag those; strip `lxm(a)://…` tokens first.
 */
const LXM_SCHEME_GLUED_TO_WORD_RE =
  /\blxma?:\/\/(?=[A-Za-z\u00C0-\u024F\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF])/u;
/** Complete `lxm://` / `lxma://` URI token (scheme + non-whitespace payload). */
const LXM_URI_TOKEN_RE = /\blxma?:\/\/[^\s<>"']+/gi;

const MESHTASTIC_MISSPELLING_RE = /meshtastisch/i;

const MESHTASTIC_CYRILLIC_TRANSLIT_RE = /мештаст/i;

const ZH_CAT_GARBAGE_RE = /%\s*\d+.*文件夹|文件夹.*%\s*\d+/;

/** Machine translation / CAT tooling often leaks Qt plural-form notes into short labels. */
const CAT_PLURAL_FORM_RESIDUE_RE = /plural form:|&apos;/i;

/** MeshCore path-hash UI — CLI token in meshcorePathHashModeHint must stay verbatim. */
const MESHCORE_PATH_HASH_HINT_KEY = 'appPanel.meshcorePathHashModeHint';
const MESHCORE_PATH_HASH_CLI_LITERAL = 'set path.hash.mode {0|1|2}';

const MESHCORE_PATH_HASH_MODE_BYTE_LEAF_KEYS = new Set([
  'meshcorePathHashMode1Byte',
  'meshcorePathHashMode2Byte',
  'meshcorePathHashMode3Byte',
]);

const MESHCORE_PATH_HASH_MODE_SHORT_LEAF_KEYS = new Set([
  'meshcorePathHashModeShort0',
  'meshcorePathHashModeShort1',
  'meshcorePathHashModeShort2',
]);

/** Brewing-ingredient hop false friends on path-hash hop-count strings only. */
const PATH_HASH_BREWING_HOP_FALSE_FRIEND_RES = [/chmel/i, /хмел/i];

const MESHCORE_PATH_HASH_SHORT_PAREN_ONLY_RE = /^\([^)]+\)$/;

const FR_CHANNEL_FALSE_FRIEND_RE = /\bchaînes?\b/i;

const UNTRANSLATED_COPY_MESHTASTIC_RE = /^Copy meshtastic/i;

const UNTRANSLATED_REMOTE_ADMIN_DOCS_RE = /remote admin docs/i;

const UNTRANSLATED_READ_ONLY_BADGE_RE = /\(read only\)/i;

function isMeshcoreRoomUiKey(flatKey) {
  return flatKey.startsWith(ROOMS_PANEL_PREFIX) || MESHCORE_ROOM_UI_KEYS.has(flatKey);
}

/** MeshCore / RRC "room" sense outside already-gated roomsPanel / rrc prefixes. */
const ROOM_SENSE_KEY_RE =
  /(?:^|\.)(?:room|rooms)(?:[A-Z.]|$)|rrcUnread|deviceTypeRoom|noSavedRoom|roomSession|roomLogin|roomLogout|roomPost|roomCli|openRoom|typeRoom|filterRooms/;

/**
 * True when the key or English refers to a MeshCore/RRC chat room (not a hotel room).
 * Skips roomsPanel / rrc (already gated) and routing-port wire identifiers.
 * @param {string} flatKey
 * @param {string} enVal
 */
function isRoomSenseUiKey(flatKey, enVal) {
  if (flatKey.startsWith(ROOMS_PANEL_PREFIX) || flatKey.startsWith(RRC_PREFIX)) return false;
  if (flatKey.startsWith(ROUTING_PORT_PREFIX)) return false;
  if (isMeshcoreRoomUiKey(flatKey)) return true;
  if (flatKey.startsWith('appPanel.rrc') || flatKey.startsWith('appPanel.capStoredRrc'))
    return true;
  if (flatKey.startsWith('meshcore.errors.room')) return true;
  if (flatKey.startsWith('reticulumSetup.rooms')) return true;
  if (ROOM_SENSE_KEY_RE.test(flatKey)) return true;
  if (/\broom(?:s)?\b/i.test(enVal) && !/^RoomAdvert$/i.test(enVal)) return true;
  return false;
}

function isMqttProxyUiKey(flatKey) {
  return MQTT_PROXY_UI_KEYS.has(flatKey);
}

/** Dutch MT often translates English "mesh" as fabric "gaas". */
function nlMeshGaasIssue(enVal, val) {
  if (!/\bmesh\b/i.test(enVal) || !/\bgaas\b/i.test(val)) return null;
  return 'use "mesh" for the network, not fabric "gaas"';
}

/** True if the string contains at least one cased lowercase letter (incl. Polish, etc.). */
function hasLowercaseLetter(s) {
  return [...s].some((ch) => ch === ch.toLowerCase() && ch !== ch.toUpperCase());
}

function brandOccurrenceCount(text, brand) {
  const re = BRAND_WORD_RES.get(brand);
  if (!re) return 0;
  return (text.match(re) || []).length;
}

/**
 * @param {string} enVal
 * @param {string} val
 * @param {string[]} [brands]
 * @returns {string[]} Human-readable issue descriptions (empty if OK).
 */
export function protectedBrandIssues(enVal, val, brands = PROTECTED_BRANDS) {
  const issues = [];
  for (const brand of brands) {
    const enCount = brandOccurrenceCount(enVal, brand);
    if (enCount === 0) continue;
    const locCount = brandOccurrenceCount(val, brand);
    if (locCount < enCount) {
      issues.push(
        `Brand "${brand}" missing: English has ${enCount} occurrence(s), locale has ${locCount}`,
      );
    }
  }
  return issues;
}

function protocolTokenOccurrenceCount(text, token) {
  const re = PROTOCOL_TOKEN_RES.get(token);
  if (!re) return 0;
  return (text.match(re) || []).length;
}

/**
 * @param {string} enVal
 * @param {string} val
 * @param {string[]} [tokens]
 * @returns {string[]}
 */
export function protectedProtocolTokenIssues(enVal, val, tokens = PROTECTED_PROTOCOL_TOKENS) {
  const issues = [];
  for (const token of tokens) {
    const enCount = protocolTokenOccurrenceCount(enVal, token);
    if (enCount === 0) continue;
    const locCount = protocolTokenOccurrenceCount(val, token);
    if (locCount < enCount) {
      issues.push(
        `Protocol token "${token}" missing: English has ${enCount} occurrence(s), locale has ${locCount}`,
      );
    }
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkReticulumRuntimeAndRoutingPortIssues(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey.startsWith(RETICULUM_RUNTIME_PREFIX)) {
    issues.push(...protectedProtocolTokenIssues(enVal, val, RETICULUM_RUNTIME_PROTOCOL_TOKENS));
  }
  if (flatKey.startsWith('connectionPanel.reticulumInterfaces.picker')) {
    issues.push(...protectedProtocolTokenIssues(enVal, val, ['BLE', 'RNode']));
  }
  if (flatKey.startsWith(ROUTING_PORT_PREFIX)) {
    const leaf = flatKey.slice(ROUTING_PORT_PREFIX.length);
    if (ROUTING_PORT_TOKENS.includes(enVal) && val !== enVal) {
      issues.push(`routingPort.${leaf} must equal English protocol identifier verbatim`);
    }
  }
  return issues;
}

/**
 * @typedef {{ locale: string, flatKey: string, val: string, enVal: string, leafKey: string }} LocaleQualityCtx
 */

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkCatEncodingAndMeshtasticIssues(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (CAT_PH_PLACEHOLDER_RE.test(val.replace(/\{\{[^}]+\}\}/g, ' '))) {
    issues.push('CAT/XLIFF __ PH __ placeholder residue is not allowed');
  }

  if (CAT_BARE_PH_PLACEHOLDER_RE.test(val)) {
    issues.push('CAT placeholder residue (bare PH N) is not allowed — use {{name}} interpolation');
  }

  if (HTML_TAG_RESIDUE_RE.test(val)) {
    if (!I18N_TRANS_HTML_KEYS.has(flatKey) && !I18N_ANGLE_BRACKET_PLACEHOLDER_KEYS.has(flatKey)) {
      issues.push('HTML tag residue is not allowed in locale strings');
    }
  }

  for (const re of LOCALE_ARTIFACT_RES) {
    if (re.test(val)) {
      issues.push(`CAT/XLIFF/Memsource XML residue is not allowed (matched ${re})`);
      break;
    }
  }

  if (MOJIBAKE_RE.test(val)) {
    issues.push('mojibake/encoding corruption detected');
  }

  if (BROKEN_MESHTASTIC_SCHEME_RE.test(val)) {
    issues.push('meshtastic:// scheme must not contain whitespace before "://"');
  }

  if (BROKEN_LXM_SCHEME_RE.test(val)) {
    issues.push('lxm:// / lxma:// scheme must not contain whitespace before "://"');
  }

  if (
    BROKEN_GENERIC_SCHEME_RE.test(val) &&
    !BROKEN_MESHTASTIC_SCHEME_RE.test(val) &&
    !BROKEN_LXM_SCHEME_RE.test(val)
  ) {
    issues.push('URI scheme must not contain whitespace before "://" (e.g. tcp:// not tcp ://)');
  }

  // Strip complete URI tokens first so alphabetic paper payloads (e.g. lxm://AbC…)
  // are not treated as scheme-glued-to-prose false positives.
  const valWithoutLxmUris = val.replace(LXM_URI_TOKEN_RE, '');
  if (LXM_SCHEME_GLUED_TO_WORD_RE.test(valWithoutLxmUris)) {
    issues.push('lxm:// / lxma:// must be followed by a space or punctuation, not glued to a word');
  }

  if (
    enVal.includes('meshtastic://') &&
    /meshtastic/i.test(val) &&
    !val.includes('meshtastic://')
  ) {
    issues.push('meshtastic:// URL scheme is broken or missing');
  }

  if (enVal.includes('lxma://') && /lxma/i.test(val) && !val.includes('lxma://')) {
    issues.push('lxma:// URL scheme is broken or missing');
  }

  if (
    enVal.includes('lxm://') &&
    !enVal.includes('lxma://') &&
    /\blxm\b/i.test(val) &&
    !val.includes('lxm://')
  ) {
    issues.push('lxm:// URL scheme is broken or missing');
  }

  if (MESHTASTIC_MISSPELLING_RE.test(val)) {
    issues.push('use protocol spelling "meshtastic", not "meshtastisch"');
  }

  if (
    enVal.includes('Meshtastic') &&
    !val.includes('Meshtastic') &&
    MESHTASTIC_CYRILLIC_TRANSLIT_RE.test(val)
  ) {
    issues.push('use brand name "Meshtastic", not Cyrillic transliteration');
  }

  if (locale === 'zh' && ZH_CAT_GARBAGE_RE.test(val)) {
    issues.push('Chinese CAT/Qt placeholder garbage (e.g. "% 1 个文件夹")');
  }

  if (CAT_PLURAL_FORM_RESIDUE_RE.test(val)) {
    issues.push('CAT/Qt plural-form placeholder residue is not allowed');
  }

  if (HTML_ENTITY_RESIDUE_RE.test(val)) {
    issues.push('HTML numeric entity residue (e.g. &#10;) is not allowed');
  }

  if (BRACKET_CAT_PLACEHOLDER_RE.test(val)) {
    issues.push('CAT bracket placeholder residue (e.g. [Data]) is not allowed');
  }

  if (
    leafKey === 'nameLabel' &&
    enVal === 'Name:' &&
    locale !== 'en' &&
    /Gerald|Junior|&#/i.test(val)
  ) {
    issues.push(
      'nameLabel must be a short "Name:" label — remove CAT sample-name or entity garbage',
    );
  }

  if (
    locale === 'fr' &&
    (flatKey.startsWith(CHANNEL_URL_PREFIX) || FR_MESH_CHANNEL_KEYS.has(flatKey)) &&
    FR_CHANNEL_FALSE_FRIEND_RE.test(val)
  ) {
    issues.push('French "chaîne(s)" means broadcast channel; use "canal/canaux" for mesh channels');
  }
  return issues;
}

/**
 * Reticulum peer detail, ping, and related UI outside connectionPanel.* nesting.
 *
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
/** Statistical "average" / font-weight false friends for transport path medium. */
const PEER_LIST_PATHS_MEDIUM_FALSE_FRIEND_RES = [
  { re: /^Moyenne$/i, hint: 'fr: use transport "Support"/"médium", not statistical "Moyenne"' },
  { re: /^Gemiddeld$/i, hint: 'nl: use transport "Medium", not statistical "Gemiddeld"' },
  { re: /^Średnia$/i, hint: 'pl: use transport "Medium", not statistical "Średnia"' },
  { re: /^Střední$/i, hint: 'cs: use transport "Médium", not statistical "Střední"' },
  { re: /^Средний$/i, hint: 'ru: use transport "Среда", not statistical "Средний"' },
  { re: /^Середній$/i, hint: 'uk: use transport "Носій", not statistical "Середній"' },
  { re: /^Orta$/i, hint: 'tr: use transport "Ortam", not statistical "Orta"' },
  { re: /^중간$/, hint: 'ko: use transport "매체", not middle "중간"' },
  { re: /^中程度$/, hint: 'ja: use transport "媒体", not degree "中程度"' },
  { re: /^中粗线$/, hint: 'zh: use transport "介质", not font-weight "中粗线"' },
];

/**
 * Reticulum peer detail, ping, and related UI outside connectionPanel.* nesting.
 *
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkReticulumPeerAndPingIssuesRule1(ctx) {
  const { flatKey, val, enVal, leafKey } = ctx;
  const issues = [];

  if (
    flatKey.startsWith('peerDetailModal.') &&
    PEER_DETAIL_PROBE_LEAF_KEYS.has(leafKey) &&
    enVal.includes('Probe')
  ) {
    for (const { re, hint } of RETICULUM_PROBE_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`peerDetailModal probe false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkReticulumPeerAndPingIssuesRule2(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];

  if (flatKey === 'reticulumPing.failed' && enVal.includes('Ping failed') && locale !== 'en') {
    if (/зв['\s]*язк|связ(и|ь)/i.test(val) && !/пінг|ping|эхо|sond|prob/i.test(val)) {
      issues.push(
        'reticulumPing.failed must mention ping/probe, not generic connection "зв\'язку/связи"',
      );
    }
  }
  return issues;
}

function peerListPathsMediumIssues(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (locale === 'en' || flatKey !== 'peerListPanel.pathsMedium') return issues;
  for (const { re, hint } of PEER_LIST_PATHS_MEDIUM_FALSE_FRIEND_RES) {
    if (re.test(val)) issues.push(`peerListPanel.pathsMedium false friend: ${hint}`);
  }
  return issues;
}

function peerListPathsIdenticalEnglishIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en') return issues;
  const keys = new Set([
    'peerListPanel.paths',
    'peerListPanel.pathsActiveBadge',
    'peerListPanel.pathsBackupBadge',
  ]);
  if (keys.has(flatKey) && val === enVal) {
    issues.push(`"${flatKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function peerListPathsPreferRfIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en' || flatKey !== 'peerListPanel.pathsPreferRf' || enVal !== 'RF') return issues;
  // RF is a protocol token; MT must not expand the acronym alone into unrelated words
  // (e.g. cs "regionální facilitátor"). Localized glosses that still keep "RF" are OK.
  const keepsRfToken = /\bRF\b/.test(val) || /射频|無線|무선/.test(val);
  if (!keepsRfToken) issues.push('peerListPanel.pathsPreferRf must keep the RF protocol token');
  return issues;
}

function peerListPathsBackupBadgeIssues(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === 'peerListPanel.pathsBackupBadge' && /Заднім ходом/i.test(val)) {
    issues.push('peerListPanel.pathsBackupBadge must mean spare path, not reverse gear');
  }
  return issues;
}

function checkReticulumPeerAndPingIssues(ctx) {
  return [
    ...checkReticulumPeerAndPingIssuesRule1(ctx),
    ...checkReticulumPeerAndPingIssuesRule2(ctx),
    ...peerListPathsMediumIssues(ctx),
    ...peerListPathsIdenticalEnglishIssues(ctx),
    ...peerListPathsPreferRfIssues(ctx),
    ...peerListPathsBackupBadgeIssues(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkMustTranslateAndFormFieldIssuesRule1(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (locale !== 'en' && MUST_TRANSLATE_LEAF_KEYS.has(leafKey) && val === enVal) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule2(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale !== 'en' && MODULE_PANEL_MUST_TRANSLATE_IDENTICAL_KEYS.has(flatKey) && val === enVal) {
    issues.push(`"${flatKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule3(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale !== 'en' && ENVIRONMENT_TELEMETRY_MUST_TRANSLATE_KEYS.has(flatKey) && val === enVal) {
    issues.push(`"${flatKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule4(ctx) {
  const { locale, val, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    leafKey === 'copyMeshtastic' &&
    UNTRANSLATED_COPY_MESHTASTIC_RE.test(val)
  ) {
    issues.push('copyMeshtastic still starts with English "Copy meshtastic"');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule5(ctx) {
  const { locale, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    enVal.includes('remote admin docs') &&
    UNTRANSLATED_REMOTE_ADMIN_DOCS_RE.test(val)
  ) {
    issues.push('translate "remote admin docs" — do not leave the English phrase');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule6(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    leafKey === 'offline_gate' &&
    enVal.includes('Catch up') &&
    /\bCatch up\b/i.test(val)
  ) {
    issues.push('translate "Catch up" using the locale fetchStoreForwardHistory button label');
  }

  // Single Latin letter (e.g. de "B") is a bad MT truncation; short CJK labels are OK.
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule7(ctx) {
  const { val, enVal, leafKey } = ctx;
  const issues = [];
  if (leafKey === 'roleSecondary' && enVal.length > 5 && /^[A-Za-z]$/.test(val)) {
    issues.push('roleSecondary looks truncated');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule8(ctx) {
  const { val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    leafKey === 'modeAdd' &&
    val.length > 4 &&
    /[A-Za-z]/.test(val) &&
    hasLowercaseLetter(enVal) &&
    !hasLowercaseLetter(val)
  ) {
    issues.push('modeAdd must not be ALL CAPS');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule9(ctx) {
  const { val, enVal } = ctx;
  const issues = [];
  if (enVal.includes('{{usePreset}}') && !val.includes('{{usePreset}}')) {
    issues.push('missing {{usePreset}} interpolation from English source');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule10(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    ELLIPSIS_HYGIENE_LEAF_KEYS.has(leafKey) &&
    enVal.endsWith('…') &&
    (/\.{4,}/.test(val) || /\.{3,}$/.test(val))
  ) {
    issues.push('use Unicode ellipsis (…) instead of ASCII dots when English uses …');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule11(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    ELLIPSIS_HYGIENE_LEAF_KEYS.has(leafKey) &&
    enVal.endsWith('…') &&
    /…{2,}/.test(val)
  ) {
    issues.push('use a single Unicode ellipsis (…), not repeated ……');
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssuesRule12(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === AUTO_RECONNECT_IN_PROGRESS_KEY && locale !== 'en') {
    for (const { re, hint } of AUTO_RECONNECT_IN_PROGRESS_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`autoReconnectInProgress false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMustTranslateAndFormFieldIssues(ctx) {
  return [
    ...checkMustTranslateAndFormFieldIssuesRule1(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule2(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule3(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule4(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule5(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule6(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule7(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule8(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule9(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule10(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule11(ctx),
    ...checkMustTranslateAndFormFieldIssuesRule12(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRadioPanelChannelIssues(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (flatKey === RETRY_REMOTE_CHANNELS_KEY) {
    for (const { re, hint } of RETRY_REMOTE_CHANNELS_FORBIDDEN[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`retryRemoteChannels false friend: ${hint}`);
      }
    }
  }

  if (locale === 'nl' && leafKey === 'channelLoadFailed' && /\bmislukte\b/i.test(val)) {
    issues.push('use past participle "mislukt" for failed-state labels, not "mislukte"');
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRoomsPanelFalseFriendIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (isMeshcoreRoomUiKey(flatKey) || isRoomSenseUiKey(flatKey, enVal)) {
    for (const { re, hint } of ROOMS_PANEL_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`roomsPanel false friend: ${hint}`);
      }
    }
  }
  if (isRoomSenseUiKey(flatKey, enVal) && locale === 'fr' && /\bpièce\b/i.test(val)) {
    issues.push('roomsPanel false friend: use "salle" for MeshCore Room, not hotel "pièce"');
  }

  if (locale === 'ja' && flatKey === 'nodesPanel.meshcoreTypeRoom' && /部屋/.test(val)) {
    issues.push('roomsPanel false friend: use "ルーム" for MeshCore Room type, not hotel 部屋');
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkMeshAdvertAndRawPacketLogIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  const shouldCheckMeshAdvertCommercial =
    isMeshAdvertCommercialCheckKey(flatKey) || isMeshAdvertUiKey(flatKey, enVal);
  if (shouldCheckMeshAdvertCommercial) {
    for (const { re, hint } of MESH_ADVERT_COMMERCIAL_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`${locale} mesh-advert false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function rawPacketLogVerbatimIssues(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return issues;
  const packetLeaf = flatKey.split('.').pop() ?? flatKey;
  if (RAW_PACKET_LOG_FILTER_CHIP_VERBATIM_LEAF_KEYS.has(packetLeaf) && val !== enVal) {
    issues.push(`rawPacketLog ${packetLeaf} must stay verbatim "${enVal}" (protocol filter chip)`);
  }
  return issues;
}

function rawPacketLogHopTooltipIssues(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return issues;
  const packetLeaf = flatKey.split('.').pop() ?? flatKey;
  if (RAW_PACKET_LOG_HOP_COUNT_TOOLTIP_LEAF_KEYS.has(packetLeaf)) {
    for (const { re, hint } of RAW_PACKET_LOG_HOP_JUMP_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) issues.push(`rawPacketLog hop tooltip false friend: ${hint}`);
    }
  }
  return issues;
}

function rawPacketLogFloodRoutingIssues(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return issues;
  const packetLeaf = flatKey.split('.').pop() ?? flatKey;
  if (RAW_PACKET_LOG_FLOOD_ROUTING_LEAF_KEYS.has(packetLeaf)) {
    for (const { re, hint } of FLOOD_ROUTING_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) issues.push(`rawPacketLog flood-routing false friend: ${hint}`);
    }
  }
  return issues;
}

function rawPacketLogShortLabelIssues(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return issues;
  const packetLeaf = flatKey.split('.').pop() ?? flatKey;
  if (!RAW_PACKET_LOG_SHORT_LABEL_KEYS.has(packetLeaf)) return issues;
  if (CAT_DOT_PADDING_RE.test(val)) {
    issues.push('rawPacketLog short label has CAT dot-padding garbage — use a concise label');
  }
  if (packetLeaf === 'payloadLabel' && val.length > 24) {
    issues.push('payloadLabel looks too long — use a short label (e.g. Payload)');
  }
  return issues;
}

function rawPacketLogReticulumIssues(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (!flatKey.startsWith(RAW_PACKET_LOG_RETICULUM_PREFIX)) return issues;
  const packetLeaf = flatKey.split('.').pop() ?? flatKey;
  if (
    RAW_PACKET_LOG_RETICULUM_VERBATIM_LEAF_KEYS.has(packetLeaf) &&
    (enVal === 'RX' || enVal === 'TX') &&
    val !== enVal
  ) {
    issues.push(
      `rawPacketLog reticulum ${packetLeaf} must stay verbatim "${enVal}" (radio direction token)`,
    );
  }
  if (packetLeaf === 'destination' && enVal === 'Destination' && /^[:;.,!?]+$/.test(val.trim())) {
    issues.push('rawPacketLog reticulum destination must be a label, not punctuation-only garbage');
  }
  return issues;
}

function rawPacketLogTransportHeadingIssues(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return issues;
  const packetLeaf = flatKey.split('.').pop() ?? flatKey;
  if (locale === 'uk' && packetLeaf === 'transportHeading' && /Телепортувати/i.test(val)) {
    issues.push(
      'transportHeading must be mesh transport header label, not verb "teleport" (Телепортувати)',
    );
  }
  return issues;
}

function rawPacketLogProtocolTokenIssues(ctx) {
  const { flatKey, val, enVal } = ctx;
  if (!flatKey.startsWith(RAW_PACKET_LOG_PREFIX)) return [];
  return meshcoreProtocolTokenIssues(flatKey, enVal, val);
}

function checkMeshAdvertAndRawPacketLogIssuesRule3(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === RETICULUM_TOPOLOGY_SELF_KEY && enVal === 'You' && locale !== 'en') {
    if (val === 'You') {
      issues.push('reticulumTopology.self must be translated (local pronoun for "You")');
    }
    for (const { re, hint } of RETICULUM_TOPOLOGY_SELF_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`reticulumTopology.self false friend: ${hint}`);
      }
    }
    if (val.split(/\s+/).length > 2) {
      issues.push('reticulumTopology.self should be a short pronoun, not a multi-word phrase');
    }
  }
  return issues;
}

function checkMeshAdvertAndRawPacketLogIssuesRule4(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === RETICULUM_TOPOLOGY_HOP_BADGE_KEY &&
    enVal.includes('{{count}}') &&
    !val.includes('{{count}}')
  ) {
    issues.push('reticulumTopology.hopBadge must preserve {{count}} placeholder');
  }
  return issues;
}

function checkMeshAdvertAndRawPacketLogIssuesRule5(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale === 'de' &&
    (flatKey.startsWith('radioPanel.deviceRoles') || flatKey.startsWith('roleInfo.roles.'))
  ) {
    for (const { re, hint } of DE_DEVICE_ROLE_FALSE_FRIENDS) {
      if (re.test(val)) {
        issues.push(`de device role false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshAdvertAndRawPacketLogIssuesRule6(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === CHANNEL_PSK_MQTT_ONLY_INDEX_HINT_KEY) {
    issues.push(...channelPsksMqttOnlyIndexHintIssues(val));
  }

  return issues;
}

function checkMeshAdvertAndRawPacketLogIssues(ctx) {
  return [
    ...checkMeshAdvertAndRawPacketLogIssuesRule1(ctx),
    ...rawPacketLogVerbatimIssues(ctx),
    ...rawPacketLogHopTooltipIssues(ctx),
    ...rawPacketLogFloodRoutingIssues(ctx),
    ...rawPacketLogShortLabelIssues(ctx),
    ...rawPacketLogReticulumIssues(ctx),
    ...rawPacketLogTransportHeadingIssues(ctx),
    ...rawPacketLogProtocolTokenIssues(ctx),
    ...checkMeshAdvertAndRawPacketLogIssuesRule3(ctx),
    ...checkMeshAdvertAndRawPacketLogIssuesRule4(ctx),
    ...checkMeshAdvertAndRawPacketLogIssuesRule5(ctx),
    ...checkMeshAdvertAndRawPacketLogIssuesRule6(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkFlasherIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    FLASHER_NO_SERIAL_PORTS_KEYS.has(flatKey) &&
    /^No .* found/i.test(enVal) &&
    locale === 'fr' &&
    FR_NO_SERIAL_PORTS_INVERTED_RE.test(val) &&
    !FR_NO_SERIAL_PORTS_NEGATION_RE.test(val)
  ) {
    issues.push(
      'flasher noSerialPorts must express absence (aucun/pas de), not affirmative "trouvé(s):"',
    );
  }
  return issues;
}

function checkFlasherIssuesRule2(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === 'flasher.errors.esp32FlashStalled' &&
    /flash again/i.test(enVal)
  ) {
    const blinkRe = FLASHER_ESP32_FLASH_BLINK_FALSE_FRIENDS.get(locale);
    if (blinkRe?.test(val)) {
      issues.push(
        'esp32FlashStalled must use firmware-flash wording, not LED blink verbs (false friend for "flash again")',
      );
    }
    if (!/\bBOOT\b/.test(val) || !/\bRESET\b/.test(val)) {
      issues.push('esp32FlashStalled must preserve literal button labels BOOT and RESET');
    }
  }
  return issues;
}

function checkFlasherIssuesRule3(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale !== 'en' && FLASHER_FLASH_MEMORY_KEY_RE.test(flatKey)) {
    if (FLASHER_FLASH_MEMORY_FALSE_FRIENDS.get(locale)?.test(val)) {
      issues.push(
        'flasher backup copy must use flash-memory / firmware-flash wording, not camera flash, lightning, or LED blink',
      );
    }
    if (
      /\bBOOT\b/.test(enVal) &&
      /\bRESET\b/.test(enVal) &&
      (!/\bBOOT\b/.test(val) || !/\bRESET\b/.test(val))
    ) {
      issues.push('flasher backup copy must preserve literal button labels BOOT and RESET');
    }
  }
  return issues;
}

function checkFlasherIssuesRule4(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === 'flasher.errors.rnodeCommandTimeout' &&
    /Unplug other apps using the port/i.test(enVal)
  ) {
    const badUnplugRe = RNODE_TIMEOUT_BAD_UNPLUG_RE.get(locale);
    if (badUnplugRe?.test(val)) {
      issues.push(
        'rnodeCommandTimeout must say close other apps using the serial port, not unplug via the port',
      );
    }
  }
  return issues;
}

function checkFlasherIssuesRule5(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    (flatKey === 'flasher.errors.provisionWipeRequired' ||
      flatKey === 'flasher.errors.provisionVerifyFailed')
  ) {
    if (FLASHER_PROVISION_RESERVATION_FALSE_FRIENDS.test(val)) {
      issues.push(
        'flasher provision errors must not use booking/reservation false friends for Provision',
      );
    }
    if (FLASHER_PROVISION_PHYSICAL_WIPE_FALSE_FRIENDS.test(val)) {
      issues.push(
        'flasher provision errors must use EEPROM erase/clear wording (not physical wipe verbs)',
      );
    }
  }
  return issues;
}

function checkFlasherIssuesRule6(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale !== 'en' && FLASHER_CLEAR_PAIRED_DEVICES_KEYS.has(flatKey)) {
    if (FLASHER_BT_BOND_FINANCIAL_FALSE_FRIENDS.test(val)) {
      issues.push(
        'flasher clearPairedDevices must use Bluetooth bond/pairing wording, not financial bonds',
      );
    }
    if (
      flatKey === 'flasher.clearPairedDevicesConfirmMessage' &&
      enVal.includes(FLASHER_CMD_BT_UNPAIR_TOKEN) &&
      !val.includes(FLASHER_CMD_BT_UNPAIR_TOKEN)
    ) {
      issues.push(
        `flasher.clearPairedDevicesConfirmMessage must preserve wire token ${FLASHER_CMD_BT_UNPAIR_TOKEN}`,
      );
    }
  }
  return issues;
}

function checkFlasherIssuesRule7(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === 'meshcore.errors.removeContactFailed' &&
    /\bremoveContact\b/.test(enVal) &&
    !/\bremoveContact\b/.test(val)
  ) {
    issues.push('meshcore.errors.removeContactFailed must preserve wire token removeContact');
  }

  return issues;
}

function checkFlasherIssues(ctx) {
  return [
    ...checkFlasherIssuesRule1(ctx),
    ...checkFlasherIssuesRule2(ctx),
    ...checkFlasherIssuesRule3(ctx),
    ...checkFlasherIssuesRule4(ctx),
    ...checkFlasherIssuesRule5(ctx),
    ...checkFlasherIssuesRule6(ctx),
    ...checkFlasherIssuesRule7(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRoomsGuestPasswordAndNlMeshIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === `${ROOMS_PANEL_PREFIX}guestPasswordPlaceholder` &&
    enVal === 'hello' &&
    val.toLowerCase() !== 'hello'
  ) {
    issues.push('guestPasswordPlaceholder must stay literal wire password "hello"');
  }

  if (
    locale === 'nl' &&
    (isMeshcoreRoomUiKey(flatKey) || isRoomSenseUiKey(flatKey, enVal)) &&
    /\b[Kk]amer/i.test(val)
  ) {
    issues.push('roomsPanel false friend: use "ruimte" for MeshCore Room, not hotel "kamer"');
  }

  if (locale === 'nl') {
    const gaasIssue = nlMeshGaasIssue(enVal, val);
    if (gaasIssue) issues.push(gaasIssue);
  }
  return issues;
}

/**
 * Contiguous mention examples in English (`@silver`, `@[Silver Eagle]`, `@@`).
 * Prose such as "@ and" is ignored.
 * @param {string} text
 * @returns {string[]}
 */
function contiguousMentionTokens(text) {
  const tokens = new Set();
  for (const match of text.matchAll(/@\[[^\]\s][^\]]*\]/g)) tokens.add(match[0]);
  if (text.includes('@@')) tokens.add('@@');
  for (const match of text.matchAll(/(^|[^@\w])@([A-Za-z][\w-]*)/g)) {
    tokens.add(`@${match[2]}`);
  }
  return [...tokens];
}

/**
 * True when `val` contains a spaced form of a contiguous English mention token.
 * @param {string} token
 * @param {string} val
 */
function mentionTokenBroken(token, val) {
  if (val.includes(token)) return false;
  if (token.startsWith('@[')) {
    // A translated name (`@[ Elang Perak]`) is still broken. Do not require the English inner text.
    return /@\s+\[/.test(val) || /@\[\s/.test(val);
  }
  if (token.startsWith('@@')) return /@\s+@/.test(val);
  return val.includes(`@ ${token.slice(1)}`);
}

/**
 * Flag a translation that breaks a contiguous mention token, even when English
 * also contains prose "@ and".
 * @param {string} enVal
 * @param {string} val
 */
function mentionSyntaxBroken(enVal, val) {
  if (!/@\S/.test(enVal)) return false;
  const enHasLooseAt = /@\s|@\[\s/.test(enVal);
  if (!enHasLooseAt && /@\s|@\[\s/.test(val)) return true;
  for (const token of contiguousMentionTokens(enVal)) {
    if (mentionTokenBroken(token, val)) return true;
  }
  return false;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkMqttWifiAndScriptIssuesRule1(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (isMqttProxyUiKey(flatKey)) {
    for (const { re, hint } of MQTT_PROXY_LEGAL_FALSE_FRIENDS) {
      if (re.test(val)) {
        issues.push(`mqttProxy false friend: ${hint}`);
      }
    }
    if (
      flatKey === 'modulePanel.errors.mqttProxyRequired' &&
      locale !== 'en' &&
      MQTT_PROXY_EN_LABEL_RE.test(val)
    ) {
      issues.push(
        'mqttProxyRequired still quotes English "Proxy to client" — use the locale mqttProxyToClientEnabled label',
      );
    }
  }
  return issues;
}

function checkMqttWifiAndScriptIssuesRule2(ctx) {
  const { locale, val } = ctx;
  const issues = [];
  if (locale !== 'en' && WIFI_SPACED_RE.test(val)) {
    issues.push('use "Wi-Fi" without spaces around the hyphen (not "Wi - Fi")');
  }
  return issues;
}

function checkMqttWifiAndScriptIssuesRule3(ctx) {
  const { locale, val, enVal } = ctx;
  const issues = [];
  if (locale !== 'en' && /\bI2P\b/.test(enVal) && /I\s+2\s+P/.test(val)) {
    issues.push('keep I2P as contiguous token (not "I 2 P")');
  }

  // Users type mentions as shown; the parsers never match "@ [Name]", "@[ Name]" or "@ nick".
  // English prose such as "@ and" must not skip the check for contiguous tokens
  // the same string also demonstrates (@silver, @[Silver Eagle], @@).
  return issues;
}

function checkMqttWifiAndScriptIssuesRule4(ctx) {
  const { locale, val, enVal } = ctx;
  const issues = [];
  if (locale !== 'en' && mentionSyntaxBroken(enVal, val)) {
    issues.push(
      'keep mention syntax contiguous: "@[Name]" and "@nickname", no space after "@" or "["',
    );
  }
  return issues;
}

function checkMqttWifiAndScriptIssuesRule5(ctx) {
  const { locale, val, enVal } = ctx;
  const issues = [];
  if (!CJK_LOCALES.has(locale) && CJK_SCRIPT_RE.test(val) && !CJK_SCRIPT_RE.test(enVal)) {
    issues.push('wrong-script contamination (CJK characters in a non-CJK locale)');
  }
  return issues;
}

function checkMqttWifiAndScriptIssues(ctx) {
  return [
    ...checkMqttWifiAndScriptIssuesRule1(ctx),
    ...checkMqttWifiAndScriptIssuesRule2(ctx),
    ...checkMqttWifiAndScriptIssuesRule3(ctx),
    ...checkMqttWifiAndScriptIssuesRule4(ctx),
    ...checkMqttWifiAndScriptIssuesRule5(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRoomsPanelTranslationIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_PANEL_MUST_TRANSLATE_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkRoomsPanelTranslationIssuesRule2(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    leafKey === 'readOnlyBadge' &&
    UNTRANSLATED_READ_ONLY_BADGE_RE.test(val)
  ) {
    issues.push('translate readOnlyBadge — do not leave English "(read only)"');
  }
  return issues;
}

function checkRoomsPanelTranslationIssuesRule3(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === `${ROOMS_PANEL_PREFIX}loginHelp` &&
    enVal.includes('Continue read-only')
  ) {
    for (const re of STALE_ROOMS_LOGIN_HELP_RES) {
      if (re.test(val)) {
        issues.push(
          'loginHelp still tells users to leave the field empty — mention Continue read-only and Login sending "hello"',
        );
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelTranslationIssuesRule4(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === `${ROOMS_PANEL_PREFIX}emptyGuestLoginHint` &&
    /Continue read-only/i.test(val)
  ) {
    issues.push(
      'emptyGuestLoginHint still quotes English "Continue read-only" — use the locale continueReadOnly button label',
    );
  }
  return issues;
}

function checkRoomsPanelTranslationIssuesRule5(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_PANEL_LITERAL_HELLO_KEYS.has(leafKey) &&
    enVal.includes('"hello"')
  ) {
    if (!/hello/i.test(val)) {
      issues.push(LOCALE_QUALITY_ROOMS_HELLO_MISSING_LITERAL);
    }
    for (const re of ROOMS_HELLO_PASSWORD_FALSE_FRIEND_RES[locale] ?? []) {
      if (re.test(val)) {
        issues.push(roomsHelloFalseFriendIssueCode(locale));
      }
    }
  }
  return issues;
}

function checkRoomsPanelTranslationIssuesRule6(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale === 'pl' &&
    flatKey === `${ROOMS_PANEL_PREFIX}unreadPosts` &&
    PL_UNREAD_NOWOSC_RE.test(val)
  ) {
    issues.push('unreadPosts uses "Nowość" (novelty) — use "nowe" or "nowych" for unread count');
  }
  return issues;
}

function checkRoomsPanelTranslationIssues(ctx) {
  return [
    ...checkRoomsPanelTranslationIssuesRule1(ctx),
    ...checkRoomsPanelTranslationIssuesRule2(ctx),
    ...checkRoomsPanelTranslationIssuesRule3(ctx),
    ...checkRoomsPanelTranslationIssuesRule4(ctx),
    ...checkRoomsPanelTranslationIssuesRule5(ctx),
    ...checkRoomsPanelTranslationIssuesRule6(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkChatPanelIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith('chatPanel.composeLimit.') &&
    !COMPOSE_LIMIT_NUMERIC_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkChatPanelIssuesRule2(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith('chatPanel.') &&
    CHAT_PANEL_MUST_TRANSLATE_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkChatPanelIssuesRule3(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith('chatPanel.') &&
    CHAT_PANEL_OUTBOX_UI_LEAF_KEYS.has(leafKey)
  ) {
    for (const { re, hint } of CHAT_PANEL_OUTBOX_UI_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`chatPanel outbox/date false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkChatPanelIssuesRule4(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (locale !== 'en' && flatKey === 'chatPanel.replyRequiresPacketId') {
    if (REPLY_REQUIRES_EN_LEADING_RE.test(val)) {
      issues.push('replyRequiresPacketId still starts with English "Reply requires/richiede"');
    }
    for (const re of REPLY_REQUIRES_EN_PHRASE_RES) {
      if (re.test(val)) {
        issues.push(
          'replyRequiresPacketId still has English "send ack", "refresh chat", or "RF packet id" — translate',
        );
        break;
      }
    }
  }
  return issues;
}

function checkChatPanelIssuesRule5(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    (flatKey === 'chatPanel.emptySelectDm' || flatKey === 'chatPanel.noDmConversationsReticulum')
  ) {
    for (const { re, hint } of CHAT_RETICULUM_CONTACT_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`chatPanel reticulum contact false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkChatPanelIssues(ctx) {
  return [
    ...checkChatPanelIssuesRule1(ctx),
    ...checkChatPanelIssuesRule2(ctx),
    ...checkChatPanelIssuesRule3(ctx),
    ...checkChatPanelIssuesRule4(ctx),
    ...checkChatPanelIssuesRule5(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRoomsPanelMembersIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_MEMBERS_MUST_TRANSLATE_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule2(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_SAVED_PASSWORDS_MUST_TRANSLATE_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule3(ctx) {
  const { locale, val, leafKey } = ctx;
  const issues = [];
  if (
    locale === 'pl' &&
    leafKey === 'savedPasswordsHeading' &&
    PL_SAVED_PASSWORDS_HEADING_AUTOFILL_RE.test(val)
  ) {
    issues.push(
      'savedPasswordsHeading confuses saved passwords with browser autofill — use "Zapisane hasła"',
    );
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule4(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (
    locale === 'zh' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    (leafKey === 'badgeAutoLogin' || leafKey === 'stopAutoLogin' || leafKey === 'legendLoggedIn') &&
    ZH_LOGIN_WRONG_CHAR_RE.test(val)
  ) {
    issues.push('use 登录 for sign-in, not 登陆 (boarding a ship)');
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule5(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale === 'cs' &&
    (leafKey === 'legendLoggedIn' || leafKey === 'statusLoggedInSession') &&
    enVal === 'Logged in' &&
    CS_LOGGED_IN_NOUN_RE.test(val)
  ) {
    issues.push(`${leafKey} must be "Přihlášen" (logged in), not noun "Přihlášení" (login)`);
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule6(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_SIDEBAR_MARKER_TOOLTIP_KEYS.has(leafKey) &&
    leafKey === 'legendSavedTooltip' &&
    enVal.includes('Sky half-circle')
  ) {
    for (const re of SKY_HALF_CIRCLE_ENGLISH_RES) {
      if (re.test(val)) {
        issues.push(
          'legendSavedTooltip still quotes English "Sky half-circle" — describe the sky-blue ◐ marker',
        );
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule7(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === `${ROOMS_PANEL_PREFIX}legendLoggedInTooltip` && enVal.includes('leave room')) {
    for (const re of LEGEND_LEAVE_SPACE_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(
          'legendLoggedInTooltip uses "leave space" false friend — say leave the MeshCore room when the server is offline',
        );
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule8(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale === 'fr' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    FR_ROOM_PIECE_SIDEBAR_KEYS.has(leafKey) &&
    FR_ROOM_PIECE_RE.test(val) &&
    (enVal.includes('room') || enVal.includes('Room'))
  ) {
    issues.push('roomsPanel false friend: use "salle" for MeshCore Room, not hotel "pièce"');
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule9(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale === 'tr' &&
    flatKey === `${ROOMS_PANEL_PREFIX}statusLoggedInSessionTooltip` &&
    TR_CLIENT_DANISAN_RE.test(val)
  ) {
    issues.push('statusLoggedInSessionTooltip uses "danışan" — use "istemci" for software client');
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule10(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === ROOMS_STATUS_PASSWORD_SAVED_KEY &&
    enVal.includes('(sky marker') &&
    locale !== 'en'
  ) {
    if (/sky marker/i.test(val)) {
      issues.push(
        'statusPasswordSaved still quotes English "sky marker" — describe the sky-blue sidebar marker',
      );
    } else if (!/[(（]/.test(val)) {
      issues.push(
        'statusPasswordSaved must mention the sky-blue sidebar marker when not logged in',
      );
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule11(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === ROOMS_SIDEBAR_LEGEND_TITLE_KEY &&
    enVal.includes('marker') &&
    locale !== 'en' &&
    !SIDEBAR_MARKER_WORD_RE.test(val)
  ) {
    issues.push('sidebarLegendTitle must mention sidebar markers, not only room status');
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule12(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === `${ROOMS_PANEL_PREFIX}membersHeading`) {
    for (const re of MEMBERS_HEADING_GARBAGE_RES) {
      if (re.test(val)) {
        issues.push('membersHeading looks like auto-translate garbage — use "Members" equivalent');
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule13(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey === `${ROOMS_PANEL_PREFIX}membersRecognizedHeading` ||
      flatKey === `${ROOMS_PANEL_PREFIX}membersRecognizedEmpty`) &&
    enVal.includes('poster')
  ) {
    for (const re of RECOGNIZED_POSTER_PHYSICAL_RES) {
      if (re.test(val)) {
        issues.push(
          'membersRecognized* uses wall-poster wording — English means users who posted in the room',
        );
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule14(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === `${ROOMS_PANEL_PREFIX}membersAclFetchFailed` &&
    enVal.includes('ACL') &&
    !/ACL/i.test(val)
  ) {
    issues.push(
      'membersAclFetchFailed must mention ACL — do not truncate to generic "could not fetch"',
    );
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule15(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === `${ROOMS_PANEL_PREFIX}membersAclEmpty` && enVal.includes('Remote')) {
    for (const re of REMOTE_TV_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(
          'membersAclEmpty uses TV-remote false friend — use remote/distant wording for `get acl`',
        );
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule16(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === `${ROOMS_PANEL_PREFIX}membersAclRemoteHint`) {
    for (const re of ACL_LISTING_AD_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(
          'membersAclRemoteHint confuses ACL listing with advertising (advertentie/iklan)',
        );
        break;
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule17(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === `${ROOMS_PANEL_PREFIX}upgradeAccess`) {
    for (const { re, hint } of UPGRADE_ACCESS_FALSE_FRIENDS) {
      if (re.test(val)) {
        issues.push(`upgradeAccess: ${hint}`);
      }
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssuesRule18(ctx) {
  const { flatKey, val, leafKey } = ctx;
  const issues = [];
  if (
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_PANEL_PASSWORD_PLACEHOLDER_KEYS.has(leafKey)
  ) {
    if (val.length > ROOMS_PANEL_PASSWORD_PLACEHOLDER_MAX_LEN) {
      issues.push(
        'roomsPanel password placeholder must be a short literal default-password hint, not a long phrase',
      );
    } else if (looksLikePasswordPlaceholderSentence(val.trim())) {
      issues.push(
        'roomsPanel password placeholder looks like an MT sentence — use a short literal (e.g. hello, password)',
      );
    }
  }
  return issues;
}

function checkRoomsPanelMembersIssues(ctx) {
  return [
    ...checkRoomsPanelMembersIssuesRule1(ctx),
    ...checkRoomsPanelMembersIssuesRule2(ctx),
    ...checkRoomsPanelMembersIssuesRule3(ctx),
    ...checkRoomsPanelMembersIssuesRule4(ctx),
    ...checkRoomsPanelMembersIssuesRule5(ctx),
    ...checkRoomsPanelMembersIssuesRule6(ctx),
    ...checkRoomsPanelMembersIssuesRule7(ctx),
    ...checkRoomsPanelMembersIssuesRule8(ctx),
    ...checkRoomsPanelMembersIssuesRule9(ctx),
    ...checkRoomsPanelMembersIssuesRule10(ctx),
    ...checkRoomsPanelMembersIssuesRule11(ctx),
    ...checkRoomsPanelMembersIssuesRule12(ctx),
    ...checkRoomsPanelMembersIssuesRule13(ctx),
    ...checkRoomsPanelMembersIssuesRule14(ctx),
    ...checkRoomsPanelMembersIssuesRule15(ctx),
    ...checkRoomsPanelMembersIssuesRule16(ctx),
    ...checkRoomsPanelMembersIssuesRule17(ctx),
    ...checkRoomsPanelMembersIssuesRule18(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkAppPanelReduceMotionAndBrandIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === REDUCE_MOTION_DESC_KEY && enVal.includes('Loading spinners')) {
    for (const { re, hint } of REDUCE_MOTION_LOADING_SPINNER_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`reduceMotionDesc loading-spinner false friend: ${hint}`);
      }
    }
    for (const { re, hint } of REDUCE_MOTION_STILL_ANIMATE_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`reduceMotionDesc still-animate false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkAppPanelReduceMotionAndBrandIssuesRule2(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (locale === 'pt-BR' && flatKey === REDUCE_MOTION_KEY && /\bReduzam\b/.test(val)) {
    issues.push(
      'reduceMotion uses plural imperative "Reduzam" — use infinitive "Reduzir movimento"',
    );
  }
  return issues;
}

function checkAppPanelReduceMotionAndBrandIssuesRule3(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale === 'zh' &&
    flatKey === REDUCE_MOTION_KEY &&
    enVal === 'Reduce motion' &&
    /减少运动/.test(val)
  ) {
    issues.push('reduceMotion uses 运动 (exercise) — use 动态效果 or 动画 for UI motion');
  }
  return issues;
}

function checkAppPanelReduceMotionAndBrandIssuesRule4(ctx) {
  const { val, enVal } = ctx;
  const issues = [];
  if (enVal.includes('Mesh-Client') && MESH_CLIENT_SPACED_RE.test(val)) {
    issues.push('use "Mesh-Client" without spaces around the hyphen (not "Mesh - Client")');
  }
  return issues;
}

function checkAppPanelReduceMotionAndBrandIssuesRule5(ctx) {
  const { val, enVal } = ctx;
  const issues = [];
  if (enVal.includes('mesh-client') && MESH_CLIENT_LOWERCASE_SPACED_RE.test(val)) {
    issues.push('use "mesh-client" without spaces around the hyphen (not "mesh - client")');
  }
  return issues;
}

function checkAppPanelReduceMotionAndBrandIssues(ctx) {
  return [
    ...checkAppPanelReduceMotionAndBrandIssuesRule1(ctx),
    ...checkAppPanelReduceMotionAndBrandIssuesRule2(ctx),
    ...checkAppPanelReduceMotionAndBrandIssuesRule3(ctx),
    ...checkAppPanelReduceMotionAndBrandIssuesRule4(ctx),
    ...checkAppPanelReduceMotionAndBrandIssuesRule5(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkMeshcoreOpenWireIssuesRule1(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (locale !== 'en' && flatKey === MESHCORE_CLI_INVALID_PRESET_KEY && typeof val === 'string') {
    for (const token of INVALID_PRESET_WIRE_TOKENS) {
      if (!meshcoreCliPresetHasWireToken(val, token)) {
        issues.push(`invalidPreset must keep wire token "${token}"`);
      }
    }
    for (const rule of INVALID_PRESET_FALSE_FRIENDS) {
      if (rule.re.test(val)) {
        issues.push(`invalidPreset: ${rule.hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule2(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (locale !== 'en' && isMeshcoreOpenWireUiLeafKey(leafKey) && val === enVal) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule3(ctx) {
  const { val, enVal, leafKey } = ctx;
  const issues = [];
  if (isMeshcoreOpenWireUiLeafKey(leafKey)) {
    for (const issue of meshcoreOpenWireProtocolTokenIssues(enVal, val)) {
      issues.push(`meshcoreOpenWire protocol token: ${issue}`);
    }
  }
  return issues;
}

function openWireCompanionFalseFriends(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    leafKey !== 'meshcoreOpenWireCompatHint' ||
    !enVal.includes('companion wire') ||
    locale === 'en'
  ) {
    return issues;
  }
  for (const { re, hint } of COMPANION_WIRE_PHYSICAL_FALSE_FRIEND_RES) {
    if (re.test(val)) issues.push(`companion wire false friend: ${hint}`);
  }
  if (OPEN_AWARE_ENGLISH_RE.test(val)) {
    issues.push('translate "Open-aware" — use locale wording for MeshCore Open-compatible clients');
  }
  if (/\br:\s*reactions\b/i.test(val)) {
    issues.push('translate "r: reactions" — do not leave English "reactions" after wire prefix r:');
  }
  for (const { re, hint } of KEYED_REPLY_FALSE_FRIENDS[locale] ?? []) {
    if (re.test(val)) issues.push(`keyed reply false friend: ${hint}`);
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule5(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    leafKey === 'meshcoreOpenWireExperimentalTitle' &&
    enVal.includes('Open wire') &&
    locale !== 'en'
  ) {
    for (const { re, hint } of COMPANION_WIRE_PHYSICAL_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`open wire title false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule6(ctx) {
  const { val, enVal, leafKey } = ctx;
  const issues = [];
  if (leafKey === 'meshcoreGifHint' && enVal.includes('bare GIF id')) {
    if (/\bBARE GIF\b/i.test(val)) {
      issues.push('translate "bare GIF id" — do not leave English "BARE GIF"');
    }
    for (const { re, hint } of MESHCORE_GIF_HINT_BARE_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`meshcoreGifHint bare-id false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule7(ctx) {
  const { val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    leafKey === 'meshcoreGifButtonHint' &&
    enVal.includes('MeshCore Open g: wire') &&
    /MeshCore\s+Abrir\s+g:/i.test(val)
  ) {
    issues.push('meshcoreGifButtonHint broke "MeshCore Open" — do not translate Open as a verb');
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule8(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith('appPanel.') &&
    APP_PANEL_DEBUG_SNAPSHOT_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule9(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === DEBUG_SNAPSHOT_COPIED_KEY) {
    for (const { re, hint } of DEBUG_SNAPSHOT_COPIED_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`debugSnapshotCopied false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule10(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (flatKey.startsWith('appPanel.') && APP_PANEL_DEBUG_SNAPSHOT_LEAF_KEYS.has(leafKey)) {
    for (const { re, hint } of DEBUG_SNAPSHOT_MIXED_EN_SNAPSHOT_RES[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`debugSnapshot mixed EN snapshot: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule11(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    locale === 'de' &&
    flatKey === 'appPanel.debugSnapshotFailed' &&
    DE_DEBUG_SNAPSHOT_FAILED_WRONG_TERM_RE.test(val)
  ) {
    issues.push(
      'debugSnapshotFailed must use "Debug-Snapshot" consistently, not "Fehlerbehebungs-Snapshot"',
    );
  }
  return issues;
}

function checkMeshcoreOpenWireIssuesRule12(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale === 'id' &&
    flatKey === DEBUG_SNAPSHOT_COPIED_KEY &&
    enVal.includes('clipboard') &&
    /\bclipboard\b/i.test(val)
  ) {
    issues.push('debugSnapshotCopied uses English "clipboard" — use "papan klip"');
  }
  return issues;
}

function checkMeshcoreOpenWireIssues(ctx) {
  return [
    ...checkMeshcoreOpenWireIssuesRule1(ctx),
    ...checkMeshcoreOpenWireIssuesRule2(ctx),
    ...checkMeshcoreOpenWireIssuesRule3(ctx),
    ...openWireCompanionFalseFriends(ctx),
    ...checkMeshcoreOpenWireIssuesRule5(ctx),
    ...checkMeshcoreOpenWireIssuesRule6(ctx),
    ...checkMeshcoreOpenWireIssuesRule7(ctx),
    ...checkMeshcoreOpenWireIssuesRule8(ctx),
    ...checkMeshcoreOpenWireIssuesRule9(ctx),
    ...checkMeshcoreOpenWireIssuesRule10(ctx),
    ...checkMeshcoreOpenWireIssuesRule11(ctx),
    ...checkMeshcoreOpenWireIssuesRule12(ctx),
  ];
}

/** Pluralized hop-count leaf keys where MT/CAT frequently swaps the routing noun
 * ("N hops away") for an imperative/conjugated jump verb ("Jump away!" / "it hops away"). */
const HOP_AWAY_VERB_LEAF_KEYS = new Set([
  'hopsAway_one',
  'hopsAway_other',
  'hopLabel_one',
  'hopLabel_other',
]);

/** Known jump/hop-away verb false friends per locale for HOP_AWAY_VERB_LEAF_KEYS. */
const HOP_AWAY_VERB_FALSE_FRIENDS = {
  cs: [{ re: /skoč|odskoč/i, hint: 'use noun "skok/skoků", not imperative "skočit/odskočit"' }],
  de: [{ re: /hüpf/i, hint: 'use noun "Hop(s)", not verb "hüpfen"' }],
  es: [{ re: /\bsalta\b|saltando/i, hint: 'use noun "salto(s)", not verb "saltar"' }],
  fr: [{ re: /\bsaute\b/i, hint: 'use noun "saut(s)", not verb "sauter"' }],
  id: [{ re: /melompat/i, hint: 'use noun "hop", not verb "melompat"' }],
  it: [{ re: /\bsalta\b/i, hint: 'use noun "salto/salti", not verb "saltare"' }],
  ko: [{ re: /뛰어내려|깡충깡충/, hint: 'use noun "홉", not a jumping verb/onomatopoeia' }],
  nl: [{ re: /spring/i, hint: 'use noun "hop(s)", not verb "springen"' }],
  pl: [{ re: /odskocz|przeskakuje|odskakuje/i, hint: 'use noun "przeskok(ów)", not a hop verb' }],
  'pt-BR': [{ re: /\bpule\b|\bpula\b/i, hint: 'use noun "salto(s)", not verb "pular"' }],
  ru: [{ re: /убегай|упрыгивает/i, hint: 'use noun "хоп(ов)", not a fleeing/hopping verb' }],
  tr: [{ re: /^\{\{count\}\} atla$|uzaklaşır/i, hint: 'use noun phrase, not imperative "atla"' }],
  uk: [{ re: /стрибай|стрибає/i, hint: 'use noun "хоп(и)", not verb "стрибати"' }],
  zh: [{ re: /跳走|跳开/, hint: 'use "跳之外" (hops away), not "jump away/apart"' }],
  ja: [{ re: /飛び降り/, hint: 'use "ホップ先" (hops away), not verb "飛び降りる"' }],
};

/** LoRa channel-utilization "Air Time" leaf keys (radioPanel / diagnostics metrics). */
const AIR_TIME_LEAF_KEYS = new Set(['airTimeLabel', 'txAirTimeLabel', 'rxAirTimeLabel']);

/** MT reliably mis-parses radio "TX"/"RX" as the US state "Texas". */
const TX_RX_TEXAS_RE = /Техас|Teksas|텍사스|德克萨斯/i;

/** "Air Time" (LoRa duty-cycle metric) as literal aviation/hang-time or phone-plan minutes.
 * Texas tokens stay here so TX/RX air-time labels are still caught even if English omits "TX". */
const AIR_TIME_FALSE_FRIEND_RE = /Техас|Teksas|텍사스|德克萨斯|Bodenberührung|飞跃时刻|通话时间/i;

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkAirTimeFalseFriendIssues(ctx) {
  const { locale, leafKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en') return issues;
  if (/\b(?:TX|RX)\b/.test(enVal) && TX_RX_TEXAS_RE.test(val)) {
    issues.push(
      'TX/RX Texas false friend: "TX"/"RX" are radio transmit/receive abbreviations, not the US state "Texas"',
    );
  }
  if (AIR_TIME_LEAF_KEYS.has(leafKey) && AIR_TIME_FALSE_FRIEND_RE.test(val)) {
    issues.push(
      `${leafKey} air-time false friend: Air Time is LoRa duty-cycle usage (not aviation hang-time or phone-plan minutes)`,
    );
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkHopAwayVerbFalseFriendIssues(ctx) {
  const { locale, leafKey, val } = ctx;
  const issues = [];
  if (!HOP_AWAY_VERB_LEAF_KEYS.has(leafKey)) return issues;
  for (const { re, hint } of HOP_AWAY_VERB_FALSE_FRIENDS[locale] ?? []) {
    if (re.test(val)) {
      issues.push(`${leafKey} hop-away verb false friend: ${hint}`);
    }
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkUkrainianApostropheIssues(ctx) {
  const { locale, val } = ctx;
  const issues = [];
  if (locale === 'uk' && UK_BROKEN_APOSTROPHE_RE.test(val)) {
    issues.push(
      "Ukrainian apostrophe words must not have a space before ' (e.g. з'єднання, not з 'єднання)",
    );
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkMeshcoreReactionAndConnectionIssuesRule1(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith('chatPanel.') &&
    MESHCORE_REACTION_UI_LEAF_KEYS.has(leafKey) &&
    val === enVal
  ) {
    issues.push(`"${leafKey}" is still identical to English — translate the UI text`);
  }
  return issues;
}

function checkMeshcoreReactionAndConnectionIssuesRule2(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey.startsWith('chatPanel.') &&
    MESHCORE_REACTION_UI_LEAF_KEYS.has(leafKey)
  ) {
    for (const { re, hint } of MESHCORE_REACTION_EMOJI_OPTION_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`meshcoreReaction false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreReactionAndConnectionIssuesRule3(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    locale !== 'en' &&
    flatKey === CONNECTION_BANNER_SERIAL_RESELECT_ACTION_KEY &&
    val === enVal
  ) {
    issues.push('"serialReselectAction" is still identical to English — translate the UI text');
  }
  return issues;
}

function checkMeshcoreReactionAndConnectionIssuesRule4(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === CONNECTION_BANNER_SERIAL_RESELECT_ACTION_KEY) {
    for (const { re, hint } of SERIAL_RESELECT_ACTION_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(`serialReselectAction false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkMeshcoreReactionAndConnectionIssuesRule5(ctx) {
  const { locale, flatKey, val, leafKey } = ctx;
  const issues = [];
  if (
    locale === 'it' &&
    flatKey.startsWith(ROOMS_PANEL_PREFIX) &&
    ROOMS_LIST_COLLAPSE_LEAF_KEYS.has(leafKey) &&
    /\bstanze\b/i.test(val)
  ) {
    issues.push('roomsPanel false friend: use "sale" for MeshCore Room list, not hotel "stanze"');
  }
  return issues;
}

function checkMeshcoreReactionAndConnectionIssuesRule6(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === MESHCORE_DISTANCE_FILTER_HINT_KEY && enVal.includes('App → Appearance')) {
    if (locale !== 'en' && UNTRANSLATED_APP_APPEARANCE_NAV_RE.test(val)) {
      issues.push(
        'meshcoreDistanceFilterHint still quotes English "App → Appearance" — use locale tabs.app and appPanel.appearanceSection labels',
      );
    }
    if (/\bApp App\b/.test(val)) {
      issues.push('meshcoreDistanceFilterHint has duplicated "App App" MT garbage');
    }
    if (locale !== 'en' && ORPHAN_UI_ARROW_NAV_RE.test(val)) {
      issues.push(
        'meshcoreDistanceFilterHint has orphan "→" navigation — prefix with locale App tab name before → appearanceSection',
      );
    }
  }

  return issues;
}

function checkMeshcoreReactionAndConnectionIssues(ctx) {
  return [
    ...checkMeshcoreReactionAndConnectionIssuesRule1(ctx),
    ...checkMeshcoreReactionAndConnectionIssuesRule2(ctx),
    ...checkMeshcoreReactionAndConnectionIssuesRule3(ctx),
    ...checkMeshcoreReactionAndConnectionIssuesRule4(ctx),
    ...checkMeshcoreReactionAndConnectionIssuesRule5(ctx),
    ...checkMeshcoreReactionAndConnectionIssuesRule6(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkMeshcorePathHashIssuesRule1(ctx) {
  const { val, leafKey } = ctx;
  const issues = [];

  if (MESHCORE_PATH_HASH_MODE_BYTE_LEAF_KEYS.has(leafKey)) {
    for (const re of PATH_HASH_BREWING_HOP_FALSE_FRIEND_RES) {
      if (re.test(val)) {
        issues.push(
          'meshcore path-hash hop count uses brewing-hop false friend — use routing hop/skok/хоп term',
        );
        break;
      }
    }
  }
  return issues;
}

function checkMeshcorePathHashIssuesRule2(ctx) {
  const { locale, val, enVal, leafKey } = ctx;
  const issues = [];

  if (MESHCORE_PATH_HASH_MODE_SHORT_LEAF_KEYS.has(leafKey)) {
    if (MESHCORE_PATH_HASH_SHORT_PAREN_ONLY_RE.test(val)) {
      issues.push('meshcorePathHashModeShort label must not be parenthesis-only MT garbage');
    }
    if (locale !== 'en' && val === enVal) {
      issues.push(
        `"${leafKey}" is still identical to English — translate the short byte-size label`,
      );
    }
  }
  return issues;
}

function checkMeshcorePathHashIssuesRule3(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];

  if (flatKey === MESHCORE_PATH_HASH_HINT_KEY && enVal.includes(MESHCORE_PATH_HASH_CLI_LITERAL)) {
    if (!val.includes(MESHCORE_PATH_HASH_CLI_LITERAL)) {
      issues.push(
        `meshcorePathHashModeHint must preserve CLI literal ${JSON.stringify(MESHCORE_PATH_HASH_CLI_LITERAL)} verbatim`,
      );
    }
  }

  return issues;
}

function checkMeshcorePathHashIssues(ctx) {
  return [
    ...checkMeshcorePathHashIssuesRule1(ctx),
    ...checkMeshcorePathHashIssuesRule2(ctx),
    ...checkMeshcorePathHashIssuesRule3(ctx),
  ];
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkReticulumDefaultHubKeyIssues(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (!RETICULUM_DEFAULT_HUB_KEYS.includes(flatKey)) {
    return issues;
  }
  if (/\bmoyeux\b/i.test(val)) {
    issues.push('reticulum default hub copy must not use wheel/axle "moyeux"');
  }
  return issues;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRepeatersCliIssuesRule1(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === REPEATERS_CLI_MULTI_HOP_HINT_KEY && locale !== 'en') {
    if (!repeatersCliAutoPingSentencePresent(val)) {
      issues.push('cliMultiHopHint must mention automatic Ping before first multi-hop CLI');
    }
    for (const { re, hint } of REPEATERS_CLI_DANGER_CONFIRM_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(hint);
      }
    }
  }
  return issues;
}

function checkRepeatersCliIssuesRule2(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === REPEATERS_CLI_AUTO_PING_FAILED_KEY && locale !== 'en') {
    for (const { re, hint } of REPEATERS_CLI_DANGER_CONFIRM_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(hint);
      }
    }
  }
  return issues;
}

function checkRepeatersCliIssuesRule3(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === REPEATERS_CLI_DANGER_CONFIRM_ACTION_KEY) {
    if (locale !== 'en' && val.trim() === REPEATERS_CLI_DANGER_CONFIRM_ACTION_EN) {
      issues.push('cliDangerConfirmAction must be translated, not left as English');
    }
    for (const { re, hint } of REPEATERS_CLI_DANGER_CONFIRM_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(hint);
      }
    }
  }
  return issues;
}

function checkRepeatersCliIssues(ctx) {
  return [
    ...checkRepeatersCliIssuesRule1(ctx),
    ...checkRepeatersCliIssuesRule2(ctx),
    ...checkRepeatersCliIssuesRule3(ctx),
  ];
}

const RETICULUM_MAP_REACHABLE_KEY = 'reticulumMap.reachable';
const RETICULUM_MAP_HEARD_ONLY_KEY = 'reticulumMap.heardOnly';
const RETICULUM_MAP_OPEN_GLOBAL_KEY = 'reticulumMap.openGlobalMap';
const RETICULUM_MAP_OPEN_NODE_ARIA_KEY = 'reticulumMap.openNodeAria';
const RETICULUM_MAP_FILTER_BACKBONE_KEY = 'reticulumMap.filter.backbone';

const RETICULUM_MAP_REACHABLE_FALSE_FRIENDS = [
  {
    re: /lexique de la théorie des graphes/i,
    hint: 'use network-reachable wording, not graph theory',
  },
  { re: /^greifbar\.?$/i, hint: 'use "Erreichbar", not affordable Greifbar' },
  { re: /^reachable$/i, hint: 'translate reachable for network path table' },
];

const RETICULUM_MAP_BACKBONE_FALSE_FRIENDS = [
  { re: /colonne vertébrale/i, hint: 'use network backbone, not spine/anatomy' },
  { re: /^椎骨$/i, hint: 'use Backbone or network backbone, not vertebra' },
];

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkReticulumMapIssuesRule1(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === RETICULUM_MAP_OPEN_GLOBAL_KEY && /^\[.*\?]$/.test(val)) {
    issues.push('reticulumMap.openGlobalMap must not use CAT […?] placeholder');
  }
  return issues;
}

function checkReticulumMapIssuesRule2(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    (flatKey === RETICULUM_MAP_OPEN_GLOBAL_KEY ||
      flatKey === 'connectionPanel.reticulumRmap.openGlobalMap' ||
      flatKey === 'reticulumRmapDiscovery.openGlobalMap') &&
    locale !== 'en'
  ) {
    if (/attributo globale/i.test(val) || /\?\s*$/.test(val.trim())) {
      issues.push('openGlobalMap must name the global map, not a yes/no attribute question');
    }
  }
  return issues;
}

function checkReticulumMapIssuesRule3(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (
    (flatKey === 'reticulumRmapDiscovery.hint' || flatKey === 'reticulumMap.empty.hint') &&
    /(?:discoverable|detectable)\s*=\s*yes|descobr[ií]vel\s*=\s*sim/i.test(val)
  ) {
    issues.push('RMAP hint must describe publishing in plain language, not raw discoverable=yes');
  }
  return issues;
}

function checkReticulumMapIssuesRule4(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === 'connectionPanel.reticulumIdentity.importLabel' &&
    enVal.includes('BIP-39') &&
    locale !== 'en' &&
    !/BIP-39/i.test(val)
  ) {
    issues.push('reticulumIdentity.importLabel must retain BIP-39 when English does');
  }
  return issues;
}

function checkReticulumMapIssuesRule5(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === 'connectionPanel.reticulumIdentity.invalidMnemonic' && locale === 'ja') {
    if (/12\s*文字/.test(val)) {
      issues.push('invalidMnemonic in ja must use 12 words (語), not 12 characters (文字)');
    }
  }
  return issues;
}

function checkReticulumMapIssuesRule6(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === RETICULUM_MAP_REACHABLE_KEY && locale !== 'en') {
    if (val === enVal) {
      issues.push('reticulumMap.reachable must be translated');
    }
    for (const { re, hint } of RETICULUM_MAP_REACHABLE_FALSE_FRIENDS) {
      if (re.test(val)) {
        issues.push(`reticulumMap.reachable false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkReticulumMapIssuesRule7(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (flatKey === RETICULUM_MAP_HEARD_ONLY_KEY && locale !== 'en' && val === enVal) {
    issues.push('reticulumMap.heardOnly must be translated');
  }
  return issues;
}

function checkReticulumMapIssuesRule8(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    flatKey === RETICULUM_MAP_OPEN_NODE_ARIA_KEY &&
    enVal.includes('{{name}}') &&
    locale !== 'en'
  ) {
    for (const { re, hint } of [
      { re: /détails de \{\{name\}\}/i, hint: 'use show-on-map wording, not open details' },
      { re: /details für \{\{name\}\}/i, hint: 'use show-on-map wording, not open details' },
      { re: /\{\{name\}\}の詳細/i, hint: 'use show-on-map wording, not open details' },
    ]) {
      if (re.test(val)) {
        issues.push(`reticulumMap.openNodeAria false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkReticulumMapIssuesRule9(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (flatKey === RETICULUM_MAP_FILTER_BACKBONE_KEY) {
    for (const { re, hint } of RETICULUM_MAP_BACKBONE_FALSE_FRIENDS) {
      if (re.test(val)) {
        issues.push(`reticulumMap.filter.backbone false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkReticulumMapIssuesRule10(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    flatKey === 'reticulumRmapDiscovery.gpsRequiredTitle' &&
    locale === 'ru' &&
    /sono necessarie/i.test(val)
  ) {
    issues.push('reticulumRmapDiscovery.gpsRequiredTitle must be Russian, not Italian');
  }

  return issues;
}

function checkReticulumMapIssues(ctx) {
  const { flatKey } = ctx;
  if (!flatKey.startsWith('reticulumMap.') && !flatKey.startsWith('reticulumRmapDiscovery.'))
    return [];
  return [
    ...checkReticulumMapIssuesRule1(ctx),
    ...checkReticulumMapIssuesRule2(ctx),
    ...checkReticulumMapIssuesRule3(ctx),
    ...checkReticulumMapIssuesRule4(ctx),
    ...checkReticulumMapIssuesRule5(ctx),
    ...checkReticulumMapIssuesRule6(ctx),
    ...checkReticulumMapIssuesRule7(ctx),
    ...checkReticulumMapIssuesRule8(ctx),
    ...checkReticulumMapIssuesRule9(ctx),
    ...checkReticulumMapIssuesRule10(ctx),
  ];
}

/**
 * Post-v5.25.0 false friends: backbone anatomy, Nomad “left”, hub→backbone picker,
 * zh recipes tabAll, ja spaced I2P.
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
/** English "backbone" (network) — not spine/anatomy. */
const BACKBONE_ANATOMY_FALSE_FRIENDS = [
  { re: /colonne vertébrale/i, hint: 'use network backbone, not spine/anatomy' },
  { re: /spina dorsale/i, hint: 'use network backbone (dorsale), not spine anatomy' },
  { re: /tulang punggung/i, hint: 'use backbone (network), not spine anatomy' },
  { re: /\bkręgosłup/i, hint: 'use magistrala/sieć szkieletowa, not kręgosłup' },
];

function checkPreReleaseLocaleAccuracyIssuesRule1(ctx) {
  const { locale } = ctx;
  const issues = [];
  if (locale === 'en') return issues;
  return issues;
}

function checkPreReleaseLocaleAccuracyIssuesRule2(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (/\bbackbone/i.test(enVal) || /\bbackbone/i.test(flatKey)) {
    for (const { re, hint } of BACKBONE_ANATOMY_FALSE_FRIENDS) {
      if (re.test(val)) {
        issues.push(`${flatKey} false friend: ${hint}`);
      }
    }
  }
  return issues;
}

function checkPreReleaseLocaleAccuracyIssuesRule3(ctx) {
  const { flatKey, val } = ctx;
  const issues = [];
  if (
    flatKey === 'connectionPanel.reticulumInterfaces.defaultHubsPickerTitle' &&
    /network hub|netzwerk-hub|concentrator|集线器|ネットワークハブ|hub jaringan|ağ hub/i.test(val)
  ) {
    issues.push(
      'defaultHubsPickerTitle must use backbone wording aligned with addDefaultHubs, not network hubs',
    );
  }
  return issues;
}

function checkPreReleaseLocaleAccuracyIssuesRule4(ctx) {
  const { flatKey, val, enVal } = ctx;
  const issues = [];
  if (
    (flatKey === 'nomadNetwork.pageLoadingCountdown' ||
      flatKey === 'nomadNetwork.pageLoadingRetryCountdown' ||
      flatKey === 'nomadNetwork.pageLoadingTimeLeft') &&
    enVal.includes('left')
  ) {
    if (
      /\bgauche\b|\bizquierda\b|\bsinistra\b|\besquerda\b|(?:^|[^\p{L}])左(?:$|[^\p{L}])|\bліворуч\b/iu.test(
        val,
      )
    ) {
      issues.push(
        `${flatKey}: translate "left" as time remaining, not direction (gauche/izquierda/左/…)`,
      );
    }
  }
  return issues;
}

function checkPreReleaseLocaleAccuracyIssuesRule5(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (flatKey === 'nodeListPanel.tabAll' && locale === 'zh' && /食谱/.test(val)) {
    issues.push('nodeListPanel.tabAll must mean all nodes, not recipes (食谱)');
  }
  return issues;
}

function checkPreReleaseLocaleAccuracyIssuesRule6(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    (flatKey === 'connectionPanel.reticulumInterfaces.purpose.i2p' ||
      flatKey === 'connectionPanel.reticulumInterfaces.backboneEnableGuidanceBody' ||
      flatKey === 'networkPanel.reticulumStackSettings.pathMediumPreferenceHint') &&
    locale === 'ja' &&
    /I\s+2\s+P/.test(val)
  ) {
    issues.push(`${flatKey}: keep I2P as contiguous token (not "I 2 P")`);
  }
  return issues;
}

function checkPreReleaseLocaleAccuracyIssuesRule7(ctx) {
  const { locale, flatKey, val } = ctx;
  const issues = [];
  if (
    flatKey === 'networkPanel.reticulumStackSettings.pathMediumPreference' &&
    locale === 'es' &&
    /\bPath\b/.test(val)
  ) {
    issues.push('pathMediumPreference must not leave English "Path" in Spanish');
  }

  return issues;
}

function checkPreReleaseLocaleAccuracyIssues(ctx) {
  return [
    ...checkPreReleaseLocaleAccuracyIssuesRule1(ctx),
    ...checkPreReleaseLocaleAccuracyIssuesRule2(ctx),
    ...checkPreReleaseLocaleAccuracyIssuesRule3(ctx),
    ...checkPreReleaseLocaleAccuracyIssuesRule4(ctx),
    ...checkPreReleaseLocaleAccuracyIssuesRule5(ctx),
    ...checkPreReleaseLocaleAccuracyIssuesRule6(ctx),
    ...checkPreReleaseLocaleAccuracyIssuesRule7(ctx),
  ];
}

/** RRC chat rooms — not hotel rooms; slash commands must stay wire tokens. */
const RRC_PREFIX = 'rrc.';

/** Reuse MeshCore room false-friend patterns for RRC chat-room wording. */
const RRC_ROOM_FALSE_FRIENDS = {
  ...ROOMS_PANEL_FALSE_FRIENDS,
  de: [
    ...(ROOMS_PANEL_FALSE_FRIENDS.de ?? []),
    { re: /\bZimmer/i, hint: 'use "Raum"/"Chatraum" for RRC room, not hotel "Zimmer"' },
  ],
  ja: [
    ...(ROOMS_PANEL_FALSE_FRIENDS.ja ?? []),
    { re: /客室/, hint: 'use "ルーム" for RRC room, not guest-room 客室' },
  ],
  fr: [
    ...(ROOMS_PANEL_FALSE_FRIENDS.fr ?? []),
    { re: /\bpièce\b/i, hint: 'use "salle" for RRC room, not hotel "pièce"' },
  ],
};

/** Known MT garbage for specific RRC leaves. */
const RRC_LEAF_FORBIDDEN = {
  'rrc.listedRooms': [
    { re: /^Anuncio$/i, hint: 'use "Listed"/sala pública list label, not "Anuncio"' },
    { re: /Veröffentlicht/i, hint: 'use "Listed"/listed rooms, not "Veröffentlicht am"' },
  ],
  'rrc.noTopic': [{ re: /^Lektion$/i, hint: 'use "No topic" wording, not "Lektion"' }],
  'rrc.joinRoomHelp': [
    {
      re: /Suggested|Vorgeschlagen|Sugerid/i,
      hint: 'English dropped Suggested rooms — use Listed',
    },
  ],
};

/** IRC-style RRC commands that must stay verbatim in help/UI copy. */
const RRC_SLASH_COMMAND_TOKENS = new Set([
  '/nick',
  '/join',
  '/part',
  '/me',
  '/msg',
  '/list',
  '/who',
  '/help',
  '/clear',
  '/quit',
  '/topic',
]);

/**
 * Slash-command tokens that must appear exactly as in English (no translation, no CJK spaces).
 * @param {string} enVal
 * @returns {string[]}
 */
function extractSlashCommandTokens(enVal) {
  const tokens = enVal.match(/\/[a-z][a-z0-9_-]*/gi) ?? [];
  return [
    ...new Set(tokens.map((t) => t.toLowerCase()).filter((t) => RRC_SLASH_COMMAND_TOKENS.has(t))),
  ];
}

/**
 * True when `haystack` contains `token` as a slash-command word (not a longer path).
 * @param {string} haystack
 * @param {string} token lowercase slash token like "/list"
 */
function localeContainsSlashToken(haystack, token) {
  const lower = haystack.toLowerCase();
  let from = 0;
  while (from <= lower.length) {
    const idx = lower.indexOf(token, from);
    if (idx < 0) return false;
    const before = idx === 0 ? '' : lower[idx - 1];
    const afterIdx = idx + token.length;
    const after = afterIdx >= lower.length ? '' : lower[afterIdx];
    const beforeOk = !before || !/[\w/]/.test(before);
    const afterOk = !after || !/\w/.test(after);
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkRrcPanelQualityIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  const isRrcRoomRelated =
    flatKey.startsWith(RRC_PREFIX) || flatKey.startsWith('appPanel.capStoredRrc');
  if (!isRrcRoomRelated || locale === 'en') return issues;

  for (const { re, hint } of RRC_ROOM_FALSE_FRIENDS[locale] ?? []) {
    if (re.test(val)) {
      issues.push(`rrc false friend: ${hint}`);
    }
  }

  if (flatKey.startsWith('appPanel.capStoredRrc')) {
    for (const { re, hint } of CAP_STORED_RRC_FALSE_FRIENDS[locale] ?? []) {
      if (re.test(val)) {
        issues.push(`appPanel Cap false friend: ${hint}`);
      }
    }
  }

  if (!flatKey.startsWith(RRC_PREFIX)) return issues;

  const rrcLeaf = flatKey.slice(RRC_PREFIX.length);
  if (RRC_MUST_TRANSLATE_LEAF_KEYS.has(rrcLeaf) && val === enVal) {
    issues.push(`rrc "${rrcLeaf}" is still identical to English — translate the UI text`);
  }

  for (const { re, hint } of RRC_LEAF_FORBIDDEN[flatKey] ?? []) {
    if (re.test(val)) {
      issues.push(`rrc ${flatKey}: ${hint}`);
    }
  }

  const tokens = extractSlashCommandTokens(enVal);
  for (const token of tokens) {
    if (!localeContainsSlashToken(val, token)) {
      issues.push(
        `rrc slash token: must preserve "${token}" from English (do not translate or space it)`,
      );
    }
  }

  return issues;
}

/**
 * Flood-routing UI (chat/radio floodScope + rawPacketLog chips) — not natural-disaster flood.
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function isFloodSenseUiKey(flatKey, enVal) {
  if (isFloodRoutingUiKey(flatKey)) return true;
  if (flatKey.startsWith(ROUTING_PORT_PREFIX)) return false;
  // Whole-word flood / flooding / floods / flood-routed — not "flooded" logs.
  if (/\bflood(?:s|ing|-routed|-advert)?\b/i.test(enVal)) return true;
  if (/floodAdvert|excessiveFlooding|FloodTooltip|floodDirect|dupsDirectFlood/i.test(flatKey)) {
    return true;
  }
  return false;
}

function checkFloodRoutingUiIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en' || !isFloodSenseUiKey(flatKey, enVal)) return issues;
  // rawPacketLog chips already emit a prefixed message from checkRadioPanelChannelIssues path;
  // skip double-report for those leaves here when under rawPacketLog.
  if (flatKey.startsWith('rawPacketLog.')) return issues;
  for (const { re, hint } of FLOOD_ROUTING_FALSE_FRIENDS[locale] ?? []) {
    if (re.test(val)) {
      issues.push(`flood-routing false friend: ${hint}`);
    }
  }
  return issues;
}

/** MeshCore Nodes: Health column + copy-public-key must not use healthcare/license MT. */
function checkMeshcoreNodeHealthAndPubkeyIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  const issues = [];
  if (locale === 'en') return issues;

  if (
    (flatKey === 'nodeDetailModal.copyPublicKey' ||
      flatKey === 'nodeListPanel.hasPublicKeyTitle') &&
    /public key/i.test(enVal)
  ) {
    if (/Licenční klíč/i.test(val) || /license key/i.test(val)) {
      issues.push(`${flatKey} false friend: license key instead of public key`);
    }
  }

  if (flatKey === 'nodeListPanel.columnHealth' && /Node health|Health/i.test(enVal)) {
    const healthcare = [/Zdravotnictví/i, /Ochrona zdrowia/i, /Здравоохранение/i, /체력/, /\bHP\b/];
    for (const re of healthcare) {
      if (re.test(val)) {
        issues.push(
          'nodeListPanel.columnHealth false friend: healthcare/stamina wording (use node health/status)',
        );
        break;
      }
    }
  }

  return issues;
}

/** High-visibility RRC error/empty-state leaves that must not stay English. */
const RRC_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'connectManual',
  'connectFailed',
  'disconnectFailed',
  'joinFailed',
  'partFailed',
  'sendFailed',
  'selectHubPrompt',
  'noDiscoveredHubs',
  'joinRoomPrompt',
  'noRoomsJoined',
]);

/** gamesPanel leaves that must be translated (not left identical to English). */
const GAMES_PANEL_MUST_TRANSLATE_LEAF_KEYS = new Set([
  'resign',
  'resignAria',
  'resignConfirmTitle',
  'resignConfirmMessage',
  'draw',
  'offerDraw',
  'acceptDraw',
  'declineDraw',
  'challenge',
  'claimThreefold',
  'cellEmptyAria',
  'cellOccupiedAria',
  'opponentLabel',
  'idleExpiryNotice',
]);

const GAMES_PANEL_RESIGN_LEAF_KEYS = new Set([
  'resign',
  'resignAria',
  'resignConfirmTitle',
  'resignConfirmMessage',
]);
const GAMES_PANEL_DRAW_LEAF_KEYS = new Set([
  'draw',
  'offerDraw',
  'acceptDraw',
  'declineDraw',
  'offerDrawAria',
  'acceptDrawAria',
  'declineDrawAria',
]);
const GAMES_PANEL_CHALLENGE_LEAF_KEYS = new Set([
  'challenge',
  'challengeAria',
  'challengeAppAria',
  'challengeSent',
  'sendChallenge',
  'sendChallengeAria',
  'newChallenge',
]);
const GAMES_PANEL_OPPONENT_LEAF_KEYS = new Set(['opponentLabel']);
const GAMES_PANEL_THREEFOLD_LEAF_KEYS = new Set(['claimThreefold', 'claimThreefoldAria']);

/** English concepts that a gamesPanel false-friend regex may apply to. */
function gamesPanelEnglishConcepts(leafKey, enVal) {
  const concepts = new Set();
  if (GAMES_PANEL_RESIGN_LEAF_KEYS.has(leafKey) || /^\s*resign\b/i.test(enVal)) {
    concepts.add('resign');
  }
  if (GAMES_PANEL_DRAW_LEAF_KEYS.has(leafKey) || /^\s*draw\b/i.test(enVal)) {
    concepts.add('draw');
  }
  if (GAMES_PANEL_CHALLENGE_LEAF_KEYS.has(leafKey) || /^\s*challenge\b/i.test(enVal)) {
    concepts.add('challenge');
  }
  if (GAMES_PANEL_OPPONENT_LEAF_KEYS.has(leafKey) || /^\s*opponent\b/i.test(enVal)) {
    concepts.add('opponent');
  }
  if (GAMES_PANEL_THREEFOLD_LEAF_KEYS.has(leafKey) || /\bthreefold\b/i.test(enVal)) {
    concepts.add('threefold');
  }
  if (leafKey === 'ttt' || /^tic-tac-toe\b/i.test(enVal)) {
    concepts.add('ttt');
  }
  return concepts;
}

/** Game-term false friends: resign≠job, draw≠sketch/lottery, challenge≠difficulty, threefold≠reward. */
const GAMES_PANEL_FALSE_FRIENDS = {
  de: [
    {
      concept: 'resign',
      re: /Kündigung|kündigen/i,
      hint: 'resign is forfeit (Aufgeben), not employment Kündigung',
    },
    {
      concept: 'draw',
      re: /Einzeichnen|Auslosung/i,
      hint: 'draw is a tie (Remis), not sketch/lottery',
    },
    {
      concept: 'challenge',
      re: /Schwierigkeiten/i,
      hint: 'challenge is a game challenge (Herausforderung), not difficulties',
    },
    {
      concept: 'opponent',
      re: /Einsprechend/i,
      hint: 'opponent is Gegner, not legal Einsprechender',
    },
  ],
  fr: [
    {
      concept: 'resign',
      re: /Démissionner|démissionner/i,
      hint: 'resign is forfeit (Abandonner), not employment Démissionner',
    },
    { concept: 'draw', re: /\bDessin\b/i, hint: 'draw is a tie (Nulle), not a sketch' },
  ],
  es: [
    { concept: 'draw', re: /^Plano$/i, hint: 'draw is a tie (Tablas), not a blueprint' },
    { concept: 'draw', re: /Sorteo/i, hint: 'draw offer is tablas, not lottery Sorteo' },
  ],
  cs: [{ concept: 'draw', re: /Nákres/i, hint: 'draw is a tie (Remíza), not a sketch' }],
  'pt-BR': [{ concept: 'draw', re: /\bDesenho\b/i, hint: 'draw is a tie (Empate), not a sketch' }],
  ru: [
    {
      concept: 'resign',
      re: /увольнен/i,
      hint: 'resign is forfeit (Сдаться), not employment увольнение',
    },
    { concept: 'draw', re: /Чертеж/i, hint: 'draw is a tie (Ничья), not a blueprint' },
    { concept: 'draw', re: /жеребь/i, hint: 'draw offer is ничья, not lottery жеребьевка' },
  ],
  uk: [
    { concept: 'draw', re: /\bБалка\b/i, hint: 'draw is a tie (Нічия), not a beam' },
    {
      concept: 'challenge',
      re: /Проблема/i,
      hint: 'challenge is a game challenge (Виклик), not a problem',
    },
    {
      concept: 'ttt',
      re: /хрестики-ноги/i,
      hint: 'tic-tac-toe is хрестики-нулики, not хрестики-ноги',
    },
  ],
  zh: [
    { concept: 'draw', re: /抽奖/, hint: 'draw is a tie (和棋), not a lottery' },
    { concept: 'threefold', re: /三倍奖励/, hint: 'threefold is repetition draw, not a 3× reward' },
    { concept: 'ttt', re: /抽搐/, hint: 'tic-tac-toe is 井字棋, not convulsions 抽搐' },
  ],
  ko: [
    { concept: 'resign', re: /사직/, hint: 'resign is forfeit (기권), not employment 사직' },
    { concept: 'draw', re: /그리기/, hint: 'draw is a tie (무승부), not drawing' },
    { concept: 'draw', re: /추첨/, hint: 'draw offer is 무승부, not lottery 추첨' },
    { concept: 'threefold', re: /3배 받기/, hint: 'threefold is repetition draw, not a 3× reward' },
  ],
  pl: [
    { concept: 'draw', re: /^Rys\./i, hint: 'draw is a tie (Remis), not a sketch' },
    { concept: 'draw', re: /losowan/i, hint: 'draw offer is remis, not lottery losowanie' },
  ],
  nl: [{ concept: 'draw', re: /\bRapen\b/i, hint: 'draw is a tie (Remise), not gleaning' }],
  ja: [
    { concept: 'draw', re: /^引け$/, hint: 'draw is a tie (引き分け), not 引け' },
    { concept: 'threefold', re: /3倍にする/, hint: 'threefold is 千日手, not make 3×' },
  ],
  id: [
    {
      concept: 'resign',
      re: /Mengundurkan Diri/i,
      hint: 'resign is forfeit (Menyerah), not employment resignation',
    },
  ],
  it: [
    {
      concept: 'threefold',
      re: /Riscuoti il triplo/i,
      hint: 'threefold is ripetizione tripla, not collect triple',
    },
    { concept: 'draw', re: /\bEstrazione\b/i, hint: 'draw offer is patta, not lottery Estrazione' },
    {
      concept: 'resign',
      re: /eliminare questo gioco/i,
      hint: 'resign is abbandonare, not delete the game',
    },
  ],
};

/**
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkGamesPanelQualityIssues(ctx) {
  const { locale, flatKey, val, enVal, leafKey } = ctx;
  const issues = [];
  if (locale === 'en' || !flatKey.startsWith('gamesPanel.')) return issues;

  if (GAMES_PANEL_MUST_TRANSLATE_LEAF_KEYS.has(leafKey) && val === enVal) {
    issues.push(`"${leafKey}" is still identical to English — translate the game UI text`);
  }

  const concepts = gamesPanelEnglishConcepts(leafKey, enVal);
  for (const { concept, re, hint } of GAMES_PANEL_FALSE_FRIENDS[locale] ?? []) {
    if (concepts.has(concept) && re.test(val)) {
      issues.push(`gamesPanel false friend: ${hint}`);
    }
  }

  return issues;
}

/** English values that are only a hyphen, en dash, em dash, or minus sign. */
const BARE_DASH_PLACEHOLDER_RE = /^[-–—−]$/;

/**
 * Punctuation placeholders (common.emDash, signalMeter.noData, and any other
 * English value that is a single dash) must stay identical to English.
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkBareDashPlaceholderIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  if (locale === 'en' || !BARE_DASH_PLACEHOLDER_RE.test(enVal)) return [];
  if (val === enVal) return [];
  return [`${flatKey} dash placeholder must equal English ${JSON.stringify(enVal)}`];
}

/** Keys that shipped as unchanged English prose and must be translated. */
const AUDIT_MUST_TRANSLATE_KEYS = new Set([
  'chatPanel.scheduleSendHint',
  'scheduledBroadcasts.invalidTime',
  'scheduledBroadcasts.invalidDayOfMonth',
  'scheduledBroadcasts.invalidAnchorDate',
  'scheduledBroadcasts.reasons.channelMissing',
  'internetWeather.unitsTemp',
]);

/** Device → Telemetry env history / empty-state keys (#1467–#1472 audit). */
const ENVIRONMENT_TELEMETRY_MUST_TRANSLATE_KEYS = new Set([
  'appPanel.clearEnvironmentHistory',
  'appPanel.clearEnvironmentHistoryConfirm',
  'appPanel.dangerZoneEnvironmentHistoryHeading',
  'appPanel.dangerZoneEnvironmentHistoryDesc',
  'telemetryPanel.envEmptyTitle',
  'telemetryPanel.envEmptyMeshtasticBody',
  'telemetryPanel.envEmptyMeshtasticHint',
  'telemetryPanel.envEmptyMeshcoreBody',
  'telemetryPanel.envEmptyWindow',
  'telemetryPanel.envSectionTitle',
  'telemetryPanel.envNode',
  'telemetryPanel.envNodeAll',
  'telemetryPanel.envHistoryHintMeshtastic',
  'telemetryPanel.envHistoryHintMeshcore',
  'telemetryPanel.requestSensorTelemetry',
  'telemetryPanel.meshtasticRefreshHelp',
]);

const MESHCORE_CLI_INVALID_PRESET_KEY = 'meshcoreCompanionCli.validation.invalidPreset';
const INVALID_PRESET_WIRE_TOKENS = ['infra', 'rooftop', 'mobile'];

/** Whole preset token — rejects false friends such as Spanish "infraestructura" for wire token `infra`. */
const INVALID_PRESET_WIRE_TOKEN_RES = {
  infra: /(?:^|[^A-Za-z0-9])infra(?:$|[^A-Za-z0-9])/i,
  rooftop: /(?:^|[^A-Za-z0-9])rooftop(?:$|[^A-Za-z0-9])/i,
  mobile: /(?:^|[^A-Za-z0-9])mobile(?:$|[^A-Za-z0-9])/i,
};

export function meshcoreCliPresetHasWireToken(val, token) {
  if (typeof val !== 'string' || typeof token !== 'string') return false;
  const re = INVALID_PRESET_WIRE_TOKEN_RES[token];
  return re != null && re.test(val);
}
const INVALID_PRESET_FALSE_FRIENDS = [
  {
    re: /infrared|infračerven|инфракрасн|infrarot|infrarouge|infravermelho|infrarood/i,
    hint: 'not IR cameras — keep wire token infra',
  },
  {
    re: /camera|камер|klimatyz|air.?condition|обогреват|heater|phone|телефон/i,
    hint: 'companion CLI preset names only',
  },
];

/** Short product strings whose English `RRC` token must survive translation. */
const AUDIT_RRC_TOKEN_KEYS = new Set([
  'scheduledBroadcasts.intro',
  'scheduledBroadcasts.targetKind.rrcRoom',
  'mecp.rebroadcast.reticulumKindRrc',
]);

/** Exact false friends seen on internet weather condition labels. */
const WEATHER_CONDITION_FORBIDDEN = [
  { key: 'internetWeather.conditions.clear', re: /책임|^Сбросить$/ },
  { key: 'internetWeather.conditions.rain', re: /정지훈/ },
  { key: 'internetWeather.conditions.showers', re: /샤워실|^Душ$/ },
  { key: 'internetWeather.conditions.violentShowers', re: /샤워/ },
  { key: 'internetWeather.conditions.rimeFog', re: /라임/ },
  { key: 'internetWeather.conditions.freezingDrizzle', re: /^우박$/ },
  { key: 'internetWeather.conditions.lightDrizzle', re: /^Светлый$/ },
  { key: 'internetWeather.conditions.lightFreezingRain', re: /^Светлый$/ },
];

/**
 * Focused guards for the one-time locale audit (glossary junk, unchanged English,
 * RRC, Open-Meteo, PLC, CAT `-0` suffixes). Not a general untranslated-prose scan.
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkAuditLocaleFixes(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  if (locale === 'en') return [];
  const issues = [];
  if (AUDIT_MUST_TRANSLATE_KEYS.has(flatKey) && val === enVal) {
    issues.push(`"${flatKey}" is still identical to English — translate it`);
  }
  if (flatKey.startsWith('internetWeather.conditions.')) {
    if (/weather condition|weather forecast/i.test(val)) {
      issues.push(
        'glossary artifact "weather condition" or "weather forecast" is not a condition label',
      );
    }
    if (val === enVal) {
      issues.push('internetWeather condition is still identical to English');
    }
    for (const rule of WEATHER_CONDITION_FORBIDDEN) {
      if (rule.key === flatKey && rule.re.test(val)) {
        issues.push(`weather condition false friend on ${flatKey}`);
      }
    }
  }
  if (
    flatKey === 'internetWeather.enableHint' &&
    enVal.includes('Open-Meteo') &&
    !val.includes('Open-Meteo')
  ) {
    issues.push('preserve the Open-Meteo name (not "Open - Meteo")');
  }
  if (
    (flatKey === 'diagnosticAlerts.title' || flatKey === 'notificationSounds.diagnosticError') &&
    val.includes('PLC-')
  ) {
    issues.push('mesh diagnostics must not use the PLC- prefix');
  }
  if (AUDIT_RRC_TOKEN_KEYS.has(flatKey) && enVal.includes('RRC') && !val.includes('RRC')) {
    issues.push('preserve the RRC token');
  }
  // CAT tools glue "-0" plus digits onto translated prose ("День місяця-04").
  // A single ASCII token such as "ESP32-01" is a code-like literal, not that artifact.
  const catSuffix = /-0\d+$/.test(val) && !/-0\d+$/.test(enVal);
  const catProse = /\s/.test(val) || /[^\u0020-\u007e]/.test(val);
  if (catSuffix && catProse) {
    issues.push('CAT suffix "-0" plus digits is not allowed');
  }
  if (flatKey === 'scheduledBroadcasts.status.missed' && locale === 'ja' && val === '欠席') {
    issues.push('missed is a missed broadcast, not meeting absence 欠席');
  }
  if (
    flatKey === 'scheduledBroadcasts.status.missed' &&
    locale === 'zh' &&
    val.includes('未抢到')
  ) {
    issues.push('missed is a missed broadcast, not 未抢到');
  }
  return issues;
}

/** MeshCore flood-advert scope keys that must preserve literal region examples. */
const FLOOD_ADVERT_SCOPE_KEY_RE = /^(?:nodeListPanel|radioPanel)\.advertFloodScope/;
const FLOOD_ADVERT_SCOPE_EXAMPLE_TOKENS = ['no-oslo', 'us-co'];
const FLOOD_ADVERT_SCOPE_OPTICAL_FALSE_FRIENDS = {
  cs: /dalekohled/i,
  de: /Zielfernrohr|Fernrohr/i,
  it: /cannocchi/i,
  pl: /lunet/i,
  ru: /прицел/i,
  uk: /приціл/i,
};
const FLOOD_ADVERT_SCOPE_ENGLISH_RESIDUE_RE = /Apply a custom region name to add one/i;

/**
 * MeshCore flood-advert scope copy: region-name examples are protocol literals and
 * "scope" means routing coverage, not an optical/rifle scope.
 * @param {LocaleQualityCtx} ctx
 * @returns {string[]}
 */
function checkFloodAdvertScopeLocaleIssues(ctx) {
  const { locale, flatKey, val, enVal } = ctx;
  if (locale === 'en' || !FLOOD_ADVERT_SCOPE_KEY_RE.test(flatKey)) return [];
  const issues = [];
  if (flatKey.endsWith('.advertFloodScopeCustomPlaceholder') && val !== enVal) {
    issues.push(`flood-advert scope placeholder must stay literal ${JSON.stringify(enVal)}`);
  }
  for (const token of FLOOD_ADVERT_SCOPE_EXAMPLE_TOKENS) {
    if (enVal.includes(token) && !val.includes(token)) {
      issues.push(`flood-advert scope copy must preserve literal region example "${token}"`);
    }
  }
  if (FLOOD_ADVERT_SCOPE_OPTICAL_FALSE_FRIENDS[locale]?.test(val)) {
    issues.push(
      'flood-advert scope false friend: use routing/coverage wording, not an optical instrument',
    );
  }
  if (FLOOD_ADVERT_SCOPE_ENGLISH_RESIDUE_RE.test(val)) {
    issues.push('flood-advert scope copy has untranslated English residue');
  }
  return issues;
}

/**
 * skipped (not sent) and missed (time passed) must stay distinct when English is.
 * @param {Record<string, string>} localeFlat
 * @param {Record<string, string>} enFlat
 * @returns {string[]}
 */
export function scheduledBroadcastStatusCrossKeyIssues(localeFlat, enFlat) {
  const skippedKey = 'scheduledBroadcasts.status.skipped';
  const missedKey = 'scheduledBroadcasts.status.missed';
  const skipped = localeFlat[skippedKey];
  const missed = localeFlat[missedKey];
  const enSkipped = enFlat[skippedKey];
  const enMissed = enFlat[missedKey];
  if (
    typeof skipped === 'string' &&
    typeof missed === 'string' &&
    typeof enSkipped === 'string' &&
    typeof enMissed === 'string' &&
    enSkipped !== enMissed &&
    skipped === missed
  ) {
    return [
      'status.missed must differ from status.skipped (missed occurrence vs intentionally skipped)',
    ];
  }
  return [];
}

const LOCALE_STRING_QUALITY_CHECKS = [
  checkCatEncodingAndMeshtasticIssues,
  checkMustTranslateAndFormFieldIssues,
  checkRadioPanelChannelIssues,
  checkRoomsPanelFalseFriendIssues,
  checkMeshAdvertAndRawPacketLogIssues,
  checkFlasherIssues,
  checkRoomsGuestPasswordAndNlMeshIssues,
  checkMqttWifiAndScriptIssues,
  checkRoomsPanelTranslationIssues,
  checkChatPanelIssues,
  checkRoomsPanelMembersIssues,
  checkAppPanelReduceMotionAndBrandIssues,
  checkMeshcoreOpenWireIssues,
  checkReticulumConnectionPanelIssues,
  checkReticulumPropagationModeHelpIssues,
  checkMeshcoreNodeHealthAndPubkeyIssues,
  checkReticulumRemoteIssues,
  checkReticulumPeerAndPingIssues,
  checkUkrainianApostropheIssues,
  checkMeshcoreReactionAndConnectionIssues,
  checkMeshcorePathHashIssues,
  checkReticulumRuntimeAndRoutingPortIssues,
  checkReticulumDefaultHubKeyIssues,
  checkRepeatersCliIssues,
  checkReticulumMapIssues,
  checkPreReleaseLocaleAccuracyIssues,
  checkHopAwayVerbFalseFriendIssues,
  checkAirTimeFalseFriendIssues,
  checkWireTokenLiteralPreservedIssues,
  checkNomadHostingLiteralIssues,
  checkRrcPanelQualityIssues,
  checkFloodRoutingUiIssues,
  checkGamesPanelQualityIssues,
  checkBareDashPlaceholderIssues,
  checkAuditLocaleFixes,
  checkFloodAdvertScopeLocaleIssues,
];

/**
 * @param {LocaleStringContext} ctx
 * @returns {string[]} Human-readable issue descriptions (empty if OK).
 */
export function localeStringQualityIssues({ locale, flatKey, val, enVal }) {
  const leafKey = flatKey.split('.').pop() ?? flatKey;
  const qualityCtx = { locale, flatKey, val, enVal, leafKey };
  const issues = [];
  for (const check of LOCALE_STRING_QUALITY_CHECKS) {
    issues.push(...check(qualityCtx));
  }
  return issues;
}

/** nodeListPanel MQTT connection tooltips added with hybrid RF+MQTT path icons. */
const NODE_LIST_PANEL_MQTT_CONNECTED_KEY = 'nodeListPanel.mqttConnectedTooltip';
const NODE_LIST_PANEL_RF_MQTT_CONNECTED_KEY = 'nodeListPanel.connectedViaRfAndMqttTooltip';

/**
 * Cross-key checks for nodeListPanel connection tooltips (mqtt-only vs RF+MQTT).
 *
 * @param {string} locale
 * @param {Record<string, string>} localeFlat
 * @returns {string[]} Human-readable issue descriptions (empty if OK).
 */
export function nodeListPanelConnectionCrossKeyIssues(locale, localeFlat) {
  const issues = [];
  const mqtt = localeFlat[NODE_LIST_PANEL_MQTT_CONNECTED_KEY];
  const hybrid = localeFlat[NODE_LIST_PANEL_RF_MQTT_CONNECTED_KEY];
  if (typeof mqtt !== 'string' || typeof hybrid !== 'string') return issues;

  if (locale === 'tr' && /bağlanıldı/i.test(mqtt) && /\bbağlanır\b/i.test(hybrid)) {
    issues.push(
      'connectedViaRfAndMqtt* uses present "bağlanır" — match mqttConnectedTooltip past "bağlanıldı" for connected state',
    );
  }
  if (locale === 'de' && /^Verbunden\b/i.test(mqtt) && /^Anbindung\b/i.test(hybrid)) {
    issues.push(
      'connectedViaRfAndMqtt* uses noun "Anbindung" — match mqttConnectedTooltip adjective "Verbunden"',
    );
  }
  if (locale === 'pl' && /^Połączono\b/i.test(mqtt) && /^Połączony\b/i.test(hybrid)) {
    issues.push(
      'connectedViaRfAndMqtt* uses "Połączony" — match mqttConnectedTooltip impersonal "Połączono"',
    );
  }
  return issues;
}

/**
 * Cross-key checks for Reticulum default hub preset terminology.
 *
 * @param {Record<string, string>} localeFlat
 * @returns {string[]} Human-readable issue descriptions (empty if OK).
 */
export function reticulumDefaultHubsCrossKeyIssues(localeFlat) {
  const issues = [];
  const values = RETICULUM_DEFAULT_HUB_KEYS.map((key) => localeFlat[key]).filter(
    (v) => typeof v === 'string' && v.length > 0,
  );
  if (values.length < 2) return issues;

  const hasHub = values.some((v) => /\bhub/i.test(v));
  const hasKoncentrator = values.some((v) =>
    /koncentrator|concentrador|centro\b|moyeux|rozboč/i.test(v),
  );
  if (hasHub && hasKoncentrator) {
    issues.push('reticulumInterfaces default hub keys mix hub and concentrator terminology');
  }
  const hasRozboc = values.some((v) => /rozboč/i.test(v));
  const hasCenterHub = values.some((v) => /\bcenter\b/i.test(v));
  if (hasRozboc && hasCenterHub) {
    issues.push('reticulumInterfaces default hub keys mix rozbočovače and center terminology');
  }
  return issues;
}

/**
 * Cross-key checks for roomsPanel saved-password legend and auto-login labels.
 *
 * @param {Record<string, string>} localeFlat
 * @param {Record<string, string>} enFlat
 * @returns {string[]} Human-readable issue descriptions (empty if OK).
 */
export function roomsSavedPasswordsCrossKeyIssues(localeFlat, enFlat) {
  const issues = [];
  const notSavedKey = `${ROOMS_PANEL_PREFIX}legendNotSaved`;
  const savedKey = `${ROOMS_PANEL_PREFIX}legendSaved`;
  const stopKey = `${ROOMS_PANEL_PREFIX}stopAutoLogin`;
  const badgeKey = `${ROOMS_PANEL_PREFIX}badgeAutoLogin`;

  const notSaved = localeFlat[notSavedKey];
  const saved = localeFlat[savedKey];
  const stop = localeFlat[stopKey];
  const badge = localeFlat[badgeKey];
  const enNotSaved = enFlat[notSavedKey];
  const enSaved = enFlat[savedKey];
  const enStop = enFlat[stopKey];
  const enBadge = enFlat[badgeKey];

  if (typeof notSaved === 'string' && typeof saved === 'string' && notSaved === saved) {
    issues.push('legendNotSaved must differ from legendSaved');
  }
  if (
    typeof notSaved === 'string' &&
    typeof enSaved === 'string' &&
    typeof enNotSaved === 'string' &&
    enNotSaved !== enSaved &&
    notSaved === enSaved
  ) {
    issues.push('legendNotSaved must not reuse legendSaved (password saved) wording');
  }
  if (
    typeof stop === 'string' &&
    typeof badge === 'string' &&
    typeof enStop === 'string' &&
    typeof enBadge === 'string' &&
    enStop !== enBadge &&
    stop === badge
  ) {
    issues.push('stopAutoLogin must not duplicate badgeAutoLogin');
  }
  return issues;
}

/**
 * Cross-key checks for MeshCore Rooms sidebar marker legend strings.
 *
 * @param {Record<string, string>} localeFlat
 * @param {Record<string, string>} enFlat
 * @returns {string[]} Human-readable issue descriptions (empty if OK).
 */
export function roomsSidebarMarkerCrossKeyIssues(localeFlat, enFlat) {
  const issues = [];
  const session = localeFlat[ROOMS_STATUS_LOGGED_IN_SESSION_KEY];
  const legend = localeFlat[ROOMS_LEGEND_LOGGED_IN_KEY];
  const enSession = enFlat[ROOMS_STATUS_LOGGED_IN_SESSION_KEY];
  const enLegend = enFlat[ROOMS_LEGEND_LOGGED_IN_KEY];

  if (
    typeof session === 'string' &&
    typeof legend === 'string' &&
    typeof enSession === 'string' &&
    typeof enLegend === 'string' &&
    enSession === enLegend &&
    session !== legend
  ) {
    issues.push('statusLoggedInSession must match legendLoggedIn');
  }
  return issues;
}

// These are protocol terms / acronyms intentionally displayed in English across all locales.
// Checked by leaf key name so nesting differences don't matter.
export const VERBATIM_KEY_NAMES = new Set([
  'floodAdvertButton', // "Flood Advert" — mesh routing protocol term, not a water-flood advertisement
  'floodAdvertSection', // same
  'buttonFloodAdvert', // same
  'sendButtonDm', // "DM" — direct-message abbreviation, used verbatim internationally
  'pinPlaceholder', // numeric pairing-code input placeholder — "PIN" the acronym, not a sewing/hair pin
  'channelPsksPlaceholder', // MQTT ChannelName@index= syntax sample — must match English exactly
]);

// "Hops" in mesh routing keeps tripping auto-translators into the brewing
// ingredient. If any of these tokens appear in a locale value, fail with a
// pointer to use the routing term instead. Substring match (no \b) because
// non-ASCII letters don't participate in JS regex word boundaries.
export const FORBIDDEN_HOP_TOKENS = [
  // de
  'Hopfen',
  'hopfen',
  // es / pt-BR
  'Lúpulo',
  'lúpulo',
  // fr
  'Houblon',
  'houblon',
  // it (include plural, MT sometimes emits "luppoli" instead of singular)
  'Luppolo',
  'luppolo',
  'Luppoli',
  'luppoli',
  // tr (include the commonly mistyped two-word spacing "Şerbetçi otu")
  'Şerbetçiotu',
  'Şerbetçi otu',
  'şerbetçiotu',
  'şerbetçi otu',
  // ru / uk / pl / cs (include declined forms that stem-only checks miss)
  'Хмель',
  'хмель',
  'хмелю', // dative/locative of both ru хмель and uk хміль
  'Хміль',
  'хміль',
  'Chmiel',
  'chmiel',
  // cs (Czech beer-hop plant "chmel", distinct from Polish "Chmiel" — substring
  // match also catches declined forms: chmele, chmelu, chmelů, chmeli, chmelem)
  'Chmel',
  'chmel',
  // zh: 酒花 = beer hops; 链路数目 (number of links) is the correct routing term.
  '酒花',
];

/**
 * Per-value checks that `check:i18n` applies besides {@link localeStringQualityIssues} and
 * {@link interpolationPlaceholderIssues}: BOM / leading / trailing whitespace and newline parity
 * with English, protected brands, brewing-hops false friends, and verbatim keys. Used by
 * `i18n:auto-translate` so its gate withholds exactly what `check:i18n` would reject (the lists
 * above are shared with `check-i18n.mjs`; keep the two in sync when adding a rule).
 *
 * @param {{ locale: string, flatKey: string, val: string, enVal: string }} args
 * @returns {string[]}
 */
export function localeValueParityIssues({ flatKey, val, enVal }) {
  const issues = [];
  if (val.includes('\uFEFF') && !enVal.includes('\uFEFF')) issues.push('stray BOM (U+FEFF)');
  if (val !== val.trimStart() && enVal === enVal.trimStart()) issues.push('leading whitespace');
  if (val !== val.trimEnd() && enVal === enVal.trimEnd()) issues.push('trailing whitespace');
  const enNewlines = (enVal.match(/\n/g) ?? []).length;
  const locNewlines = (val.match(/\n/g) ?? []).length;
  if (enNewlines !== locNewlines) {
    issues.push(`newline count ${locNewlines} (English has ${enNewlines})`);
  }
  issues.push(...protectedBrandIssues(enVal, val));
  for (const tok of FORBIDDEN_HOP_TOKENS) {
    if (val.includes(tok)) issues.push(`brewing-hops false friend "${tok}"`);
  }
  const leafKey = flatKey.split('.').pop();
  if (VERBATIM_KEY_NAMES.has(leafKey) && val !== enVal) {
    issues.push('verbatim key must equal the English value');
  }
  return issues;
}
