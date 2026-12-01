/**
 * MeshCore Health Check test codes (yellowcooln/meshcore-health-check and forks), e.g.
 * `MHC-AB12CD` or `CM-FE2FF8514BB6E5E6`. Communities run their own instances and may use their
 * own prefix and code length; results are keyed by server session, not by code, so the chat only
 * labels codes whose prefix is configured in App → Reach check.
 */

import { getReachCheckCodePrefixes } from './reachCheck/reachCheckCodePrefix';

const HEALTH_CHECK_CODE_RE = /^([A-Z0-9]{1,8})-([0-9A-F]{6,16})$/i;

/**
 * The upper-cased code when the whole message is a Health Check code with a configured prefix;
 * otherwise null.
 */
export function parseHealthCheckCode(
  text: string,
  prefixes: readonly string[] = getReachCheckCodePrefixes(),
): string | null {
  const match = HEALTH_CHECK_CODE_RE.exec(text.trim());
  if (!match) return null;
  const prefix = match[1].toUpperCase();
  if (!prefixes.some((configured) => configured.toUpperCase() === prefix)) return null;
  return `${prefix}-${match[2].toUpperCase()}`;
}
