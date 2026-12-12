import { describe, expect, it } from 'vitest';

import type { HelpTopicDefinition } from '@/shared/helpTopics';

import { filterHelpTopicsByBrowseQuery, helpTopicSearchHaystack } from './helpTopicBrowseFilter';

const topics: HelpTopicDefinition[] = [
  { id: 'chat_stuck_silent', docsPage: 'troubleshooting', docsAnchor: 'chat-stuck' },
  { id: 'log:mqtt', docsPage: 'troubleshooting', docsAnchor: 'mqtt' },
  { id: 'ble_adapter_missing', docsPage: 'troubleshooting', docsAnchor: 'ble' },
];

describe('helpTopicBrowseFilter', () => {
  it('matches symptom aliases and ids', () => {
    const filtered = filterHelpTopicsByBrowseQuery(
      topics,
      'no messages',
      (id) => id,
      (key) => key,
    );
    expect(filtered.map((t) => t.id)).toContain('chat_stuck_silent');
  });

  it('matches mqtt symptom text', () => {
    const mqttTopic = topics.find((t) => t.id === 'log:mqtt');
    expect(mqttTopic).toBeDefined();
    if (!mqttTopic) throw new Error('expected log:mqtt fixture');
    const hay = helpTopicSearchHaystack(
      mqttTopic,
      (id) => id,
      (key) => key,
    );
    expect(hay).toContain('mqtt');
    const filtered = filterHelpTopicsByBrowseQuery(
      topics,
      'mqtt drops',
      (id) => id,
      (key) => key,
    );
    expect(filtered.map((t) => t.id)).toContain('log:mqtt');
  });

  it('keeps focus topic even when query misses', () => {
    const filtered = filterHelpTopicsByBrowseQuery(
      topics,
      'zzzz-no-match',
      (id) => id,
      (key) => key,
      'ble_adapter_missing',
    );
    expect(filtered.map((t) => t.id)).toEqual(['ble_adapter_missing']);
  });
});
