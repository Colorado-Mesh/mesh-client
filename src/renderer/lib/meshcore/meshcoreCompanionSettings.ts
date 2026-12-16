import { type MeshcoreCompanionCliResult, stripCliValueMarker } from './meshcoreCompanionCli';

export type MeshcoreCompanionSettingGroup =
  'device' | 'radio' | 'wifi' | 'notify' | 'retry' | 'ui' | 'gps';

/**
 * `readonly`: shown, never written. `secret`: masked input; read only on explicit reveal.
 * `toggle` values are normalized to `'on'` / `'off'`.
 */
export type MeshcoreCompanionSettingKind = 'number' | 'toggle' | 'text' | 'secret' | 'readonly';

/** i18n keys under `meshcoreCompanionCli.validation.*`. */
export type MeshcoreCompanionSettingError =
  | 'required'
  | 'notNumber'
  | 'notInteger'
  | 'outOfRange'
  | 'tooLong'
  | 'invalidChars'
  | 'pinFormat'
  | 'invalidPreset'
  | 'invalidChoice';

export interface MeshcoreCompanionSettingDescriptor {
  key: string;
  group: MeshcoreCompanionSettingGroup;
  kind: MeshcoreCompanionSettingKind;
  /** Omitted for write-only settings (BLE PIN) and reveal-only secrets. */
  getCommand?: string;
  setCommand?: (value: string) => string;
  /** Reply → normalized value; defaults to {@link stripCliValueMarker}. */
  parse?: (reply: string) => string;
  validate?: (value: string) => MeshcoreCompanionSettingError | null;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  rebootRequired: boolean;
}

/** Command that reads a `secret` setting on demand (never part of bulk reads). */
export const MESHCORE_COMPANION_SECRET_GET_COMMANDS: Readonly<Record<string, string>> = {
  'wifi.pwd': 'get wifi.pwd',
};

/** Pick-one text values (`kind: 'text'`); validated after trimming and lowercasing. */
const oneOfValidator =
  (options: readonly string[]) =>
  (value: string): MeshcoreCompanionSettingError | null => {
    const v = value.trim().toLowerCase();
    if (!v) return 'required';
    return options.includes(v) ? null : 'invalidChoice';
  };

function numberValidator(
  min: number,
  max: number,
  integer: boolean,
): (value: string) => MeshcoreCompanionSettingError | null {
  return (value) => {
    const trimmed = value.trim();
    if (trimmed === '') return 'required';
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return 'notNumber';
    if (integer && !Number.isInteger(n)) return 'notInteger';
    if (n < min || n > max) return 'outOfRange';
    return null;
  };
}

function textValidator(
  maxLength: number,
  allowEmpty: boolean,
): (value: string) => MeshcoreCompanionSettingError | null {
  return (value) => {
    if (!allowEmpty && value.trim() === '') return 'required';
    if (/[\r\n\0]/.test(value)) return 'invalidChars';
    if (new TextEncoder().encode(value).length > maxLength) return 'tooLong';
    return null;
  };
}

const parseOnOff = (reply: string): string =>
  stripCliValueMarker(reply).toLowerCase() === 'on' ? 'on' : 'off';

const parseBoolDigit = (reply: string): string =>
  stripCliValueMarker(reply) === '0' ? 'off' : 'on';

const parseLeadingNumber = (reply: string): string => {
  const m = /-?[\d.]+/.exec(stripCliValueMarker(reply));
  return m ? m[0] : '';
};

const parseSsid = (reply: string): string => {
  const v = stripCliValueMarker(reply);
  return v === '(not set)' ? '' : v;
};

const parseIp = (reply: string): string => {
  const v = stripCliValueMarker(reply);
  return v === '(not connected)' ? '' : v;
};

const onOffSetter =
  (name: string) =>
  (value: string): string =>
    `set ${name} ${value === 'on' ? 'on' : 'off'}`;

const plainSetter =
  (name: string) =>
  (value: string): string =>
    `set ${name} ${value.trim()}`;

export const MESHCORE_COMPANION_SETTINGS: readonly MeshcoreCompanionSettingDescriptor[] = [
  { key: 'ver', group: 'device', kind: 'readonly', getCommand: 'ver', rebootRequired: false },
  { key: 'board', group: 'device', kind: 'readonly', getCommand: 'board', rebootRequired: false },
  {
    key: 'tz.offset',
    group: 'device',
    kind: 'number',
    getCommand: 'get tz.offset',
    setCommand: plainSetter('tz.offset'),
    parse: parseLeadingNumber,
    validate: numberValidator(-12, 14, false),
    min: -12,
    max: 14,
    step: 0.25,
    rebootRequired: false,
  },
  {
    key: 'pin',
    group: 'device',
    kind: 'secret',
    setCommand: (value) => `set pin ${value.trim()}`,
    validate: (value) => (/^(0|\d{6})$/.test(value.trim()) ? null : 'pinFormat'),
    maxLength: 6,
    rebootRequired: true,
  },
  {
    key: 'ble.name',
    group: 'device',
    kind: 'text',
    getCommand: 'get ble.name',
    setCommand: (value) => (value.trim() ? `set ble.name ${value.trim()}` : 'set ble.name'),
    validate: textValidator(31, true),
    maxLength: 31,
    rebootRequired: true,
  },
  {
    key: 'adc.multiplier',
    group: 'device',
    kind: 'number',
    getCommand: 'get adc.multiplier',
    setCommand: plainSetter('adc.multiplier'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 10, false),
    min: 0,
    max: 10,
    step: 0.01,
    rebootRequired: false,
  },
  {
    key: 'buzzer',
    group: 'device',
    kind: 'toggle',
    getCommand: 'get buzzer',
    setCommand: (value) => `set buzzer ${value === 'on' ? 'on' : 'off'}`,
    parse: parseOnOff,
    rebootRequired: false,
  },
  {
    key: 'af',
    group: 'radio',
    kind: 'number',
    getCommand: 'get af',
    setCommand: plainSetter('af'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 9, false),
    min: 0,
    max: 9,
    step: 0.1,
    rebootRequired: false,
  },
  {
    key: 'dutycycle',
    group: 'radio',
    kind: 'readonly',
    getCommand: 'get dutycycle',
    rebootRequired: false,
  },
  {
    key: 'int.thresh',
    group: 'radio',
    kind: 'number',
    getCommand: 'get int.thresh',
    setCommand: plainSetter('int.thresh'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 255, true),
    min: 0,
    max: 255,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'cad',
    group: 'radio',
    kind: 'toggle',
    getCommand: 'get cad',
    setCommand: onOffSetter('cad'),
    parse: parseOnOff,
    rebootRequired: false,
  },
  {
    key: 'radio.rxgain',
    group: 'radio',
    kind: 'toggle',
    getCommand: 'get radio.rxgain',
    setCommand: onOffSetter('radio.rxgain'),
    parse: parseOnOff,
    rebootRequired: false,
  },
  {
    key: 'rxdelay',
    group: 'radio',
    kind: 'number',
    getCommand: 'get rxdelay',
    setCommand: plainSetter('rxdelay'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 20, false),
    min: 0,
    max: 20,
    step: 0.1,
    rebootRequired: false,
  },
  {
    key: 'agc.reset.interval',
    group: 'radio',
    kind: 'number',
    getCommand: 'get agc.reset.interval',
    setCommand: plainSetter('agc.reset.interval'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 1020, true),
    min: 0,
    max: 1020,
    step: 4,
    rebootRequired: false,
  },
  {
    key: 'txdelay',
    group: 'radio',
    kind: 'number',
    getCommand: 'get txdelay',
    setCommand: plainSetter('txdelay'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 2, false),
    min: 0,
    max: 2,
    step: 0.1,
    rebootRequired: false,
  },
  {
    key: 'direct.txdelay',
    group: 'radio',
    kind: 'number',
    getCommand: 'get direct.txdelay',
    setCommand: plainSetter('direct.txdelay'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 2, false),
    min: 0,
    max: 2,
    step: 0.1,
    rebootRequired: false,
  },
  {
    key: 'wifi.enabled',
    group: 'wifi',
    kind: 'toggle',
    getCommand: 'get wifi.enabled',
    setCommand: (value) => `set wifi.enabled ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: true,
  },
  {
    key: 'wifi.ssid',
    group: 'wifi',
    kind: 'text',
    getCommand: 'get wifi.ssid',
    setCommand: (value) => `set wifi.ssid ${value}`,
    parse: parseSsid,
    validate: textValidator(32, false),
    maxLength: 32,
    rebootRequired: true,
  },
  {
    key: 'wifi.pwd',
    group: 'wifi',
    kind: 'secret',
    setCommand: (value) => `set wifi.pwd ${value}`,
    validate: textValidator(63, true),
    maxLength: 63,
    rebootRequired: true,
  },
  {
    key: 'wifi.status',
    group: 'wifi',
    kind: 'readonly',
    getCommand: 'get wifi.status',
    rebootRequired: false,
  },
  {
    key: 'wifi.ip',
    group: 'wifi',
    kind: 'readonly',
    getCommand: 'get wifi.ip',
    parse: parseIp,
    rebootRequired: false,
  },
  {
    key: 'notify.enabled',
    group: 'notify',
    kind: 'toggle',
    getCommand: 'get notify',
    setCommand: onOffSetter('notify.enabled'),
    parse: parseOnOff,
    rebootRequired: false,
  },
  {
    key: 'notify.sound',
    group: 'notify',
    kind: 'toggle',
    getCommand: 'get notify.sound',
    setCommand: onOffSetter('notify.sound'),
    parse: parseOnOff,
    rebootRequired: false,
  },
  {
    key: 'retry.preset',
    group: 'retry',
    kind: 'text',
    getCommand: 'get retry.preset',
    setCommand: plainSetter('retry.preset'),
    parse: (reply) => stripCliValueMarker(reply).toLowerCase(),
    validate: (value) => {
      const v = value.trim().toLowerCase();
      if (v === '') return 'required';
      if (!/^(infra|rooftop|mobile)$/.test(v)) return 'invalidPreset';
      return null;
    },
    maxLength: 16,
    rebootRequired: false,
  },
  {
    key: 'direct.retry',
    group: 'retry',
    kind: 'toggle',
    getCommand: 'get direct.retry',
    setCommand: onOffSetter('direct.retry'),
    parse: parseOnOff,
    rebootRequired: false,
  },
  {
    key: 'direct.retry.count',
    group: 'retry',
    kind: 'number',
    getCommand: 'get direct.retry.count',
    setCommand: plainSetter('direct.retry.count'),
    parse: parseLeadingNumber,
    validate: numberValidator(1, 15, true),
    min: 1,
    max: 15,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'flood.retry.count',
    group: 'retry',
    kind: 'number',
    getCommand: 'get flood.retry.count',
    setCommand: plainSetter('flood.retry.count'),
    parse: parseLeadingNumber,
    validate: numberValidator(0, 15, true),
    min: 0,
    max: 15,
    step: 1,
    rebootRequired: false,
  },
  // ── v1.19 device UI (compiled in only when the board has a display) ─────────────
  {
    key: 'ui.show_clock',
    group: 'ui',
    kind: 'toggle',
    getCommand: 'get ui.show_clock',
    setCommand: (value) => `set ui.show_clock ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: false,
  },
  {
    key: 'ui.auto_off_delay',
    group: 'ui',
    kind: 'number',
    getCommand: 'get ui.auto_off_delay',
    setCommand: (value) => `set ui.auto_off_delay ${Number(value.trim())}`,
    parse: parseLeadingNumber,
    validate: numberValidator(0, 86400, true),
    min: 0,
    max: 86400,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'ui.backlight_delay',
    group: 'ui',
    kind: 'number',
    getCommand: 'get ui.backlight_delay',
    setCommand: (value) => `set ui.backlight_delay ${Number(value.trim())}`,
    parse: (reply) => {
      const v = stripCliValueMarker(reply).toLowerCase();
      if (v.includes('always on')) return '-1';
      if (v.includes('disabled')) return '-2';
      return parseLeadingNumber(reply);
    },
    validate: numberValidator(-2, 86400, true),
    min: -2,
    max: 86400,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'ui.backlight_on_keys',
    group: 'ui',
    kind: 'toggle',
    getCommand: 'get ui.backlight_on_keys',
    setCommand: (value) => `set ui.backlight_on_keys ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: false,
  },
  {
    key: 'ui.backlight_on_msgs',
    group: 'ui',
    kind: 'toggle',
    getCommand: 'get ui.backlight_on_msgs',
    setCommand: (value) => `set ui.backlight_on_msgs ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: false,
  },
  {
    key: 'ui.auto_off_blank',
    group: 'ui',
    kind: 'toggle',
    getCommand: 'get ui.auto_off_blank',
    setCommand: (value) => `set ui.auto_off_blank ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: false,
  },
  {
    key: 'ui.auto_off_keep_msgs',
    group: 'ui',
    kind: 'toggle',
    getCommand: 'get ui.auto_off_keep_msgs',
    setCommand: (value) => `set ui.auto_off_keep_msgs ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: false,
  },
  {
    key: 'ui.max_partial',
    group: 'ui',
    kind: 'number',
    getCommand: 'get ui.max_partial',
    setCommand: (value) => `set ui.max_partial ${Number(value.trim())}`,
    parse: parseLeadingNumber,
    validate: numberValidator(0, 255, true),
    min: 0,
    max: 255,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'ui.nd_name',
    group: 'ui',
    kind: 'toggle',
    getCommand: 'get ui.nd_name',
    setCommand: (value) => `set ui.nd_name ${value === 'on' ? 1 : 0}`,
    parse: parseBoolDigit,
    rebootRequired: false,
  },
  {
    key: 'ui.gps_action',
    group: 'ui',
    kind: 'text',
    getCommand: 'get ui.gps_action',
    setCommand: (value) => `set ui.gps_action ${value.trim().toLowerCase()}`,
    parse: (reply) => stripCliValueMarker(reply).toLowerCase(),
    validate: oneOfValidator(['toggle', 'once']),
    maxLength: 8,
    rebootRequired: false,
  },
  // ── v1.19 GPS (compiled in only when the board has GPS) ───────────────────────
  {
    key: 'gps.period',
    group: 'gps',
    kind: 'number',
    getCommand: 'gps period',
    setCommand: (value) => `gps period ${Number(value.trim())}`,
    parse: parseLeadingNumber,
    validate: numberValidator(0, 604800, true),
    min: 0,
    max: 604800,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'gps.firstfix',
    group: 'gps',
    kind: 'number',
    getCommand: 'gps firstfix',
    setCommand: (value) => `gps firstfix ${Number(value.trim())}`,
    parse: parseLeadingNumber,
    validate: numberValidator(0, 86400, true),
    min: 0,
    max: 86400,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'gps.fence',
    group: 'gps',
    kind: 'number',
    getCommand: 'gps fence',
    setCommand: (value) => `gps fence ${Number(value.trim())}`,
    parse: parseLeadingNumber,
    validate: numberValidator(0, 20000000, true),
    min: 0,
    max: 20000000,
    step: 1,
    rebootRequired: false,
  },
  {
    key: 'advert.loc',
    group: 'gps',
    kind: 'text',
    getCommand: 'get advert.loc',
    setCommand: (value) => `set advert.loc ${value.trim().toLowerCase()}`,
    parse: (reply) => stripCliValueMarker(reply).toLowerCase(),
    validate: oneOfValidator(['none', 'share', 'prefs']),
    maxLength: 8,
    rebootRequired: false,
  },
];

export const MESHCORE_COMPANION_WIFI_CLEAR_COMMAND = 'set wifi.clear';

export function getMeshcoreCompanionSetting(
  key: string,
): MeshcoreCompanionSettingDescriptor | undefined {
  return MESHCORE_COMPANION_SETTINGS.find((s) => s.key === key);
}

/** WADAMESH / meshcomod companion firmware reports its own `ver` prefix. */
export function isWadameshFirmwareSnapshot(
  snapshot: Pick<MeshcoreCompanionSettingsSnapshot, 'values'>,
): boolean {
  const ver = ('ver' in snapshot.values ? snapshot.values.ver : '').trim().toLowerCase();
  return /^(?:wadamesh|meshcomod)\b/.test(ver);
}

export interface MeshcoreCompanionSettingsSnapshot {
  values: Record<string, string>;
  /** Keys the radio answered `Unknown command` for (e.g. no WiFi in this build). */
  unsupported: string[];
  /** False when the WiFi probe (`get wifi.enabled`) is unknown to the firmware. */
  wifiSupported: boolean;
}

export type MeshcoreCompanionCliRunner = (command: string) => Promise<MeshcoreCompanionCliResult>;

/** `get` replies that mean "this build/board has no such control", despite arriving as a normal reply. */
const UNSUPPORTED_READ_REPLY =
  /^error[:, ]+(?:unsupported|gps provider not found|gps guard not supported)\b/i;

/** Read every readable non-secret setting; WiFi/GPS keys are skipped when their probe fails. */
export async function readAllMeshcoreCompanionSettings(
  run: MeshcoreCompanionCliRunner,
): Promise<MeshcoreCompanionSettingsSnapshot> {
  const values: Record<string, string> = {};
  const unsupported: string[] = [];
  let wifiSupported = true;
  // `gps period`/`gps firstfix` still answer on a board built without a GPS provider, so probe
  // the provider itself once. `advert.loc` is independent of the provider and stays readable.
  const hasGpsSettings = MESHCORE_COMPANION_SETTINGS.some(
    (s) => s.group === 'gps' && s.key !== 'advert.loc',
  );
  const gpsProbe = hasGpsSettings ? await run('gps') : null;
  const gpsSupported = gpsProbe?.kind === 'ok' && !/gps provider not found/i.test(gpsProbe.reply);
  for (const s of MESHCORE_COMPANION_SETTINGS) {
    if (!s.getCommand) continue;
    if (s.group === 'wifi' && !wifiSupported) {
      unsupported.push(s.key);
      continue;
    }
    if (s.group === 'gps' && s.key !== 'advert.loc' && !gpsSupported) {
      unsupported.push(s.key);
      continue;
    }
    const result = await run(s.getCommand);
    if (result.kind === 'unsupported' || UNSUPPORTED_READ_REPLY.test(result.reply.trim())) {
      unsupported.push(s.key);
      if (s.key === 'wifi.enabled') wifiSupported = false;
      continue;
    }
    values[s.key] = (s.parse ?? stripCliValueMarker)(result.reply);
  }
  return { values, unsupported, wifiSupported };
}

export interface MeshcoreCompanionApplyResult {
  ok: boolean;
  reply: string;
  rebootRequired: boolean;
}

const ERROR_REPLY = /^error\b/i;

/** Validate and write one setting; `ok` is false on validation, unsupported or firmware error. */
export async function applyMeshcoreCompanionSetting(
  run: MeshcoreCompanionCliRunner,
  key: string,
  value: string,
): Promise<MeshcoreCompanionApplyResult> {
  const s = getMeshcoreCompanionSetting(key);
  if (!s?.setCommand) throw new Error(`companion setting is not writable: ${key}`);
  const err = s.validate?.(value) ?? null;
  if (err) throw new Error(`invalid value for ${key}: ${err}`);
  const result = await run(s.setCommand(value));
  const reply = stripCliValueMarker(result.reply);
  const ok = result.kind === 'ok' && !ERROR_REPLY.test(reply);
  return {
    ok,
    reply,
    rebootRequired: ok && (s.rebootRequired || meshcoreCliReplyNeedsReboot(reply)),
  };
}

/** True when a firmware reply says the change only applies after a reboot. */
export function meshcoreCliReplyNeedsReboot(reply: string): boolean {
  return /reboot to apply|then reboot/i.test(reply);
}
