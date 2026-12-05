/** Refcount: renderer Meshtastic MQTT client proxy subscribed to broker raw downlink. */

let brokerRawListenerRefcount = 0;

export function adjustMqttBrokerRawInterest(delta: number): number {
  if (delta !== 1 && delta !== -1) {
    throw new Error('mqtt:setBrokerRawInterest: delta must be 1 or -1');
  }
  brokerRawListenerRefcount = Math.max(0, brokerRawListenerRefcount + delta);
  return brokerRawListenerRefcount;
}

export function getMqttBrokerRawInterest(): number {
  return brokerRawListenerRefcount;
}

/** Clear interest after renderer reload so stale +1 from a previous session cannot stick. */
export function resetMqttBrokerRawInterest(): void {
  brokerRawListenerRefcount = 0;
}

/** @internal */
export function resetMqttBrokerRawInterestForTests(): void {
  resetMqttBrokerRawInterest();
}
