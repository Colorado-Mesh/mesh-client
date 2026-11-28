import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';

type MqttProfileProtocol = 'meshtastic' | 'meshcom';

const mqttSettingsKey = (protocol: MqttProfileProtocol, profileId: MeshProfileId): string =>
  `mesh-client:mqttSettings:${protocol}:meshProfile:${profileId}`;

const mqttProfilesKey = (protocol: MqttProfileProtocol, profileId: MeshProfileId): string =>
  `mesh-client:mqttProfiles:${protocol}:meshProfile:${profileId}`;

export function stashMqttForProfile(profileId: MeshProfileId): void {
  for (const protocol of ['meshtastic', 'meshcom'] as const) {
    const settingsRaw = localStorage.getItem(`mesh-client:mqttSettings:${protocol}`);
    if (settingsRaw != null) {
      localStorage.setItem(mqttSettingsKey(protocol, profileId), settingsRaw);
    }
    const profilesRaw = localStorage.getItem(`mesh-client:mqttProfiles:${protocol}`);
    if (profilesRaw != null) {
      localStorage.setItem(mqttProfilesKey(protocol, profileId), profilesRaw);
    }
  }
}

export function restoreMqttForProfile(profileId: MeshProfileId): void {
  for (const protocol of ['meshtastic', 'meshcom'] as const) {
    const settings = localStorage.getItem(mqttSettingsKey(protocol, profileId));
    if (settings != null) {
      localStorage.setItem(`mesh-client:mqttSettings:${protocol}`, settings);
    }
    const profiles = localStorage.getItem(mqttProfilesKey(protocol, profileId));
    if (profiles != null) {
      localStorage.setItem(`mesh-client:mqttProfiles:${protocol}`, profiles);
    }
  }
}
