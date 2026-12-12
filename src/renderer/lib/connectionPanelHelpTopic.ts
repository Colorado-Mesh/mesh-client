import {
  helpTopicIdFromGattCode,
  helpTopicIdFromMqttErrorMessage,
  helpTopicIdFromPreflightCode,
} from '@/shared/helpTopics';

/** Resolve a help topic for a connection error banner (gatt → preflight → mqtt). */
export function helpTopicFromConnectionErrorInput(input: {
  gattCode?: string | null;
  preflightCode?: string | null;
  mqttMessage?: string | null;
}): string | null {
  if (input.gattCode) {
    const fromGatt = helpTopicIdFromGattCode(input.gattCode);
    if (fromGatt) return fromGatt;
  }
  if (input.preflightCode) {
    const fromPreflight = helpTopicIdFromPreflightCode(input.preflightCode);
    if (fromPreflight) return fromPreflight;
  }
  if (input.mqttMessage) {
    return helpTopicIdFromMqttErrorMessage(input.mqttMessage);
  }
  return null;
}
