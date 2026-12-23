// @vitest-environment node
import { readFileSync } from 'fs';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

import {
  LOCAL_API_ERROR_CODES,
  LOCAL_API_EVENT_TYPES,
  LOCAL_API_ROUTES,
} from '../shared/hobbyistGapsContracts';
import { resolveUnderRoot } from '../shared/pathUnderRoot';
import { LOCAL_API_COLUMNS } from './local-api-reads';

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const doc = readFileSync(resolveUnderRoot(repoRoot, 'docs/development/local-api.md'), 'utf8');

describe('Local API reference', () => {
  it.each(Object.values(LOCAL_API_ROUTES))('documents route %s', (route) => {
    expect(doc).toContain(route);
  });

  it.each(Object.entries(LOCAL_API_COLUMNS))('documents every %s column', (_table, columns) => {
    for (const column of columns) {
      expect(doc).toContain(`\`${column}\``);
    }
  });

  it.each(LOCAL_API_ERROR_CODES)('documents error code %s', (code) => {
    expect(doc).toContain(code);
  });

  it('documents the deliberate channel_key omission', () => {
    expect(doc).toContain('`channel_key`');
    expect(doc).toMatch(/never returned/i);
  });

  it('documents every response envelope field', () => {
    for (const field of [
      'identityId',
      'protocol',
      'nodes',
      'messages',
      'messageId',
      'nextCursor',
      'apiVersion',
      'identities',
      'toDestination',
      'focused',
    ]) {
      expect(doc).toContain(`\`${field}\``);
    }
  });

  it.each(LOCAL_API_EVENT_TYPES)('documents event %s', (event) => {
    expect(doc).toContain(`\`${event}\``);
  });

  it('documents the event envelope and message/node/connection fields', () => {
    for (const field of [
      'seq',
      'event',
      'identityId',
      'protocol',
      'data',
      'messageId',
      'replacesMessageId',
      'senderId',
      'senderName',
      'payload',
      'channelIndex',
      'receivedAt',
      'localOutbound',
      'nodeId',
      'longName',
      'lastHeardAt',
      'batteryLevel',
      'connectionLoss',
      'reconnectAttempt',
    ]) {
      expect(doc).toContain(`\`${field}\``);
    }
  });

  it('documents live-only event semantics, backpressure, and send rate limits', () => {
    expect(doc).toMatch(/live only/i);
    expect(doc).toContain('send_rate_limited');
    expect(doc).toContain('Slow consumer');
  });
});
