import { serializeMeshcoreUserMessage } from './meshcore/meshcoreMessageI18n';
import { MESHCORE_OWNER_INFO_MAX_BYTES } from './meshcoreOwnerInfoConstants';

export type InfraConfigSection =
  'identity' | 'radio' | 'routing' | 'scope' | 'security' | 'gps' | 'room';
export type InfraConfigValues = Partial<Record<InfraConfigKey, string>>;
export type InfraConfigKey =
  | 'name'
  | 'owner.info'
  | 'lat'
  | 'lon'
  | 'frequency'
  | 'bandwidth'
  | 'sf'
  | 'cr'
  | 'tx'
  | 'repeat'
  | 'path.hash.mode'
  | 'advert.interval'
  | 'flood.advert.interval'
  | 'flood.max'
  | 'advert.loc'
  | 'region.default'
  | 'ro.password'
  | 'gps.period'
  | 'gps.firstfix'
  | 'gps.fence'
  | 'allow.read.only'
  | 'guest.password';

export interface InfraConfigField {
  key: InfraConfigKey;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'password';
  min?: number;
  max?: number;
  integer?: boolean;
  maxBytes?: number;
  options?: string[];
  /** Override `get <key>` (v1.19 GPS commands are `gps period`, not `get gps.period`). */
  getCommand?: string;
  /** Override `set <key> <value>`. */
  setCommand?: (value: string) => string;
}

export const INFRA_CONFIG_FIELDS: Record<InfraConfigSection, InfraConfigField[]> = {
  identity: [
    { key: 'name', label: 'infraConfig.name', type: 'text', maxBytes: 31 },
    {
      key: 'owner.info',
      label: 'infraConfig.ownerInfo',
      type: 'text',
      maxBytes: MESHCORE_OWNER_INFO_MAX_BYTES,
    },
    { key: 'lat', label: 'infraConfig.latitude', type: 'number', min: -90, max: 90 },
    { key: 'lon', label: 'infraConfig.longitude', type: 'number', min: -180, max: 180 },
  ],
  radio: [
    { key: 'frequency', label: 'infraConfig.frequency', type: 'number', min: 150, max: 2500 },
    {
      key: 'bandwidth',
      label: 'infraConfig.bandwidth',
      type: 'select',
      options: ['7.8', '10.4', '15.6', '20.8', '31.25', '41.7', '62.5', '125', '250', '500'],
    },
    { key: 'sf', label: 'infraConfig.sf', type: 'number', min: 5, max: 12, integer: true },
    { key: 'cr', label: 'infraConfig.cr', type: 'number', min: 5, max: 8, integer: true },
    { key: 'tx', label: 'infraConfig.tx', type: 'number', min: -9, max: 30, integer: true },
  ],
  routing: [
    { key: 'repeat', label: 'infraConfig.repeat', type: 'boolean' },
    {
      key: 'path.hash.mode',
      label: 'infraConfig.pathHash',
      type: 'select',
      options: ['0', '1', '2'],
    },
    {
      key: 'advert.interval',
      label: 'infraConfig.advertInterval',
      type: 'number',
      min: 0,
      max: 240,
      integer: true,
    },
    {
      key: 'flood.advert.interval',
      label: 'infraConfig.floodAdvertInterval',
      type: 'number',
      min: 0,
      max: 168,
      integer: true,
    },
    {
      key: 'flood.max',
      label: 'infraConfig.floodMax',
      type: 'number',
      min: 0,
      max: 64,
      integer: true,
    },
    {
      key: 'advert.loc',
      label: 'infraConfig.advertLoc',
      type: 'select',
      options: ['none', 'share', 'prefs'],
    },
  ],
  security: [
    {
      key: 'ro.password',
      label: 'infraConfig.readOnlyPassword',
      type: 'password',
      maxBytes: 15,
    },
  ],
  gps: [
    {
      key: 'gps.period',
      label: 'infraConfig.gpsPeriod',
      type: 'number',
      min: 0,
      max: 604800,
      integer: true,
      getCommand: 'gps period',
      setCommand: (value) => `gps period ${Number(value)}`,
    },
    {
      key: 'gps.firstfix',
      label: 'infraConfig.gpsFirstFix',
      type: 'number',
      min: 0,
      max: 86400,
      integer: true,
      getCommand: 'gps firstfix',
      setCommand: (value) => `gps firstfix ${Number(value)}`,
    },
    {
      key: 'gps.fence',
      label: 'infraConfig.gpsFence',
      type: 'number',
      min: 0,
      max: 20000000,
      integer: true,
      getCommand: 'gps fence',
      setCommand: (value) => `gps fence ${Number(value)}`,
    },
  ],
  scope: [{ key: 'region.default', label: 'infraConfig.defaultScope', type: 'text', maxBytes: 30 }],
  room: [
    { key: 'allow.read.only', label: 'infraConfig.allowReadOnly', type: 'boolean' },
    { key: 'guest.password', label: 'infraConfig.guestPassword', type: 'password', maxBytes: 15 },
  ],
};

export interface InfraConfigSnapshot {
  values: InfraConfigValues;
  unavailable: InfraConfigKey[];
}

export type InfraConfigSend = (
  command: string,
  isCurrent?: InfraConfigIsCurrent,
) => Promise<string>;
export type InfraConfigIsCurrent = () => boolean;

function configError(key: string): Error {
  return new Error(serializeMeshcoreUserMessage({ key }));
}

function assertCurrent(isCurrent: InfraConfigIsCurrent): void {
  if (!isCurrent()) throw configError('infraConfig.sessionChanged');
}

export function isInfraConfigUnsupportedReply(response: string): boolean {
  return /^(?:\?\?:|err - \?\?|unknown (?:command|config)|error[: ,]+unsupported|error[:, ]+gps (?:provider not found|guard not supported))/i.test(
    response.trim(),
  );
}

export function assertInfraConfigCommandOk(response: string): void {
  if (!/^\(?OK\b/i.test(response.trim())) throw configError('infraConfig.commandRejected');
}

const RADIO_KEYS: InfraConfigKey[] = ['frequency', 'bandwidth', 'sf', 'cr'];

interface ConfigRead {
  command: string;
  keys: InfraConfigKey[];
}

function sectionReads(section: InfraConfigSection): ConfigRead[] {
  if (section === 'scope') return [{ command: 'region default', keys: ['region.default'] }];
  if (section === 'radio')
    return [
      { command: 'get radio', keys: RADIO_KEYS },
      { command: 'get tx', keys: ['tx'] },
    ];
  return INFRA_CONFIG_FIELDS[section].map(({ key, getCommand }) => ({
    command: getCommand ?? `get ${key}`,
    keys: [key],
  }));
}

function parseRegionDefault(response: string): InfraConfigValues {
  const match = /^default scope is (\S+)$/i.exec(response.trim().replace(/^>\s*/, ''));
  if (!match) throw configError('infraConfig.invalidReply');
  const value = match[1] === '<null>' ? '' : match[1];
  validateInfraConfigValue(INFRA_CONFIG_FIELDS.scope[0], value);
  return { 'region.default': value };
}

function parseKeyedValues(read: ConfigRead, response: string): InfraConfigValues {
  if (!response.trimStart().startsWith('>')) throw configError('infraConfig.invalidReply');
  const body = response.trimStart();
  const value = body.startsWith('> ') ? body.slice(2) : body.slice(1);
  const parts = read.keys.length > 1 ? value.split(',').map((part) => part.trim()) : [value];
  if (parts.length !== read.keys.length) throw configError('infraConfig.invalidReply');
  const values: InfraConfigValues = {};
  read.keys.forEach((key, index) => {
    values[key] = parts[index];
  });
  normalizeParsedValues(values);
  return values;
}

function normalizeParsedField(
  field: InfraConfigField,
  current: string | undefined,
): string | undefined {
  if (current === undefined || field.type === 'text' || field.type === 'password') return undefined;
  if (field.type === 'boolean') {
    if (!['on', 'off'].includes(current)) throw configError('infraConfig.invalidReply');
    return undefined;
  }
  if (field.type === 'select') {
    const numeric = current.trim() !== '' && Number.isFinite(Number(current));
    const option = field.options?.find(
      (item) => item === current || (numeric && Number(item) === Number(current)),
    );
    if (!current || option === undefined) throw configError('infraConfig.invalidReply');
    return option;
  }
  if (!current || !Number.isFinite(Number(current))) {
    throw configError('infraConfig.invalidReply');
  }
  return undefined;
}

function normalizeParsedValues(values: InfraConfigValues): void {
  for (const field of Object.values(INFRA_CONFIG_FIELDS).flat()) {
    const normalized = normalizeParsedField(field, values[field.key]);
    if (normalized !== undefined) values[field.key] = normalized;
  }
}

function parseRead(read: ConfigRead, response: string): InfraConfigValues {
  if (read.command === 'region default') return parseRegionDefault(response);
  if (read.keys.length === 1) {
    const key = read.keys[0];
    if (key === 'gps.period' || key === 'gps.firstfix' || key === 'gps.fence') {
      // `> 0 (continuous)`, `> 0 (no limit)` or `> <seconds|metres>`
      const match = /^>\s*(-?\d+)/.exec(response.trim());
      if (!match) throw configError('infraConfig.invalidReply');
      return { [key]: match[1] };
    }
  }
  return parseKeyedValues(read, response);
}

export async function readInfraConfig(
  section: InfraConfigSection,
  send: InfraConfigSend,
  isCurrent: InfraConfigIsCurrent,
): Promise<InfraConfigSnapshot> {
  const values: InfraConfigValues = {};
  const unavailable: InfraConfigKey[] = [];
  for (const read of sectionReads(section)) {
    assertCurrent(isCurrent);
    const response = await send(read.command, isCurrent);
    assertCurrent(isCurrent);
    if (isInfraConfigUnsupportedReply(response)) unavailable.push(...read.keys);
    else Object.assign(values, parseRead(read, response));
  }
  return { values, unavailable };
}

function hasControlChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

function exceedsMaxBytes(field: InfraConfigField, value: string): boolean {
  return field.maxBytes != null && new TextEncoder().encode(value).length > field.maxBytes;
}

function violatesInfraKeyRules(field: InfraConfigField, value: string): boolean {
  if (field.key === 'name' && (!value.trim() || /[[\]\\:,?*]/.test(value))) return true;
  if (field.key === 'region.default' && value !== '' && !/^#?[\p{L}\p{N}_-]+$/u.test(value)) {
    return true;
  }
  return false;
}

function isInvalidInfraNumber(field: InfraConfigField, value: string): boolean {
  const number = Number(value);
  if (
    !value.trim() ||
    !Number.isFinite(number) ||
    (field.integer && !Number.isInteger(number)) ||
    (field.min != null && number < field.min) ||
    (field.max != null && number > field.max)
  ) {
    return true;
  }
  if (field.key === 'flood.advert.interval' && number > 0 && number < 3) return true;
  if (field.key === 'advert.interval' && (number % 2 !== 0 || (number > 0 && number < 60))) {
    return true;
  }
  return false;
}

function validateInfraConfigValue(field: InfraConfigField, value: string): void {
  if (
    hasControlChars(value) ||
    exceedsMaxBytes(field, value) ||
    violatesInfraKeyRules(field, value)
  ) {
    throw configError('infraConfig.invalidValue');
  }
  if (field.type === 'boolean' && !['on', 'off'].includes(value)) {
    throw configError('infraConfig.invalidValue');
  }
  if (field.type === 'select' && !field.options?.includes(value)) {
    throw configError('infraConfig.invalidValue');
  }
  if (field.type === 'number' && isInvalidInfraNumber(field, value)) {
    throw configError('infraConfig.invalidValue');
  }
}

/** Firmware float32 readbacks can be equivalent without having the same decimal text. */
export function infraConfigValueMatches(
  field: InfraConfigField,
  expected: string | undefined,
  actual: string | undefined,
): boolean {
  if (expected === undefined || actual === undefined) return expected === actual;
  if (field.key === 'region.default')
    return expected.replace(/^#/, '') === actual.replace(/^#/, '');
  if (field.type !== 'number') return expected === actual;
  return (
    Math.min(
      Math.abs(Number(expected) - Number(actual)),
      Math.abs(Math.fround(Number(expected)) - Number(actual)),
    ) < 0.00001
  );
}

export interface InfraConfigApplyResult {
  values: InfraConfigValues;
  appliedKeys: InfraConfigKey[];
  rebootRequired: boolean;
  error?: Error;
}

/** A failed multi-command apply preserves confirmed values; the caller keeps unsaved edits. */
export async function applyInfraConfig(
  section: InfraConfigSection,
  original: InfraConfigValues,
  edited: InfraConfigValues,
  send: InfraConfigSend,
  isCurrent: InfraConfigIsCurrent,
): Promise<InfraConfigApplyResult> {
  const result: InfraConfigApplyResult = {
    values: { ...original },
    appliedKeys: [],
    rebootRequired: false,
  };
  const fields = INFRA_CONFIG_FIELDS[section];
  const changed = fields.filter(
    ({ key }) => edited[key] !== undefined && edited[key] !== original[key],
  );
  const writes: { command: string; read: ConfigRead }[] = [];
  try {
    for (const field of changed) {
      if (original[field.key] === undefined) throw configError('infraConfig.loadFirst');
      validateInfraConfigValue(field, edited[field.key] ?? '');
    }
    if (section === 'radio' && changed.some(({ key }) => RADIO_KEYS.includes(key))) {
      for (const key of RADIO_KEYS) {
        const field = fields.find((item) => item.key === key);
        if (!field || original[key] === undefined) throw configError('infraConfig.loadFirst');
        validateInfraConfigValue(field, edited[key] ?? original[key]);
      }
      writes.push({
        command: `set radio ${RADIO_KEYS.map((key) => Number(edited[key] ?? original[key])).join(',')}`,
        read: { command: 'get radio', keys: RADIO_KEYS },
      });
    }
    for (const field of changed) {
      const { key, type } = field;
      if (section === 'radio' && RADIO_KEYS.includes(key)) continue;
      if (key === 'region.default') {
        writes.push({
          command: `region default ${edited[key] || '<null>'}`,
          read: { command: 'region default', keys: [key] },
        });
        continue;
      }
      writes.push({
        command:
          field.setCommand?.(edited[key] ?? '') ??
          `set ${key} ${type === 'number' ? Number(edited[key]) : (edited[key] ?? '')}`,
        read: { command: field.getCommand ?? `get ${key}`, keys: [key] },
      });
    }
    for (const { command, read } of writes) {
      assertCurrent(isCurrent);
      const reply = await send(command, isCurrent);
      assertCurrent(isCurrent);
      if (read.command === 'region default') {
        if (!/^default scope is now \S+$/i.test(reply.trim().replace(/^>\s*/, '')))
          throw configError('infraConfig.commandRejected');
      } else assertInfraConfigCommandOk(reply);
      result.rebootRequired ||= /reboot to apply/i.test(reply);
      // Firmware can round numeric values or truncate text. Only report saved after readback.
      const confirmed = parseRead(read, await send(read.command, isCurrent));
      assertCurrent(isCurrent);
      Object.assign(result.values, confirmed);
      result.appliedKeys.push(...read.keys);
      for (const key of read.keys) {
        const expected = edited[key] ?? original[key];
        const actual = confirmed[key];
        const field = fields.find((item) => item.key === key);
        const matches = field != null && infraConfigValueMatches(field, expected, actual);
        if (!matches) throw configError('infraConfig.readbackMismatch');
      }
    }
  } catch (error) {
    console.debug('[renderer/lib/meshcoreInfraConfig] catch:', error);

    result.error = error instanceof Error ? error : configError('infraConfig.commandRejected');
  }
  return result;
}
