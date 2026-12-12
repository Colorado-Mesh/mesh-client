import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { REQUIRED_HELP_CONNECTION_CAUSES } from './connectionFailureCodes';
import { docsSitePageToRepoPath, markdownHeadingAnchors } from './docLinks';
import {
  getHelpTopic,
  helpTopicDocsUrl,
  helpTopicIdFromCause,
  helpTopicIdFromGattCode,
  helpTopicIdFromLogCategory,
  helpTopicIdFromMqttErrorMessage,
  helpTopicIdFromPreflightCode,
  listHelpTopics,
  preferredDocsAnchorsFromFindingSenders,
  requiredConnectionCausesAreMapped,
} from './helpTopics';
import { HELP_TOPIC_BY_ID, HELP_TOPIC_IDS } from './helpTopics.generated';

const repoRoot = resolve(__dirname, '../..');

describe('helpTopics registry', () => {
  it('maps every required connection cause', () => {
    expect(requiredConnectionCausesAreMapped()).toBe(true);
    for (const id of REQUIRED_HELP_CONNECTION_CAUSES) {
      expect(HELP_TOPIC_BY_ID[id], id).toBeDefined();
    }
  });

  it('maps symptom-only browse topics', () => {
    for (const id of [
      'chat_wrong_channel',
      'chat_phantom_unread',
      'chat_stuck_silent',
      'mqtt_connected_silent',
      'reticulum_chat_fails_announces_ok',
    ] as const) {
      expect(HELP_TOPIC_BY_ID[id], id).toBeDefined();
    }
  });

  it('has unique ids matching HELP_TOPIC_IDS', () => {
    expect(new Set(HELP_TOPIC_IDS).size).toBe(HELP_TOPIC_IDS.length);
    expect([...HELP_TOPIC_IDS].sort()).toEqual(Object.keys(HELP_TOPIC_BY_ID).sort());
  });

  it('anchors exist in the documented markdown page', () => {
    for (const topic of listHelpTopics()) {
      const repoPath = docsSitePageToRepoPath(topic.docsPage);
      const markdown = readFileSync(resolve(repoRoot, repoPath), 'utf8');
      expect(
        markdownHeadingAnchors(markdown).has(topic.docsAnchor),
        `${topic.id} → ${repoPath}#${topic.docsAnchor}`,
      ).toBe(true);
    }
  });

  it('resolves urls and getters', () => {
    const sample = REQUIRED_HELP_CONNECTION_CAUSES[0];
    expect(getHelpTopic(sample)?.id).toBe(sample);
    expect(helpTopicDocsUrl(sample)).toContain(getHelpTopic(sample)!.docsAnchor);
    expect(helpTopicDocsUrl('not-a-real-topic')).toBeNull();
    expect(helpTopicIdFromCause('serial_permission')).toBe('serial_permission');
    expect(helpTopicIdFromLogCategory('ble-connection')).toBe('log:ble-connection');
  });

  it('classifies gatt, preflight, and mqtt codes', () => {
    expect(helpTopicIdFromGattCode('pairing_required')).toBe('ble_pairing_required');
    expect(helpTopicIdFromGattCode('unknown_code')).toBeNull();
    expect(helpTopicIdFromPreflightCode('serial_device_not_accessible')).toBe('serial_permission');
    expect(helpTopicIdFromMqttErrorMessage('ENOTFOUND broker.example')).toBe(
      'mqtt_broker_unreachable',
    );
    expect(helpTopicIdFromMqttErrorMessage('not authorized')).toBe('mqtt_auth_failed');
  });

  it('packs preferred docs anchors from mapped finding senders only', () => {
    const mappedCause = REQUIRED_HELP_CONNECTION_CAUSES[0];
    const bleTopic = HELP_TOPIC_BY_ID['log:ble-connection'];
    const causeTopic = HELP_TOPIC_BY_ID[mappedCause];
    expect(bleTopic).toBeDefined();
    expect(causeTopic).toBeDefined();
    const anchors = preferredDocsAnchorsFromFindingSenders([
      'ble-connection',
      mappedCause,
      'not-a-real-category',
      'empty',
      '',
    ]);
    expect(anchors.some((a) => a.anchor === bleTopic!.docsAnchor)).toBe(true);
    expect(anchors.some((a) => a.anchor === causeTopic!.docsAnchor)).toBe(true);
    expect(anchors.every((a) => a.docsUrl.includes('#') && a.docsPage.length > 0)).toBe(true);
    expect(preferredDocsAnchorsFromFindingSenders(['not-a-real-category'])).toEqual([]);
  });
});
