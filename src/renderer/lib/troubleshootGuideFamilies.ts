/** Symptom families for Troubleshoot → What's wrong? */
export const TROUBLESHOOT_GUIDE_FAMILIES = [
  'connection',
  'messages',
  'mqtt',
  'reticulum',
  'maps',
  'app',
] as const;

export type TroubleshootGuideFamily = (typeof TROUBLESHOOT_GUIDE_FAMILIES)[number];

/** Help-topic id prefixes / exact ids preferred for each family (Browse empty-state bias). */
const GUIDE_FAMILY_TOPIC_HINTS: Readonly<Record<TroubleshootGuideFamily, readonly string[]>> =
  Object.freeze({
    connection: [
      'ble_',
      'serial_',
      'connect_timeout',
      'reconnect_exhausted',
      'tcp_',
      'udp_',
      'mdns_',
      'sibling_',
      'pairing_',
      'log:ble-',
      'log:handshake',
      'log:watchdog',
      'log:transport-loss',
      'log:rf-auto-connect',
      'log:serial-reconnect',
      'log:meshtastic-tcp',
      'log:meshcore-tcp',
    ],
    messages: [
      'chat_',
      'log:auth-decrypt',
      'log:sdk-meshtastic',
      'log:sdk-meshcore',
      'log:store-forward',
    ],
    mqtt: ['mqtt_', 'log:mqtt'],
    reticulum: ['rnsd_', 'reticulum_', 'log:reticulum'],
    maps: ['log:offline-maps', 'log:live-map', 'log:gps'],
    app: [
      'log:renderer-unresponsive',
      'log:internal-error',
      'log:caught-serious-error',
      'log:native-module',
      'log:path-containment',
      'log:database-',
      'log:updater',
      'log:ai-summary',
      'log:coi-memory',
      'log:power-save-blocker',
      'log:mecp',
      'log:tak-',
    ],
  });

export function topicMatchesGuideFamily(topicId: string, family: TroubleshootGuideFamily): boolean {
  return GUIDE_FAMILY_TOPIC_HINTS[family].some(
    (hint) => topicId === hint || topicId.startsWith(hint),
  );
}
