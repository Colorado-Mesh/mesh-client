import { describe, expect, it } from 'vitest';

import {
  isValidMicronPageName,
  normalizeMicronPageNameInput,
} from '@/renderer/lib/nomad/micronPageName';

describe('normalizeMicronPageNameInput', () => {
  it('appends .mu when the final segment has no extension', () => {
    expect(normalizeMicronPageNameInput('notes')).toBe('notes.mu');
    expect(normalizeMicronPageNameInput('  notes  ')).toBe('notes.mu');
    expect(normalizeMicronPageNameInput('page/about')).toBe('page/about.mu');
    expect(isValidMicronPageName(normalizeMicronPageNameInput('notes'))).toBe(true);
    expect(isValidMicronPageName(normalizeMicronPageNameInput('page/about'))).toBe(true);
  });

  it('preserves explicit extensions so valid .mu passes and other extensions fail', () => {
    expect(normalizeMicronPageNameInput('index.mu')).toBe('index.mu');
    expect(normalizeMicronPageNameInput('INDEX.MU')).toBe('INDEX.MU');
    expect(normalizeMicronPageNameInput('notes.txt')).toBe('notes.txt');
    expect(isValidMicronPageName(normalizeMicronPageNameInput('notes.txt'))).toBe(false);
  });

  it('keeps empty, trailing-slash, and traversal inputs invalid', () => {
    expect(normalizeMicronPageNameInput('')).toBe('');
    expect(normalizeMicronPageNameInput('   ')).toBe('');
    expect(normalizeMicronPageNameInput('page/')).toBe('page/');
    expect(isValidMicronPageName(normalizeMicronPageNameInput('page/'))).toBe(false);
    expect(isValidMicronPageName(normalizeMicronPageNameInput('..'))).toBe(false);
    expect(isValidMicronPageName(normalizeMicronPageNameInput('../escape'))).toBe(false);
    expect(isValidMicronPageName(normalizeMicronPageNameInput('/abs/notes'))).toBe(false);
  });
});

describe('isValidMicronPageName', () => {
  it('accepts plain and nested .mu names', () => {
    expect(isValidMicronPageName('index.mu')).toBe(true);
    expect(isValidMicronPageName('page/foo.mu')).toBe(true);
    expect(isValidMicronPageName('  index.mu  ')).toBe(true);
    expect(isValidMicronPageName('INDEX.MU')).toBe(true);
  });

  it('requires a .mu extension', () => {
    expect(isValidMicronPageName('index')).toBe(false);
    expect(isValidMicronPageName('index.txt')).toBe(false);
    expect(isValidMicronPageName('.mu')).toBe(true);
  });

  it('rejects empty names', () => {
    expect(isValidMicronPageName('')).toBe(false);
    expect(isValidMicronPageName('   ')).toBe(false);
  });

  it('rejects traversal and absolute paths', () => {
    expect(isValidMicronPageName('../escape.mu')).toBe(false);
    expect(isValidMicronPageName('page/../../escape.mu')).toBe(false);
    expect(isValidMicronPageName('/abs/index.mu')).toBe(false);
    expect(isValidMicronPageName('\\abs\\index.mu')).toBe(false);
    expect(isValidMicronPageName('page\\foo.mu')).toBe(false);
  });

  it('rejects empty path segments and control characters', () => {
    expect(isValidMicronPageName('page//foo.mu')).toBe(false);
    expect(isValidMicronPageName('page/ /foo.mu')).toBe(false);
    expect(isValidMicronPageName('page/\u0000foo.mu')).toBe(false);
  });
});
