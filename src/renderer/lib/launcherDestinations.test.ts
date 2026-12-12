import { describe, expect, it } from 'vitest';

import {
  buildLauncherMapModeItems,
  filterLauncherMapModes,
  findLauncherDestinations,
  type LauncherContactItem,
  type LauncherMapModeItem,
} from './launcherDestinations';

function contact(name: string, id = name): LauncherContactItem {
  return { id, name, search: `${name} ${id}`.toLowerCase() };
}

const MAP_MODES: LauncherMapModeItem[] = [
  {
    mode: 'traffic',
    label: 'Live traffic',
    search: 'live traffic packet traffic',
  },
  {
    mode: 'radar',
    label: 'Mesh radar',
    search: 'mesh radar radar constellation',
  },
];

describe('findLauncherDestinations', () => {
  it('returns nothing for an empty query', () => {
    expect(findLauncherDestinations([contact('Trail Dave')], '  ')).toEqual({
      matches: [],
      more: false,
    });
  });

  it('puts prefix matches before matches elsewhere in the text', () => {
    const items = [contact('Mesa HQ'), contact('Ridge Fox'), contact('Fox Hollow')];
    expect(findLauncherDestinations(items, 'fox').matches.map((c) => c.name)).toEqual([
      'Fox Hollow',
      'Ridge Fox',
    ]);
  });

  it('caps results and says when there are more', () => {
    const items = Array.from({ length: 20 }, (_, i) => contact(`Node ${String(i)}`));
    const result = findLauncherDestinations(items, 'node', 5);
    expect(result.matches).toHaveLength(5);
    expect(result.more).toBe(true);
    expect(findLauncherDestinations(items.slice(0, 3), 'node', 5).more).toBe(false);
  });

  it('stays fast on 100,000 contacts', () => {
    const items = Array.from({ length: 100_000 }, (_, i) =>
      contact(`Station ${String(i)}`, (0x10000000 + i).toString(16)),
    );
    const start = performance.now();
    for (const q of ['s', 'station 9', 'zzz-no-match', '1000abc']) {
      findLauncherDestinations(items, q);
    }
    // Four full keystrokes, including two full scans with no hits, well under a frame each.
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe('buildLauncherMapModeItems', () => {
  it('returns no rows for Reticulum discovery maps', () => {
    expect(
      buildLauncherMapModeItems({
        hasMapTab: true,
        hasReticulumDiscoveryMap: true,
        hasMeshRadar: false,
        trafficLabel: 'Live traffic',
        radarLabel: 'Mesh radar',
      }),
    ).toEqual([]);
  });

  it('includes traffic and optional radar for MapPanel protocols', () => {
    expect(
      buildLauncherMapModeItems({
        hasMapTab: true,
        hasReticulumDiscoveryMap: false,
        hasMeshRadar: true,
        trafficLabel: 'Live traffic',
        radarLabel: 'Mesh radar',
      }).map((m) => m.mode),
    ).toEqual(['traffic', 'radar']);
  });
});

describe('filterLauncherMapModes', () => {
  it('lists every map mode when the query is empty', () => {
    expect(filterLauncherMapModes(MAP_MODES, '')).toEqual(MAP_MODES);
    expect(filterLauncherMapModes(MAP_MODES, '  ')).toEqual(MAP_MODES);
  });

  it('matches radar synonyms and drops non-matches', () => {
    expect(filterLauncherMapModes(MAP_MODES, 'constellation').map((m) => m.mode)).toEqual([
      'radar',
    ]);
    expect(filterLauncherMapModes(MAP_MODES, 'packet').map((m) => m.mode)).toEqual(['traffic']);
    expect(filterLauncherMapModes(MAP_MODES, 'zzz')).toEqual([]);
  });
});
