/**
 * Meshtastic fixed-position write via `AdminMessage.set_fixed_position`.
 *
 * Firmware ≥2.3.1 ignores POSITION_APP updates from the local client when
 * `position.fixed_position` is true (coords dropped; time may update). Firmware
 * ≥2.3.3 (meshtastic/firmware#3490) accepts `AdminMessage.set_fixed_position`,
 * which stores coordinates and sets `fixed_position = true`. See issue #1711.
 *
 * Meshtastic-only by design — the Radio panel path is already protocol-gated.
 */
import { create, toBinary } from '@bufbuild/protobuf';
import { Admin, Portnums } from '@meshtastic/protobufs';

/** First firmware release that ships `AdminMessage.set_fixed_position` (field 41). */
const MESHTASTIC_SET_FIXED_POSITION_MIN_FIRMWARE = {
  major: 2,
  minor: 3,
  patch: 3,
} as const;

const MAX_LATITUDE = 90;
const MAX_LONGITUDE = 180;

const meshtasticPortnums = Portnums as unknown as {
  readonly PortNum: { readonly ADMIN_APP: number };
};

/**
 * True when the firmware string (e.g. `2.7.26` / `2.3.3.8187fa7`) is at least 2.3.3.
 * Unknown / unparsable versions are unsupported so callers keep `setPosition`.
 */
function parseFirmwareVersionIntPart(part: string | undefined): number | null {
  if (part == null || part === '' || !/^\d+$/.test(part)) return null;
  return Number(part);
}

export function meshtasticFirmwareSupportsSetFixedPosition(
  firmwareVersion: string | null | undefined,
): boolean {
  if (!firmwareVersion) return false;
  const trimmed = firmwareVersion.trim();
  if (!trimmed) return false;
  const withoutV = trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed.slice(1) : trimmed;
  const parts = withoutV.split('.');
  if (parts.length < 2) return false;
  const major = parseFirmwareVersionIntPart(parts[0]);
  const minor = parseFirmwareVersionIntPart(parts[1]);
  if (major == null || minor == null) return false;
  const patch = parts.length >= 3 ? parseFirmwareVersionIntPart(parts[2]) : 0;
  if (patch == null) return false;
  const min = MESHTASTIC_SET_FIXED_POSITION_MIN_FIRMWARE;
  if (major > min.major) return true;
  if (major < min.major) return false;
  if (minor > min.minor) return true;
  if (minor < min.minor) return false;
  return patch >= min.patch;
}

function assertFiniteCoordinates(latitude: number, longitude: number): void {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new TypeError('meshtastic setFixedPosition: latitude/longitude must be finite numbers');
  }
  if (Math.abs(latitude) > MAX_LATITUDE || Math.abs(longitude) > MAX_LONGITUDE) {
    throw new RangeError('meshtastic setFixedPosition: latitude/longitude out of range');
  }
}

/** AdminMessage bytes for local `set_fixed_position` (ADMIN_APP → self). */
export function buildSetFixedPositionAdminBytes(
  lat: number,
  lon: number,
  alt?: number,
): Uint8Array {
  assertFiniteCoordinates(lat, lon);
  const positionInit: {
    latitudeI: number;
    longitudeI: number;
    altitude?: number;
  } = {
    latitudeI: Math.round(lat * 1e7),
    longitudeI: Math.round(lon * 1e7),
  };
  if (typeof alt === 'number' && Number.isFinite(alt)) {
    positionInit.altitude = Math.round(alt);
  }
  // Plain Position init — nested `create(Mesh.PositionSchema)` widens to Message<string> under DescMessage casts.
  const msg = create(Admin.AdminMessageSchema, {
    payloadVariant: {
      case: 'setFixedPosition',
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Meshtastic AdminMessage marks one payloadVariant arm deprecated; this case is not it and typescript-eslint 8.74 cannot narrow by case
      value: positionInit,
    },
  });
  return toBinary(Admin.AdminMessageSchema, msg);
}

export interface SetFixedPositionDevice {
  sendPacket: (bytes: Uint8Array, portNum: number, destination: string) => Promise<unknown>;
}

/** Send `set_fixed_position` to the local radio (ADMIN_APP → self). */
export async function sendSetFixedPositionToLocalDevice(
  device: SetFixedPositionDevice,
  lat: number,
  lon: number,
  alt?: number,
): Promise<void> {
  await device.sendPacket(
    buildSetFixedPositionAdminBytes(lat, lon, alt),
    meshtasticPortnums.PortNum.ADMIN_APP,
    'self',
  );
}
