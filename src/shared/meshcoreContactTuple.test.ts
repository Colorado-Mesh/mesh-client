import { describe, expect, it } from 'vitest';

import {
  contactTupleImportUri,
  findContactTuples,
  stripContactTuples,
} from './meshcoreContactTuple';

const KEY = 'a'.repeat(64);
const OTHER = '0123456789abcdef'.repeat(4);

describe('meshcoreContactTuple', () => {
  it('parses a valid tuple', () => {
    const tuples = findContactTuples(`hello <${KEY}:1:Roseville> there`);
    expect(tuples).toEqual([{ publicKeyHex: KEY, type: 1, name: 'Roseville' }]);
  });

  it('accepts uppercase hex and preserves the name', () => {
    const tuples = findContactTuples(`<${KEY.toUpperCase()}:2:Mt. Shasta Repeater>`);
    expect(tuples[0]?.publicKeyHex).toBe(KEY);
    expect(tuples[0]?.name).toBe('Mt. Shasta Repeater');
  });

  it('rejects malformed tuples', () => {
    expect(findContactTuples(`<${KEY}:5:Bad>`)).toEqual([]);
    expect(findContactTuples(`<${KEY}:1:>`)).toEqual([]);
    expect(findContactTuples(`<${KEY}:1:   >`)).toEqual([]);
    expect(findContactTuples(`<${KEY.slice(1)}:1:Short>`)).toEqual([]);
    expect(findContactTuples(`<${KEY}:1:a<b>`)).toEqual([]);
  });

  it('strips tuples and collapses whitespace', () => {
    expect(stripContactTuples(`hi <${KEY}:1:Roseville> there`)).toBe('hi there');
    expect(stripContactTuples(`<${KEY}:1:Roseville>`)).toBe('');
  });

  it('finds multiple tuples with a cap', () => {
    const text = [KEY, OTHER, KEY, OTHER, KEY]
      .map((key, index) => `<${key}:1:Place ${index}>`)
      .join(' ');
    expect(findContactTuples(text)).toHaveLength(4);
  });

  it('keeps tuples beyond the card limit visible when stripping', () => {
    const text = [KEY, OTHER, KEY, OTHER, KEY]
      .map((key, index) => `<${key}:1:Place ${index}>`)
      .join(' ');
    const stripped = stripContactTuples(text);
    expect(stripped).toContain(`<${KEY}:1:Place 4>`);
    expect(stripped).not.toContain('Place 0');
  });

  it('builds the existing contact-add deep link', () => {
    const uri = contactTupleImportUri({ publicKeyHex: KEY, type: 2, name: 'Repeater' });
    expect(uri).toContain('meshcore://contact/add?');
    expect(uri).toContain(`public_key=${KEY}`);
    expect(uri).toContain('type=2');
  });
});
