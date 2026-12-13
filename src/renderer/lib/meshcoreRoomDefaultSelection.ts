/**
 * Pick which Chat Rooms conversation to open when none is selected yet.
 * Prefers the first favorited logged-in room in display order; otherwise the
 * first logged-in room. Returns null when nothing is logged in.
 */
export function pickDefaultLoggedInRoomId(
  rooms: readonly { node_id: number; favorited?: boolean }[],
  isLoggedIn: (nodeId: number) => boolean,
): number | null {
  let firstLoggedIn: number | null = null;
  for (const room of rooms) {
    if (!isLoggedIn(room.node_id)) continue;
    if (room.favorited) return room.node_id;
    firstLoggedIn ??= room.node_id;
  }
  return firstLoggedIn;
}
