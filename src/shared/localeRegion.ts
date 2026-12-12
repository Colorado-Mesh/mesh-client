/**
 * Best-effort region (ISO-3166 alpha-2) from BCP-47 language tags.
 * Never throws; returns undefined when no region can be resolved.
 */
export function regionFromLocales(languages?: readonly string[]): string | undefined {
  const fromArg = languages && languages.length > 0 ? languages : null;
  const tags: readonly string[] =
    fromArg ??
    (typeof navigator !== 'undefined'
      ? navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language]
      : []);

  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.trim()) continue;
    try {
      const region = new Intl.Locale(tag).region;
      if (typeof region === 'string' && region.length === 2) return region.toUpperCase();
    } catch {
      // catch-no-log-ok malformed locale tags are skipped
    }
  }

  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
    const region = new Intl.Locale(resolved).region;
    if (typeof region === 'string' && region.length === 2) return region.toUpperCase();
  } catch {
    // catch-no-log-ok Intl may be incomplete in some test environments
  }

  return undefined;
}
