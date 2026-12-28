// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { isQuantlinksProtectionMode, quantlinksProtectionLabel } from '../shared/quantlinks-types';
import { parseQuantlinksReply } from './quantlinks-sidecar-manager';

describe('quantlinks sidecar protocol', () => {
  it('parses bounded success and error replies', () => {
    expect(parseQuantlinksReply('{"id":1,"ok":true,"result":{"configured":false}}')).toEqual({
      id: 1,
      ok: true,
      result: { configured: false },
      error: undefined,
    });
    expect(parseQuantlinksReply('{"id":2,"ok":false,"error":"denied"}')).toEqual({
      id: 2,
      ok: false,
      result: undefined,
      error: 'denied',
    });
  });

  it('rejects malformed, oversized, and mixed replies', () => {
    expect(() => parseQuantlinksReply('not json')).toThrow();
    expect(() => parseQuantlinksReply('{"id":1,"ok":true,"error":"bad"}')).toThrow();
    expect(() =>
      parseQuantlinksReply(`{"id":1,"ok":true,"result":"${'x'.repeat(1024 * 1024)}"}`),
    ).toThrow();
  });

  it('labels content protection boundaries without overstating', () => {
    expect(isQuantlinksProtectionMode('personal-endpoint')).toBe(true);
    expect(quantlinksProtectionLabel('personal-endpoint')).toContain('end to end');
    expect(quantlinksProtectionLabel('service-terminated')).toContain('node can read');
  });
});
