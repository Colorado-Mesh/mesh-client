import { describe, expect, it } from 'vitest';

import {
  generateRngitRules,
  parseRngitRules,
  rewriteRulesPrivate,
  rewriteRulesPublicRead,
  rulesGrantPublicRead,
} from './rngitPermissions';

const ADMIN = '128eb883f0c94439bdb2069947319022';
const BOB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('rngit permissions model', () => {
  it('canonicalizes adm + r + r:all without contradictory or redundant read rules', () => {
    const raw = `adm:${ADMIN}\nr:${ADMIN}\nr:all`;
    const model = parseRngitRules(raw);
    expect(model.readMode).toBe('public');
    expect(model.identities).toEqual([{ hash: ADMIN, perms: ['admin'] }]);
    expect(generateRngitRules(model, { allowCreate: true })).toBe(`r:all\nadm:${ADMIN}`);
    expect(rewriteRulesPublicRead(raw)).toBe(`r:all\nadm:${ADMIN}`);
    expect(rulesGrantPublicRead(raw)).toBe(true);
  });

  it('keeps a public group from exposing a restricted repository', () => {
    const raw = `adm:${ADMIN}\nr:all`;
    expect(rewriteRulesPrivate(raw, false)).toBe(`adm:${ADMIN}`);
    expect(rewriteRulesPrivate(raw, true)).toBe(`adm:${ADMIN}\nr:${ADMIN}`);
    expect(rulesGrantPublicRead(rewriteRulesPrivate(raw, true))).toBe(false);
    expect(rewriteRulesPrivate(raw, true)).not.toContain('r:all');
  });

  it('drops explicit read lines when public and separates multi-permission rules', () => {
    const raw = `r:${BOB}\nw:${BOB}\nrel:${BOB}`;
    const model = parseRngitRules(raw);
    model.readMode = 'public';
    expect(generateRngitRules(model, { allowCreate: false })).toBe(`r:all\nw:${BOB}\nrel:${BOB}`);
  });

  it('blocks read explicitly when a private rule has no identities and group is public', () => {
    expect(rewriteRulesPrivate('r:all', true)).toBe('r:none');
    expect(rewriteRulesPrivate('r:all', false)).toBe('');
  });

  it('preserves comments and unmodeled rules verbatim', () => {
    const raw = '# note\nr:all\nw:all';
    const model = parseRngitRules(raw);
    expect(model.extraLines).toContain('# note');
    expect(model.extraLines).toContain('w:all');
    expect(generateRngitRules(model, { allowCreate: true })).toContain('w:all');
  });

  it('preserves write permissions from rw rules when changing read visibility', () => {
    const blockedWrite = parseRngitRules('rw:none');
    expect(blockedWrite.readMode).toBe('blocked');
    expect(generateRngitRules(blockedWrite, { allowCreate: true })).toContain('w:none');
    expect(rewriteRulesPublicRead('rw:none')).toContain('w:none');
    expect(rewriteRulesPrivate(rewriteRulesPublicRead('rw:none'), true)).toContain('w:none');

    expect(rewriteRulesPublicRead('rw:all')).toBe('w:all\nr:all');
    expect(rewriteRulesPrivate('rw:all')).toBe('w:all');

    const identity = parseRngitRules(`rw:${BOB}`);
    expect(identity.identities).toEqual([{ hash: BOB, perms: ['read', 'write'] }]);
    expect(generateRngitRules(identity)).toBe(`r:${BOB}\nw:${BOB}`);
  });
});
