export interface SiteRangeInput {
  name: string;
  rangeKm: number;
}

export interface SiteRangeBar {
  label: string;
  rangeKm: number;
}

/** How many planned sites to draw before the range chart truncates. */
const SITE_RANGE_BAR_LIMIT = 12;

/** Estimated range by site, longest first. Drops blank names and non-positive ranges. */
export function siteRangeBars(
  sites: readonly SiteRangeInput[],
  limit: number = SITE_RANGE_BAR_LIMIT,
): SiteRangeBar[] {
  const rows: SiteRangeBar[] = [];
  for (const site of sites) {
    const label = site.name.trim();
    if (!label || !Number.isFinite(site.rangeKm) || site.rangeKm <= 0) continue;
    rows.push({ label, rangeKm: Math.round(site.rangeKm * 10) / 10 });
  }
  rows.sort((a, b) => b.rangeKm - a.rangeKm || a.label.localeCompare(b.label));
  return rows.slice(0, Math.max(0, limit));
}
