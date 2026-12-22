import type { MqttClient } from 'mqtt';

import { sanitizeLogMessage } from './sanitize-log-message';

/**
 * mqtt.js may emit `error` (e.g. connack timeout) after `end()` if internal timers
 * were not cleared yet. With no listener that becomes an uncaught exception.
 */
export function attachMqttClientErrorSink(client: MqttClient): void {
  client.on('error', () => {});
}

/** Force-disconnect without racing mqtt.js internal connack/keepalive timers. */
export function forceEndMqttClient(client: MqttClient): void {
  attachMqttClientErrorSink(client);
  try {
    client.end(true);
  } catch (e: unknown) {
    console.debug(
      '[main/mqtt-client-teardown] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

/** Long enough for a last message to leave on a slow link, short enough not to hold up quit. */
const GRACEFUL_END_TIMEOUT_MS = 1_000;

/**
 * Close with an MQTT DISCONNECT, so queued messages leave and the broker drops the last will.
 * Resolves when the session is closed, or after a second when the broker does not answer.
 */
export function endMqttClientGracefully(client: MqttClient): Promise<void> {
  attachMqttClientErrorSink(client);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      // end(true) is ignored while a graceful end is pending, so drop the socket itself.
      client.stream.destroy();
      resolve();
    }, GRACEFUL_END_TIMEOUT_MS);
    client.end(false, {}, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
