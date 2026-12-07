import { describe, it, expect } from 'vitest';
import {
  eligibleKeysForLocale,
  filterMissingKeysToTranslate,
  mapWithConcurrency,
  matchesKeyPrefix,
  normalizeMachineTranslation,
  parseKeyPrefixes,
  resolveTranslateJobs,
  translationGateIssues,
  trySetLocaleValue,
  WITHHELD_RETRY_HINT,
  withheldHeadline,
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

describe('eligibleKeysForLocale (re-applied after the locale is loaded)', () => {
  const enFlat = { 'a.one': 'One option', 'a.two': 'Two options', 'a.three': 'Three options' };
  const enKeys = Object.keys(enFlat);
  const base = {
    enKeys,
    enFlat,
    addedEnglishKeysSet: null,
    addedEnglishKeysOrdered: [],
    translateAllGaps: false,
    hasGitBaseline: true,
    auditIdentical: false,
  };

  it('incremental: schedules new English keys still missing and skips ones filled since', () => {
    const ctx = {
      ...base,
      addedEnglishKeysSet: new Set(['a.one', 'a.two']),
      addedEnglishKeysOrdered: ['a.one', 'a.two'],
    };
    const planned = eligibleKeysForLocale(ctx, {}).keys;
    expect(planned).toEqual(['a.one', 'a.two']);
    const onDisk = eligibleKeysForLocale(ctx, { 'a.one': 'Eine Option' }).keys;
    expect(onDisk).toEqual(['a.two']);
    expect(planned.filter((k) => onDisk.includes(k))).toEqual(['a.two']);
  });

  it('--all: skips a filled key, keeps one that is still missing', () => {
    const ctx = { ...base, translateAllGaps: true };
    expect(eligibleKeysForLocale(ctx, { 'a.two': 'Zwei Optionen' }).keys).toEqual([
      'a.one',
      'a.three',
    ]);
  });

  it('--audit: a value no longer identical to English is skipped, an identical one stays', () => {
    const ctx = { ...base, auditIdentical: true, translateAllGaps: true };
    const before = { 'a.one': 'One option', 'a.two': 'Two options', 'a.three': 'Drei Optionen' };
    expect(eligibleKeysForLocale(ctx, before).keys).toEqual(['a.one', 'a.two']);
    const after = { ...before, 'a.one': 'Eine Option' };
    expect(eligibleKeysForLocale(ctx, after).keys).toEqual(['a.two']);
  });

  it('reports every eligible path in `missing` but only string values in `keys`', () => {
    const ctx = { ...base, translateAllGaps: true };
    const mixed = {
      ...base,
      translateAllGaps: true,
      enKeys: [...enKeys, 'a.obj'],
      enFlat: { ...enFlat, 'a.obj': 7 },
    };
    expect(eligibleKeysForLocale(ctx, {}).missing).toHaveLength(3);
    const res = eligibleKeysForLocale(mixed, {});
    expect(res.missing).toContain('a.obj');
    expect(res.keys).not.toContain('a.obj');
  });
});

describe('trySetLocaleValue', () => {
  it('writes a valid key and reports ok', () => {
    const obj = {};
    expect(trySetLocaleValue(obj, 'tabs.chat', 'Chat')).toEqual({ ok: true });
    expect(obj).toEqual({ tabs: { chat: 'Chat' } });
  });

  it('reports a rejected key instead of throwing and leaves the rest writable', () => {
    const obj = {};
    for (const bad of ['__proto__.x', 'a..b', 'constructor.y']) {
      const res = trySetLocaleValue(obj, bad, 'v');
      expect(res.ok, bad).toBe(false);
      expect(res.message, bad).toMatch(/Unsafe locale key|empty segment/);
    }
    expect(trySetLocaleValue(obj, 'good.key', 'ok')).toEqual({ ok: true });
    expect(obj).toEqual({ good: { key: 'ok' } });
    expect(Object.prototype).not.toHaveProperty('x');
  });
});

describe('withheld reporting', () => {
  it('says "left missing" for keys that had no value', () => {
    expect(withheldHeadline('[de]', [{ hadValue: false }, { hadValue: false }])).toBe(
      '[de] withheld 2 translation(s) that fail check:i18n quality rules (2 left missing → English at runtime):',
    );
  });

  it('says "left unchanged" for --audit keys that keep their English value', () => {
    const line = withheldHeadline('[fr]', [{ hadValue: true }]);
    expect(line).toContain('1 left unchanged, still identical to English');
    expect(line).not.toContain('left missing');
  });

  it('splits a mixed set', () => {
    expect(withheldHeadline('[ja]', [{ hadValue: false }, { hadValue: true }])).toContain(
      '1 left missing → English at runtime; 1 left unchanged, still identical to English',
    );
  });

  it('retry hint names --all for missing keys and --audit for identical ones', () => {
    expect(WITHHELD_RETRY_HINT).toContain('`--all --prefix <key>` for a key left missing');
    expect(WITHHELD_RETRY_HINT).toContain('`--audit --prefix <key>` for a key left identical');
  });
});

describe('restorePlaceholders source-owned underscores', () => {
  it('records the underscores the source had around each placeholder', () => {
    expect(stripPlaceholders('foo_{{a}}').underscores).toEqual([{ lead: 1, trail: 0 }]);
    expect(stripPlaceholders('{{a}}_bar').underscores).toEqual([{ lead: 0, trail: 1 }]);
    expect(stripPlaceholders('__{{a}}_').underscores).toEqual([{ lead: 2, trail: 1 }]);
    expect(stripPlaceholders('plain {{a}} text').underscores).toEqual([{ lead: 0, trail: 0 }]);
  });

  it('gives an underscore shared by adjacent placeholders to the earlier one only', () => {
    expect(stripPlaceholders('{{a}}_{{b}}').underscores).toEqual([
      { lead: 0, trail: 1 },
      { lead: 0, trail: 0 },
    ]);
    expect(stripPlaceholders('{{a}}x_{{b}}').underscores).toEqual([
      { lead: 0, trail: 0 },
      { lead: 1, trail: 0 },
    ]);
  });

  it.each([
    ['leading', 'foo_{{name}}'],
    ['trailing', '{{name}}_bar'],
    ['both sides', '_{{name}}_ ok'],
    ['several', 'a__{{name}}___b'],
    ['between placeholders', '{{a}}_{{b}}'],
    ['around a protected term', 'x_Nomad_y'],
  ])('round-trips %s source underscores unchanged', (_label, en) => {
    const { stripped, placeholders, underscores } = stripPlaceholders(en, ['Nomad']);
    expect(restorePlaceholders(stripped, placeholders, underscores)).toBe(en);
  });

  it('keeps source underscores while still removing engine-added residue', () => {
    const en = 'foo_{{name}}';
    const { placeholders, underscores } = stripPlaceholders(en);
    // Engine echoes the shield unchanged, or adds an extra underscore on either side.
    for (const out of ['foo___PH0__', 'foo____PH0__', 'foo___PH0___', 'foo_PH0__']) {
      expect(restorePlaceholders(out, placeholders, underscores), out).toBe(en);
    }
  });

  it('keeps trailing source underscores while removing engine-added residue', () => {
    const en = '{{name}}_bar';
    const { placeholders, underscores } = stripPlaceholders(en);
    for (const out of ['__PH0___bar', '__PH0____bar', '___PH0___bar']) {
      expect(restorePlaceholders(out, placeholders, underscores), out).toBe(en);
    }
  });

  it('still removes all residue when the source had none (no underscores argument)', () => {
    const { placeholders, underscores } = stripPlaceholders('Block {{name}} now');
    expect(restorePlaceholders('Block ___PH0__ now', placeholders, underscores)).toBe(
      'Block {{name}} now',
    );
    expect(restorePlaceholders('Block ___PH0__ now', placeholders)).toBe('Block {{name}} now');
  });

  it('does not let a bare-PH match swallow an underscore restored for the previous token', () => {
    const en = '{{a}}_{{b}}';
    const { placeholders, underscores } = stripPlaceholders(en);
    expect(restorePlaceholders('__PH0_____PH1__', placeholders, underscores)).toBe(en);
    expect(restorePlaceholders('__PH0___PH1__', placeholders, underscores)).toBe(en);
  });
});

describe('restorePlaceholders unknown tokens', () => {
  const clean = {
    localeStringQualityIssues: () => [],
    interpolationPlaceholderIssues: () => [],
    localeValueParityIssues: () => [],
  };

  it('leaves a token with no matching placeholder in the text instead of dropping it', () => {
    expect(restorePlaceholders('hello __PH5__ world', ['{{a}}'])).toBe('hello __PH5__ world');
    expect(restorePlaceholders('hello ___ PH 5 ___ world', ['{{a}}'])).toBe(
      'hello ___ PH 5 ___ world',
    );
  });

  it('still restores valid indices, including spaced variants, next to an unknown one', () => {
    expect(restorePlaceholders('__ PH0 __ und __PH7__ und __ PH 1 __', ['{{a}}', '{{b}}'])).toBe(
      '{{a}} und __PH7__ und {{b}}',
    );
  });

  it('lets the quality gate reject a translation holding an unknown shield token', () => {
    const { placeholders, underscores } = stripPlaceholders('Hello {{name}}');
    const val = restorePlaceholders('Hallo __PH0__ und __PH9__', placeholders, underscores);
    expect(
      translationGateIssues({ locale: 'de', flatKey: 'a.b', val, enVal: 'Hello {{name}}' }, clean),
    ).toEqual(['unrestored __PHn__ placeholder token']);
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

  it.each([
    ['a bare unknown index', 'Hallo {{name}} PH9'],
    ['a single leading underscore', 'Hallo {{name}} _PH9'],
    ['a single trailing underscore', 'Hallo {{name}} PH9_'],
    ['a letter-glued token', 'Hallo {{name}}xPH9'],
    ['mixed case', 'Hallo {{name}} Ph9'],
  ])('withholds unrestored bare PHn residue: %s', (_label, val) => {
    const issues = translationGateIssues({ ...args, val }, clean);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^unrestored PHn placeholder residue \(/);
  });

  it('keeps rejecting __PHn__ tokens with the original message only', () => {
    expect(translationGateIssues({ ...args, val: 'Hallo {{name}} __PH9__' }, clean)).toEqual([
      'unrestored __PHn__ placeholder token',
    ]);
  });

  it('allows a PHn run that the English source itself contains', () => {
    const val = 'Sondenwert PH7 {{name}}';
    expect(translationGateIssues({ ...args, enVal: 'Probe PH7 {{name}}', val }, clean)).toEqual([]);
    expect(translationGateIssues({ ...args, enVal: 'Probe ph7 {{name}}', val }, clean)).toEqual([]);
    expect(translationGateIssues({ ...args, enVal: 'Probe {{name}}', val }, clean)).toHaveLength(1);
  });

  it('does not flag ordinary text without digits after PH', () => {
    expect(translationGateIssues({ ...args, val: 'Photo PHOTO Phase {{name}}' }, clean)).toEqual(
      [],
    );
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
