import { useTranslation } from 'react-i18next';

import { buttonClassName } from '@/renderer/components/ui/Button';
import { buildOsmMapUrl, parseLocationMessage } from '@/renderer/lib/chatLocationUtils';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { findSardotInText, sardotToLatLon } from '@/renderer/lib/sarneg/sardot';
import type { SarnegLatLon } from '@/renderer/lib/sarneg/types';
import { isValidSarnegLatLon } from '@/renderer/lib/sarneg/types';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';

export interface SarnegDecodedMapButtonProps {
  decodedText: string;
  sardotOrigin: SarnegLatLon | null;
}

function resolveCoords(
  decodedText: string,
  sardotOrigin: SarnegLatLon | null,
): SarnegLatLon | null {
  const loc = parseLocationMessage(decodedText);
  if (loc) return { lat: loc.lat, lon: loc.lon };
  const sardot = findSardotInText(decodedText);
  if (sardot && sardotOrigin) {
    return sardotToLatLon(sardotOrigin, sardot.bearingDeg, sardot.distanceKm);
  }
  // Decimal pair fallback: look for "lat, lon"
  const m = /(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(decodedText);
  if (m) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (isValidSarnegLatLon(lat, lon)) return { lat, lon };
  }
  return null;
}

export function SarnegDecodedMapButton({ decodedText, sardotOrigin }: SarnegDecodedMapButtonProps) {
  const { t } = useTranslation();
  const coords = resolveCoords(decodedText, sardotOrigin);
  if (!coords) return null;
  const url = buildOsmMapUrl(coords.lat, coords.lon);

  return (
    <div className="mt-1 flex flex-wrap gap-2">
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className={buttonClassName('secondary', 'sm')}
        aria-label={t('chatPanel.sarnegOpenMap')}
      >
        {t('chatPanel.sarnegOpenMap')}
      </a>
      <button
        type="button"
        className={buttonClassName('ghost', 'sm')}
        aria-label={t('chatPanel.sarnegCopyCoords')}
        onClick={() => {
          void writeClipboardText(`${coords.lat}, ${coords.lon}`).catch((err: unknown) => {
            console.debug('[SarnegDecodedMapButton] copy catch: ' + errLikeToLogString(err));
          });
        }}
      >
        {t('chatPanel.sarnegCopyCoords')}
      </button>
    </div>
  );
}
