import type { ReticulumInterfaceMode } from '@/renderer/lib/reticulum/reticulumInterfaceMode';
import catalogJson from '@/shared/reticulumInterfaceCatalog.json';

/**
 * Shared Reticulum interface-type catalog.
 *
 * This reads the exact same JSON the Rust sidecar compiles in via `include_str!`
 * (`reticulum-sidecar/src/stack/interface_catalog.rs`), so supported types,
 * config type names, default modes, and flow-control policy cannot drift.
 */

export type ReticulumCatalogFieldKind = 'text' | 'number' | 'select' | 'bool' | 'serialPort';

/** `InterfaceRow` field a form field maps to; absent means it rides in `extra_config`. */
export type ReticulumCatalogFieldBind =
  'serial_port' | 'port' | 'host' | 'callsign' | 'flow_control';

export interface ReticulumCatalogField {
  key: string;
  kind: ReticulumCatalogFieldKind;
  bind?: ReticulumCatalogFieldBind;
  required?: boolean;
  default?: string | number | boolean;
  min?: number;
  max?: number;
  maxLength?: number;
  options?: readonly string[];
  advanced?: boolean;
}

export interface ReticulumCatalogEntry {
  configType: string;
  label: string;
  defaultMode: ReticulumInterfaceMode | null;
  classify: 'rf' | 'ble' | 'tcp' | 'network';
  requiresStackRestart: boolean;
  usesSerialPort: boolean;
  supportsFlowControl: boolean;
  defaultFlowControl: boolean | null;
  purposeKey: string;
  fields: readonly ReticulumCatalogField[];
}

/** UI type keys, as a literal union inferred from the shared JSON. */
export type ReticulumIfaceUiType = keyof typeof catalogJson.types;

const CATALOG_CLASSIFY = new Set<ReticulumCatalogEntry['classify']>([
  'rf',
  'ble',
  'tcp',
  'network',
]);
const CATALOG_MODES = new Set<ReticulumInterfaceMode>([
  'full',
  'point_to_point',
  'access_point',
  'roaming',
  'boundary',
  'gateway',
]);
const CATALOG_FIELD_KINDS = new Set<ReticulumCatalogFieldKind>([
  'text',
  'number',
  'select',
  'bool',
  'serialPort',
]);
const CATALOG_FIELD_BINDS = new Set<ReticulumCatalogFieldBind>([
  'serial_port',
  'port',
  'host',
  'callsign',
  'flow_control',
]);

function narrowCatalogField(
  field: (typeof catalogJson.types)[ReticulumIfaceUiType]['fields'][number],
): ReticulumCatalogField {
  if (!CATALOG_FIELD_KINDS.has(field.kind as ReticulumCatalogFieldKind)) {
    throw new Error(`Unknown Reticulum catalog field kind: ${field.kind}`);
  }
  const bind = 'bind' in field ? field.bind : undefined;
  if (bind !== undefined && !CATALOG_FIELD_BINDS.has(bind as ReticulumCatalogFieldBind)) {
    throw new Error(`Unknown Reticulum catalog field bind: ${bind}`);
  }
  return {
    key: field.key,
    kind: field.kind as ReticulumCatalogFieldKind,
    ...(bind !== undefined ? { bind: bind as ReticulumCatalogFieldBind } : {}),
    ...('required' in field ? { required: field.required } : {}),
    ...('default' in field ? { default: field.default } : {}),
    ...('min' in field ? { min: field.min } : {}),
    ...('max' in field ? { max: field.max } : {}),
    ...('maxLength' in field ? { maxLength: field.maxLength } : {}),
    ...('options' in field ? { options: field.options } : {}),
    ...('advanced' in field ? { advanced: field.advanced } : {}),
  };
}

function narrowCatalogEntry(
  entry: (typeof catalogJson.types)[ReticulumIfaceUiType],
): ReticulumCatalogEntry {
  if (!CATALOG_CLASSIFY.has(entry.classify as ReticulumCatalogEntry['classify'])) {
    throw new Error(`Unknown Reticulum catalog classify: ${entry.classify}`);
  }
  let defaultMode: ReticulumInterfaceMode | null = null;
  if (entry.defaultMode !== null) {
    if (!CATALOG_MODES.has(entry.defaultMode as ReticulumInterfaceMode)) {
      throw new Error(`Unknown Reticulum catalog defaultMode: ${entry.defaultMode}`);
    }
    defaultMode = entry.defaultMode as ReticulumInterfaceMode;
  }
  return {
    configType: entry.configType,
    label: entry.label,
    defaultMode,
    classify: entry.classify as ReticulumCatalogEntry['classify'],
    requiresStackRestart: entry.requiresStackRestart,
    usesSerialPort: entry.usesSerialPort,
    supportsFlowControl: entry.supportsFlowControl,
    defaultFlowControl: entry.defaultFlowControl,
    purposeKey: entry.purposeKey,
    fields: entry.fields.map(narrowCatalogField),
  };
}

function readReticulumInterfaceCatalog(
  types: typeof catalogJson.types,
): Record<ReticulumIfaceUiType, ReticulumCatalogEntry> {
  const catalog = {} as Record<ReticulumIfaceUiType, ReticulumCatalogEntry>;
  for (const key of Object.keys(types) as ReticulumIfaceUiType[]) {
    catalog[key] = narrowCatalogEntry(types[key]);
  }
  return catalog;
}

export const RETICULUM_INTERFACE_CATALOG = Object.freeze(
  readReticulumInterfaceCatalog(catalogJson.types),
);

/** Stable, sorted list of UI type keys. */
export const RETICULUM_IFACE_UI_TYPES = Object.freeze(
  (Object.keys(RETICULUM_INTERFACE_CATALOG) as ReticulumIfaceUiType[]).sort(),
);

/** Lookup tolerant of arbitrary strings (config rows may carry unknown types). */
export function reticulumCatalogEntry(ifaceType: string): ReticulumCatalogEntry | null {
  return (
    (RETICULUM_INTERFACE_CATALOG as Record<string, ReticulumCatalogEntry | undefined>)[ifaceType] ??
    null
  );
}

/** Form fields for a type. Types with bespoke UI return an empty list. */
export function reticulumCatalogFields(ifaceType: string): readonly ReticulumCatalogField[] {
  return reticulumCatalogEntry(ifaceType)?.fields ?? [];
}

/** i18n key for a catalog field label (`connectionPanel.reticulumInterfaces.field.*`). */
export function reticulumCatalogFieldLabelKey(field: ReticulumCatalogField): string {
  return `connectionPanel.reticulumInterfaces.field.${field.key}`;
}

/**
 * Validate a raw form value against a field descriptor.
 * Returns an i18n key on failure, or null when valid. Mirrors the sidecar's
 * `validate_catalog_fields` so the user sees the error before the round-trip.
 */
export function validateReticulumCatalogField(
  field: ReticulumCatalogField,
  raw: string,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return field.required ? 'connectionPanel.reticulumInterfaces.fieldRequired' : null;
  }
  if (field.kind === 'number') {
    if (!/^-?\d+$/.test(trimmed)) {
      return 'connectionPanel.reticulumInterfaces.fieldNotANumber';
    }
    const value = Number(trimmed);
    if (field.min != null && value < field.min) {
      return 'connectionPanel.reticulumInterfaces.fieldOutOfRange';
    }
    if (field.max != null && value > field.max) {
      return 'connectionPanel.reticulumInterfaces.fieldOutOfRange';
    }
  }
  if (field.maxLength != null && trimmed.length > field.maxLength) {
    return 'connectionPanel.reticulumInterfaces.fieldTooLong';
  }
  if (field.kind === 'select' && field.options && !field.options.includes(trimmed)) {
    return 'connectionPanel.reticulumInterfaces.fieldInvalidOption';
  }
  return null;
}
