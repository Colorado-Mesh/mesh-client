/**
 * Client-side validation for new Micron page names.
 *
 * The sidecar path-jails every write (`resolve_under_root` plus symlink rejection),
 * so this is a UX guard only: it keeps obviously bad names from making a round trip.
 */

/**
 * Normalize raw user input for a new Micron page name.
 * Trims surrounding whitespace and appends `.mu` when the final path segment has
 * no extension (no `.`), so entering `about` or `page/about` becomes `about.mu`
 * or `page/about.mu`, while wrong extensions like `notes.txt` stay untouched so
 * `isValidMicronPageName` rejects them.
 */
export function normalizeMicronPageNameInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const lastSegment = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  if (lastSegment.length > 0 && !lastSegment.includes('.')) {
    return `${trimmed}.mu`;
  }
  return trimmed;
}

/** Reject empty names, traversal, absolute paths, and anything not ending in `.mu`. */
export function isValidMicronPageName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (!trimmed.toLowerCase().endsWith('.mu')) return false;
  // Leave room for a `page/foo.mu` subdirectory, but nothing that climbs out.
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  if (trimmed.includes('..')) return false;
  if (trimmed.includes('\\')) return false;
  if (trimmed.split('/').some((segment) => segment.trim().length === 0)) return false;
  // Control characters are rejected upstream; catch them before the round trip.
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}
