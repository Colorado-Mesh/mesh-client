import {
  causeIdFromGattCode,
  causeIdFromPreflightCode,
  mqttCauseForError,
  REQUIRED_HELP_CONNECTION_CAUSES,
} from './connectionFailureCodes';
import { docsSitePageUrl } from './docsSite';
import { HELP_TOPIC_BY_ID, HELP_TOPIC_IDS, type HelpTopicDefinition } from './helpTopics.generated';

export type { HelpTopicDefinition };

export function getHelpTopic(id: string): HelpTopicDefinition | undefined {
  return HELP_TOPIC_BY_ID[id];
}

/** Published docs deep link, or null when the topic is unmapped. */
export function helpTopicDocsUrl(id: string): string | null {
  const topic = HELP_TOPIC_BY_ID[id];
  if (!topic) return null;
  return docsSitePageUrl(topic.docsPage, topic.docsAnchor);
}

export function helpTopicIdFromCause(cause: string): string {
  return cause;
}

export function helpTopicIdFromLogCategory(categoryId: string): string {
  return `log:${categoryId}`;
}

export function listHelpTopics(): readonly HelpTopicDefinition[] {
  return HELP_TOPIC_IDS.map((id) => HELP_TOPIC_BY_ID[id]).filter(
    (topic): topic is HelpTopicDefinition => topic !== undefined,
  );
}

export function helpTopicIdFromGattCode(code: string): string | null {
  return causeIdFromGattCode(code);
}

export function helpTopicIdFromPreflightCode(code: string): string | null {
  return causeIdFromPreflightCode(code);
}

export function helpTopicIdFromMqttErrorMessage(message: string): string {
  return mqttCauseForError(message);
}

/** True when every required connection cause has a docs marker. */
export function requiredConnectionCausesAreMapped(): boolean {
  return REQUIRED_HELP_CONNECTION_CAUSES.every((id) => HELP_TOPIC_BY_ID[id] !== undefined);
}

/**
 * Preferred docs anchors for Analyze with AI from packed finding senders
 * (log category ids and/or connection cause ids).
 */
export function preferredDocsAnchorsFromFindingSenders(
  senders: readonly string[],
): { anchor: string; docsPage: string; docsUrl: string }[] {
  const out: { anchor: string; docsPage: string; docsUrl: string }[] = [];
  const seen = new Set<string>();
  for (const sender of senders) {
    if (!sender || sender === 'empty') continue;
    const topicId = sender.startsWith('log:')
      ? sender
      : HELP_TOPIC_BY_ID[sender]
        ? sender
        : `log:${sender}`;
    const topic = HELP_TOPIC_BY_ID[topicId];
    if (!topic || seen.has(topic.id)) continue;
    seen.add(topic.id);
    const docsUrl = docsSitePageUrl(topic.docsPage, topic.docsAnchor);
    out.push({ anchor: topic.docsAnchor, docsPage: topic.docsPage, docsUrl });
  }
  return out;
}
