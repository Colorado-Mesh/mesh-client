import { describe, it, expect } from 'vitest';
import {
  filterMissingKeysToTranslate,
  mapWithConcurrency,
  matchesKeyPrefix,
  normalizeMachineTranslation,
  parseKeyPrefixes,
  resolveTranslateJobs,
  translationGateIssues,
  EXTRA_SHIELD_TERMS,
  restorePlaceholders,
  sanitizeLocaleTranslationJsonFileBodyForDisk,
  setDeepLocaleValue,
  stripPlaceholders,
} from './i18n-auto-translate-lib.mjs';

describe('stripPlaceholders / restorePlaceholders', () => {
  it('round-trips compact __PHn__ tokens', () => {
    const en = 'Removing {{current}} of {{total}}…';
    const { stripped, placeholders } = stripPlaceholders(en);
    expect(stripped).toBe('Removing __PH0__ of __PH1__…');
    expect(restorePlaceholders(stripped, placeholders)).toBe(en);
  });

  it('restores spaced __ PH n __ tokens', () => {
    const en = 'Removing {{current}} of {{total}}…';
    const { placeholders } = stripPlaceholders(en);
    expect(restorePlaceholders('Removing __ PH0 __ of __ PH 1 __…', placeholders)).toBe(en);
  });

  it('shields protected terms (longest first, whole tokens only) alongside placeholders', () => {
    const en = 'Quit mesh-client, then start the Nomad Network page for {{name}} on Reticulum.';
    const { stripped, placeholders } = stripPlaceholders(en, [
      'Nomad',
      'Nomad Network',
      'mesh-client',
      'Reticulum',
    ]);
    expect(stripped).toBe('Quit __PH1__, then start the __PH2__ page for __PH0__ on __PH3__.');
    expect(
      restorePlaceholders('Beenden Sie __ PH1 __, __PH2__, __PH0__, __PH3__.', placeholders),
    ).toBe('Beenden Sie mesh-client, Nomad Network, {{name}}, Reticulum.');
    expect(stripPlaceholders('Nomadic mesh-clients', ['Nomad', 'mesh-client']).stripped).toBe(
      'Nomadic mesh-clients',
    );
  });

  it('restores offload partial count placeholder', () => {
    const en = 'Offload cancelled after removing {{count}} contacts from radio.';
    const { placeholders } = stripPlaceholders(en);
    expect(
      restorePlaceholders('Cancelled after __ PH0 __ contacts from radio.', placeholders),
    ).toBe('Cancelled after {{count}} contacts from radio.');
  });
});

describe('filterMissingKeysToTranslate', () => {
  const enKeys = ['a', 'b', 'c'];

  it('incremental: only new English keys that are missing locally', () => {
    const existing = { a: 'x' };
    const added = new Set(['b', 'c']);
    expect(
      filterMissingKeysToTranslate(enKeys, existing, added, {
        translateAllGaps: false,
        hasGitBaseline: true,
      }),
    ).toEqual(['b', 'c']);
  });

  it('incremental: skips keys already present locally even if in added set', () => {
    const existing = { b: 'y' };
    const added = new Set(['b', 'c']);
    expect(
      filterMissingKeysToTranslate(enKeys, existing, added, {
        translateAllGaps: false,
        hasGitBaseline: true,
      }),
    ).toEqual(['c']);
  });

  it('translateAllGaps: fills every missing key regardless of added set', () => {
    const existing = { a: 'x' };
    const added = new Set(['b']);
    expect(
      filterMissingKeysToTranslate(enKeys, existing, added, {
        translateAllGaps: true,
        hasGitBaseline: true,
      }),
    ).toEqual(['b', 'c']);
  });

  it('without git baseline: fill all missing keys (cannot restrict to new EN keys)', () => {
    const existing = { a: 'x' };
    expect(
      filterMissingKeysToTranslate(enKeys, existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
      }),
    ).toEqual(['b', 'c']);
  });

  it('auditIdentical: also includes present keys whose value matches English', () => {
    const enFlat = {
      a: 'Translate me please',
      b: 'Flood Advert',
      c: 'Factory Reset',
      d: 'Keep your node visible on the mesh',
    };
    const existing = {
      a: 'Bereits übersetzt',
      b: 'Flood Advert',
      d: 'Keep your node visible on the mesh',
    }; // a translated; b protocol phrase (skip); d identical prose (audit); c absent
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual(['c', 'd']);
  });

  it('auditIdentical: skips Flood Advert / brand-only / token-only via hasTranslatableContent', () => {
    // Generic leaf keys — must not match SKIP_AUDIT_LEAF_KEYS so exclusions come from
    // phrase/token stripping in hasTranslatableContent.
    const enFlat = {
      protocolPhrase: 'Flood Advert',
      brandOnly: 'Colorado Mesh',
      wirePassword: 'hello',
      filterToken: 'ADVERT',
      prose: 'Quit mesh-client completely and reconnect',
    };
    const existing = { ...enFlat };
    const result = filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
      translateAllGaps: false,
      hasGitBaseline: false,
      auditIdentical: true,
      enFlat,
    });
    // prose still has translatable words after stripping mesh-client
    expect(result).toEqual(['prose']);
  });

  it('auditIdentical: skips keys that are genuinely translated (value differs from English)', () => {
    const enFlat = { a: 'A', b: 'B', c: 'C' };
    const existing = { a: 'translated-a', b: 'translated-b', c: 'translated-c' };
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual([]);
  });

  it('auditIdentical: skips brand/loanword-only values that are legitimately identical to English', () => {
    const enFlat = { tak: 'TAK', hops: 'Hops:', sentence: 'Flood Advert section' };
    // all three are same as English in this locale
    const existing = { tak: 'TAK', hops: 'Hops:', sentence: 'Flood Advert section' };
    const result = filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
      translateAllGaps: false,
      hasGitBaseline: false,
      auditIdentical: true,
      enFlat,
    });
    // TAK and Hops: are pure loanwords — skip; "Flood Advert section" has translatable content
    expect(result).toEqual(['sentence']);
  });

  it('auditIdentical: skips MGRS, Firmware, Router (new SKIP_AUDIT_RE additions)', () => {
    const enFlat = { mgrs: 'MGRS', fw: 'Firmware', router: 'Router' };
    const existing = { mgrs: 'MGRS', fw: 'Firmware', router: 'Router' };
    const result = filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
      translateAllGaps: false,
      hasGitBaseline: false,
      auditIdentical: true,
      enFlat,
    });
    // Pure technical/brand terms — none should be re-translated
    expect(result).toEqual([]);
  });

  it('auditIdentical: skips theme / meshcore preset / routingPort keep-English prefixes', () => {
    const enFlat = {
      'appPanel.themePreset.zinc950': 'Zinc 950',
      'appPanel.themeSurfaces.zinc': 'Zinc',
      'connectionPanel.meshcorePreset.eastmesh': 'EastMesh',
      'diagnosticsPanel.routingPort.nodeInfo': 'NodeInfo',
      prose: 'Allow Bluetooth then reconnect',
    };
    const existing = { ...enFlat };
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual(['prose']);
  });

  it('auditIdentical: skips technical samples via looksLikeTechnicalSample', () => {
    const enFlat = {
      mac: 'AA:BB:CC:DD:EE:FF',
      path: '~/.reticulum/storage/identities/my_network',
      hash: 'e17f833c4ddf8890dd3a79a6fea8161d',
      url: 'hash:/page/index.mu',
      snake: 'my_private_network',
      prose: 'Save the current interface profile',
    };
    const existing = { ...enFlat };
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual(['prose']);
  });

  it('auditIdentical: does not treat a dotted column label as a filename', () => {
    const enFlat = {
      'nodeListPanel.columnChUtil': 'Ch.Util',
      prose: 'Channel utilization',
      file: 'dir/config.txt',
      home: '~/config.txt',
    };
    const existing = { ...enFlat };
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual(['nodeListPanel.columnChUtil', 'prose']);
  });

  it('auditIdentical: does not treat WiFi/HTTP as a technical path sample', () => {
    const enFlat = {
      'connectionPanel.transports': 'WiFi/HTTP',
      path: '~/.reticulum/storage/identities/my_network',
    };
    const existing = { ...enFlat };
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual(['connectionPanel.transports']);
  });

  it('auditIdentical: does not skip placeholder leaf names that hold prose', () => {
    const enFlat = {
      'rrc.manualHashPlaceholder': 'Hub destination hash (32 hex)',
      'connectionPanel.reticulumInterfaces.seedAddressesPlaceholder': 'AA:BB:CC:DD:EE:FF',
    };
    const existing = { ...enFlat };
    expect(
      filterMissingKeysToTranslate(Object.keys(enFlat), existing, null, {
        translateAllGaps: false,
        hasGitBaseline: false,
        auditIdentical: true,
        enFlat,
      }),
    ).toEqual(['rrc.manualHashPlaceholder']);
  });
});

describe('normalizeMachineTranslation', () => {
  it('rejoins Ukrainian apostrophe words MT split with spaces', () => {
    expect(normalizeMachineTranslation("від 'єднайте, об' єднує, зв' язку, з’ явиться", 'uk')).toBe(
      "від'єднайте, об'єднує, зв'язку, з'явиться",
    );
  });

  it('trims whitespace and leaves other locales untouched', () => {
    expect(normalizeMachineTranslation(' Mayday! ', 'id')).toBe('Mayday!');
    expect(normalizeMachineTranslation("l 'appareil", 'fr')).toBe("l 'appareil");
  });
});

describe('restorePlaceholders stray underscores', () => {
  it('consumes a single leftover underscore engines leave beside a token', () => {
    const en = 'Block the name {{name}} now';
    const { placeholders } = stripPlaceholders(en);
    expect(restorePlaceholders('Blokovat název _PH0__ hned', placeholders)).toBe(
      'Blokovat název {{name}} hned',
    );
    expect(restorePlaceholders('Blokuj _PH0 teraz', placeholders)).toBe('Blokuj {{name}} teraz');
    expect(restorePlaceholders('İsim PH0__ şimdi', placeholders)).toBe('İsim {{name}} şimdi');
    // Real Bergamot output: an extra underscore on one side of the token.
    expect(restorePlaceholders('jménem ___PH0__', placeholders)).toBe('jménem {{name}}');
    expect(restorePlaceholders('filtresi: __PH0___', placeholders)).toBe('filtresi: {{name}}');
  });

  it('does not touch PH inside ordinary words', () => {
    const { placeholders } = stripPlaceholders('{{n}}');
    expect(restorePlaceholders('ALPH0 and PH0x', placeholders)).toBe('ALPH0 and PH0x');
  });
});

describe('restorePlaceholders bare PH residue', () => {
  it('restores bare PH0 when MT drops underscores around a shielded brand', () => {
    const en = 'Nomad';
    const { placeholders } = stripPlaceholders(en, ['Nomad']);
    expect(placeholders).toEqual(['Nomad']);
    expect(restorePlaceholders('PH0', placeholders)).toBe('Nomad');
    expect(restorePlaceholders('Ph0', placeholders)).toBe('Nomad');
  });
});

describe('parseKeyPrefixes / matchesKeyPrefix', () => {
  it('returns null when --prefix is absent', () => {
    expect(parseKeyPrefixes(['node', 'x.mjs', '--audit'])).toBeNull();
  });

  it('rejects a missing, empty, or option-like operand instead of widening the run', () => {
    expect(() => parseKeyPrefixes(['--prefix'])).toThrow(/--prefix requires/);
    expect(() => parseKeyPrefixes(['--prefix='])).toThrow(/--prefix requires/);
    expect(() => parseKeyPrefixes(['--prefix', ' , '])).toThrow(/--prefix requires/);
    expect(() => parseKeyPrefixes(['--prefix', '--audit'])).toThrow(/--prefix requires/);
    expect(() => parseKeyPrefixes(['--prefix=--all'])).toThrow(/--prefix requires/);
  });

  it('parses space and equals forms with comma lists', () => {
    expect(parseKeyPrefixes(['--audit', '--prefix', 'modulePanel., a.b ,c'])).toEqual([
      'modulePanel.',
      'a.b',
      'c',
    ]);
    expect(parseKeyPrefixes(['--prefix=a.b,c.d'])).toEqual(['a.b', 'c.d']);
  });

  it('matches exact keys and dot-boundary descendants only', () => {
    expect(matchesKeyPrefix('anything', null)).toBe(true);
    expect(matchesKeyPrefix('modulePanel.fields.x', ['modulePanel.'])).toBe(true);
    expect(matchesKeyPrefix('modulePanel', ['modulePanel'])).toBe(true);
    expect(matchesKeyPrefix('modulePanelExtra.x', ['modulePanel'])).toBe(false);
    expect(matchesKeyPrefix('flasher.stackStoppedHint', ['flasher.stackStoppedHint'])).toBe(true);
    expect(matchesKeyPrefix('flasher.stackStoppedHintX', ['flasher.stackStoppedHint'])).toBe(false);
  });
});

describe('resolveTranslateJobs', () => {
  it('defaults to min(4, cpus - 1) and never below 1', () => {
    expect(resolveTranslateJobs([], undefined, 16)).toBe(4);
    expect(resolveTranslateJobs([], undefined, 4)).toBe(3);
    expect(resolveTranslateJobs([], undefined, 1)).toBe(1);
    expect(resolveTranslateJobs([], '', 8)).toBe(4);
  });

  it('prefers --jobs over I18N_TRANSLATE_JOBS over the default, in both flag forms', () => {
    expect(resolveTranslateJobs(['--jobs', '2'], '3', 16)).toBe(2);
    expect(resolveTranslateJobs(['--jobs=6'], undefined, 16)).toBe(6);
    expect(resolveTranslateJobs([], '3', 16)).toBe(3);
  });

  it('caps absurd values', () => {
    expect(resolveTranslateJobs(['--jobs', '999'], undefined, 4)).toBe(15);
  });

  it('fails closed on a missing, option-like, or non-positive operand', () => {
    expect(() => resolveTranslateJobs(['--jobs'], undefined, 4)).toThrow(/--jobs requires/);
    expect(() => resolveTranslateJobs(['--jobs', '--audit'], undefined, 4)).toThrow(
      /--jobs requires/,
    );
    expect(() => resolveTranslateJobs(['--jobs=0'], undefined, 4)).toThrow(/positive integer/);
    expect(() => resolveTranslateJobs([], 'abc', 4)).toThrow(/positive integer/);
  });
});

describe('EXTRA_SHIELD_TERMS', () => {
  it('keeps Flood Advert verbatim through stripPlaceholders (longest first)', () => {
    const en = 'Send a Flood Advert (flood routing) to all adverts.';
    const { stripped, placeholders } = stripPlaceholders(en, EXTRA_SHIELD_TERMS);
    expect(stripped).not.toMatch(/Flood Advert|flood|adverts/);
    expect(restorePlaceholders(stripped, placeholders)).toBe(en);
  });
});

describe('translationGateIssues', () => {
  const args = { locale: 'de', flatKey: 'a.b', val: 'Hallo {{name}}', enVal: 'Hello {{name}}' };
  const clean = {
    localeStringQualityIssues: () => [],
    interpolationPlaceholderIssues: () => [],
    localeValueParityIssues: () => [],
  };

  it('passes a translation that clears both injected checks', () => {
    expect(translationGateIssues(args, clean)).toEqual([]);
  });

  it('withholds empty / whitespace output without consulting the checks', () => {
    const boom = {
      localeStringQualityIssues: () => {
        throw new Error('must not run');
      },
      interpolationPlaceholderIssues: () => [],
      localeValueParityIssues: () => [],
    };
    expect(translationGateIssues({ ...args, val: '   ' }, boom)).toEqual(['empty translation']);
  });

  it('withholds an underscore glued to a placeholder unless English has it too', () => {
    expect(translationGateIssues({ ...args, val: 'Hallo _{{name}}' }, clean)).toEqual([
      'stray underscore next to a {{placeholder}}',
    ]);
    expect(translationGateIssues({ ...args, val: 'Hallo {{name}}_' }, clean)).toEqual([
      'stray underscore next to a {{placeholder}}',
    ]);
    expect(
      translationGateIssues({ ...args, enVal: 'Hello _{{name}}', val: 'Hallo _{{name}}' }, clean),
    ).toEqual([]);
  });

  it('collects issues from both checks and flags unrestored __PHn__ tokens', () => {
    const issues = translationGateIssues(
      { ...args, val: 'Hallo __PH0__' },
      {
        localeStringQualityIssues: () => ['false friend'],
        interpolationPlaceholderIssues: () => ['missing {{name}}'],
        localeValueParityIssues: () => ['brand missing'],
      },
    );
    expect(issues).toEqual([
      'false friend',
      'missing {{name}}',
      'brand missing',
      'unrestored __PHn__ placeholder token',
    ]);
  });
});

describe('mapWithConcurrency', () => {
  it('runs all items with bounded parallelism', async () => {
    const order = [];
    await mapWithConcurrency(['a', 'b', 'c', 'd'], 2, async (item) => {
      order.push(item);
    });
    expect(order.sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('sanitizeLocaleTranslationJsonFileBodyForDisk', () => {
  it('removes NUL, round-trips JSON, and pretty-prints for disk', () => {
    const raw = '{\n  "a": "x"\n}\n\x00';
    const out = sanitizeLocaleTranslationJsonFileBodyForDisk(raw);
    expect(JSON.parse(out)).toEqual({ a: 'x' });
    expect(out).toMatch(/^\{\n/);
  });

  it('strips line/paragraph separators then parses', () => {
    const withSep = `{\u2028"k":1}`;
    const out = sanitizeLocaleTranslationJsonFileBodyForDisk(withSep);
    expect(JSON.parse(out)).toEqual({ k: 1 });
  });
});

describe('setDeepLocaleValue', () => {
  it('writes nested keys on a plain object', () => {
    const obj = { a: { b: 'keep' } };
    setDeepLocaleValue(obj, 'a.c', 'new');
    expect(obj).toEqual({ a: { b: 'keep', c: 'new' } });
  });

  it('creates missing intermediate objects', () => {
    const obj = {};
    setDeepLocaleValue(obj, 'x.y.z', 'v');
    expect(obj).toEqual({ x: { y: { z: 'v' } } });
  });

  it('rejects __proto__ segments', () => {
    const obj = {};
    expect(() => setDeepLocaleValue(obj, '__proto__.polluted', 'x')).toThrow(/Unsafe locale key/);
    expect(obj).toEqual({});
  });

  it('rejects constructor / prototype segments', () => {
    expect(() => setDeepLocaleValue({}, 'a.constructor.foo', 'x')).toThrow(/Unsafe locale key/);
    expect(() => setDeepLocaleValue({}, 'a.prototype.foo', 'x')).toThrow(/Unsafe locale key/);
  });

  it('rejects empty path segments', () => {
    expect(() => setDeepLocaleValue({}, 'a..b', 'x')).toThrow(/empty segment/);
  });
});
