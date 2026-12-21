import { describe, expect, it } from 'vitest';

import type { Translate } from '../translateTypes';
import { analyzeRngitAddress, humanizeRngitError } from './rngitErrors';

const t = ((key: string) => key) as unknown as Translate;
const HASH = '897772eb1331eba09a6fd411fe9f8762';

describe('analyzeRngitAddress', () => {
  it('recognizes a bare node address and an incomplete group path', () => {
    expect(analyzeRngitAddress(`rns://${HASH}`)).toEqual({ kind: 'node', hash: HASH });
    expect(analyzeRngitAddress(`rns://${HASH}/`)).toEqual({ kind: 'node', hash: HASH });
    expect(analyzeRngitAddress(`rns://${HASH}/public`)).toEqual({
      kind: 'incomplete',
      hash: HASH,
      url: `rns://${HASH}/`,
    });
  });

  it('normalizes a full repository address and rejects malformed input', () => {
    expect(analyzeRngitAddress(`rns://${HASH}/public/demo/`)).toEqual({
      kind: 'repo',
      hash: HASH,
      url: `rns://${HASH}/public/demo`,
    });
    expect(analyzeRngitAddress('rns://not-a-hash/public/demo').kind).toBe('invalid');
    expect(analyzeRngitAddress('https://example.invalid/public/demo').kind).toBe('invalid');
    expect(analyzeRngitAddress(`rns://${HASH}/public/demo/extra`).kind).toBe('invalid');
  });
});

describe('humanizeRngitError', () => {
  it('maps raw sidecar codes to human-readable keys and preserves fallback text', () => {
    expect(humanizeRngitError('invalid_url', t)).toBe('rngit.errors.invalidUrl');
    expect(humanizeRngitError('node_address_not_repo', t)).toBe('rngit.errors.nodeAddressNotRepo');
    expect(humanizeRngitError('not_live', t)).toBe('rngit.errors.notLive');
    expect(humanizeRngitError('perms_admin_only', t)).toBe('rngit.errors.permsAdminOnly');
    expect(humanizeRngitError('perms_group_not_found', t)).toBe('rngit.errors.permsGroupNotFound');
    expect(humanizeRngitError('verification_failed: bad hash', t)).toBe(
      'rngit.errors.verificationFailed',
    );
    expect(humanizeRngitError('node_not allowed: Not allowed', t)).toBe('rngit.errors.notAllowed');
    expect(humanizeRngitError('rules_load_failed', t)).toBe('rngitHost.errors.rulesLoadFailed');
    expect(humanizeRngitError('rules_save_failed', t)).toBe('rngitHost.errors.rulesSaveFailed');
    expect(humanizeRngitError('some custom error', t)).toBe('some custom error');
    expect(humanizeRngitError(null, t)).toBeNull();
  });
});
