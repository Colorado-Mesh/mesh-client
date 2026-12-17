/** Normalize/validate 32-hex Reticulum identity hashes for RRC hub editors. */
export function normalizeRrcHubHash(raw: string): string | null {
  const trimmed = raw.trim();
  const withoutPrefix = trimmed.replace(/^0x/i, '');
  const cleaned = withoutPrefix.replace(/[\s:-]/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(cleaned) ? cleaned : null;
}
