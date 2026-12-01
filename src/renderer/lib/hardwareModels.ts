import { Mesh } from '@meshtastic/protobufs';

import {
  humanizeEnumName,
  type ProtobufEnumDescriptor,
} from '@/renderer/lib/meshtastic/protobufEnumOptions';

/**
 * Curated branded names that read better than the raw proto enum name
 * (`TBEAM` -> `T-Beam`). Models absent here fall back to the generated
 * HardwareModel enum, so a protobufs bump lists new boards without an edit.
 */
const MESHTASTIC_HW_MODEL_NAMES: Record<number, string | undefined> = {
  0: 'Unset',
  1: 'T-LoRa V2',
  2: 'T-LoRa V1',
  3: 'T-LoRa V2.1 (1.6)',
  4: 'T-Beam',
  5: 'Heltec V2.0',
  6: 'T-Beam v0.7',
  7: 'T-Echo',
  8: 'T-LoRa V1 (1.3)',
  9: 'RAK4631',
  10: 'Heltec V2.1',
  11: 'Heltec V1',
  12: 'LilyGo T-Beam S3 Core',
  13: 'RAK11200',
  14: 'Nano G1',
  15: 'T-LoRa V2.1 (1.8)',
  16: 'T-LoRa T3-S3',
  17: 'Nano G1 Explorer',
  18: 'Nano G2 Ultra',
  19: 'LoRAType',
  20: 'WiPhone',
  21: 'Wio WM1110',
  22: 'RAK2560',
  23: 'Heltec HRU-3601',
  24: 'Heltec Wireless Bridge',
  25: 'Station G1',
  26: 'RAK11310',
  27: 'SenseLoRA RP2040',
  28: 'SenseLoRA S3',
  29: 'CanaryOne',
  30: 'RP2040 LoRa',
  31: 'Station G2',
  32: 'LoRa Relay V1',
  33: 'T-Echo Plus',
  34: 'PPR',
  35: 'GenieBlocks',
  36: 'nRF52 (Unknown)',
  37: 'Portduino',
  38: 'Android Sim',
  39: 'DIY V1',
  40: 'nRF52840 PCA10059',
  41: 'Disaster Radio Dev',
  42: 'M5Stack',
  43: 'Heltec V3',
  44: 'Heltec WSL V3',
  45: 'BetaFPV 2.4G TX',
  46: 'BetaFPV 900 Nano TX',
  47: 'Raspberry Pi Pico',
  48: 'Heltec Wireless Tracker',
  49: 'Heltec Wireless Paper',
  50: 'T-Deck',
  51: 'T-Watch S3',
  52: 'PiComputer S3',
  53: 'Heltec HT-CT62',
  54: 'EBYTE ESP32-S3',
  55: 'ESP32-S3 Pico',
  56: 'Chatter 2',
  57: 'Heltec Wireless Paper V1.0',
  58: 'Heltec Wireless Tracker V1.0',
  59: 'unPhone',
  60: 'TD-LORAC',
  61: 'CDEBYTE EoRa-S3',
  62: 'TWC Mesh V4',
  63: 'nRF52 ProMicro DIY',
  64: 'RadioMaster 900 Bandit Nano',
  65: 'Heltec Capsule Sensor V3',
  66: 'Heltec Vision Master T190',
  67: 'Heltec Vision Master E213',
  68: 'Heltec Vision Master E290',
  69: 'Heltec Mesh Node T114',
  70: 'SenseCap Indicator',
  71: 'Tracker T1000-E',
  72: 'RAK3172',
  73: 'Wio-E5',
  74: 'RadioMaster 900 Bandit',
  75: 'ME25LS01',
  76: 'RP2040 Feather RFM95',
  77: 'M5Stack CoreBasic',
  78: 'M5Stack Core2',
  79: 'Raspberry Pi Pico 2',
  80: 'M5Stack CoreS3',
  81: 'Seeed XIAO S3',
  82: 'MS24SF1',
  83: 'T-LoRa C6',
  84: 'WisMesh Tap',
  85: 'Routastic',
  86: 'Mesh-Tab',
  87: 'MeshLink',
  88: 'Seeed XIAO nRF52 Kit',
  89: 'ThinkNode M1',
  90: 'ThinkNode M2',
  91: 'T-ETH Elite',
  92: 'Heltec Sensor Hub',
  93: 'Muzi Base',
  94: 'Heltec Mesh Pocket',
  95: 'Seeed Solar Node',
  96: 'NomadStar Meteor Pro',
  97: 'CrowPanel',
  98: 'LilyGo LINK32',
  99: 'Seeed Wio Tracker L1',
  100: 'Seeed Wio Tracker L1 (E-ink)',
  101: 'Muzi R1 Neo',
  102: 'T-Deck Pro',
  103: 'T-LoRa Pager',
  104: 'M5Stack (Reserved)',
  105: 'WisMesh Tag',
  106: 'RAK3312',
  107: 'ThinkNode M5',
  108: 'Heltec MeshSolar',
  109: 'T-Echo Lite',
  110: 'Heltec V4',
  111: 'M5Stack C6L',
  112: 'M5Stack Cardputer Adv',
  113: 'Heltec Wireless Tracker V2',
  114: 'T-Watch Ultra',
  115: 'ThinkNode M3',
  116: 'WisMesh Tap V2',
  117: 'RAK3401',
  118: 'RAK6421',
  119: 'ThinkNode M4',
  120: 'ThinkNode M6',
  121: 'MeshStick 1262',
  122: 'T-Beam 1W',
  123: 'T5 S3 ePaper Pro',
  124: 'T-Beam BPF',
  125: 'T-Mini ePaper S3',
  126: 'T-Display S3 Pro',
  127: 'Heltec Mesh Node T096',
  128: 'Mesh Tracker X1',
  129: 'ThinkNode M7',
  130: 'ThinkNode M8',
  131: 'ThinkNode M9',
  132: 'Heltec V4 R8',
  133: 'Heltec Mesh Node T1',
  134: 'Station G3',
  135: 'T-Impulse Plus',
  136: 'T-Echo Card',
  137: 'Seeed Wio Tracker L2',
  138: 'CrowPanel P4',
  139: 'Heltec Mesh Tower V2',
  140: 'Meshnology W10',
  141: 'Heltec RC32',
  142: 'Heltec RC52',
  143: 'Heltec RCC6',
  144: 'Seeed Wio Tracker L1 Pro 1W',
  145: 'Meshnology W12',
  146: 'MeshPager X2',
  254: 'Virtual Node',
  255: 'Private HW',
};

/** Enum-name fallbacks for every HardwareModel value without a curated label. */
const MESHTASTIC_HW_MODEL_GENERATED_NAMES: ReadonlyMap<number, string> = new Map(
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- generated enum barrel is untyped
  (Mesh.HardwareModelSchema as ProtobufEnumDescriptor).values.map((value) => [
    value.number,
    humanizeEnumName(value.name),
  ]),
);

/**
 * Returns a human-readable name for a Meshtastic HardwareModel value.
 * Accepts the raw number or a string representation (as stored in the DB).
 * Falls back to the generated enum name, then to "Unknown (<id>)".
 */
export function meshtasticHwModelName(hwModel: number | string): string {
  const id = typeof hwModel === 'string' ? parseInt(hwModel, 10) : hwModel;
  if (isNaN(id)) return `Unknown (${hwModel})`;
  return (
    MESHTASTIC_HW_MODEL_NAMES[id] ??
    MESHTASTIC_HW_MODEL_GENERATED_NAMES.get(id) ??
    `Unknown (${id})`
  );
}

/** Known UI labels (curated + generated) for idempotent display of stored strings. */
const MESHTASTIC_HW_MODEL_BRAND_LABELS = new Set([
  ...Object.values(MESHTASTIC_HW_MODEL_NAMES),
  ...MESHTASTIC_HW_MODEL_GENERATED_NAMES.values(),
]);

/**
 * Formats stored `hw_model` for UI: numeric / digit-only strings map through
 * {@link meshtasticHwModelName}; already-branded labels pass through; legacy
 * non-numeric strings (e.g. MQTT short codes) pass through unchanged.
 * Returns `null` when empty so callers can show "—".
 */
export function meshtasticHwModelDisplay(
  stored: string | number | null | undefined,
): string | null {
  if (stored === null || stored === undefined) return null;
  const raw = typeof stored === 'number' ? String(stored) : stored.trim();
  if (raw === '') return null;
  if (/^\d+$/.test(raw)) {
    return meshtasticHwModelName(raw);
  }
  if (MESHTASTIC_HW_MODEL_BRAND_LABELS.has(raw)) {
    return raw;
  }
  return raw;
}
