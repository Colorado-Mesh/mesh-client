import type {
  DeviceBackupApplySummary,
  DeviceBackupConflictMode,
  MeshcoreCompanionJson,
  MeshcoreRadioSettingsJson,
} from '@/shared/deviceBackupTypes';

import type { MeshcoreChannelSlot, MeshcoreContactSlot } from './meshcoreConflict';
import { planMeshcoreChannelImport, planMeshcoreContactImport } from './meshcoreConflict';

export interface MeshcoreBackupApplyHooks {
  getChannels: () => Promise<MeshcoreChannelSlot[]>;
  getContacts: () => Promise<MeshcoreContactSlot[]>;
  setChannel: (index: number, name: string, secret: Uint8Array) => Promise<void>;
  deleteChannel: (index: number) => Promise<void>;
  addOrUpdateContact: (contact: MeshcoreContactSlot) => Promise<void>;
  removeAllContacts?: () => Promise<void>;
  applyRadioSettings?: (settings: Required<MeshcoreRadioSettingsJson>) => Promise<void>;
  applyOwnerName?: (name: string) => Promise<void>;
}

const INVALID_CONTENTS = 'deviceBackup.invalidContents';

/**
 * A list the file holds, or undefined when the file leaves it out. An empty list counts as left
 * out: our own export writes `contacts: []` for a radio with no contacts, and Replace must not
 * read that as "delete every contact". A value that is present but not a list refuses the file.
 */
function listInFile(value: unknown): unknown[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error(INVALID_CONTENTS);
  return value.length > 0 ? value : undefined;
}

function completeRadioSettings(value: unknown): Required<MeshcoreRadioSettingsJson> | null {
  if (value === null || typeof value !== 'object') return null;
  const rs = value as Record<string, unknown>;
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (
    !num(rs.frequency) ||
    !num(rs.bandwidth) ||
    !num(rs.spreading_factor) ||
    !num(rs.coding_rate) ||
    !num(rs.tx_power)
  ) {
    return null;
  }
  return {
    frequency: rs.frequency,
    bandwidth: rs.bandwidth,
    spreading_factor: rs.spreading_factor,
    coding_rate: rs.coding_rate,
    tx_power: rs.tx_power,
  };
}

/**
 * Restore a MeshCore companion backup. Every read and every validation happens before the first
 * write, so a damaged or partial file either changes nothing or changes only what it holds.
 *
 * - Replace overwrites the channel table and the contact list only when the file holds that list,
 *   and refuses the whole file when any entry of a list it holds is not valid. It applies the
 *   file's node name and radio settings (all five values present).
 * - Merge fills empty channel slots and adds or updates contacts, skipping invalid entries. It
 *   keeps the node name, the radio settings and the flags byte of contacts already on the radio.
 */
export async function applyMeshcoreCompanionBackup(
  companion: MeshcoreCompanionJson,
  mode: DeviceBackupConflictMode,
  hooks: MeshcoreBackupApplyHooks,
): Promise<DeviceBackupApplySummary> {
  const fileChannels = listInFile(companion.channels);
  const fileContacts = listInFile(companion.contacts);
  const radioSettings = mode === 'replace' ? completeRadioSettings(companion.radio_settings) : null;
  const rawName: unknown = companion.name;
  const ownerName =
    mode === 'replace' && typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null;

  const existingChannels = fileChannels ? await hooks.getChannels() : [];
  const existingContacts = fileContacts ? await hooks.getContacts() : [];

  const channelPlan = fileChannels
    ? planMeshcoreChannelImport(existingChannels, fileChannels, mode)
    : { toApply: [], toDelete: [], skipped: 0 };
  const contactPlan = fileContacts
    ? planMeshcoreContactImport(existingContacts, fileContacts, mode)
    : { toApply: [], skipped: 0 };

  // In Replace, `skipped` counts only entries that failed validation. Wiping a list and then
  // writing part of a damaged file is worse than refusing it.
  if (mode === 'replace' && (channelPlan.skipped > 0 || contactPlan.skipped > 0)) {
    throw new Error(INVALID_CONTENTS);
  }

  const summary: DeviceBackupApplySummary = {
    channelsApplied: 0,
    contactsApplied: 0,
    radioApplied: false,
    ownerApplied: false,
    advertApplied: false,
    keysApplied: false,
    skipped: channelPlan.skipped + contactPlan.skipped,
  };

  if (mode === 'replace' && fileContacts && hooks.removeAllContacts) {
    await hooks.removeAllContacts();
  }
  for (const idx of channelPlan.toDelete) {
    await hooks.deleteChannel(idx);
  }
  for (const ch of channelPlan.toApply) {
    await hooks.setChannel(ch.index, ch.name, ch.secret);
    summary.channelsApplied++;
  }
  for (const contact of contactPlan.toApply) {
    await hooks.addOrUpdateContact(contact);
    summary.contactsApplied++;
  }

  if (radioSettings && hooks.applyRadioSettings) {
    await hooks.applyRadioSettings(radioSettings);
    summary.radioApplied = true;
  }
  if (ownerName && hooks.applyOwnerName) {
    await hooks.applyOwnerName(ownerName);
    summary.ownerApplied = true;
  }

  return summary;
}
