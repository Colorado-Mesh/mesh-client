import { describe, expect, it } from 'vitest';

import { pickDefaultLoggedInRoomId } from './meshcoreRoomDefaultSelection';

describe('pickDefaultLoggedInRoomId', () => {
  it('returns null when no rooms are logged in', () => {
    expect(
      pickDefaultLoggedInRoomId(
        [
          { node_id: 1, favorited: true },
          { node_id: 2, favorited: false },
        ],
        () => false,
      ),
    ).toBeNull();
  });

  it('prefers the first favorited logged-in room in display order', () => {
    expect(
      pickDefaultLoggedInRoomId(
        [
          { node_id: 10, favorited: false },
          { node_id: 20, favorited: true },
          { node_id: 30, favorited: true },
        ],
        (id) => id === 10 || id === 20 || id === 30,
      ),
    ).toBe(20);
  });

  it('skips favorited rooms that are not logged in', () => {
    expect(
      pickDefaultLoggedInRoomId(
        [
          { node_id: 1, favorited: true },
          { node_id: 2, favorited: false },
          { node_id: 3, favorited: true },
        ],
        (id) => id === 2 || id === 3,
      ),
    ).toBe(3);
  });

  it('falls back to the first logged-in room when none are favorited', () => {
    expect(
      pickDefaultLoggedInRoomId(
        [
          { node_id: 5, favorited: false },
          { node_id: 6, favorited: false },
        ],
        (id) => id === 5 || id === 6,
      ),
    ).toBe(5);
  });
});
