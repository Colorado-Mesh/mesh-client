// @vitest-environment node
import { readFileSync } from 'fs';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

import { LOCAL_API_ROUTES } from '../shared/hobbyistGapsContracts';
import { resolveUnderRoot } from '../shared/pathUnderRoot';
import { LOCAL_API_COLUMNS } from './local-api-reads';

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const doc = readFileSync(resolveUnderRoot(repoRoot, 'docs/development/local-api.md'), 'utf8');

const LOCAL_API_ERROR_CODES = [
  'invalid_body',
  'browser_request_refused',
  'not_found',
  'body_too_large',
  'unsupported_media_type',
  'rate_limited',
  'internal_error',
  'send_failed',
  'no_renderer',
  'disconnected',
] as const;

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
    for (const field of ['identityId', 'protocol', 'nodes', 'messages', 'messageId']) {
      expect(doc).toContain(`\`${field}\``);
    }
  });
});
