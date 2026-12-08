/**
 * Live traffic Chatter filter: regional Beacon/CoreScope events with decoded plaintext.
 */

import type { LiveTrafficEvent } from '@/renderer/lib/map/liveTrafficModel';

export function isLiveTrafficChatterEvent(event: LiveTrafficEvent): boolean {
  if (event.source !== 'Beacon' && event.source !== 'CoreScope') return false;
  const text = event.messageText?.trim();
  return Boolean(text);
}

export function filterLiveTrafficChatter(events: readonly LiveTrafficEvent[]): LiveTrafficEvent[] {
  return events.filter(isLiveTrafficChatterEvent);
}
