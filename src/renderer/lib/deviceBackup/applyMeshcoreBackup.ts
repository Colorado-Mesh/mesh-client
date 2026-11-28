import type {
  DeviceBackupApplySummary,
  DeviceBackupConflictMode,
  MeshcoreCompanionJson,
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
  applyRadioSettings?: (
    settings: NonNullable<MeshcoreCompanionJson['radio_settings']>,
  ) => Promise<void>;
  applyOwnerName?: (name: string) => Promise<void>;
}

export async function applyMeshcoreCompanionBackup(
  companion: MeshcoreCompanionJson,
  mode: DeviceBackupConflictMode,
  hooks: MeshcoreBackupApplyHooks,
): Promise<DeviceBackupApplySummary> {
  const summary: DeviceBackupApplySummary = {
    channelsApplied: 0,
    contactsApplied: 0,
    radioApplied: false,
    advertApplied: false,
    keysApplied: false,
    skipped: 0,
  };

  const existingChannels = await hooks.getChannels();
  const channelPlan = planMeshcoreChannelImport(existingChannels, companion.channels ?? [], mode);
  summary.skipped += channelPlan.skipped;

  if (mode === 'replace' && hooks.removeAllContacts) {
    await hooks.removeAllContacts();
  }

  for (const idx of channelPlan.toDelete) {
    await hooks.deleteChannel(idx);
  }
  for (const ch of channelPlan.toApply) {
    await hooks.setChannel(ch.index, ch.name, ch.secret);
    summary.channelsApplied++;
  }

  const existingContacts = await hooks.getContacts();
  const contactPlan = planMeshcoreContactImport(existingContacts, companion.contacts ?? [], mode);
  summary.skipped += contactPlan.skipped;
  for (const contact of contactPlan.toApply) {
    await hooks.addOrUpdateContact(contact);
    summary.contactsApplied++;
  }

  if (companion.radio_settings && hooks.applyRadioSettings) {
    await hooks.applyRadioSettings(companion.radio_settings);
    summary.radioApplied = true;
  }
  if (companion.name?.trim() && hooks.applyOwnerName) {
    await hooks.applyOwnerName(companion.name.trim());
  }

  summary.keysApplied = !companion.private_key;

  return summary;
}
