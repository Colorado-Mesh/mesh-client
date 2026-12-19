/** MQTT-only Chat may persist hook channels only while MQTT is up and RF is down. */
export function isMeshtasticMqttOnlyChannelDump(params: {
  rfDevicePresent: boolean;
  mqttConnected: boolean;
  configCount: number;
}): boolean {
  return !params.rfDevicePresent && params.mqttConnected && params.configCount > 0;
}

/**
 * Persist a completed RF dump even when every slot is disabled.
 * MQTT-only dumps still need at least one named channel and key.
 */
export function shouldPersistMeshtasticLastChannelLayout(params: {
  pillsLength: number;
  keyCount: number;
  rfDumpReady: boolean;
  mqttOnlyDump: boolean;
}): boolean {
  if (params.rfDumpReady) {
    if (params.pillsLength === 0) return true;
    return params.keyCount > 0;
  }
  return params.mqttOnlyDump && params.pillsLength > 0 && params.keyCount > 0;
}
