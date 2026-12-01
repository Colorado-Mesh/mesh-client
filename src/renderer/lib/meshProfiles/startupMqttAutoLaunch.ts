import { errLikeToLogString } from '../errLikeToLogString';
import { shouldAutoLaunchMeshtasticMqtt } from '../meshtasticMqttLiveIngest';
import { shouldAutoLaunchMeshcoreMqttAtStartup, tryAutoLaunchMqtt } from '../mqttAutoLaunch';
import { getStoredMeshProtocol } from '../storedMeshProtocol';
import { REGISTERED_MESH_PROTOCOLS } from '../types';
import { whenMeshProfilesBootstrapped } from './switchMeshProfile';

/**
 * Launch MQTT for each protocol whose autoLaunch is enabled. Meshtastic MQTT skips startup
 * when MeshCore is the stored tab unless auto-connect is enabled.
 *
 * Waits for the mesh-profile bootstrap first: with a travel profile active, MQTT that started
 * earlier would persist its traffic under Home's offline identities.
 */
export async function autoLaunchMqttAtStartup(isCancelled: () => boolean): Promise<void> {
  await whenMeshProfilesBootstrapped();
  if (isCancelled()) return;
  for (const prot of REGISTERED_MESH_PROTOCOLS) {
    if (prot === 'meshtastic' && !shouldAutoLaunchMeshtasticMqtt(getStoredMeshProtocol())) {
      if (getStoredMeshProtocol() === 'meshcore') {
        console.debug('[App] Meshtastic MQTT auto-launch skipped: stored protocol is meshcore');
      }
      continue;
    }
    if (prot === 'meshcore' && !shouldAutoLaunchMeshcoreMqttAtStartup()) {
      console.debug(
        '[App] MeshCore MQTT auto-launch deferred: JWT identity not ready (will retry after RF connect)',
      );
      continue;
    }
    void tryAutoLaunchMqtt(prot).catch((e: unknown) => {
      console.warn('mcL0347 [App] MQTT auto-launch connect failed ' + errLikeToLogString(e));
    });
  }
}
