import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

function formatScanFrequencyHz(hz: number): string {
  const mhz = hz / 1_000_000;
  const text = Number.isInteger(mhz)
    ? String(mhz)
    : mhz.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return `${text} MHz`;
}

export function formatScanProfileSummary(profile: RegionalRadioProfile): string {
  const parts = [
    formatScanFrequencyHz(profile.frequencyHz),
    `SF${profile.spreadingFactor}`,
    `BW${profile.bandwidthHz / 1000} kHz`,
    `CR${profile.codingRate}`,
  ];
  if (profile.pathHashSize != null) parts.push(`${profile.pathHashSize}B`);
  return parts.join(' · ');
}
